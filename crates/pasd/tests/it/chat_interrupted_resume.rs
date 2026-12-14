use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use pas_core::protocol::{
    ChatEvent, METHOD_CHAT_HISTORY, METHOD_CHAT_PROMPT, METHOD_SESSION_CREATE, METHOD_SESSION_LIST,
    Request,
};
use pasd::manager::Manager;
use pasd::rpc::dispatch;
use pasd::store::Store;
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

fn fake_acp_agent_bin() -> PathBuf {
    let st = Command::new("cargo")
        .args(["build", "-p", "fake-acp-agent", "--quiet"])
        .current_dir(workspace_root())
        .status()
        .unwrap();
    assert!(st.success(), "falló cargo build -p fake-acp-agent");
    std::env::var_os("CARGO_TARGET_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| workspace_root().join("target"))
        .join("debug")
        .join("fake-acp-agent")
}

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

async fn call(m: &Manager, method: &str, params: Value) -> Value {
    let r = dispatch(m, req(method, params)).await;
    assert!(r.error.is_none(), "error en {method}: {:?}", r.error);
    r.result.unwrap_or(Value::Null)
}

async fn wait_turn_done(m: &Manager, id: &str, expected_turns: usize) {
    for _ in 0..100 {
        let h = call(m, METHOD_CHAT_HISTORY, json!({ "id": id })).await;
        let events: Vec<ChatEvent> = serde_json::from_value(h).unwrap();
        let ended = events
            .iter()
            .filter(|e| matches!(e, ChatEvent::AgentMessageEnd))
            .count();
        if ended >= expected_turns {
            wait_idle(m, id).await;
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("la sesión {id} nunca terminó {expected_turns} turno(s)");
}

async fn wait_idle(m: &Manager, id: &str) {
    for _ in 0..100 {
        let list = call(m, METHOD_SESSION_LIST, json!({})).await;
        if let Some(s) = list.as_array().unwrap().iter().find(|s| s["id"] == id)
            && s["state"]["state"] == "idle"
        {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("la sesión {id} nunca quedó idle");
}

#[tokio::test(flavor = "multi_thread")]
async fn chat_interrumpido_conserva_historial_y_se_retoma_con_load_session() {
    let _env_guard = crate::ENV_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let td = tempdir().unwrap();
    let cwd = td.path().join("repo");
    fs::create_dir_all(&cwd).unwrap();
    let bin = td.path().join("bin");
    fs::create_dir_all(&bin).unwrap();
    std::os::unix::fs::symlink(fake_acp_agent_bin(), bin.join("claude-agent-acp")).unwrap();
    let log = td.path().join("acp.log");
    // SAFETY: único test en este binario de integración; nada más muta PATH/FAKE_ACP_LOG en paralelo.
    unsafe {
        std::env::set_var(
            "PATH",
            format!(
                "{}:{}",
                bin.display(),
                std::env::var("PATH").unwrap_or_default()
            ),
        );
        std::env::set_var("FAKE_ACP_LOG", &log);
    }

    let m = mgr(td.path());
    let created = call(
        &m,
        METHOD_SESSION_CREATE,
        json!({
            "command": ["claude"],
            "cwd": cwd,
            "mode": "chat",
            "title": "Chat prueba"
        }),
    )
    .await;
    let id = created["id"].as_str().unwrap().to_string();
    wait_idle(&m, &id).await;

    call(
        &m,
        METHOD_CHAT_PROMPT,
        json!({ "id": id, "text": "primer mensaje" }),
    )
    .await;
    wait_turn_done(&m, &id, 1).await;

    let before_list = call(&m, METHOD_SESSION_LIST, json!({})).await;
    let before_session = before_list
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == id)
        .expect("falta sesión antes del reinicio");
    let conv_id = before_session["conversation_id"]
        .as_str()
        .expect("chat vivo debería exponer conversation_id")
        .to_string();
    assert!(!conv_id.is_empty());

    // Simular caída/reinicio inmediato de pasd sin esperar el tick de 5 s.
    drop(m);

    let m2 = mgr(td.path());
    let after_list = call(&m2, METHOD_SESSION_LIST, json!({})).await;
    let restored = after_list
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == id)
        .expect("la sesión de chat interrumpida debe volver tras reiniciar");
    assert_eq!(restored["mode"], "chat");
    assert_eq!(restored["state"]["state"], "interrupted");
    assert_eq!(restored["restored"], true);
    assert_eq!(restored["conversation_id"], conv_id);

    let history_val = call(&m2, METHOD_CHAT_HISTORY, json!({ "id": id })).await;
    let history: Vec<ChatEvent> = serde_json::from_value(history_val).unwrap();
    assert!(
        history
            .iter()
            .any(|e| matches!(e, ChatEvent::UserMessage { text } if text == "primer mensaje")),
        "falta mensaje del usuario en historial restaurado: {history:?}"
    );
    assert!(
        history.iter().any(
            |e| matches!(e, ChatEvent::AgentChunk { text } if text.contains("primer mensaje"))
        ),
        "falta respuesta del agente en historial restaurado: {history:?}"
    );

    let resumed = call(&m2, "session.resume", json!({ "id": id })).await;
    let new_id = resumed["id"].as_str().unwrap().to_string();
    assert_ne!(new_id, id);
    wait_idle(&m2, &new_id).await;
    let resumed_list = call(&m2, METHOD_SESSION_LIST, json!({})).await;
    let new_session = resumed_list
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == new_id)
        .expect("falta la sesión retomada en session.list");
    assert_eq!(new_session["mode"], "chat");
    assert_eq!(new_session["conversation_id"], conv_id);

    let log_txt = fs::read_to_string(&log).unwrap_or_default();
    assert!(
        log_txt.contains(&format!("session/load {conv_id}")),
        "session.resume de chat debe invocar session/load {conv_id}: {log_txt:?}"
    );

    call(
        &m2,
        METHOD_CHAT_PROMPT,
        json!({ "id": new_id, "text": "segundo mensaje" }),
    )
    .await;
    wait_turn_done(&m2, &new_id, 2).await;

    let full_val = call(&m2, METHOD_CHAT_HISTORY, json!({ "id": new_id })).await;
    let full: Vec<ChatEvent> = serde_json::from_value(full_val).unwrap();
    assert!(
        full.iter()
            .any(|e| matches!(e, ChatEvent::UserMessage { text } if text == "primer mensaje")),
        "se perdió el primer mensaje tras retomar: {full:?}"
    );
    assert!(
        full.iter()
            .any(|e| matches!(e, ChatEvent::UserMessage { text } if text == "segundo mensaje")),
        "falta el segundo mensaje tras retomar: {full:?}"
    );

    let _ = dispatch(&m2, req("session.kill", json!({ "id": new_id }))).await;
}
