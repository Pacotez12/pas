use pas_core::protocol::Request;
use pasd::{manager::Manager, rpc::dispatch};
use serde_json::{Value, json};

fn req(method: &str, params: Value) -> Request {
    Request {
        jsonrpc: "2.0".into(),
        id: 1,
        method: method.into(),
        params,
    }
}

#[tokio::test]
async fn rules_rpc_round_trip() {
    let manager = Manager::new(200);
    let response = dispatch(&manager, req("git.rules.get", json!({"scope":"global"}))).await;
    assert_eq!(response.result.unwrap(), json!([]));
    let response = dispatch(&manager, req("git.rules.set", json!({"scope":"global", "rules":[{"kind":"message", "pattern":"Co-Authored-By: Claude", "is_regex":false}]}))).await;
    assert!(response.error.is_none());
    let response = dispatch(&manager, req("git.rules.get", json!({"scope":"global"}))).await;
    assert_eq!(
        response.result.unwrap(),
        json!([{"kind":"message", "pattern":"Co-Authored-By: Claude", "is_regex":false}])
    );
}

#[tokio::test]
async fn prepare_rejects_unknown_session_before_accessing_github() {
    let manager = Manager::new(200);
    let response = dispatch(&manager, req("pr.prepare", json!({"session_id":"missing"}))).await;
    let error = response.error.unwrap();
    assert_ne!(error.code, pas_core::protocol::ERR_METHOD_NOT_FOUND);
}

#[tokio::test]
async fn create_rejects_unknown_session_before_push() {
    let manager = Manager::new(200);
    let response = dispatch(&manager, req("pr.create", json!({"session_id":"missing", "base":"main", "title":"title", "body":"body", "draft":false}))).await;
    assert_ne!(
        response.error.unwrap().code,
        pas_core::protocol::ERR_METHOD_NOT_FOUND
    );
}

#[tokio::test]
async fn queue_rejects_missing_session() {
    let manager = Manager::new(200);
    assert!(manager.queue_pr_message("missing", "hola".into()).is_err());
}

#[tokio::test]
async fn refresh_rejects_unknown_session_without_calling_github() {
    let manager = Manager::new(200);
    let response = dispatch(&manager, req("pr.refresh", json!({"session_id":"missing"}))).await;
    assert_ne!(
        response.error.unwrap().code,
        pas_core::protocol::ERR_METHOD_NOT_FOUND
    );
}

#[tokio::test]
async fn send_comment_rejects_unknown_session() {
    let manager = Manager::new(200);
    let response = dispatch(
        &manager,
        req(
            "pr.send_comment",
            json!({"session_id":"missing", "comment_id":7}),
        ),
    )
    .await;
    assert_ne!(
        response.error.unwrap().code,
        pas_core::protocol::ERR_METHOD_NOT_FOUND
    );
}

#[tokio::test]
async fn send_failure_rejects_unknown_session() {
    let manager = Manager::new(200);
    let response = dispatch(
        &manager,
        req(
            "pr.send_failure",
            json!({"session_id":"missing", "check":"tests"}),
        ),
    )
    .await;
    assert_ne!(
        response.error.unwrap().code,
        pas_core::protocol::ERR_METHOD_NOT_FOUND
    );
}

#[tokio::test]
async fn failure_log_rejects_unknown_session() {
    let manager = Manager::new(200);
    let response = dispatch(
        &manager,
        req(
            "pr.failure_log",
            json!({"session_id":"missing", "check":"tests"}),
        ),
    )
    .await;
    assert_ne!(
        response.error.unwrap().code,
        pas_core::protocol::ERR_METHOD_NOT_FOUND
    );
}
