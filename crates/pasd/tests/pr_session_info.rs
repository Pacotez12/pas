use pas_core::protocol::SessionInfo;

#[test]
fn session_info_keeps_pr_state() {
    let input = serde_json::json!({"id":"s", "title":"test", "cwd":"/tmp", "command":[], "state":{"state":"idle"}, "created_at":0, "pr":{"number":54,"state":"open"}});
    let info: SessionInfo = serde_json::from_value(input).unwrap();
    assert_eq!(info.pr.unwrap()["number"], 54);
}
