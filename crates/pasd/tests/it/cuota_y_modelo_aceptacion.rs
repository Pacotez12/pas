// Aceptación (escrita por el orquestador, no editar): cuota de sesiones fuera de pas y modelo visible.
// Spec: docs/superpowers/research/auditoria-ui-2026-12-07.md ítems 27-28.
//  - Un quota.report sin session_id ni account_id pero con config_dir se atribuye a la cuenta con ese config_dir
//    (las sesiones de Claude abiertas fuera de pas, p. ej. en Orca, tienen CLAUDE_CONFIG_DIR pero no PAS_SESSION_ID).
//  - Con dos cuentas del mismo agente, cada config_dir va a su cuenta, nunca a la otra.
//  - Un config_dir que no es de ninguna cuenta no inventa cuota para ninguna.
//  - El modelo que reporta el statusline (model.display_name) queda en la sesión: session.list lo devuelve en "model".
use pas_core::protocol::{AccountInfo, AccountQuota, Request};
use pasd::manager::Manager;
use pasd::rpc::dispatch;
use pasd::store::Store;
use serde_json::{Value, json};
use tempfile::tempdir;

fn req(method: &str, params: Value) -> Request {
    Request {
        jsonrpc: "2.0".into(),
        id: 1,
        method: method.into(),
        params,
    }
}

async fn call(mgr: &Manager, method: &str, params: Value) -> Value {
    let r = dispatch(mgr, req(method, params)).await;
    assert!(r.error.is_none(), "error en {method}: {:?}", r.error);
    r.result.unwrap_or(Value::Null)
}

fn payload(five: f64, model: &str) -> Value {
    json!({
        "model": { "id": "claude-x", "display_name": model },
        "rate_limits": {
            "five_hour": { "used_percentage": five, "resets_at": 1795365000 },
            "seven_day": { "used_percentage": 10.0, "resets_at": 1795900000 }
        }
    })
}

async fn five_h_of(mgr: &Manager, account_id: &str) -> Option<f64> {
    let list: Vec<AccountQuota> =
        serde_json::from_value(call(mgr, "quota.list", json!({})).await).unwrap();
    list.into_iter()
        .find(|q| q.account_id == account_id)
        .and_then(|q| q.quota)
        .and_then(|q| q.five_h)
        .map(|w| w.used_percent as f64)
}

#[tokio::test]
async fn cuota_sin_sesion_se_atribuye_por_config_dir() {
    let tmp = tempdir().unwrap();
    let mgr = Manager::with_store(200, Store::open(&tmp.path().join("data/pas.db")).unwrap());
    let dir_a = tmp.path().join("perfil-a");
    let dir_b = tmp.path().join("perfil-b");
    std::fs::create_dir_all(&dir_a).unwrap();
    std::fs::create_dir_all(&dir_b).unwrap();
    let a: AccountInfo = serde_json::from_value(
        call(
            &mgr,
            "account.add",
            json!({"agent":"claude","name":"Trabajo","config_dir":dir_a}),
        )
        .await,
    )
    .unwrap();
    let b: AccountInfo = serde_json::from_value(
        call(
            &mgr,
            "account.add",
            json!({"agent":"claude","name":"Personal","config_dir":dir_b}),
        )
        .await,
    )
    .unwrap();

    call(
        &mgr,
        "quota.report",
        json!({"agent":"claude","config_dir":dir_b,"payload":payload(42.0,"Opus 5.5")}),
    )
    .await;
    assert_eq!(
        five_h_of(&mgr, &b.id).await,
        Some(42.0),
        "la cuota con config_dir de Personal debe ir a Personal"
    );
    assert_eq!(
        five_h_of(&mgr, &a.id).await,
        None,
        "Trabajo no debe recibir la cuota de Personal"
    );

    call(
        &mgr,
        "quota.report",
        json!({"agent":"claude","config_dir":dir_a,"payload":payload(7.0,"Opus 5.5")}),
    )
    .await;
    assert_eq!(five_h_of(&mgr, &a.id).await, Some(7.0));
    assert_eq!(five_h_of(&mgr, &b.id).await, Some(42.0));

    // Ruta equivalente con barra final también se reconoce.
    let con_barra = format!("{}/", dir_a.display());
    call(
        &mgr,
        "quota.report",
        json!({"agent":"claude","config_dir":con_barra,"payload":payload(9.0,"Opus 5.5")}),
    )
    .await;
    assert_eq!(five_h_of(&mgr, &a.id).await, Some(9.0));

    // Carpeta desconocida: no se inventa cuota para nadie.
    let otra = tmp.path().join("otra");
    std::fs::create_dir_all(&otra).unwrap();
    let r = dispatch(
        &mgr,
        req(
            "quota.report",
            json!({"agent":"claude","config_dir":otra,"payload":payload(99.0,"Opus 5.5")}),
        ),
    )
    .await;
    let _ = r; // puede responder ok o error claro; lo importante es que no pise cuotas.
    assert_eq!(five_h_of(&mgr, &a.id).await, Some(9.0));
    assert_eq!(five_h_of(&mgr, &b.id).await, Some(42.0));
}

#[tokio::test]
async fn el_modelo_del_statusline_queda_en_la_sesion() {
    let tmp = tempdir().unwrap();
    let mgr = Manager::with_store(200, Store::open(&tmp.path().join("data/pas.db")).unwrap());
    let dir = tmp.path().join("perfil");
    std::fs::create_dir_all(&dir).unwrap();
    let acc: AccountInfo = serde_json::from_value(
        call(
            &mgr,
            "account.add",
            json!({"agent":"claude","name":"Trabajo","config_dir":dir}),
        )
        .await,
    )
    .unwrap();
    let s = call(
        &mgr,
        "session.create",
        json!({"command":["/bin/sh","-c","sleep 30"],"cwd":tmp.path(),"account_id":acc.id}),
    )
    .await;
    let sid = s["id"].as_str().unwrap().to_string();

    call(
        &mgr,
        "quota.report",
        json!({"agent":"claude","session_id":sid,"payload":payload(5.0,"Opus 5.5")}),
    )
    .await;
    let list = call(&mgr, "session.list", json!({})).await;
    let item = list
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["id"] == sid)
        .expect("sesión en la lista")
        .clone();
    assert_eq!(
        item["model"],
        json!("Opus 5.5"),
        "session.list debe traer el modelo: {item}"
    );

    // Si cambia de modelo, se actualiza.
    call(
        &mgr,
        "quota.report",
        json!({"agent":"claude","session_id":sid,"payload":payload(6.0,"Sonnet 5.5")}),
    )
    .await;
    let list = call(&mgr, "session.list", json!({})).await;
    let item = list
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["id"] == sid)
        .unwrap()
        .clone();
    assert_eq!(item["model"], json!("Sonnet 5.5"));
    let _ = call(&mgr, "session.kill", json!({"id":sid})).await;
}
