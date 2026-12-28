use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::Command;
use std::sync::OnceLock;
use std::time::Duration;

use pas_core::protocol::{
    CreateParams, CreateResult, ERR_DEPTH_LIMIT, METHOD_SESSION_CREATE, METHOD_SESSION_KEEP,
    METHOD_SESSION_KILL, METHOD_SESSION_LIST, Mode, Request, SessionInfo, SessionState,
};
use pasd::config::Config;
use pasd::manager::Manager;
use pasd::rpc::dispatch;
use serde_json::json;
use tempfile::tempdir;

fn fake_agent_bin() -> String {
    static BIN: OnceLock<String> = OnceLock::new();
    BIN.get_or_init(|| {
        let workspace_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();

        let status = Command::new("cargo")
            .args(["build", "-p", "fake-agent", "--quiet"])
            .current_dir(&workspace_root)
            .status()
            .expect("no se pudo compilar fake-agent");
        assert!(status.success(), "falló cargo build -p fake-agent");

        let target_dir = std::env::var_os("CARGO_TARGET_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| workspace_root.join("target"));
        target_dir
            .join("debug")
            .join("fake-agent")
            .to_string_lossy()
            .into_owned()
    })
    .clone()
}

fn req(method: &str, params: serde_json::Value) -> Request {
    Request {
        jsonrpc: "2.0".into(),
        id: 1,
        method: method.into(),
        params,
    }
}

fn create_params(cmd: Vec<String>, parent_id: Option<String>, auto_close: bool) -> CreateParams {
    CreateParams {
        command: cmd,
        cwd: std::env::temp_dir(),
        title: None,
        env: BTreeMap::new(),
        cols: 120,
        rows: 40,
        project_id: None,
        account_id: None,
        mode: Mode::Terminal,
        worktree: None,
        worktree_id: None,
        parent_id,
        auto_close,
    }
}

#[tokio::test]
async fn child_gets_parent_and_depth() {
    let mgr = Manager::new(200);
    let p = mgr
        .create(create_params(vec![fake_agent_bin()], None, false))
        .unwrap();
    assert_eq!(p.info().parent_id, None);
    assert_eq!(p.info().depth, 0);

    let c1 = mgr
        .create(create_params(
            vec![fake_agent_bin()],
            Some(p.info().id.clone()),
            false,
        ))
        .unwrap();
    assert_eq!(c1.info().parent_id.as_deref(), Some(p.info().id.as_str()));
    assert_eq!(c1.info().depth, 1);

    let c2 = mgr
        .create(create_params(
            vec![fake_agent_bin()],
            Some(c1.info().id.clone()),
            false,
        ))
        .unwrap();
    assert_eq!(c2.info().parent_id.as_deref(), Some(c1.info().id.as_str()));
    assert_eq!(c2.info().depth, 2);

    mgr.kill_all();
}

#[tokio::test]
async fn depth_limit_rejects_with_message() {
    let mgr = Manager::new(200);
    let mut current_id: Option<String> = None;
    for expected_depth in 0..=4u8 {
        let s = mgr
            .create(create_params(
                vec![fake_agent_bin()],
                current_id.clone(),
                false,
            ))
            .unwrap();
        assert_eq!(s.info().depth, expected_depth);
        current_id = Some(s.info().id);
    }

    let err = mgr
        .create(create_params(vec![fake_agent_bin()], current_id, false))
        .unwrap_err();
    assert_eq!(err.code, ERR_DEPTH_LIMIT);
    assert_eq!(
        err.message,
        "No puedo abrir otra sesión: esta ya es una sub-sesión de nivel 4. Cambiá max_worker_depth en la configuración de pas si necesitás más niveles."
    );

    mgr.kill_all();
}

#[test]
fn invalid_config_depth_falls_back_to_4() {
    let dir = tempdir().unwrap();
    for raw in [
        "max_worker_depth = 0\n",
        "max_worker_depth = -2\n",
        "max_worker_depth = \"mucho\"\n",
    ] {
        let path: PathBuf = dir.path().join("config.toml");
        std::fs::write(&path, raw).unwrap();
        let cfg = Config::load_from_path(&path).unwrap();
        assert_eq!(cfg.max_worker_depth, 4, "failed for {raw:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn auto_close_after_2_min_idle() {
    let mgr = Manager::new(50);
    let s = mgr
        .create(create_params(vec![fake_agent_bin()], None, true))
        .unwrap();
    let id = s.info().id;

    // Transition to Idle after first turn via hook
    s.apply_hook(pas_core::protocol::AgentKind::Claude, "Stop");
    for _ in 0..5 {
        tokio::task::yield_now().await;
    }

    let info = mgr.get(&id).unwrap().info();
    assert_eq!(info.state, SessionState::Idle);
    assert!(
        info.auto_close
            .as_ref()
            .is_some_and(|ac| ac.closes_at.is_some() && !ac.kept)
    );

    // Advance 119s -> still alive
    tokio::time::advance(Duration::from_secs(119)).await;
    for _ in 0..5 {
        tokio::task::yield_now().await;
    }
    assert!(!matches!(
        mgr.get(&id).unwrap().state(),
        SessionState::Exited { .. }
    ));

    // Advance past 120s -> killed
    tokio::time::advance(Duration::from_secs(3)).await;
    for _ in 0..10 {
        tokio::task::yield_now().await;
    }
    // Wait briefly in wall time for kill_tree / PTY reader to observe process exit
    let mut exited = false;
    for _ in 0..20 {
        if matches!(mgr.get(&id).unwrap().state(), SessionState::Exited { .. }) {
            exited = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(25));
        tokio::task::yield_now().await;
    }
    assert!(exited, "session did not exit after 2 min idle");
}

#[tokio::test(start_paused = true)]
async fn running_again_cancels_countdown() {
    let mgr = Manager::new(50);
    let s = mgr
        .create(create_params(vec![fake_agent_bin()], None, true))
        .unwrap();
    let id = s.info().id;

    s.apply_hook(pas_core::protocol::AgentKind::Claude, "Stop");
    for _ in 0..5 {
        tokio::task::yield_now().await;
    }
    assert!(
        mgr.get(&id)
            .unwrap()
            .info()
            .auto_close
            .as_ref()
            .unwrap()
            .closes_at
            .is_some()
    );

    // Advance 60s, then transition back to Running
    tokio::time::advance(Duration::from_secs(60)).await;
    s.apply_hook(pas_core::protocol::AgentKind::Claude, "UserPromptSubmit");
    for _ in 0..5 {
        tokio::task::yield_now().await;
    }

    let info = mgr.get(&id).unwrap().info();
    assert_eq!(info.state, SessionState::Running);
    assert_eq!(info.auto_close.as_ref().unwrap().closes_at, None);

    // Advance another 90s (total 150s since first idle) while still Running -> NOT closed
    tokio::time::advance(Duration::from_secs(90)).await;
    for _ in 0..5 {
        tokio::task::yield_now().await;
    }
    assert_eq!(mgr.get(&id).unwrap().state(), SessionState::Running);

    mgr.kill_all();
}

#[tokio::test(start_paused = true)]
async fn keep_cancels_forever() {
    let mgr = Manager::new(50);
    let r = dispatch(
        &mgr,
        req(
            METHOD_SESSION_CREATE,
            json!({
                "command": [fake_agent_bin()],
                "cwd": std::env::temp_dir(),
                "auto_close": true,
            }),
        ),
    )
    .await;
    let created: CreateResult = serde_json::from_value(r.result.unwrap()).unwrap();
    let id = created.id;

    mgr.get(&id)
        .unwrap()
        .apply_hook(pas_core::protocol::AgentKind::Claude, "Stop");
    for _ in 0..5 {
        tokio::task::yield_now().await;
    }

    let keep_res = dispatch(&mgr, req(METHOD_SESSION_KEEP, json!({ "id": id }))).await;
    assert!(keep_res.error.is_none());

    let info = mgr.get(&id).unwrap().info();
    assert_eq!(
        info.auto_close,
        Some(pas_core::protocol::AutoClose {
            closes_at: None,
            kept: true
        })
    );

    // Advance 5 minutes -> still alive
    tokio::time::advance(Duration::from_secs(300)).await;
    for _ in 0..5 {
        tokio::task::yield_now().await;
    }
    assert_eq!(mgr.get(&id).unwrap().state(), SessionState::Idle);

    mgr.kill_all();
}

#[tokio::test(start_paused = true)]
async fn worker_controls_require_parent_process_and_toggle_auto_close() {
    let mgr = Manager::new(50);
    let parent = mgr
        .create(create_params(vec![fake_agent_bin()], None, false))
        .unwrap();
    let foreign = mgr
        .create(create_params(vec![fake_agent_bin()], None, false))
        .unwrap();
    let worker = mgr
        .create(create_params(
            vec![fake_agent_bin()],
            Some(parent.info().id.clone()),
            true,
        ))
        .unwrap();
    let worker_id = worker.info().id.clone();

    let rejected = dispatch(
        &mgr,
        req(
            "worker.auto_close",
            json!({
                "id": worker_id,
                "caller_session_id": foreign.info().id,
                "caller_pid": foreign.pid(),
            }),
        ),
    )
    .await;
    let error = rejected.error.expect("un dueño debe ser rechazado");
    assert!(error.message.contains("dueño"));
    assert!(error.message.contains("sesión padre"));

    worker.apply_hook(pas_core::protocol::AgentKind::Claude, "Stop");
    for _ in 0..5 {
        tokio::task::yield_now().await;
    }

    let kept = dispatch(&mgr, req("session.keep", json!({ "id": worker_id }))).await;
    assert!(kept.error.is_none());
    assert!(mgr.get(&worker_id).unwrap().info().auto_close.unwrap().kept);

    let reactivated = dispatch(
        &mgr,
        req(
            "worker.auto_close",
            json!({
                "id": worker_id,
                "caller_session_id": parent.info().id,
                "caller_pid": parent.pid(),
            }),
        ),
    )
    .await;
    assert!(reactivated.error.is_none());
    let auto_close = mgr.get(&worker_id).unwrap().info().auto_close.unwrap();
    assert!(!auto_close.kept);
    assert!(auto_close.closes_at.is_some());

    let kept_again = dispatch(
        &mgr,
        req(
            "worker.keep_open",
            json!({
                "id": worker_id,
                "caller_session_id": parent.info().id,
                "caller_pid": parent.pid(),
            }),
        ),
    )
    .await;
    assert!(kept_again.error.is_none());
    let auto_close = mgr.get(&worker_id).unwrap().info().auto_close.unwrap();
    assert!(auto_close.kept);
    assert_eq!(auto_close.closes_at, None);

    mgr.kill_all();
}

#[tokio::test]
async fn parent_kill_leaves_children() {
    let mgr = Manager::new(200);
    let parent = mgr
        .create(create_params(vec![fake_agent_bin()], None, false))
        .unwrap();
    let child = mgr
        .create(create_params(
            vec![fake_agent_bin()],
            Some(parent.info().id.clone()),
            false,
        ))
        .unwrap();

    let res = dispatch(
        &mgr,
        req(METHOD_SESSION_KILL, json!({ "id": parent.info().id })),
    )
    .await;
    assert!(res.error.is_none());

    tokio::time::sleep(Duration::from_millis(100)).await;
    let list: Vec<SessionInfo> = serde_json::from_value(
        dispatch(&mgr, req(METHOD_SESSION_LIST, json!({})))
            .await
            .result
            .unwrap(),
    )
    .unwrap();
    let child_info = list.into_iter().find(|s| s.id == child.info().id).unwrap();
    assert!(!matches!(child_info.state, SessionState::Exited { .. }));

    mgr.kill_all();
}
