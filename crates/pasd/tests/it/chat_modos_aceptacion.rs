// Aceptación 2026-12-07: chips del compositor (mockup docs/superpowers/mockups/2026-12-07-chips-compositor.html, aprobado).
// Escrita por el orquestador; no se cambia para que pase.
//
// fake-acp-agent (tools/fake-acp-agent) emula a claude-agent-acp:
//   - session/new y session/load responden modes { currentModeId:"default", availableModes: default "Manual", acceptEdits "Accept edits",
//     plan "Plan", bypassPermissions "Bypass permissions" } y configOptions [ { id:"model", category:"model", type:"select",
//     currentValue:"opus", options:[ {value:"opus", name:"Opus 5.5"}, {value:"sonnet", name:"Sonnet 5.5"} ] } ].
//     Con FAKE_ACP_NO_MODES=1 no manda ni modes ni configOptions.
//   - session/set_mode escribe "session/set_mode <sessionId> <modeId>" en FAKE_ACP_LOG; session/set_config_option escribe
//     "session/set_config_option <sessionId> <configId> <value>". Ambos responden ok.
// pasd:
//   - session.list expone en cada chat `chat_options`: null si el agente no ofrece nada; si no
//     { modes: { current, available: [{id, name, description}] } | null, model: { config_id, current, options: [{value, name}] } | null }.
//   - RPC "chat.set_mode" { id, mode_id }: manda session/set_mode y actualiza current. mode_id que el agente no ofrece => error claro
//     en castellano, sin llamar al agente. Agente sin modos => error claro.
//   - RPC "chat.set_model" { id, value }: manda session/set_config_option con el config_id del modelo y actualiza current.
//   - El modo y el modelo elegidos se guardan con la sesión: al retomar un chat interrumpido (session/load) pasd vuelve a mandar
//     session/set_mode y session/set_config_option con lo elegido.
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

async fn session_of(m: &Manager, id: &str) -> Value {
    let list = call(m, METHOD_SESSION_LIST, json!({})).await;
    list.as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == id)
        .cloned()
        .expect("falta la sesión")
}

async fn create_chat(m: &Manager, cwd: &Path) -> String {
    let created = call(
        m,
        METHOD_SESSION_CREATE,
        json!({ "command": ["claude"], "cwd": cwd, "mode": "chat", "title": "Chat modos" }),
    )
    .await;
    let id = created["id"].as_str().unwrap().to_string();
    wait_idle(m, &id).await;
    id
}

#[tokio::test(flavor = "multi_thread")]
async fn chips_del_compositor_modos_y_modelo() {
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
    // SAFETY: único test en este binario; nadie más muta el entorno en paralelo.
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
        std::env::remove_var("FAKE_ACP_NO_MODES");
    }

    let m = mgr(td.path());
    let id = create_chat(&m, &cwd).await;
    let s = session_of(&m, &id).await;
    let opts = &s["chat_options"];
    assert_eq!(opts["modes"]["current"], "default", "{s}");
    let ids: Vec<&str> = opts["modes"]["available"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["default", "acceptEdits", "plan", "bypassPermissions"]);
    assert_eq!(opts["modes"]["available"][0]["name"], "Manual");
    assert_eq!(opts["model"]["config_id"], "model");
    assert_eq!(opts["model"]["current"], "opus");
    assert_eq!(opts["model"]["options"][1]["name"], "Sonnet 5.5");
    assert_eq!(opts["effort"]["config_id"], "thought_level");
    assert_eq!(opts["effort"]["current"], "high");
    let conv = s["conversation_id"].as_str().unwrap().to_string();

    // Cambiar modo y modelo.
    call(&m, "chat.set_mode", json!({ "id": id, "mode_id": "plan" })).await;
    call(&m, "chat.set_model", json!({ "id": id, "value": "sonnet" })).await;
    call(
        &m,
        "chat.set_model",
        json!({ "id": id, "config_id": "thought_level", "value": "low" }),
    )
    .await;
    let s = session_of(&m, &id).await;
    assert_eq!(s["chat_options"]["modes"]["current"], "plan");
    assert_eq!(s["chat_options"]["model"]["current"], "sonnet");
    assert_eq!(s["chat_options"]["effort"]["current"], "low");
    let txt = fs::read_to_string(&log).unwrap();
    assert!(
        txt.contains(&format!("session/set_mode {conv} plan")),
        "{txt}"
    );
    assert!(
        txt.contains(&format!("session/set_config_option {conv} model sonnet")),
        "{txt}"
    );
    assert!(
        txt.contains(&format!(
            "session/set_config_option {conv} thought_level low"
        )),
        "{txt}"
    );
    // Intensidad que el agente no ofrece: error claro y sin llamar al agente.
    let bad = dispatch(
        &m,
        req(
            "chat.set_model",
            json!({ "id": id, "config_id": "thought_level", "value": "turbo" }),
        ),
    )
    .await;
    assert!(bad.error.expect("debió fallar").message.contains("turbo"));
    assert!(!fs::read_to_string(&log).unwrap().contains("turbo"));

    // Modo que el agente no ofrece: error claro y sin llamar al agente.
    let bad = dispatch(
        &m,
        req("chat.set_mode", json!({ "id": id, "mode_id": "volar" })),
    )
    .await;
    let msg = bad.error.expect("debió fallar").message;
    assert!(msg.contains("volar") && !msg.is_empty(), "{msg}");
    assert!(
        !fs::read_to_string(&log).unwrap().contains("volar"),
        "no debió llamar al agente con un modo inválido"
    );

    // El chat sigue andando.
    call(&m, METHOD_CHAT_PROMPT, json!({ "id": id, "text": "hola" })).await;
    wait_turn_done(&m, &id, 1).await;

    // Reinicio de pasd y retomar: se vuelven a aplicar plan y sonnet después de session/load.
    drop(m);
    let m2 = mgr(td.path());
    let resumed = call(&m2, "session.resume", json!({ "id": id })).await;
    let new_id = resumed["id"].as_str().unwrap().to_string();
    wait_idle(&m2, &new_id).await;
    let txt = fs::read_to_string(&log).unwrap();
    let load_at = txt
        .find(&format!("session/load {conv}"))
        .expect("no hubo session/load");
    let after = &txt[load_at..];
    assert!(
        after.contains(&format!("session/set_mode {conv} plan")),
        "no se reaplicó el modo: {txt}"
    );
    assert!(
        after.contains(&format!("session/set_config_option {conv} model sonnet")),
        "no se reaplicó el modelo: {txt}"
    );
    assert!(
        after.contains(&format!(
            "session/set_config_option {conv} thought_level low"
        )),
        "no se reaplicó la intensidad: {txt}"
    );
    let s2 = session_of(&m2, &new_id).await;
    assert_eq!(s2["chat_options"]["modes"]["current"], "plan");
    assert_eq!(s2["chat_options"]["model"]["current"], "sonnet");
    assert_eq!(s2["chat_options"]["effort"]["current"], "low");
    let _ = dispatch(&m2, req("session.kill", json!({ "id": new_id }))).await;

    // Agente sin modos ni modelo: chat_options null y set_mode da error claro.
    unsafe {
        std::env::set_var("FAKE_ACP_NO_MODES", "1");
    }
    let plain = create_chat(&m2, &cwd).await;
    let s3 = session_of(&m2, &plain).await;
    assert!(s3["chat_options"].is_null(), "{s3}");
    let bad = dispatch(
        &m2,
        req("chat.set_mode", json!({ "id": plain, "mode_id": "plan" })),
    )
    .await;
    assert!(!bad.error.expect("debió fallar").message.is_empty());
    let _ = dispatch(&m2, req("session.kill", json!({ "id": plain }))).await;
    let _ = ChatEvent::AgentMessageEnd;
    let _ = METHOD_CHAT_HISTORY;
}
