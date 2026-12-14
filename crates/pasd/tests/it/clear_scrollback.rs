use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use pas_core::protocol::{
    METHOD_SESSION_CLEAR_SCROLLBACK, METHOD_SESSION_CREATE, METHOD_SESSION_SNAPSHOT, Request,
};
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

async fn snapshot_text(m: &Manager, id: &str) -> String {
    let response = dispatch(m, req(METHOD_SESSION_SNAPSHOT, json!({"id": id}))).await;
    let encoded = response.result.unwrap()["data_b64"]
        .as_str()
        .unwrap()
        .to_owned();
    String::from_utf8_lossy(
        &base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .unwrap(),
    )
    .into_owned()
}

async fn wait_for(m: &Manager, id: &str, text: &str) {
    for _ in 0..200 {
        if snapshot_text(m, id).await.contains(text) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("la sesión no mostró {text:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn limpiar_scrollback_borra_historial_y_persiste_lo_nuevo() {
    let td = tempdir().unwrap();
    let cwd = td.path().join("repo");
    fs::create_dir_all(&cwd).unwrap();
    let m = mgr(td.path());
    let created = dispatch(m.as_ref(), req(METHOD_SESSION_CREATE, json!({
        "command": ["/bin/sh", "-c", "printf 'texto-viejo\\n'; read linea; printf '%s\\n' \"$linea\"; sleep 60"],
        "cwd": cwd,
        "title": "terminal de prueba"
    }))).await;
    let id = created.result.unwrap()["id"].as_str().unwrap().to_owned();
    wait_for(&m, &id, "texto-viejo").await;

    let cleared = dispatch(
        m.as_ref(),
        req(METHOD_SESSION_CLEAR_SCROLLBACK, json!({"id": id})),
    )
    .await;
    assert!(cleared.error.is_none(), "clear: {:?}", cleared.error);
    assert!(!snapshot_text(&m, &id).await.contains("texto-viejo"));

    dispatch(
        m.as_ref(),
        req(
            "session.input",
            json!({
                "id": id,
                "data_b64": base64::engine::general_purpose::STANDARD.encode(b"texto-nuevo\n")
            }),
        ),
    )
    .await;
    wait_for(&m, &id, "texto-nuevo").await;
    assert!(snapshot_text(&m, &id).await.contains("texto-nuevo"));

    tokio::time::sleep(Duration::from_secs(6)).await;
    drop(m);
    let m2 = mgr(td.path());
    assert!(!snapshot_text(&m2, &id).await.contains("texto-viejo"));
    assert!(snapshot_text(&m2, &id).await.contains("texto-nuevo"));
}
