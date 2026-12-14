use pas_core::protocol::Request;
use pasd::{manager::Manager, rpc::dispatch};
use serde_json::json;

#[tokio::test]
async fn scheduled_list_returns_persisted_messages() {
    let _env_guard = crate::ENV_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let dir = tempfile::tempdir().unwrap();
    // This test binary has one test; isolate the constructor's configuration read.
    unsafe {
        std::env::set_var("XDG_CONFIG_HOME", dir.path());
    }
    let store = pasd::store::Store::open_in_memory().unwrap();
    store
        .scheduled_create("overdue", "s", "antiguo", 100, 1)
        .unwrap();
    let restarted = Manager::with_store(200, store);
    assert_eq!(
        restarted.store().scheduled_list(None).unwrap()[0].state,
        "missed"
    );
    let manager = Manager::new(200);
    let params =
        serde_json::from_value(json!({"command": ["/bin/cat"], "cwd": dir.path()})).unwrap();
    let session = manager.create(params).unwrap();
    let create = Request {
        jsonrpc: "2.0".into(),
        id: 4,
        method: "scheduled.create".into(),
        params: json!({"session_id": session.info().id, "text": "futuro", "trigger": {"at": {"ts": pasd::quota::now_unix_secs() + 3600}}}),
    };
    assert!(dispatch(&manager, create).await.error.is_none());
    assert_eq!(
        manager
            .store()
            .scheduled_list(Some(&session.info().id))
            .unwrap()
            .len(),
        1
    );
    session.kill();
    manager
        .store()
        .scheduled_create("a", "session", "hola", 200, 100)
        .unwrap();
    let request = Request {
        jsonrpc: "2.0".into(),
        id: 1,
        method: "scheduled.list".into(),
        params: json!({"session_id": "session"}),
    };
    let result = dispatch(&manager, request).await;
    assert!(result.error.is_none(), "{:?}", result.error);
    assert_eq!(result.result.unwrap()[0]["text"], "hola");
    let request = Request {
        jsonrpc: "2.0".into(),
        id: 3,
        method: "scheduled.update".into(),
        params: json!({"id": "a", "text": "cambiado"}),
    };
    assert!(dispatch(&manager, request).await.error.is_none());
    assert_eq!(
        manager.store().scheduled_list(Some("session")).unwrap()[0].text,
        "cambiado"
    );
    let invalid = Request {
        jsonrpc: "2.0".into(),
        id: 5,
        method: "scheduled.update".into(),
        params: json!({"id": "a", "trigger": {"at": {"ts": 1}}}),
    };
    assert!(dispatch(&manager, invalid).await.error.is_some());
    assert_eq!(
        manager.store().scheduled_list(Some("session")).unwrap()[0].due_at,
        200
    );
    let request = Request {
        jsonrpc: "2.0".into(),
        id: 2,
        method: "scheduled.cancel".into(),
        params: json!({"id": "a"}),
    };
    assert!(dispatch(&manager, request).await.error.is_none());
    assert_eq!(
        manager.store().scheduled_list(Some("session")).unwrap()[0].state,
        "cancelled"
    );
}
