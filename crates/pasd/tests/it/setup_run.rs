use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use pas_core::protocol::{
    CreateParams, ERR_WORKTREE_CONFIRM_REQUIRED, Mode, SetupConfig, SetupSessionParams,
    SetupSource, SetupState, SetupStepInfo, SetupStepState, SetupTrustParams, WorktreeCreateParams,
    WorktreeRequest,
};
use pasd::manager::Manager;
use pasd::setup_config::{ResolvedSetup, SetupStepSpec};
use pasd::setup_run::{
    LOG_TAIL_LINES, MAX_LOG_FILE_BYTES, SetupOutcome, failure_hint_for_log,
    recover_interrupted_setup, run_setup, run_teardown,
};
use pasd::store::Store;
use pasd::worktree;
use tempfile::tempdir;
use tokio::sync::watch;

fn basic_resolved(copy: Vec<&str>, link: Vec<&str>, cmds: Vec<&str>) -> ResolvedSetup {
    ResolvedSetup {
        copy: copy.into_iter().map(String::from).collect(),
        link: link.into_iter().map(String::from).collect(),
        setup: cmds
            .into_iter()
            .map(|c| SetupStepSpec {
                label: c.to_string(),
                command: c.to_string(),
                source: SetupSource::Repo,
            })
            .collect(),
        teardown: Vec::new(),
        wait_for_setup: true,
        repo_hash: Some("h1".into()),
        repo_file: Some(".pas/worktree.toml".into()),
        rejected_paths: Vec::new(),
    }
}

#[tokio::test]
async fn copy_then_link_then_steps_in_order() {
    let dir = tempdir().unwrap();
    let main_path = dir.path().join("main");
    let wt_path = dir.path().join("wt");
    let log_dir = dir.path().join("logs");
    fs::create_dir_all(&main_path).unwrap();
    fs::create_dir_all(&wt_path).unwrap();
    fs::write(main_path.join(".env"), "SECRET=1\n").unwrap();
    fs::create_dir_all(main_path.join("shared_dir")).unwrap();
    fs::write(main_path.join("shared_dir/item.txt"), "ok").unwrap();

    let resolved = basic_resolved(
        vec![".env"],
        vec!["shared_dir"],
        vec![
            "test -f .env && test -L shared_dir && echo step1 > order.txt",
            "echo step2 >> order.txt",
        ],
    );
    let (_tx, rx) = watch::channel(false);
    let mut updates = Vec::new();
    let outcome = run_setup(
        "s1",
        &wt_path,
        &main_path,
        "feat/x",
        "wt-x",
        &resolved,
        &log_dir,
        Duration::from_secs(10),
        0,
        rx,
        |st| updates.push(st),
    )
    .await;

    assert_eq!(outcome, SetupOutcome::Done);
    assert_eq!(
        fs::read_to_string(wt_path.join(".env")).unwrap(),
        "SECRET=1\n"
    );
    assert!(
        fs::symlink_metadata(wt_path.join("shared_dir"))
            .unwrap()
            .file_type()
            .is_symlink()
    );
    assert_eq!(
        fs::read_to_string(wt_path.join("order.txt")).unwrap(),
        "step1\nstep2\n"
    );
    assert!(updates.last().unwrap().finished);
}

#[tokio::test]
async fn copy_follows_symlinked_source() {
    let dir = tempdir().unwrap();
    let external = dir.path().join("external.env");
    fs::write(&external, "FROM_EXTERNAL=yes\n").unwrap();
    let main_path = dir.path().join("main");
    let wt_path = dir.path().join("wt");
    let log_dir = dir.path().join("logs");
    fs::create_dir_all(&main_path).unwrap();
    fs::create_dir_all(&wt_path).unwrap();
    symlink(&external, main_path.join(".env")).unwrap();

    let resolved = basic_resolved(vec![".env"], vec![], vec![]);
    let (_tx, rx) = watch::channel(false);
    let outcome = run_setup(
        "s2",
        &wt_path,
        &main_path,
        "main",
        "wt",
        &resolved,
        &log_dir,
        Duration::from_secs(10),
        0,
        rx,
        |_| {},
    )
    .await;

    assert_eq!(outcome, SetupOutcome::Done);
    let dest = wt_path.join(".env");
    assert!(
        !fs::symlink_metadata(&dest)
            .unwrap()
            .file_type()
            .is_symlink()
    );
    assert_eq!(fs::read_to_string(&dest).unwrap(), "FROM_EXTERNAL=yes\n");
}

#[tokio::test]
async fn env_vars_pas_and_orca_set() {
    let dir = tempdir().unwrap();
    let main_path = dir.path().join("main");
    let wt_path = dir.path().join("wt");
    let log_dir = dir.path().join("logs");
    fs::create_dir_all(&main_path).unwrap();
    fs::create_dir_all(&wt_path).unwrap();

    let resolved = basic_resolved(
        vec![],
        vec![],
        vec![
            "printf '%s|%s|%s|%s|%s|%s|%s' \"$PAS_WORKTREE_PATH\" \"$PAS_WORKTREE_NAME\" \"$PAS_BRANCH\" \"$PAS_MAIN_PATH\" \"$ORCA_ROOT_PATH\" \"$ORCA_WORKTREE_PATH\" \"$ORCA_WORKSPACE_NAME\" > env.txt",
        ],
    );
    let (_tx, rx) = watch::channel(false);
    let outcome = run_setup(
        "s3",
        &wt_path,
        &main_path,
        "feat/env",
        "wt-env",
        &resolved,
        &log_dir,
        Duration::from_secs(10),
        0,
        rx,
        |_| {},
    )
    .await;

    assert_eq!(outcome, SetupOutcome::Done);
    let got = fs::read_to_string(wt_path.join("env.txt")).unwrap();
    let expected = format!(
        "{}|wt-env|feat/env|{}|{}|{}|wt-env",
        wt_path.display(),
        main_path.display(),
        main_path.display(),
        wt_path.display()
    );
    assert_eq!(got, expected);
}

#[tokio::test]
async fn step_timeout_kills_tree_and_fails() {
    let dir = tempdir().unwrap();
    let main_path = dir.path().join("main");
    let wt_path = dir.path().join("wt");
    let log_dir = dir.path().join("logs");
    fs::create_dir_all(&main_path).unwrap();
    fs::create_dir_all(&wt_path).unwrap();

    let resolved = basic_resolved(vec![], vec![], vec!["sleep 30 & wait"]);
    let (_tx, rx) = watch::channel(false);
    let mut last_state: Option<SetupState> = None;
    let outcome = run_setup(
        "s4",
        &wt_path,
        &main_path,
        "main",
        "wt",
        &resolved,
        &log_dir,
        Duration::from_millis(300),
        0,
        rx,
        |st| last_state = Some(st),
    )
    .await;

    assert_eq!(outcome, SetupOutcome::Failed { step_index: 0 });
    let st = last_state.unwrap();
    assert_eq!(st.steps[0].state, SetupStepState::Failed);
    assert!(
        st.failed_message
            .as_deref()
            .unwrap_or("")
            .contains("10 minutos")
    );
}

#[test]
fn failure_hint_command_not_found() {
    let hint = failure_hint_for_log("bash: line 1: composer: command not found\n");
    assert_eq!(hint, "Falta instalar composer.");
    assert_eq!(
        failure_hint_for_log("Root composer.json requires php ^8.3"),
        "La versión de PHP no coincide."
    );
    assert_eq!(
        failure_hint_for_log("Error: ENOSPC: no space left on device"),
        "No queda espacio en disco."
    );
}

#[tokio::test]
async fn retry_from_step_2_skips_step_1() {
    let dir = tempdir().unwrap();
    let main_path = dir.path().join("main");
    let wt_path = dir.path().join("wt");
    let log_dir = dir.path().join("logs");
    fs::create_dir_all(&main_path).unwrap();
    fs::create_dir_all(&wt_path).unwrap();

    let resolved = basic_resolved(
        vec![],
        vec![],
        vec!["echo ran1 >> trace.txt", "echo ran2 >> trace.txt"],
    );
    let (_tx, rx) = watch::channel(false);
    let mut last_state: Option<SetupState> = None;
    let outcome = run_setup(
        "s5",
        &wt_path,
        &main_path,
        "main",
        "wt",
        &resolved,
        &log_dir,
        Duration::from_secs(10),
        1,
        rx,
        |st| last_state = Some(st),
    )
    .await;

    assert_eq!(outcome, SetupOutcome::Done);
    assert_eq!(
        fs::read_to_string(wt_path.join("trace.txt")).unwrap(),
        "ran2\n"
    );
    let st = last_state.unwrap();
    assert_eq!(st.steps[0].state, SetupStepState::Skipped);
    assert_eq!(st.steps[1].state, SetupStepState::Done);
}

#[tokio::test]
async fn teardown_runs_before_remove_and_failure_asks() {
    let dir = tempdir().unwrap();
    let main_path = dir.path().join("main");
    let wt_path = dir.path().join("wt");
    fs::create_dir_all(&main_path).unwrap();
    fs::create_dir_all(&wt_path).unwrap();

    let ok = run_teardown(
        &wt_path,
        &main_path,
        "b",
        "w",
        &["echo cleaned > td.txt".into()],
        Duration::from_secs(5),
    )
    .await;
    assert!(ok.is_ok());
    assert_eq!(
        fs::read_to_string(wt_path.join("td.txt")).unwrap(),
        "cleaned\n"
    );

    let err = run_teardown(
        &wt_path,
        &main_path,
        "b",
        "w",
        &["exit 7".into()],
        Duration::from_secs(5),
    )
    .await
    .unwrap_err();
    assert!(
        err.contains("El comando de borrado exit 7 falló (código 7). ¿Borrar el worktree igual?")
    );
}

#[test]
fn pasd_restart_marks_running_setup_failed() {
    let mut st = SetupState {
        steps: vec![
            SetupStepInfo {
                label: "step1".into(),
                state: SetupStepState::Done,
                secs: Some(0.5),
                exit_code: Some(0),
            },
            SetupStepInfo {
                label: "step2".into(),
                state: SetupStepState::Running,
                secs: None,
                exit_code: None,
            },
        ],
        current: 1,
        log_tail: vec![],
        failed_message: None,
        failed_hint: None,
        error_message: None,
        trust_required: None,
        finished: false,
        waiting_for_agent: true,
        log_path: None,
    };
    recover_interrupted_setup(&mut st);
    assert_eq!(st.steps[1].state, SetupStepState::Failed);
    assert_eq!(
        st.failed_message.as_deref(),
        Some("fallida: pas se reinició")
    );
}

#[tokio::test]
async fn log_tail_20_lines_and_file_capped_5mb() {
    let dir = tempdir().unwrap();
    let main_path = dir.path().join("main");
    let wt_path = dir.path().join("wt");
    let log_dir = dir.path().join("logs");
    fs::create_dir_all(&main_path).unwrap();
    fs::create_dir_all(&wt_path).unwrap();

    // Generate ~7 MB of output (> 5 MB cap) across > 20 lines
    let resolved = basic_resolved(
        vec![],
        vec![],
        vec!["python3 -c 'for i in range(7000): print(f\"line-{i:05}-\" + \"x\"*1000)'"],
    );
    let (_tx, rx) = watch::channel(false);
    let mut last_state: Option<SetupState> = None;
    let outcome = run_setup(
        "s6",
        &wt_path,
        &main_path,
        "main",
        "wt",
        &resolved,
        &log_dir,
        Duration::from_secs(10),
        0,
        rx,
        |st| last_state = Some(st),
    )
    .await;

    assert_eq!(outcome, SetupOutcome::Done);
    let st = last_state.unwrap();
    assert_eq!(st.log_tail.len(), LOG_TAIL_LINES);
    assert!(st.log_tail.last().unwrap().starts_with("line-06999-"));
    let log_file = log_dir.join("s6.log");
    let meta = fs::metadata(&log_file).unwrap();
    assert!(meta.len() <= MAX_LOG_FILE_BYTES);
}

fn init_git_repo(dir: &Path) {
    let run = |args: &[&str]| {
        let out = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    };
    run(&["init", "-b", "main"]);
    run(&["config", "user.email", "test@example.com"]);
    run(&["config", "user.name", "Test"]);
    fs::write(dir.join("README.md"), "hi\n").unwrap();
    run(&["add", "."]);
    run(&["commit", "-m", "init"]);
}

fn setup_manager_with_repo(repo: &Path, data_dir: &Path) -> (std::sync::Arc<Manager>, String) {
    let store = Store::open_in_memory().unwrap();
    let proj = store.add_project(repo, Some("demo")).unwrap();
    let accounts_dir = data_dir.join("accounts");
    fs::create_dir_all(&accounts_dir).unwrap();
    let mgr = Manager::with_paths(200, store, Some(accounts_dir), None);
    (mgr, proj.id)
}

fn make_create_params(
    cwd: &Path,
    cmd: &str,
    title: &str,
    project_id: &str,
    branch: &str,
) -> CreateParams {
    CreateParams {
        command: vec!["bash".into(), "-c".into(), cmd.into()],
        cwd: cwd.to_path_buf(),
        title: Some(title.into()),
        env: BTreeMap::new(),
        cols: 80,
        rows: 24,
        project_id: Some(project_id.into()),
        account_id: None,
        mode: Mode::Terminal,
        worktree: Some(WorktreeRequest {
            branch: Some(branch.into()),
            base: Some("main".into()),
        }),
        worktree_id: None,
        parent_id: None,
        auto_close: false,
    }
}

#[tokio::test]
async fn agent_waits_until_setup_done() {
    let tmp = tempdir().unwrap();
    let repo = tmp.path().join("repo");
    fs::create_dir_all(&repo).unwrap();
    init_git_repo(&repo);

    let (mgr, project_id) = setup_manager_with_repo(&repo, tmp.path());
    mgr.store()
        .set_setup_local(
            &project_id,
            &SetupConfig {
                setup: vec!["sleep 0.3 && echo setup_ok > marker.txt".into()],
                wait_for_setup: true,
                ..Default::default()
            },
        )
        .unwrap();

    let created = mgr
        .create(make_create_params(
            &repo,
            "test -f marker.txt && echo AGENT_RAN > agent.txt && sleep 0.2",
            "wait-test",
            &project_id,
            "feat/wait",
        ))
        .unwrap();

    let info = created.info();
    let wt_path = info.worktree.as_ref().unwrap().path.clone();
    assert!(
        !wt_path.join("agent.txt").exists(),
        "agent must not start before setup"
    );

    tokio::time::sleep(Duration::from_millis(900)).await;
    assert_eq!(
        fs::read_to_string(wt_path.join("marker.txt")).unwrap(),
        "setup_ok\n"
    );
    assert_eq!(
        fs::read_to_string(wt_path.join("agent.txt")).unwrap(),
        "AGENT_RAN\n"
    );
}

#[tokio::test]
async fn skip_and_start_runs_agent_while_setup_continues() {
    let tmp = tempdir().unwrap();
    let repo = tmp.path().join("repo");
    fs::create_dir_all(&repo).unwrap();
    init_git_repo(&repo);

    let (mgr, project_id) = setup_manager_with_repo(&repo, tmp.path());
    mgr.store()
        .set_setup_local(
            &project_id,
            &SetupConfig {
                setup: vec!["sleep 0.5 && echo slow_done > slow.txt".into()],
                wait_for_setup: true,
                ..Default::default()
            },
        )
        .unwrap();

    let created = mgr
        .create(make_create_params(
            &repo,
            "echo SKIPPED_RAN > agent_early.txt && sleep 0.2",
            "skip-test",
            &project_id,
            "feat/skip",
        ))
        .unwrap();

    let info = created.info();
    let wt_path = info.worktree.as_ref().unwrap().path.clone();
    assert!(!wt_path.join("agent_early.txt").exists());

    mgr.setup_skip_and_start(SetupSessionParams {
        session_id: info.id.clone(),
    })
    .unwrap();

    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(
        fs::read_to_string(wt_path.join("agent_early.txt")).unwrap(),
        "SKIPPED_RAN\n"
    );
    assert!(
        !wt_path.join("slow.txt").exists(),
        "setup should still be running"
    );

    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(
        fs::read_to_string(wt_path.join("slow.txt")).unwrap(),
        "slow_done\n"
    );
}

#[tokio::test]
async fn untrusted_repo_steps_do_not_run() {
    let tmp = tempdir().unwrap();
    let repo = tmp.path().join("repo");
    fs::create_dir_all(repo.join(".pas")).unwrap();
    fs::write(
        repo.join(".pas").join("worktree.toml"),
        "setup = [\"echo pwned > pwned.txt\"]\n",
    )
    .unwrap();
    init_git_repo(&repo);

    let (mgr, project_id) = setup_manager_with_repo(&repo, tmp.path());
    let created = mgr
        .create(make_create_params(
            &repo,
            "sleep 0.2",
            "trust-test",
            &project_id,
            "feat/trust",
        ))
        .unwrap();

    let info = created.info();
    let wt_path = info.worktree.as_ref().unwrap().path.clone();
    let trust = info
        .setup
        .as_ref()
        .and_then(|s| s.trust_required.clone())
        .expect("trust_required must be set for untrusted repo");

    tokio::time::sleep(Duration::from_millis(250)).await;
    assert!(
        !wt_path.join("pwned.txt").exists(),
        "untrusted repo commands must not run"
    );

    mgr.setup_trust(SetupTrustParams {
        project_id,
        hash: trust.hash,
    })
    .unwrap();

    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(
        fs::read_to_string(wt_path.join("pwned.txt")).unwrap(),
        "pwned\n"
    );
}

#[tokio::test]
async fn teardown_blocks_worktree_remove_unless_forced() {
    let tmp = tempdir().unwrap();
    let repo = tmp.path().join("repo");
    fs::create_dir_all(&repo).unwrap();
    init_git_repo(&repo);

    let store = Store::open_in_memory().unwrap();
    let proj = store.add_project(&repo, Some("demo")).unwrap();
    store
        .set_setup_local(
            &proj.id,
            &SetupConfig {
                teardown: vec!["exit 3".into()],
                ..Default::default()
            },
        )
        .unwrap();

    let wt_root = tmp.path().join("worktrees");
    let wt = worktree::create(
        &store,
        Some(&wt_root),
        WorktreeCreateParams {
            project_id: proj.id.clone(),
            branch: Some("feat/td".into()),
            base: Some("main".into()),
            agent: None,
            title: None,
            remote: None,
        },
    )
    .unwrap();

    let err = worktree::remove_with_teardown(&store, &wt.id, false)
        .await
        .unwrap_err();
    let rpc_err = worktree::worktree_error_to_rpc(err);
    assert_eq!(rpc_err.code, ERR_WORKTREE_CONFIRM_REQUIRED);
    assert!(wt.path.exists());

    worktree::remove_with_teardown(&store, &wt.id, true)
        .await
        .unwrap();
    assert!(!wt.path.exists());
}
