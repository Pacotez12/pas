// Aceptación 2026-12-07 (reporte del usuario): "Seguir conversación" de una sesión interrumpida cuya cuenta se quitó
// fallaba con "No se encontró esa cuenta". Escrita por el orquestador; no se cambia para que pase.
//
// Contrato:
//  - "session.resume" { id } cuando la cuenta de la sesión ya no existe -> error con código -32010 y mensaje que contiene
//    "ya no está" (la GUI ofrece elegir otra cuenta del mismo agente; nunca cambia de cuenta sola).
//  - "session.resume" { id, account_id } -> reanuda con esa cuenta (mismo cwd y modo); la nueva sesión trae ese account_id.
//    Si account_id es de otro agente -> error que contiene "agente".
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use pas_core::protocol::{METHOD_ACCOUNT_ADD, METHOD_SESSION_CREATE, METHOD_SESSION_LIST, Request};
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

fn mgr(root: &Path) -> Arc<Manager> {
    Manager::with_paths(
        200,
        Store::open(&root.join("pas.db")).unwrap(),
        Some(root.join("accounts")),
        None,
    )
}

async fn ok(m: &Manager, method: &str, params: Value) -> Value {
    let r = dispatch(m, req(method, params.clone())).await;
    r.result
        .unwrap_or_else(|| panic!("{method} {params}: {:?}", r.error))
}

async fn account(m: &Manager, root: &Path, agent: &str, name: &str) -> String {
    let dir = root.join(format!("cfg-{agent}-{name}"));
    fs::create_dir_all(&dir).unwrap();
    ok(
        m,
        METHOD_ACCOUNT_ADD,
        json!({"agent": agent, "name": name, "config_dir": dir}),
    )
    .await["id"]
        .as_str()
        .unwrap()
        .to_string()
}

#[tokio::test(flavor = "multi_thread")]
async fn cuenta_quitada_pide_elegir_otra() {
    let td = tempdir().unwrap();
    let cwd = td.path().join("pockt");
    fs::create_dir_all(&cwd).unwrap();
    let m = mgr(td.path());
    let trabajo = account(&m, td.path(), "claude", "Trabajo").await;
    let personal = account(&m, td.path(), "claude", "Personal").await;
    let codex = account(&m, td.path(), "codex", "Cx").await;
    let id = ok(&m, METHOD_SESSION_CREATE, json!({"command":["/bin/sh","-c","echo hola; exec sleep 60"],"cwd":cwd,"title":"gastos","account_id":trabajo})).await["id"]
        .as_str().unwrap().to_string();
    tokio::time::sleep(Duration::from_millis(6_000)).await; // guardado periódico
    drop(m);

    let m2 = mgr(td.path());
    ok(
        &m2,
        "account.remove",
        json!({"id": trabajo, "delete_dir": false}),
    )
    .await;

    let r = dispatch(&m2, req("session.resume", json!({"id": id}))).await;
    let e = r.error.expect("sin cuenta no puede reanudar solo");
    assert_eq!(
        e.code, -32010,
        "código para que la GUI ofrezca elegir cuenta: {e:?}"
    );
    assert!(
        e.message.contains("ya no está"),
        "mensaje poco claro: {}",
        e.message
    );

    let r = dispatch(
        &m2,
        req("session.resume", json!({"id": id, "account_id": codex})),
    )
    .await;
    assert!(
        r.error
            .as_ref()
            .map(|e| e.message.contains("agente"))
            .unwrap_or(false),
        "otra cuenta de otro agente: {:?}",
        r.error
    );

    let new_id = ok(
        &m2,
        "session.resume",
        json!({"id": id, "account_id": personal}),
    )
    .await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let all = ok(&m2, METHOD_SESSION_LIST, json!({})).await;
    let s = all
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == new_id.as_str())
        .expect("nueva sesión");
    assert_eq!(s["account_id"], personal.as_str());
    assert_eq!(Path::new(s["cwd"].as_str().unwrap()), cwd.as_path());
    assert!(
        all.as_array()
            .unwrap()
            .iter()
            .all(|s| s["id"] != id.as_str()),
        "la interrumpida sigue en la lista"
    );
}
