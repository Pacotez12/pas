// Aceptación 2026-12-07: cuota de Claude leída como Orca, desde el endpoint OAuth de uso de Anthropic.
// Escrita por el orquestador; no se cambia para que pase.
//
// Contrato de interfaz:
//  - `pasd::quota::read_claude_oauth_token(config_dir: &Path) -> Option<String>`:
//    lee `<config_dir>/.credentials.json` → `claudeAiOauth.accessToken`. Sin archivo, JSON roto o token vacío → None.
//  - `pasd::quota::parse_claude_oauth_usage(body: &Value, now: i64) -> Option<Quota>`:
//    `five_hour` / `seven_day` con `utilization` (o `used_percentage`) en 0..100, recortado a 0..=100;
//    `resets_at` en ISO 8601, epoch en segundos o epoch en milisegundos → segundos unix. Sin ninguna ventana → None.
//  - `Manager::set_claude_usage_url(&self, url: &str)`: solo para tests; por defecto
//    `https://api.anthropic.com/api/oauth/usage`.
//  - `quota.refresh` también consulta, para cada cuenta Claude con token, GET a esa URL con headers
//    `Authorization: Bearer <token>` y `anthropic-beta: oauth-2025-04-20`, y registra la cuota (emite quota.changed).
//  - 429 con `Retry-After: <segundos>`: esa cuenta no se vuelve a consultar hasta que pase ese tiempo.
//  - El token nunca se guarda: no aparece en quota.json ni en ningún archivo del directorio de datos.
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};

use pas_core::protocol::{
    AccountInfo, AccountQuota, EVENT_QUOTA_CHANGED, METHOD_ACCOUNT_ADD, METHOD_QUOTA_LIST,
    METHOD_QUOTA_REFRESH, Notification, Request,
};
use pasd::manager::Manager;
use pasd::quota::{parse_claude_oauth_usage, read_claude_oauth_token};
use pasd::rpc::dispatch;
use pasd::store::Store;
use serde_json::{Value, json};
use tempfile::tempdir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const TOKEN: &str = "sk-ant-oat01-prueba-falsa-no-real";

fn req(method: &str, params: Value) -> Request {
    Request {
        jsonrpc: "2.0".into(),
        id: 1,
        method: method.into(),
        params,
    }
}

async fn add_account(mgr: &Manager, agent: &str, name: &str, dir: &Path) -> AccountInfo {
    let resp = dispatch(
        mgr,
        req(
            METHOD_ACCOUNT_ADD,
            json!({ "agent": agent, "name": name, "config_dir": dir }),
        ),
    )
    .await;
    assert!(
        resp.error.is_none(),
        "error creando cuenta: {:?}",
        resp.error
    );
    serde_json::from_value(resp.result.unwrap()).unwrap()
}

async fn list_quotas(mgr: &Manager) -> Vec<AccountQuota> {
    let resp = dispatch(mgr, req(METHOD_QUOTA_LIST, json!({}))).await;
    serde_json::from_value(resp.result.unwrap()).unwrap()
}

fn write_credentials(dir: &Path, token: &str) {
    fs::create_dir_all(dir).unwrap();
    fs::write(
        dir.join(".credentials.json"),
        json!({ "claudeAiOauth": { "accessToken": token, "refreshToken": "r-falso", "expiresAt": 4102444800000u64 } }).to_string(),
    )
    .unwrap();
}

/// Servidor HTTP mínimo: responde cada pedido con (status, headers extra, body) y guarda los pedidos crudos.
async fn mock_server(
    status: u16,
    extra: &'static str,
    body: Value,
) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/api/oauth/usage", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let seen2 = Arc::clone(&seen);
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                return;
            };
            let mut buf = vec![0u8; 16 * 1024];
            let n = sock.read(&mut buf).await.unwrap_or(0);
            seen2
                .lock()
                .unwrap()
                .push(String::from_utf8_lossy(&buf[..n]).to_string());
            let b = body.to_string();
            let reason = if status == 200 {
                "OK"
            } else {
                "Too Many Requests"
            };
            let resp = format!(
                "HTTP/1.1 {status} {reason}\r\ncontent-type: application/json\r\ncontent-length: {}\r\n{extra}connection: close\r\n\r\n{b}",
                b.len()
            );
            let _ = sock.write_all(resp.as_bytes()).await;
            let _ = sock.shutdown().await;
        }
    });
    (url, seen)
}

#[test]
fn lee_el_token_de_credentials_json() {
    let tmp = tempdir().unwrap();
    assert_eq!(
        read_claude_oauth_token(tmp.path()),
        None,
        "sin archivo no hay token"
    );
    write_credentials(tmp.path(), TOKEN);
    assert_eq!(read_claude_oauth_token(tmp.path()).as_deref(), Some(TOKEN));
    fs::write(tmp.path().join(".credentials.json"), "{ roto").unwrap();
    assert_eq!(
        read_claude_oauth_token(tmp.path()),
        None,
        "JSON roto no es token"
    );
    write_credentials(tmp.path(), "");
    assert_eq!(
        read_claude_oauth_token(tmp.path()),
        None,
        "token vacío no es token"
    );
}

#[test]
fn interpreta_la_respuesta_de_uso() {
    let body = json!({
        "five_hour": { "utilization": 12.5, "resets_at": "2026-12-07T22:00:00.000000+00:00" },
        "seven_day": { "utilization": 140.0, "resets_at": 1797129980 },
        "seven_day_opus": null
    });
    let q = parse_claude_oauth_usage(&body, 1_796_600_000).expect("hay cuota");
    let f = q.five_h.expect("5h");
    assert!((f.used_percent - 12.5).abs() < 0.01);
    assert_eq!(f.resets_at, 1_796_680_800, "ISO 8601 a segundos unix");
    let w = q.week.expect("7d");
    assert!((w.used_percent - 100.0).abs() < 0.01, "se recorta a 100");
    assert_eq!(w.resets_at, 1_797_129_980);
    assert_eq!(q.updated_at, 1_796_600_000);

    let ms = json!({ "five_hour": { "used_percentage": 3.0, "resets_at": 1797120000000u64 } });
    let q = parse_claude_oauth_usage(&ms, 1).unwrap();
    assert_eq!(
        q.five_h.unwrap().resets_at,
        1_797_120_000,
        "milisegundos a segundos"
    );
    assert!(q.week.is_none());

    assert!(parse_claude_oauth_usage(&json!({ "spend": {} }), 1).is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn refresh_consulta_anthropic_por_cuenta_y_no_guarda_el_token() {
    let tmp = tempdir().unwrap();
    let data = tmp.path().join("data");
    let mgr = Manager::with_store(200, Store::open(&data.join("pas.db")).unwrap());
    let dir = tmp.path().join("perfil-trabajo");
    write_credentials(&dir, TOKEN);
    let acc = add_account(&mgr, "claude", "Trabajo", &dir).await;
    let sin_token = tmp.path().join("perfil-sin-login");
    fs::create_dir_all(&sin_token).unwrap();
    let otra = add_account(&mgr, "claude", "Sin login", &sin_token).await;

    let (url, seen) = mock_server(
        200,
        "",
        json!({ "five_hour": { "utilization": 21.0, "resets_at": 1797120000 }, "seven_day": { "utilization": 44.0, "resets_at": 1797129980 } }),
    )
    .await;
    mgr.set_claude_usage_url(&url);
    let mut rx = mgr.subscribe_events();

    let r = dispatch(&mgr, req(METHOD_QUOTA_REFRESH, json!({}))).await;
    assert!(r.error.is_none(), "{:?}", r.error);

    let pedidos = seen.lock().unwrap().clone();
    assert_eq!(
        pedidos.len(),
        1,
        "solo la cuenta con token consulta: {pedidos:?}"
    );
    let p = pedidos[0].to_ascii_lowercase();
    assert!(p.starts_with("get /api/oauth/usage"), "{p}");
    assert!(
        p.contains(&format!(
            "authorization: bearer {}",
            TOKEN.to_ascii_lowercase()
        )),
        "{p}"
    );
    assert!(p.contains("anthropic-beta: oauth-2025-04-20"), "{p}");

    let list = list_quotas(&mgr).await;
    let q = list
        .iter()
        .find(|a| a.account_id == acc.id)
        .and_then(|a| a.quota.clone())
        .expect("cuota de Trabajo");
    assert!((q.five_h.unwrap().used_percent - 21.0).abs() < 0.01);
    assert!((q.week.unwrap().used_percent - 44.0).abs() < 0.01);
    assert!(
        list.iter()
            .find(|a| a.account_id == otra.id)
            .and_then(|a| a.quota.clone())
            .is_none()
    );

    let mut events: Vec<Notification> = Vec::new();
    while let Ok(e) = rx.try_recv() {
        events.push(e);
    }
    assert!(
        events.iter().any(|e| e.method == EVENT_QUOTA_CHANGED),
        "debería emitir quota.changed"
    );

    for entry in walk(&data) {
        let bytes = fs::read(&entry).unwrap_or_default();
        assert!(
            !String::from_utf8_lossy(&bytes).contains(TOKEN),
            "el token quedó guardado en {}",
            entry.display()
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn respeta_retry_after_de_un_429() {
    let tmp = tempdir().unwrap();
    let mgr = Manager::with_store(200, Store::open(&tmp.path().join("data/pas.db")).unwrap());
    let dir = tmp.path().join("perfil");
    write_credentials(&dir, TOKEN);
    add_account(&mgr, "claude", "Personal", &dir).await;
    let (url, seen) = mock_server(
        429,
        "retry-after: 3600\r\n",
        json!({ "error": "rate_limited" }),
    )
    .await;
    mgr.set_claude_usage_url(&url);

    dispatch(&mgr, req(METHOD_QUOTA_REFRESH, json!({}))).await;
    assert_eq!(seen.lock().unwrap().len(), 1);
    // El refresh manual tiene un mínimo de 15 s entre lecturas; esperamos ese mínimo y volvemos a pedir.
    tokio::time::sleep(std::time::Duration::from_millis(15_200)).await;
    dispatch(&mgr, req(METHOD_QUOTA_REFRESH, json!({}))).await;
    assert_eq!(
        seen.lock().unwrap().len(),
        1,
        "no debe volver a consultar antes del Retry-After"
    );
}

fn walk(dir: &Path) -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                out.extend(walk(&p));
            } else {
                out.push(p);
            }
        }
    }
    out
}
