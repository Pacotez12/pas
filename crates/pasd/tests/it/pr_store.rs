use pasd::{
    pr::rules::{GitRule, RuleKind},
    store::Store,
};

#[test]
fn rules_off_by_default_and_saved_by_scope() {
    let store = Store::open_in_memory().unwrap();
    assert!(store.git_rules("global").unwrap().is_empty());
    store
        .set_git_rules(
            "global",
            &[GitRule {
                kind: RuleKind::Message,
                pattern: "forbidden".into(),
                is_regex: false,
            }],
        )
        .unwrap();
    assert_eq!(store.git_rules("global").unwrap()[0].pattern, "forbidden");
    assert!(store.git_rules("project:other").unwrap().is_empty());
}

#[test]
fn upgrades_existing_database_to_rules_migration() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("db.sqlite");
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute_batch("PRAGMA user_version=9;").unwrap();
    drop(conn);
    let store = Store::open(&path).unwrap();
    assert!(store.git_rules("global").unwrap().is_empty());
    let conn = rusqlite::Connection::open(&path).unwrap();
    let version: i32 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    assert!(version >= 10);
}
