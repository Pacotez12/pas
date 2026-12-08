use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

use pas_core::protocol::{
    CreateResult, ERR_INVALID_PARAMS, ERR_METHOD_NOT_FOUND, ERR_SESSION_EXITED,
    ERR_SESSION_RUNNING, EVENT_SESSION_REMOVED, METHOD_PROJECT_ADD, METHOD_SESSION_CREATE,
    METHOD_SESSION_KILL, METHOD_SESSION_LIST, METHOD_SESSION_READ, METHOD_SESSION_REMOVE,
    METHOD_SESSION_SEND, METHOD_SESSION_WAIT, ProjectInfo, ReadResult, Request, SessionInfo,
    SessionRemovedEvent, SessionState,
};
use pasd::manager::Manager;
use pasd::rpc::dispatch;
use serde_json::{Value, json};
use tempfile::tempdir;

fn fake_agent_bin() -> String {
    static BIN: OnceLock<String> = OnceLock::new();
    BIN.get_or_init(|| {
        let workspace_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();

        let status = Command::new("cargo")
            .args(["build", "-p", "fake-agent", "--quiet"])
            .current_dir(&workspace_root)
            .status()
            .expect("no se pudo compilar fake-agent");
        assert!(status.success(), "falló cargo build -p fake-agent");

        let target_dir = std::env::var_os("CARGO_TARGET_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| workspace_root.join("target"));
        target_dir
            .join("debug")
            .join("fake-agent")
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

// Aceptación P5 (escritos por el orquestador): prueban el comportamiento de punta a punta por RPC,
// con pasd y fake-agent reales. No se cambian para que pasen: se cambia el código.

async fn create(mgr: &Manager, command: Vec<String>, title: &str) -> String {
    let r = dispatch(
        mgr,
        req(
            METHOD_SESSION_CREATE,
            json!({ "command": command, "cwd": std::env::temp_dir(), "title": title }),
        ),
    )
    .await;
    let created: CreateResult = serde_json::from_value(r.result.expect("session.create")).unwrap();
    dispatch(
        mgr,
        req(
            METHOD_SESSION_WAIT,
            json!({ "id": created.id, "until": "idle", "timeout_ms": 5000 }),
        ),
    )
    .await;
    created.id
}

async fn screen(mgr: &Manager, id: &str) -> String {
    let r = dispatch(mgr, req(METHOD_SESSION_READ, json!({ "id": id }))).await;
    let read: ReadResult = serde_json::from_value(r.result.expect("session.read")).unwrap();
    serde_json::to_string(&read).unwrap()
}

async fn wait_screen(mgr: &Manager, id: &str, needle: &str, secs: u64) -> bool {
    for _ in 0..secs * 4 {
        if screen(mgr, id).await.contains(needle) {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    false
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
}

#[tokio::test]
async fn p5_scheduled_message_reaches_idle_terminal_and_is_marked_sent() {
    let mgr = Manager::new(200);
    let id = create(&mgr, vec![fake_agent_bin()], "p5-programado").await;
    let r = dispatch(&mgr, req("scheduled.create", json!({ "session_id": id, "text": "echo programado-ok-$((40+2))", "trigger": { "at": { "ts": now() + 2 } } }))).await;
    assert!(r.error.is_none(), "scheduled.create: {:?}", r.error);
    // El lazo corre cada 15 s: con 25 s alcanza.
    assert!(
        wait_screen(&mgr, &id, "programado-ok-42", 25).await,
        "el mensaje programado nunca llegó a la terminal"
    );
    let list = dispatch(&mgr, req("scheduled.list", json!({ "session_id": id })))
        .await
        .result
        .unwrap();
    assert!(
        list.to_string().contains("sent"),
        "el programado no quedó como enviado: {list}"
    );
}

#[tokio::test]
async fn p5_send_now_delivers_immediately() {
    let mgr = Manager::new(200);
    let id = create(&mgr, vec![fake_agent_bin()], "p5-ahora").await;
    let r = dispatch(&mgr, req("scheduled.create", json!({ "session_id": id, "text": "echo ahora-ok-$((40+3))", "trigger": { "at": { "ts": now() + 3600 } } }))).await;
    let sid = r.result.expect("scheduled.create")["id"]
        .as_str()
        .unwrap()
        .to_string();
    let r = dispatch(&mgr, req("scheduled.send_now", json!({ "id": sid }))).await;
    assert!(r.error.is_none(), "scheduled.send_now: {:?}", r.error);
    assert!(
        wait_screen(&mgr, &id, "ahora-ok-43", 5).await,
        "send_now no mandó el mensaje"
    );
}

#[tokio::test]
async fn p5_quota_message_sets_quota_out_on_session() {
    let dir = tempdir().unwrap();
    let codex = dir.path().join("codex");
    std::os::unix::fs::symlink(fake_agent_bin(), &codex).unwrap();
    let mgr = Manager::new(200);
    let id = create(&mgr, vec![codex.to_string_lossy().into_owned()], "p5-cuota").await;
    dispatch(&mgr, req(METHOD_SESSION_SEND, json!({ "id": id, "text": "echo \"You've hit your usage limit. Try again at 11:59 PM.\"" }))).await;
    let mut out = Value::Null;
    for _ in 0..40 {
        let list = dispatch(&mgr, req(METHOD_SESSION_LIST, json!({})))
            .await
            .result
            .unwrap();
        out = list
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == id)
            .unwrap()["quota_out"]
            .clone();
        if !out.is_null() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    assert!(
        !out.is_null(),
        "SessionInfo.quota_out nunca se llenó tras el mensaje de límite"
    );
    assert_eq!(out["source"], "message");
    assert!(
        out["resets_at"].as_i64().is_some_and(|t| t > now()),
        "resets_at debe ser futuro: {out}"
    );
}

#[tokio::test]
async fn p5_handoff_sends_message_to_open_session() {
    let mgr = Manager::new(200);
    let from = create(&mgr, vec![fake_agent_bin()], "p5-origen").await;
    let to = create(&mgr, vec![fake_agent_bin()], "p5-destino").await;
    let targets = dispatch(&mgr, req("handoff.targets", json!({ "session_id": from }))).await;
    let targets = targets.result.expect("handoff.targets");
    assert!(
        targets["open"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["session_id"] == to),
        "handoff.targets no lista la sesión abierta: {targets}"
    );
    let r = dispatch(
        &mgr,
        req(
            "handoff.send",
            json!({
                "session_id": from, "target": { "open": { "id": to } }, "context": "message",
                "text": "echo handoff-ok-$((40+4))", "deliver": "send"
            }),
        ),
    )
    .await;
    assert!(r.error.is_none(), "handoff.send: {:?}", r.error);
    assert!(
        wait_screen(&mgr, &to, "handoff-ok-44", 5).await,
        "el texto no llegó a la sesión destino"
    );
}

#[tokio::test]
async fn p5_handoff_to_closed_session_errors_and_creates_nothing() {
    let mgr = Manager::new(200);
    let from = create(&mgr, vec![fake_agent_bin()], "p5-origen2").await;
    let before = dispatch(&mgr, req(METHOD_SESSION_LIST, json!({})))
        .await
        .result
        .unwrap()
        .as_array()
        .unwrap()
        .len();
    let r = dispatch(&mgr, req("handoff.send", json!({
        "session_id": from, "target": { "open": { "id": "no-existe" } }, "context": "message", "text": "hola", "deliver": "send"
    }))).await;
    let err = r.error.expect("debe fallar");
    assert_ne!(err.code, ERR_METHOD_NOT_FOUND);
    let after = dispatch(&mgr, req(METHOD_SESSION_LIST, json!({})))
        .await
        .result
        .unwrap()
        .as_array()
        .unwrap()
        .len();
    assert_eq!(before, after);
}
