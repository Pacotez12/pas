use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use pas_core::protocol::{
    AgentKind, METHOD_ACCOUNT_ADD, METHOD_USAGE_QUERY, METHOD_USAGE_RESCAN, Request,
};
use pasd::manager::Manager;
use pasd::rpc::dispatch;
use pasd::store::{Store, UsageFileState, UsageHourlyDelta};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use tempfile::tempdir;

fn req(method: &str, params: Value) -> Request {
    Request {
        jsonrpc: "2.0".into(),
        id: 1,
        method: method.into(),
        params,
    }
}

#[tokio::test]
async fn query_under_200ms_400_days_while_scanning() {
    let root = tempdir().unwrap();
    let db_path = root.path().join("pas.db");
    let store = Store::open(&db_path).unwrap();

    // Seed 400 days * 24 hours of rows (9,600 hours * 2 projects = 19,200 rows).
    let base = 1_760_000_000i64;
    let mut st = UsageFileState {
        file_id: 0,
        path: PathBuf::from("/tmp/big.jsonl"),
        agent: AgentKind::Claude,
        account_id: Some("a1".into()),
        inode: 1,
        size: 1000,
        offset: 1000,
        last_ids: vec![],
        last_cwd: None,
        unreadable: false,
    };
    let mut deltas = Vec::with_capacity(19_200);
    for h in 0..(400 * 24) {
        let hour = base + h * 3600;
        for pid in ["p1", "p2"] {
            deltas.push(UsageHourlyDelta {
                hour,
                project_id: Some(pid.into()),
                worktree_path: None,
                agent: AgentKind::Claude,
                account_id: Some("a1".into()),
                turns: 1,
                input: 100,
                cached_input: 50,
                cache_write: 10,
                output: 25,
            });
        }
    }
    store.usage_commit_batch(&mut st, &deltas).unwrap();

    let mgr = Manager::with_paths(200, store, Some(root.path().join("acc")), None);
    let agy_dir = root.path().join("agy");
    fs::create_dir_all(&agy_dir).unwrap();
    let add_res = dispatch(
        &mgr,
        req(
            METHOD_ACCOUNT_ADD,
            json!({"agent":"agy","name":"Ag","config_dir":agy_dir}),
        ),
    )
    .await;
    assert!(add_res.error.is_none());

    // Create a moderate Claude log so a concurrent rescan is genuinely working while querying.
    let claude_dir = root.path().join("claude");
    let log_file = claude_dir.join("projects/p/s.jsonl");
    fs::create_dir_all(log_file.parent().unwrap()).unwrap();
    let mut content = String::new();
    for i in 0..20_000 {
        content.push_str(&format!(
            r#"{{"type":"assistant","timestamp":"2026-12-01T10:00:00Z","cwd":"/tmp/x","message":{{"id":"m{i}","role":"assistant","content":[],"usage":{{"input_tokens":1,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":1}}}}}}"#
        ));
        content.push('\n');
    }
    fs::write(&log_file, content).unwrap();
    dispatch(
        &mgr,
        req(
            METHOD_ACCOUNT_ADD,
            json!({"agent":"claude","name":"Cl","config_dir":claude_dir}),
        ),
    )
    .await;

    let mgr_scan = Arc::clone(&mgr);
    let scan_task =
        tokio::spawn(async move { dispatch(&mgr_scan, req(METHOD_USAGE_RESCAN, json!({}))).await });
    tokio::task::yield_now().await;

    let started = Instant::now();
    let resp = dispatch(
        &mgr,
        req(
            METHOD_USAGE_QUERY,
            json!({"from": base, "to": base + 400 * 86_400}),
        ),
    )
    .await;
    let elapsed = started.elapsed();
    assert!(resp.error.is_none(), "{:?}", resp.error);
    assert!(
        elapsed.as_millis() < 200,
        "usage.query took {}ms (limit 200ms)",
        elapsed.as_millis()
    );
    let scan_resp = scan_task.await.unwrap();
    assert!(scan_resp.error.is_none(), "{:?}", scan_resp.error);
}

#[tokio::test]
async fn scan_not_reentrant() {
    let root = tempdir().unwrap();
    let store = Store::open(&root.path().join("pas.db")).unwrap();
    let mgr = Manager::with_paths(200, store, Some(root.path().join("acc")), None);

    let agy_dir = root.path().join("agy");
    fs::create_dir_all(&agy_dir).unwrap();
    dispatch(
        &mgr,
        req(
            METHOD_ACCOUNT_ADD,
            json!({"agent":"agy","name":"Ag","config_dir":agy_dir}),
        ),
    )
    .await;

    let claude_dir = root.path().join("claude");
    let log_file = claude_dir.join("projects/p/s.jsonl");
    fs::create_dir_all(log_file.parent().unwrap()).unwrap();
    fs::write(
        &log_file,
        r#"{"type":"assistant","timestamp":"2026-12-01T10:00:00Z","cwd":"/tmp/x","message":{"id":"m1","role":"assistant","content":[],"usage":{"input_tokens":1,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":42}}}
"#,
    )
    .unwrap();
    dispatch(
        &mgr,
        req(
            METHOD_ACCOUNT_ADD,
            json!({"agent":"claude","name":"Cl","config_dir":claude_dir}),
        ),
    )
    .await;

    let (m1, m2) = (Arc::clone(&mgr), Arc::clone(&mgr));
    let h1 = tokio::spawn(async move { dispatch(&m1, req(METHOD_USAGE_RESCAN, json!({}))).await });
    let h2 = tokio::spawn(async move { dispatch(&m2, req(METHOD_USAGE_RESCAN, json!({}))).await });
    let (r1, r2) = (h1.await.unwrap(), h2.await.unwrap());
    assert!(r1.error.is_none() && r2.error.is_none());

    let q = dispatch(
        &mgr,
        req(
            METHOD_USAGE_QUERY,
            json!({"from": 0, "to": 4_102_444_800i64}),
        ),
    )
    .await;
    assert_eq!(q.result.unwrap()["totals"]["output"].as_u64().unwrap(), 42);
}

#[test]
fn migration_from_v14_preserves_existing_data() {
    let root = tempdir().unwrap();
    let db_path = root.path().join("v14.db");
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE groups (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, remote_key TEXT UNIQUE);
             CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE, group_id TEXT NOT NULL REFERENCES groups(id), group_pinned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
             CREATE TABLE accounts (id TEXT PRIMARY KEY, agent TEXT NOT NULL, name TEXT NOT NULL, config_dir TEXT NOT NULL UNIQUE, owned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, color TEXT NOT NULL DEFAULT '', manual_email TEXT);
             CREATE TABLE hook_snapshots (account_id TEXT NOT NULL, file_path TEXT NOT NULL, original_bytes BLOB, installed_bytes BLOB NOT NULL, PRIMARY KEY (account_id, file_path));
             CREATE TABLE worktrees (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, branch TEXT NOT NULL, base TEXT NOT NULL, path TEXT NOT NULL, session_id TEXT, state TEXT NOT NULL, created_at INTEGER NOT NULL, place_index INTEGER NOT NULL DEFAULT 0);
             CREATE TABLE checkpoints (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, seq INTEGER NOT NULL, label TEXT NOT NULL, cwd TEXT NOT NULL, ref_before TEXT, commit_before TEXT, tree_before TEXT, ref_after TEXT, commit_after TEXT, tree_after TEXT, state TEXT NOT NULL, reason TEXT, files INTEGER NOT NULL DEFAULT 0, added INTEGER NOT NULL DEFAULT 0, removed INTEGER NOT NULL DEFAULT 0, is_redo INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, closed_at INTEGER, UNIQUE(session_id, seq));
             CREATE TABLE setup_trust (project_id TEXT PRIMARY KEY, hash TEXT NOT NULL, approved_at INTEGER NOT NULL);
             CREATE TABLE setup_local (project_id TEXT PRIMARY KEY, config_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
             CREATE TABLE project_ports (project_id TEXT PRIMARY KEY, base INTEGER NOT NULL, size INTEGER NOT NULL);
             CREATE TABLE diff_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, repo_root TEXT NOT NULL, path TEXT NOT NULL, side TEXT NOT NULL, start_line INTEGER NOT NULL, end_line INTEGER NOT NULL, quoted TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, sent_at INTEGER, closed_at INTEGER);
             CREATE TABLE git_rules (scope TEXT NOT NULL, kind TEXT NOT NULL, pattern TEXT NOT NULL, is_regex INTEGER NOT NULL);
             CREATE TABLE scheduled_messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, text TEXT NOT NULL, trigger_json TEXT NOT NULL, due_at INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, reason TEXT, created_at INTEGER NOT NULL, sent_at INTEGER);
             CREATE TABLE trust_consent (project_id TEXT NOT NULL, agent TEXT NOT NULL, granted INTEGER NOT NULL, PRIMARY KEY(project_id, agent));
             CREATE TABLE trust_written (path TEXT NOT NULL, agent TEXT NOT NULL, file TEXT NOT NULL, PRIMARY KEY(path, agent, file));
             CREATE TABLE chat_session_prefs (session_id TEXT PRIMARY KEY, mode_id TEXT, model_config_id TEXT, model_value TEXT, updated_at INTEGER NOT NULL);
             INSERT INTO groups (id, name) VALUES ('g1', 'grp');
             INSERT INTO projects (id, name, path, group_id, group_pinned, created_at) VALUES ('p1', 'app', '/tmp/app', 'g1', 0, 1);
             PRAGMA user_version = 14;",
        )
        .unwrap();
        let _ = params![];
    }

    let store = Store::open(&db_path).unwrap();
    let projects = store.list_projects().unwrap();
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0].id, "p1");
    assert_eq!(store.usage_scanned_at().unwrap(), 0);
}

#[tokio::test]
async fn spawn_usage_scanner_runs_initial_and_periodic_in_background() {
    let root = tempdir().unwrap();
    let store = Store::open(&root.path().join("pas.db")).unwrap();
    let open_env = pasd::open::OpenEnv {
        path_env: None,
        home_dir: Some(root.path().to_path_buf()),
    };
    let mgr = Manager::with_open_env(
        200,
        store,
        Some(root.path().join("acc")),
        None,
        pasd::config::Config::default(),
        Arc::new(pasd::notify::NoopNotifier),
        pasd::acp::AcpEnv::default(),
        Arc::new(pasd::open::SystemLauncher),
        open_env,
    );

    let gdir = root
        .path()
        .join(".gemini/antigravity-cli/brain/c1/.system_generated/logs");
    fs::create_dir_all(&gdir).unwrap();
    fs::write(
        gdir.join("transcript.jsonl"),
        r#"{"type":"PLANNER_RESPONSE","created_at":"2026-12-01T10:20:05Z","input_tokens":10,"cache_read_tokens":0,"output_tokens":7}
"#,
    )
    .unwrap();

    let handle = mgr.spawn_usage_scanner_with_interval(Duration::from_millis(50));
    tokio::time::sleep(Duration::from_millis(120)).await;
    let q = dispatch(
        &mgr,
        req(
            METHOD_USAGE_QUERY,
            json!({"from": 0, "to": 4_102_444_800i64}),
        ),
    )
    .await;
    assert_eq!(q.result.unwrap()["totals"]["output"].as_u64().unwrap(), 7);
    handle.abort();
}
