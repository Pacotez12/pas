use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use pas_core::protocol::{
    AgentKind, METHOD_ACCOUNT_ADD, METHOD_PROJECT_ADD, METHOD_USAGE_QUERY, METHOD_USAGE_RESCAN,
    Request,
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
                folder_path: None,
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

#[tokio::test]
async fn migration_v18_to_v19_preserves_data_and_rescans_old_codex() {
    let root = tempdir().unwrap();
    let db_path = root.path().join("v18.db");
    let codex_dir = root.path().join("codex");
    let repo_a = root.path().join("repo-a");
    let repo_sub = repo_a.join("src");
    fs::create_dir_all(repo_a.join(".git")).unwrap();
    fs::create_dir_all(&repo_sub).unwrap();

    let rollout_path = codex_dir.join("sessions/2026/12/01/rollout-2026-12-01T10-00-00-a.jsonl");
    fs::create_dir_all(rollout_path.parent().unwrap()).unwrap();
    let rollout_content = format!(
        "{}\n{}\n{}\n",
        json!({"timestamp":"2026-12-01T10:00:00Z","type":"session_meta","payload":{"cwd": repo_sub}}),
        json!({"timestamp":"2026-12-01T10:00:01Z","type":"event_msg","payload":{"type":"task_started"}}),
        json!({"timestamp":"2026-12-01T10:00:02Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":20,"cached_input_tokens":5,"cache_write_input_tokens":0,"output_tokens":3}}}}),
    );
    fs::write(&rollout_path, &rollout_content).unwrap();
    let canonical_rollout = fs::canonicalize(&rollout_path).unwrap();
    let meta = fs::metadata(&canonical_rollout).unwrap();
    use std::os::unix::fs::MetadataExt;
    let inode = meta.ino() as i64;
    let size = meta.len() as i64;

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
             CREATE TABLE usage_files (file_id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL UNIQUE, agent TEXT NOT NULL, account_id TEXT, inode INTEGER NOT NULL, size INTEGER NOT NULL, offset INTEGER NOT NULL, last_ids TEXT NOT NULL DEFAULT '[]', last_cwd TEXT, unreadable INTEGER NOT NULL DEFAULT 0);
             CREATE TABLE usage_hourly (file_id INTEGER NOT NULL REFERENCES usage_files(file_id) ON DELETE CASCADE, hour INTEGER NOT NULL, project_id TEXT, worktree_path TEXT, agent TEXT NOT NULL, account_id TEXT, turns INTEGER NOT NULL DEFAULT 0, input INTEGER NOT NULL DEFAULT 0, cached_input INTEGER NOT NULL DEFAULT 0, cache_write INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0);
             CREATE UNIQUE INDEX idx_usage_hourly_key ON usage_hourly(file_id, hour, COALESCE(project_id, ''), COALESCE(worktree_path, ''), agent, COALESCE(account_id, ''));
             CREATE INDEX idx_usage_hourly_hour ON usage_hourly(hour);
             CREATE TABLE usage_meta (id INTEGER PRIMARY KEY CHECK(id = 1), scanned_at INTEGER NOT NULL);
             CREATE TABLE recurring_tasks (id TEXT PRIMARY KEY, name TEXT NOT NULL, prompt TEXT NOT NULL, schedule_json TEXT NOT NULL, project_id TEXT NOT NULL, worktree_path TEXT, agent TEXT NOT NULL, account_id TEXT, mode TEXT NOT NULL, fresh_session INTEGER NOT NULL DEFAULT 1, session_id TEXT, notify INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1, skip_next_at INTEGER, anchor_at INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
             CREATE TABLE recurring_runs (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES recurring_tasks(id) ON DELETE CASCADE, due_at INTEGER NOT NULL, state TEXT NOT NULL, reason TEXT, session_id TEXT, summary TEXT, started_at INTEGER, finished_at INTEGER, is_manual INTEGER NOT NULL DEFAULT 0);
             CREATE TABLE ssh_hosts (id TEXT PRIMARY KEY, name TEXT NOT NULL, source TEXT NOT NULL, alias TEXT, hostname TEXT NOT NULL, user TEXT NOT NULL DEFAULT '', port INTEGER NOT NULL DEFAULT 22, pre_connect TEXT, config_error TEXT, tunnels_json TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
             CREATE TABLE adoption_ledger (caller_key TEXT NOT NULL, operation_id TEXT NOT NULL, agent TEXT NOT NULL, account_id TEXT NOT NULL DEFAULT '', conversation_id TEXT NOT NULL, session_id TEXT NOT NULL, existing INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, PRIMARY KEY(caller_key, operation_id));
             INSERT INTO groups (id, name) VALUES ('g1', 'grp');
             INSERT INTO projects (id, name, path, group_id, group_pinned, created_at) VALUES ('p1', 'app', '/tmp/app', 'g1', 0, 1);
             INSERT INTO usage_meta (id, scanned_at) VALUES (1, 1796083200);",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO accounts (id, agent, name, config_dir, owned, created_at, color) VALUES ('cx1', 'codex', 'Cx', ?1, 0, 1, '')",
            params![codex_dir.to_string_lossy()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO usage_files (file_id, path, agent, account_id, inode, size, offset, last_ids, last_cwd, unreadable) VALUES (1, '/tmp/deleted-claude.jsonl', 'claude', 'cl1', 99, 10, 10, '[]', NULL, 0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO usage_hourly (file_id, hour, project_id, worktree_path, agent, account_id, turns, input, cached_input, cache_write, output) VALUES (1, 1796119200, 'p1', NULL, 'claude', 'cl1', 2, 50, 10, 0, 100)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO usage_files (file_id, path, agent, account_id, inode, size, offset, last_ids, last_cwd, unreadable) VALUES (2, ?1, 'codex', 'cx1', ?2, ?3, ?3, '[]', ?4, 0)",
            params![
                canonical_rollout.to_string_lossy(),
                inode,
                size,
                repo_sub.to_string_lossy()
            ],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO usage_hourly (file_id, hour, project_id, worktree_path, agent, account_id, turns, input, cached_input, cache_write, output) VALUES (2, 1796119200, NULL, NULL, 'codex', 'cx1', 1, 20, 5, 0, 3)",
            [],
        )
        .unwrap();
        conn.execute_batch("PRAGMA user_version = 18;").unwrap();
    }

    let store = Store::open(&db_path).unwrap();
    let agy_dir = root.path().join("agy");
    fs::create_dir_all(&agy_dir).unwrap();
    let mgr = Manager::with_open_env(
        200,
        store,
        Some(root.path().join("acc")),
        None,
        pasd::config::Config::default(),
        Arc::new(pasd::notify::NoopNotifier),
        pasd::acp::AcpEnv::default(),
        Arc::new(pasd::open::SystemLauncher),
        pasd::open::OpenEnv {
            path_env: None,
            home_dir: Some(root.path().to_path_buf()),
        },
    );
    dispatch(
        &mgr,
        req(
            METHOD_ACCOUNT_ADD,
            json!({"agent":"agy","name":"Ag","config_dir":agy_dir}),
        ),
    )
    .await;

    let res = dispatch(&mgr, req(METHOD_USAGE_RESCAN, json!({}))).await;
    assert!(res.error.is_none(), "{:?}", res.error);

    let q = dispatch(
        &mgr,
        req(
            METHOD_USAGE_QUERY,
            json!({"from": 0, "to": 4_102_444_800i64}),
        ),
    )
    .await
    .result
    .unwrap();
    // Old Claude row (50 input + 100 output) preserved + corrected Codex row (15 input + 3 output).
    assert_eq!(q["totals"]["input"].as_u64().unwrap(), 50 + 15);
    assert_eq!(q["totals"]["cached_input"].as_u64().unwrap(), 10 + 5);
    assert_eq!(q["totals"]["output"].as_u64().unwrap(), 100 + 3);

    let canonical_repo_a = fs::canonicalize(&repo_a).unwrap();
    let codex_proj = q["by_project"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["project_id"].is_null())
        .expect("outside codex item");
    assert_eq!(
        codex_proj["folder_path"].as_str(),
        Some(canonical_repo_a.to_string_lossy().as_ref())
    );

    // Second incremental rescan must not re-scan or double-count.
    dispatch(&mgr, req(METHOD_USAGE_RESCAN, json!({}))).await;
    let q2 = dispatch(
        &mgr,
        req(
            METHOD_USAGE_QUERY,
            json!({"from": 0, "to": 4_102_444_800i64}),
        ),
    )
    .await
    .result
    .unwrap();
    assert_eq!(q2["totals"]["input"].as_u64().unwrap(), 50 + 15);
}

#[tokio::test]
async fn query_returns_folder_path_in_by_project_and_rows_for_outside_usage() {
    let root = tempdir().unwrap();
    let store = Store::open(&root.path().join("pas.db")).unwrap();
    let mgr = Manager::with_paths(200, store, Some(root.path().join("acc")), None);

    let proj_dir = root.path().join("registered");
    let repo_a = root.path().join("repo-a");
    let repo_a_sub = repo_a.join("packages/api");
    let plain_b = root.path().join("plain-b");
    fs::create_dir_all(proj_dir.join(".git")).unwrap();
    fs::create_dir_all(repo_a.join(".git")).unwrap();
    fs::create_dir_all(&repo_a_sub).unwrap();
    fs::create_dir_all(&plain_b).unwrap();

    let p_res = dispatch(&mgr, req(METHOD_PROJECT_ADD, json!({"path": proj_dir}))).await;
    let p_id = p_res.result.unwrap()["id"].as_str().unwrap().to_string();

    let claude_dir = root.path().join("claude");
    let log_file = claude_dir.join("projects/p/s.jsonl");
    fs::create_dir_all(log_file.parent().unwrap()).unwrap();
    let content = format!(
        "{}\n{}\n{}\n",
        json!({"type":"assistant","timestamp":"2026-12-01T10:00:00Z","cwd": proj_dir,"message":{"id":"m1","role":"assistant","content":[],"usage":{"input_tokens":1,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":10}}}),
        json!({"type":"assistant","timestamp":"2026-12-01T10:01:00Z","cwd": repo_a_sub,"message":{"id":"m2","role":"assistant","content":[],"usage":{"input_tokens":2,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":20}}}),
        json!({"type":"assistant","timestamp":"2026-12-01T10:02:00Z","cwd": plain_b,"message":{"id":"m3","role":"assistant","content":[],"usage":{"input_tokens":3,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":30}}}),
    );
    fs::write(&log_file, content).unwrap();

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
    dispatch(
        &mgr,
        req(
            METHOD_ACCOUNT_ADD,
            json!({"agent":"claude","name":"Cl","config_dir":claude_dir}),
        ),
    )
    .await;

    dispatch(&mgr, req(METHOD_USAGE_RESCAN, json!({}))).await;
    let q = dispatch(
        &mgr,
        req(
            METHOD_USAGE_QUERY,
            json!({"from": 0, "to": 4_102_444_800i64}),
        ),
    )
    .await
    .result
    .unwrap();

    let canon_repo_a = fs::canonicalize(&repo_a)
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let canon_plain_b = fs::canonicalize(&plain_b)
        .unwrap()
        .to_string_lossy()
        .into_owned();

    let by_project = q["by_project"].as_array().unwrap();
    assert_eq!(by_project.len(), 3);
    assert!(by_project.iter().any(|p| p["project_id"] == p_id.as_str()
        && p["folder_path"].is_null()
        && p["output"] == 10));
    assert!(by_project.iter().any(|p| p["project_id"].is_null()
        && p["folder_path"] == canon_repo_a.as_str()
        && p["output"] == 20));
    assert!(by_project.iter().any(|p| p["project_id"].is_null()
        && p["folder_path"] == canon_plain_b.as_str()
        && p["output"] == 30));

    let rows = q["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    assert!(rows.iter().any(|r| r["project_id"] == p_id.as_str()
        && r["folder_path"].is_null()
        && r["output"] == 10));
    assert!(rows.iter().any(|r| r["project_id"].is_null()
        && r["folder_path"] == canon_repo_a.as_str()
        && r["output"] == 20));
    assert!(rows.iter().any(|r| r["project_id"].is_null()
        && r["folder_path"] == canon_plain_b.as_str()
        && r["output"] == 30));
}
