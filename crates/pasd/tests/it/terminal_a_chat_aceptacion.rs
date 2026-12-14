// Aceptación (escrita por el orquestador, no editar): pasar una sesión de terminal a chat.
// Mockup aprobado: docs/superpowers/mockups/2026-12-07-terminal-a-chat.html
//
// Contrato:
//  - RPC "session.to_chat" {id}: para una sesión de terminal de Claude o Codex con conversation_id conocido,
//    corta el proceso de la terminal y crea una sesión de chat (mode "chat") que CARGA esa misma conversación
//    por ACP (método session/load con ese sessionId), con la misma cuenta, proyecto y título. Devuelve la SessionInfo nueva.
//  - La terminal vieja deja de correr (ya no figura como running) para que no se pisen.
//  - Sin conversation_id conocido: error claro que habla de la conversación, y la terminal sigue viva.
//  - Sesión de agy: error claro que nombra a agy, y la terminal sigue viva.
//  - El adaptador se busca como siempre (PATH): este test pone un `claude-agent-acp` falso en el PATH.
//    tools/fake-acp-agent anota en $FAKE_ACP_LOG cada session/new y session/load que recibe, con el sessionId.
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

use pas_core::protocol::Request;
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

async fn call(mgr: &Manager, method: &str, params: Value) -> Value {
    let r = dispatch(mgr, req(method, params)).await;
    assert!(r.error.is_none(), "error en {method}: {:?}", r.error);
    r.result.unwrap_or(Value::Null)
}

async fn state_of(mgr: &Manager, id: &str) -> String {
    let list = call(mgr, "session.list", json!({})).await;
    list.as_array()
        .unwrap()
        .iter()
        .find(|x| x["id"] == id)
        .map(|x| x["state"]["state"].as_str().unwrap_or("").to_string())
        .unwrap_or_else(|| "gone".into())
}

#[tokio::test]
async fn terminal_de_claude_pasa_a_chat_con_la_misma_conversacion() {
    let _env_guard = crate::ENV_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let tmp = tempdir().unwrap();
    // claude-agent-acp falso en el PATH.
    let bin_dir = tmp.path().join("bin");
    std::fs::create_dir_all(&bin_dir).unwrap();
    std::os::unix::fs::symlink(fake_acp_agent_bin(), bin_dir.join("claude-agent-acp")).unwrap();
    let log = tmp.path().join("acp.log");
    // SAFETY: único test de este binario; nada más lee el entorno en paralelo.
    unsafe {
        std::env::set_var(
            "PATH",
            format!(
                "{}:{}",
                bin_dir.display(),
                std::env::var("PATH").unwrap_or_default()
            ),
        );
        std::env::set_var("FAKE_ACP_LOG", &log);
    }

    let mgr = Manager::with_store(200, Store::open(&tmp.path().join("data/pas.db")).unwrap());
    let cdir = tmp.path().join("perfil");
    let gdir = tmp.path().join("gemini");
    std::fs::create_dir_all(&cdir).unwrap();
    std::fs::create_dir_all(&gdir).unwrap();
    let acc = call(
        &mgr,
        "account.add",
        json!({"agent":"claude","name":"Trabajo","config_dir":cdir}),
    )
    .await;
    let ag = call(
        &mgr,
        "account.add",
        json!({"agent":"agy","name":"Ag","config_dir":gdir}),
    )
    .await;

    // 1) Sin conversation_id: error claro y la terminal sigue.
    let t0 = call(&mgr, "session.create", json!({"command":["/bin/sh","-c","sleep 60"],"cwd":tmp.path(),"title":"Sin conversación","account_id":acc["id"]})).await;
    let r = dispatch(&mgr, req("session.to_chat", json!({"id":t0["id"]}))).await;
    let e = r.error.expect("sin conversation_id debe dar error");
    assert!(
        e.message.to_lowercase().contains("conversaci"),
        "el error debe hablar de la conversación: {}",
        e.message
    );
    assert_eq!(state_of(&mgr, t0["id"].as_str().unwrap()).await, "running");

    // 2) agy: error que nombra a agy y la terminal sigue.
    let ta = call(&mgr, "session.create", json!({"command":["/bin/sh","-c","sleep 60"],"cwd":tmp.path(),"title":"De agy","account_id":ag["id"]})).await;
    call(&mgr, "session.hook", json!({"id":ta["id"],"agent":"agy","event":"UserPromptSubmit","conversation_id":"conv-agy"})).await;
    let r = dispatch(&mgr, req("session.to_chat", json!({"id":ta["id"]}))).await;
    let e = r.error.expect("agy no tiene chat en pas");
    assert!(
        e.message.contains("agy"),
        "el error debe nombrar a agy: {}",
        e.message
    );
    assert_eq!(state_of(&mgr, ta["id"].as_str().unwrap()).await, "running");

    // 3) Claude con conversación conocida: pasa a chat cargando esa conversación.
    let t = call(&mgr, "session.create", json!({"command":["/bin/sh","-c","sleep 60"],"cwd":tmp.path(),"title":"App de gastos","account_id":acc["id"]})).await;
    let tid = t["id"].as_str().unwrap().to_string();
    call(
        &mgr,
        "session.hook",
        json!({"id":tid,"agent":"claude","event":"UserPromptSubmit","conversation_id":"conv-777"}),
    )
    .await;
    let chat = call(&mgr, "session.to_chat", json!({"id":tid})).await;
    assert_eq!(chat["mode"], json!("chat"));
    assert_eq!(chat["account_id"], acc["id"]);
    assert_eq!(chat["title"], json!("App de gastos"));
    assert_eq!(chat["conversation_id"], json!("conv-777"));

    // La terminal vieja ya no corre.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    loop {
        let st = state_of(&mgr, &tid).await;
        if st != "running" && st != "idle" {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "la terminal vieja sigue corriendo ({st})"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    // El adaptador recibió session/load con esa conversación (y no una conversación nueva).
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let txt = std::fs::read_to_string(&log).unwrap_or_default();
        if txt.contains("session/load conv-777") {
            assert!(
                !txt.contains("session/new"),
                "no debe abrir una conversación nueva: {txt}"
            );
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "el adaptador no recibió session/load conv-777: {txt:?}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    for id in [t0["id"].clone(), ta["id"].clone(), chat["id"].clone()] {
        let _ = dispatch(&mgr, req("session.kill", json!({"id":id}))).await;
    }
}
