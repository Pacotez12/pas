use pasd::store::Store;

#[test]
fn scheduled_messages_survive_reopening_in_creation_order() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("test.sqlite");
    {
        let store = Store::open(&db).unwrap();
        store
            .scheduled_create("one", "session", "primero", 200, 100)
            .unwrap();
        store
            .scheduled_create("two", "session", "segundo", 200, 100)
            .unwrap();
    }
    let store = Store::open(&db).unwrap();
    let messages = store.scheduled_list(Some("session")).unwrap();
    assert_eq!(
        messages.iter().map(|m| m.text.as_str()).collect::<Vec<_>>(),
        ["primero", "segundo"]
    );
    assert!(messages.iter().all(|m| m.state == "pending"));
}

#[test]
fn overdue_on_startup_is_missed_and_future_stays_pending() {
    let store = Store::open_in_memory().unwrap();
    store
        .scheduled_create("old", "s", "vencido", 100, 10)
        .unwrap();
    store
        .scheduled_create("future", "s", "pendiente", 201, 10)
        .unwrap();
    assert_eq!(store.scheduled_miss_overdue_on_startup(200).unwrap(), 1);
    let messages = store.scheduled_list(None).unwrap();
    assert_eq!(messages[0].state, "missed");
    assert!(
        messages[0]
            .reason
            .as_deref()
            .unwrap()
            .starts_with("pas estaba cerrado a las ")
    );
    assert_eq!(messages[1].state, "pending");
}
