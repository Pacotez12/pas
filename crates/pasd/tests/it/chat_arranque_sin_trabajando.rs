//! Aceptación 2026-12-08 (reporte del usuario): al abrir un chat la sesión aparecía "Trabajando" unos 2 s
//! mientras arrancaba el adaptador ACP, sin que el agente hiciera nada. Escrita por el orquestador.
//! Contrato: una sesión de chat recién creada nunca está en `Running` antes del primer prompt: ni en la respuesta
//! de `session.list` inmediata ni en ningún evento `session.state` previo al prompt. Con el prompt sí pasa a Running.
use std::path::PathBuf;
use std::process::Command;
use std::sync::OnceLock;
use std::time::Duration;

use pas_core::protocol::{
    CreateResult, EVENT_SESSION_STATE, METHOD_SESSION_CREATE, METHOD_SESSION_LIST, Request,
    SessionState,
};
use pasd::manager::Manager;
use pasd::rpc::dispatch;
use serde_json::{Value, json};
use tempfile::tempdir;

fn workspace_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .to_path_buf()
}

fn fake_acp_agent_bin() -> String {
    static BIN: OnceLock<String> = OnceLock::new();
    BIN.get_or_init(|| {
        let status = Command::new("cargo")
            .args(["build", "-p", "fake-acp-agent", "--quiet"])
            .current_dir(workspace_root())
            .status()
            .unwrap();
        assert!(status.success());
        std::env::var_os("CARGO_TARGET_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| workspace_root().join("target"))
            .join("debug")
            .join("fake-acp-agent")
            .to_string_lossy()
            .into_owned()
    })
    .clone()
}

fn req(method: &str, params: Value) -> Request {
    Request {
        jsonrpc: "2.0".into(),
        id: 1,
        method: method.into(),
        params,
    }
}

#[tokio::test]
async fn chat_nuevo_no_aparece_trabajando_antes_del_primer_prompt() {
    let dir = tempdir().unwrap();
    let mgr = Manager::new(200);
    let mut events = mgr.subscribe_events();
    let script = json!([{ "type": "text", "chunks": ["listo"] }]).to_string();
    let r = dispatch(&mgr, req(METHOD_SESSION_CREATE, json!({
        "mode": "chat", "command": [fake_acp_agent_bin()], "cwd": dir.path(), "title": "arranque",
        "env": { "FAKE_ACP_SCRIPT": script },
    }))).await;
    assert!(r.error.is_none(), "{:?}", r.error);
    let created: CreateResult = serde_json::from_value(r.result.unwrap()).unwrap();

    let list = dispatch(&mgr, req(METHOD_SESSION_LIST, json!({}))).await;
    let list: Vec<Value> = serde_json::from_value(list.result.unwrap()).unwrap();
    assert_ne!(
        list[0]["state"]["state"], "running",
        "recién creado ya figura trabajando: {}",
        list[0]["state"]
    );

    // Esperar a que el adaptador termine de arrancar y juntar los estados emitidos mientras tanto.
    let session = mgr.get(&created.id).unwrap();
    let mut seen: Vec<Value> = Vec::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while tokio::time::Instant::now() < deadline {
        match tokio::time::timeout(Duration::from_millis(100), events.recv()).await {
            Ok(Ok(n)) if n.method == EVENT_SESSION_STATE => seen.push(n.params.clone()),
            _ => {}
        }
        if session.state() == SessionState::Idle
            && tokio::time::Instant::now() + Duration::from_secs(4) > deadline
        {
            break;
        }
    }
    let running_before_prompt: Vec<&Value> = seen
        .iter()
        .filter(|e| e.to_string().contains("\"running\""))
        .collect();
    assert!(
        running_before_prompt.is_empty(),
        "emitió 'running' antes del primer prompt: {running_before_prompt:?}"
    );

    // Con el prompt sí trabaja.
    let p = dispatch(
        &mgr,
        req("chat.prompt", json!({ "id": created.id, "text": "hola" })),
    )
    .await;
    assert!(p.error.is_none(), "{:?}", p.error);
    let mut worked = false;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while tokio::time::Instant::now() < deadline && !worked {
        if let Ok(Ok(n)) = tokio::time::timeout(Duration::from_millis(100), events.recv()).await
            && n.method == EVENT_SESSION_STATE
            && n.params.to_string().contains("\"running\"")
        {
            worked = true;
        }
    }
    assert!(worked, "después del prompt no pasó a trabajando");
}
