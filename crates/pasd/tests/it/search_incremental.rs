use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use pas_core::protocol::{
    CreateResult, METHOD_SESSION_CREATE, METHOD_SESSION_KILL, METHOD_SESSION_REMOVE,
    METHOD_SESSION_WAIT, Request, SessionState,
};
use pasd::config::Config;
use pasd::manager::Manager;
use pasd::notify::NoopNotifier;
use pasd::rpc::dispatch;
use pasd::store::Store;
use rusqlite::Connection;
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

fn target_debug_dir() -> PathBuf {
    std::env::var_os("CARGO_TARGET_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| workspace_root().join("target"))
        .join("debug")
}

fn fake_acp_agent_bin() -> String {
    static BIN: OnceLock<String> = OnceLock::new();
    BIN.get_or_init(|| {
        let status = Command::new("cargo")
            .args(["build", "-p", "fake-acp-agent", "--quiet"])
            .current_dir(workspace_root())
            .status()
            .expect("no se pudo compilar fake-acp-agent");
        assert!(status.success(), "falló cargo build -p fake-acp-agent");
        target_debug_dir()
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

fn isolated_manager(data_dir: &std::path::Path) -> Arc<Manager> {
    let store = Store::open_in_memory().unwrap();
    Manager::with_config(
        150,
        store,
        Some(data_dir.join("accounts")),
        None,
        Config::default(),
        Arc::new(NoopNotifier),
    )
}

async fn wait_for_search_hits(mgr: &Manager, query: &str) -> Vec<Value> {
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        let res = dispatch(
            mgr,
            req("search.global", json!({ "q": query, "limit": 20 })),
        )
        .await;
        assert!(res.error.is_none(), "search.global error: {:?}", res.error);
        let hits = res.result.unwrap().as_array().cloned().unwrap_or_default();
        if !hits.is_empty() {
            return hits;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    Vec::new()
}

async fn spawn_chat_and_send_prompt(
    mgr: &Manager,
    cwd: &std::path::Path,
    title: &str,
    prompt_text: &str,
) -> String {
    let script = json!([{ "type": "text", "chunks": ["respuesta"] }]).to_string();
    let created_res = dispatch(
        mgr,
        req(
            METHOD_SESSION_CREATE,
            json!({
                "mode": "chat",
                "command": [fake_acp_agent_bin()],
                "cwd": cwd,
                "title": title,
                "env": { "FAKE_ACP_SCRIPT": script },
            }),
        ),
    )
    .await;
    assert!(
        created_res.error.is_none(),
        "session.create: {:?}",
        created_res.error
    );
    let created: CreateResult = serde_json::from_value(created_res.result.unwrap()).unwrap();

    dispatch(
        mgr,
        req(
            METHOD_SESSION_WAIT,
            json!({ "id": created.id, "until": "idle", "timeout_ms": 5000 }),
        ),
    )
    .await;

    let mut events_rx = mgr.subscribe_events();
    let prompt_res = dispatch(
        mgr,
        req(
            "chat.prompt",
            json!({ "id": created.id, "text": prompt_text }),
        ),
    )
    .await;
    assert!(
        prompt_res.error.is_none(),
        "chat.prompt: {:?}",
        prompt_res.error
    );

    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while tokio::time::Instant::now() < deadline {
        match tokio::time::timeout(Duration::from_millis(200), events_rx.recv()).await {
            Ok(Ok(notif)) if notif.method == "chat.event" && notif.params["id"] == created.id => {
                if notif.params["event"]["type"] == "agent_message_end" {
                    break;
                }
            }
            Ok(Ok(_)) => continue,
            _ => break,
        }
    }

    created.id
}

#[tokio::test]
async fn global_search_does_not_rebuild_each_query() {
    let dir = tempdir().unwrap();
    let chats = dir.path().join("chats");
    std::fs::create_dir_all(&chats).unwrap();
    std::fs::write(
        chats.join("s-base.jsonl"),
        "{\"type\":\"user_message\",\"text\":\"token_base_indexado\"}\n",
    )
    .unwrap();

    let mgr = isolated_manager(dir.path());
    let base_hits = wait_for_search_hits(&mgr, "token_base_indexado").await;
    assert_eq!(base_hits.len(), 1);

    // Escribir otro archivo directo en disco sin pasar por EventSink ni cambiar versión.
    std::fs::write(
        chats.join("s-huerfana.jsonl"),
        "{\"type\":\"user_message\",\"text\":\"token_huerfano_sin_rebuild\"}\n",
    )
    .unwrap();

    let second = dispatch(
        &mgr,
        req(
            "search.global",
            json!({ "q": "token_huerfano_sin_rebuild", "limit": 20 }),
        ),
    )
    .await;
    assert!(second.error.is_none());
    assert!(
        second.result.unwrap().as_array().unwrap().is_empty(),
        "search.global reconstruyó el índice en cada consulta"
    );
}

#[tokio::test]
async fn removed_session_disappears_from_search() {
    let dir = tempdir().unwrap();
    let mgr = isolated_manager(dir.path());
    let session_id =
        spawn_chat_and_send_prompt(&mgr, dir.path(), "chat-privado", "secreto_borrado_123").await;

    let hits = wait_for_search_hits(&mgr, "secreto_borrado_123").await;
    assert_eq!(
        hits.len(),
        1,
        "el evento debería estar indexado antes de borrar"
    );

    let kill_res = dispatch(&mgr, req(METHOD_SESSION_KILL, json!({ "id": session_id }))).await;
    assert!(
        kill_res.error.is_none(),
        "session.kill: {:?}",
        kill_res.error
    );
    let _ = dispatch(
        &mgr,
        req(
            METHOD_SESSION_WAIT,
            json!({ "id": session_id, "until": "exited", "timeout_ms": 5000 }),
        ),
    )
    .await;
    // Asegurar estado exited en manager antes de remove
    for _ in 0..20 {
        if let Ok(s) = mgr.get(&session_id)
            && matches!(s.state(), SessionState::Exited { .. })
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    let remove_res = dispatch(
        &mgr,
        req(METHOD_SESSION_REMOVE, json!({ "id": session_id })),
    )
    .await;
    assert!(
        remove_res.error.is_none(),
        "session.remove: {:?}",
        remove_res.error
    );

    let after = dispatch(
        &mgr,
        req(
            "search.global",
            json!({ "q": "secreto_borrado_123", "limit": 20 }),
        ),
    )
    .await;
    assert!(after.error.is_none());
    assert!(
        after.result.unwrap().as_array().unwrap().is_empty(),
        "la sesión borrada siguió apareciendo en search.global"
    );
}

#[tokio::test]
async fn index_rebuilds_when_version_changes() {
    let dir = tempdir().unwrap();
    let chats = dir.path().join("chats");
    std::fs::create_dir_all(&chats).unwrap();
    std::fs::write(
        chats.join("s-ver.jsonl"),
        "{\"type\":\"user_message\",\"text\":\"token_nueva_version_99\"}\n",
    )
    .unwrap();

    let db_path = dir.path().join("search.db");
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE search_events (session_id TEXT NOT NULL, item_id INTEGER NOT NULL, who TEXT NOT NULL, content TEXT NOT NULL, PRIMARY KEY(session_id,item_id));
             CREATE VIRTUAL TABLE search_fts USING fts5(session_id UNINDEXED, item_id UNINDEXED, who UNINDEXED, content, tokenize='unicode61 remove_diacritics 2');
             INSERT INTO search_events(session_id,item_id,who,content) VALUES ('s-vieja', 0, 'user', 'token_existente_previo');
             INSERT INTO search_fts(session_id,item_id,who,content) VALUES ('s-vieja', 0, 'user', 'token_existente_previo');
             PRAGMA user_version = 99;",
        )
        .unwrap();
    }

    let mgr = isolated_manager(dir.path());
    // La primera consulta responde con lo que haya mientras reconstruye en segundo plano.
    let first = dispatch(
        &mgr,
        req(
            "search.global",
            json!({ "q": "token_existente_previo", "limit": 20 }),
        ),
    )
    .await;
    assert!(first.error.is_none());
    assert_eq!(first.result.unwrap().as_array().unwrap().len(), 1);

    // Luego de la reconstrucción en segundo plano, aparece el contenido de disco y cambia user_version.
    let rebuilt_hits = wait_for_search_hits(&mgr, "token_nueva_version_99").await;
    assert_eq!(rebuilt_hits.len(), 1);

    let conn = Connection::open(&db_path).unwrap();
    let version: i32 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert_ne!(
        version, 99,
        "PRAGMA user_version debe actualizarse al reconstruir"
    );
    assert!(version >= 1);
}

#[tokio::test]
async fn new_chat_event_searchable_without_rebuild() {
    let dir = tempdir().unwrap();
    let chats = dir.path().join("chats");
    std::fs::create_dir_all(&chats).unwrap();

    let mgr = isolated_manager(dir.path());
    // Inicializar el índice vacío y colocar un archivo señuelo en disco que no debería indexarse sin rebuild.
    let init = dispatch(
        &mgr,
        req("search.global", json!({ "q": "nada", "limit": 10 })),
    )
    .await;
    assert!(init.error.is_none());
    std::fs::write(
        chats.join("decoy.jsonl"),
        "{\"type\":\"user_message\",\"text\":\"decoy_sin_rebuild\"}\n",
    )
    .unwrap();

    let _session_id =
        spawn_chat_and_send_prompt(&mgr, dir.path(), "chat-live", "evento_vivo_sin_rebuild").await;

    let live_res = dispatch(
        &mgr,
        req(
            "search.global",
            json!({ "q": "evento_vivo_sin_rebuild", "limit": 20 }),
        ),
    )
    .await;
    assert!(live_res.error.is_none());
    assert_eq!(
        live_res.result.unwrap().as_array().unwrap().len(),
        1,
        "el evento nuevo debería ser buscable inmediatamente sin rebuild"
    );

    let decoy_res = dispatch(
        &mgr,
        req(
            "search.global",
            json!({ "q": "decoy_sin_rebuild", "limit": 20 }),
        ),
    )
    .await;
    assert!(decoy_res.error.is_none());
    assert!(
        decoy_res.result.unwrap().as_array().unwrap().is_empty(),
        "no debió correr rebuild para encontrar evento_vivo_sin_rebuild"
    );
}

#[tokio::test]
async fn global_search_rpc_handles_2000_messages_and_enforces_limit() {
    let dir = tempdir().unwrap();
    let chats = dir.path().join("chats");
    std::fs::create_dir_all(&chats).unwrap();

    let mut lines = String::new();
    for i in 0..2000 {
        let text = if i % 20 == 0 {
            format!("reporte numero {i} con token_volumen_extremo en produccion")
        } else {
            format!("mensaje de relleno numero {i}")
        };
        lines.push_str(&format!(
            "{}\n",
            json!({ "type": "user_message", "text": text })
        ));
    }
    std::fs::write(chats.join("s-2000.jsonl"), lines).unwrap();

    let mgr = isolated_manager(dir.path());
    let hits = wait_for_search_hits(&mgr, "token_volumen_extremo prod").await;
    assert_eq!(
        hits.len(),
        20,
        "con limit=20 debe devolver 20 de los 100 eventos que matchean"
    );

    let limited = dispatch(
        &mgr,
        req(
            "search.global",
            json!({ "q": "token_volumen_extremo prod", "limit": 7 }),
        ),
    )
    .await;
    assert!(limited.error.is_none());
    assert_eq!(limited.result.unwrap().as_array().unwrap().len(), 7);

    let default_limit = dispatch(
        &mgr,
        req(
            "search.global",
            json!({ "q": "token_volumen_extremo prod" }),
        ),
    )
    .await;
    assert!(default_limit.error.is_none());
    assert_eq!(
        default_limit.result.unwrap().as_array().unwrap().len(),
        50,
        "el límite por defecto de search.global es 50"
    );
}
