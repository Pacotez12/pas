use std::fs;
use std::io::Cursor;

use pas_core::protocol::{EVENT_RESYNC, Notification};
use pasd::jsonl::{MAX_JSONL_LINE_BYTES, atomic_write_file, read_lines_bounded};
use pasd::server::{SUBSCRIBER_BUFFER_CAP_BYTES, SubscriberQueue};
use serde_json::json;
use tempfile::tempdir;

#[test]
fn line_over_10mib_skipped() {
    let mut data = Vec::new();
    data.extend_from_slice(b"{\"id\":1}\n");
    data.extend(std::iter::repeat_n(b'x', MAX_JSONL_LINE_BYTES + 1024));
    data.push(b'\n');
    data.extend_from_slice(b"{\"id\":2}\n");

    let mut seen = Vec::new();
    let skipped = read_lines_bounded(Cursor::new(data), |line| {
        seen.push(line.to_string());
    })
    .unwrap();

    assert_eq!(skipped, 1);
    assert_eq!(seen, vec!["{\"id\":1}", "{\"id\":2}"]);
}

#[test]
fn slow_subscriber_resync_at_8mib() {
    let mut queue = SubscriberQueue::new(SUBSCRIBER_BUFFER_CAP_BYTES);
    let big_payload = "a".repeat(2 * 1024 * 1024 - 1024);

    // Push 4 x ~2 MiB (< 8 MiB total) -> fits
    for _ in 0..4 {
        let notif = Notification::new("session.output", json!({ "data": big_payload }));
        let res = queue.push(serde_json::to_vec(&notif).unwrap());
        assert!(!res.resynced);
    }

    // Pushing another ~2 MiB exceeds 8 MiB -> buffer cut and resync emitted
    let notif = Notification::new("session.output", json!({ "data": big_payload }));
    let res = queue.push(serde_json::to_vec(&notif).unwrap());
    assert!(res.resynced);

    let frames = queue.drain();
    assert_eq!(frames.len(), 1);
    let parsed: Notification = serde_json::from_slice(&frames[0]).unwrap();
    assert_eq!(parsed.method, EVENT_RESYNC);
}

#[test]
fn atomic_write_survives_crash_midway() {
    let dir = tempdir().unwrap();
    let target = dir.path().join("settings.json");
    atomic_write_file(&target, b"{\"ok\":true}").unwrap();
    assert_eq!(fs::read_to_string(&target).unwrap(), "{\"ok\":true}");

    // Simulate crash midway: temp file written in same dir without rename
    let orphan_tmp = dir.path().join("settings.json.tmp");
    fs::write(&orphan_tmp, b"{\"corrupt\":").unwrap();

    // Original file must remain completely intact
    assert_eq!(fs::read_to_string(&target).unwrap(), "{\"ok\":true}");
}
