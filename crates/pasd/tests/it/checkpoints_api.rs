use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use pas_core::protocol::{AgentKind, CheckpointStateDto, CreateParams, Mode, SessionState};
use pasd::manager::Manager;

fn init_temp_repo() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    run_git(p, &["init", "-b", "main"]);
    run_git(p, &["config", "user.email", "test@pas.local"]);
    run_git(p, &["config", "user.name", "Test"]);
    fs::write(p.join("app.txt"), "inicial\n").unwrap();
    run_git(p, &["add", "app.txt"]);
    run_git(p, &["commit", "-m", "init"]);
    dir
}

fn run_git(cwd: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(args)
        .current_dir(cwd)
        .output()
        .expect("git");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).to_string()
}

fn fake_agent_bin() -> String {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../target/debug/fake-agent")
        .to_string_lossy()
        .into_owned()
}

fn make_create_params(title: &str, cwd: &Path) -> CreateParams {
    CreateParams {
        title: Some(title.into()),
        cwd: cwd.to_path_buf(),
        command: vec![fake_agent_bin()],
        project_id: None,
        account_id: None,
        worktree: None,
        worktree_id: None,
        mode: Mode::Terminal,
        env: Default::default(),
        cols: 80,
        rows: 24,
        parent_id: None,
        auto_close: Default::default(),
    }
}

async fn wait_until<F>(mut pred: F)
where
    F: FnMut() -> bool,
{
    for _ in 0..100 {
        if pred() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("timeout esperando condición");
}

#[tokio::test]
async fn chat_turn_creates_before_and_after() {
    let repo = init_temp_repo();
    let p = repo.path();
    let mgr = Manager::new(200);

    mgr.capture_before_sync("chat-1", p, Some("Agregá exportación CSV"));
    fs::write(p.join("app.txt"), "con csv\n").unwrap();
    mgr.capture_after_sync("chat-1", p);

    let list = mgr.checkpoint_list("chat-1").unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].seq, 1);
    assert_eq!(list[0].label, "Agregá exportación CSV");
    assert_eq!(list[0].state, CheckpointStateDto::Ready);
    assert_eq!(list[0].files, 1);
}

#[tokio::test]
async fn hook_prompt_submit_creates_before_and_stop_creates_after() {
    let repo = init_temp_repo();
    let p = repo.path();
    let mgr = Manager::new(200);

    let info = mgr.create(make_create_params("term-hooks", p)).unwrap();

    mgr.apply_session_hook(
        &info.info().id,
        AgentKind::Claude,
        "UserPromptSubmit",
        Some("Corregí el test"),
    )
    .unwrap();
    wait_until(|| {
        mgr.checkpoint_list(&info.info().id)
            .map(|l| l.len() == 1)
            .unwrap_or(false)
    })
    .await;

    fs::write(p.join("app.txt"), "corregido\n").unwrap();
    mgr.apply_session_hook(&info.info().id, AgentKind::Claude, "Stop", None)
        .unwrap();
    wait_until(|| {
        mgr.checkpoint_list(&info.info().id)
            .map(|l| l.first().is_some_and(|c| c.files == 1))
            .unwrap_or(false)
    })
    .await;

    let list = mgr.checkpoint_list(&info.info().id).unwrap();
    assert_eq!(list[0].label, "Corregí el test");
    assert_eq!(list[0].state, CheckpointStateDto::Ready);

    let _ = mgr.kill(&info.info().id);
}

#[tokio::test]
async fn non_git_cwd_creates_nothing_and_reports_reason() {
    let dir = tempfile::tempdir().unwrap();
    let mgr = Manager::new(200);

    mgr.capture_before_sync("non-git", dir.path(), Some("Turno"));
    let list = mgr.checkpoint_list("non-git").unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].state, CheckpointStateDto::Unavailable);
    assert!(
        list[0]
            .reason
            .as_deref()
            .unwrap_or("")
            .contains("Deshacer necesita git en esta carpeta")
    );
}

#[tokio::test]
async fn restore_refused_when_other_session_running_same_repo() {
    let repo = init_temp_repo();
    let p = repo.path();
    let mgr = Manager::new(5000);

    // Sesión 1 (idle) captura un punto
    let s1 = mgr.create(make_create_params("ses-uno", p)).unwrap();
    mgr.capture_before_sync(&s1.info().id, p, Some("Turno 1"));
    fs::write(p.join("app.txt"), "cambio\n").unwrap();
    mgr.capture_after_sync(&s1.info().id, p);
    mgr.apply_session_hook(&s1.info().id, AgentKind::Claude, "Stop", None)
        .unwrap();

    // Sesión 2 (Running) sobre la misma carpeta
    let s2 = mgr
        .create(make_create_params("ses-dos-ocupada", p))
        .unwrap();
    mgr.apply_session_hook(&s2.info().id, AgentKind::Claude, "UserPromptSubmit", None)
        .unwrap();
    assert_eq!(
        mgr.get(&s2.info().id).unwrap().state(),
        SessionState::Running
    );

    let err = mgr.checkpoint_restore(&s1.info().id, 1).unwrap_err();
    assert!(err.message.contains("ses-dos-ocupada"));
    assert!(err.message.contains("está trabajando en esta carpeta"));

    let _ = mgr.kill(&s1.info().id);
    let _ = mgr.kill(&s2.info().id);
}

#[tokio::test]
async fn restore_refused_while_own_turn_running() {
    let repo = init_temp_repo();
    let p = repo.path();
    let mgr = Manager::new(5000);

    let s1 = mgr.create(make_create_params("ses-propia", p)).unwrap();
    mgr.capture_before_sync(&s1.info().id, p, Some("Turno 1"));
    fs::write(p.join("app.txt"), "cambio\n").unwrap();
    mgr.capture_after_sync(&s1.info().id, p);

    mgr.apply_session_hook(&s1.info().id, AgentKind::Claude, "UserPromptSubmit", None)
        .unwrap();
    assert_eq!(
        mgr.get(&s1.info().id).unwrap().state(),
        SessionState::Running
    );

    let err = mgr.checkpoint_restore(&s1.info().id, 1).unwrap_err();
    assert!(
        err.message
            .contains("Pará o esperá a que el agente termine el turno antes de deshacer.")
    );

    let _ = mgr.kill(&s1.info().id);
}

#[tokio::test]
async fn index_lock_gives_clear_error() {
    let repo = init_temp_repo();
    let p = repo.path();
    let mgr = Manager::new(200);

    mgr.capture_before_sync("s-lock", p, Some("Turno 1"));
    fs::write(p.join("app.txt"), "cambio\n").unwrap();
    mgr.capture_after_sync("s-lock", p);

    fs::write(p.join(".git/index.lock"), "").unwrap();
    let err = mgr.checkpoint_restore("s-lock", 1).unwrap_err();
    assert!(err.message.contains("index.lock"));
}

#[tokio::test]
async fn two_timeouts_pause_capture_5_min() {
    let repo = init_temp_repo();
    let p = repo.path();
    let mgr = Arc::clone(&Manager::new(200));

    let fake_dir = tempfile::tempdir().unwrap();
    let slow_git = fake_dir.path().join("slow-git");
    fs::write(&slow_git, "#!/usr/bin/env bash\nsleep 1\nexit 0\n").unwrap();
    fs::set_permissions(&slow_git, fs::Permissions::from_mode(0o755)).unwrap();
    mgr.set_checkpoint_git_for_test(slow_git, Duration::from_millis(80));

    mgr.capture_before_sync("s-to", p, Some("1"));
    assert!(!mgr.is_checkpoint_capture_paused("s-to"));
    mgr.capture_before_sync("s-to", p, Some("2"));
    assert!(mgr.is_checkpoint_capture_paused("s-to"));

    // Un tercer intento inmediato no agrega otro registro porque está pausado 5 min
    mgr.capture_before_sync("s-to", p, Some("3"));
    assert_eq!(mgr.checkpoint_list("s-to").unwrap().len(), 2);
}

#[tokio::test]
async fn refs_of_closed_session_pruned_after_7_days() {
    let repo = init_temp_repo();
    let p = repo.path();
    let mgr = Manager::new(200);

    mgr.capture_before_sync("s-closed", p, Some("Turno cerrado"));
    fs::write(p.join("app.txt"), "v2\n").unwrap();
    mgr.capture_after_sync("s-closed", p);
    mgr.mark_checkpoints_closed("s-closed");

    let now = pasd::quota::now_unix_secs() as u64;
    // Antes de 7 días no borra
    assert_eq!(mgr.prune_expired_checkpoints_at(now + 6 * 24 * 60 * 60), 0);

    // Después de 7 días borra las refs git y marca como pruned
    let pruned = mgr.prune_expired_checkpoints_at(now + 8 * 24 * 60 * 60);
    assert!(pruned >= 2);
    let refs = run_git(
        p,
        &[
            "for-each-ref",
            "--format=%(refname)",
            "refs/pas/checkpoints/s-closed",
        ],
    );
    assert!(refs.trim().is_empty());
    let list = mgr.checkpoint_list("s-closed").unwrap();
    assert_eq!(list[0].state, CheckpointStateDto::Pruned);
}
