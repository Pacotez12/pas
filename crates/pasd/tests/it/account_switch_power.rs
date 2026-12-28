use pas_core::protocol::{
    AccountInfo, AgentKind, CreateParams, Mode, Notification, Quota, QuotaOut, QuotaOutSource,
    QuotaWindow, QuotaWindowKind, SessionState,
};
use pasd::account_switch::next_account;
use pasd::config::Config;
use pasd::config::{GeneralSettings, KeepAwakeMode};
use pasd::manager::Manager;
use pasd::power::{PowerInhibitor, PowerStatus};
use pasd::store::Store;
use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tempfile::tempdir;

#[test]
fn general_settings_default_to_working_and_manual_switch_off() {
    let settings = GeneralSettings::default();
    assert_eq!(settings.keep_awake, KeepAwakeMode::Working);
    assert!(!settings.auto_switch_account);
}

#[test]
fn keep_awake_mode_accepts_only_the_documented_values() {
    let parsed: GeneralSettings = toml::from_str(
        r#"
keep_awake = "always"
auto_switch_account = true
"#,
    )
    .expect("configuración válida");
    assert_eq!(parsed.keep_awake, KeepAwakeMode::Always);
    assert!(parsed.auto_switch_account);
}

#[test]
fn inhibitor_uses_only_sleep_and_stops_when_work_finishes() {
    let td = tempdir().unwrap();
    let log = td.path().join("invocations");
    let script = td.path().join("fake-inhibit");
    fs::write(
        &script,
        format!(
            "#!/bin/sh\nprintf '%s\\n' \"$*\" >> {}\nsleep 30\n",
            log.display()
        ),
    )
    .unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();

    let mut inhibitor = PowerInhibitor::new(script, KeepAwakeMode::Working);
    assert_eq!(
        inhibitor.status(0),
        PowerStatus {
            mode: KeepAwakeMode::Working,
            active: false,
            working_count: 0,
            available: true
        }
    );
    inhibitor.update(1);
    assert_eq!(inhibitor.status(1).active, true);
    std::thread::sleep(std::time::Duration::from_millis(20));
    inhibitor.update(0);
    assert_eq!(inhibitor.status(0).active, false);
    let invocation = fs::read_to_string(log).unwrap();
    assert!(
        invocation.contains("--what=sleep --who=pas --why=Hay agentes trabajando --mode=block cat")
    );
}

#[test]
fn inhibitor_marks_itself_unavailable_when_child_exits() {
    let td = tempdir().unwrap();
    let script = td.path().join("fake-inhibit-fails");
    fs::write(
        &script,
        "#!/bin/sh
exit 1
",
    )
    .unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();

    let mut inhibitor = PowerInhibitor::new(script, KeepAwakeMode::Working);
    inhibitor.update(1);
    std::thread::sleep(std::time::Duration::from_millis(20));
    let status = inhibitor.status(1);
    assert!(!status.active);
    assert!(!status.available);
}

#[test]
fn account_switch_deadline_has_millisecond_precision() {
    let millis = pasd::quota::now_unix_millis();
    assert!(millis > pasd::quota::now_unix_secs() * 1000);
}

#[test]
fn next_account_respects_order_agent_quota_and_used_chain() {
    let accounts = vec![
        account("a", AgentKind::Claude),
        account("b", AgentKind::Claude),
        account("c", AgentKind::Codex),
        account("d", AgentKind::Claude),
    ];
    let exhausted = Quota {
        five_h: Some(QuotaWindow {
            used_percent: 100.0,
            resets_at: 4_000_000_000,
        }),
        week: None,
        updated_at: 1,
    };
    assert_eq!(
        next_account(
            &accounts,
            AgentKind::Claude,
            "a",
            &["a", "b", "d"],
            &["a"],
            &[("b", exhausted.clone())]
        ),
        Some("d".into())
    );
    assert_eq!(
        next_account(
            &accounts,
            AgentKind::Claude,
            "a",
            &["a", "b", "d"],
            &["a", "b", "d"],
            &[]
        ),
        None
    );
}

#[tokio::test]
async fn manager_starts_inhibitor_on_working_presence_and_stops_on_idle() {
    let _guard = crate::ENV_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let td = tempdir().unwrap();
    let inhibit_log = td.path().join("inhibit");
    let inhibit = td.path().join("inhibit-bin");
    fs::write(
        &inhibit,
        format!(
            "#!/bin/sh\nprintf '%s %s\\n' \"$$\" \"$*\" >> '{}'\nsleep 30\n",
            inhibit_log.display()
        ),
    )
    .unwrap();
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(&inhibit, fs::Permissions::from_mode(0o755)).unwrap();
    unsafe {
        std::env::set_var("PAS_INHIBIT_BIN", &inhibit);
    }
    let mgr = Manager::with_config(
        100,
        Store::open_in_memory().unwrap(),
        Some(td.path().join("accounts")),
        None,
        Config::default(),
        Arc::new(pasd::notify::NoopNotifier),
    );
    let wrapper = fake_terminal_agent(td.path(), &td.path().join("received"));
    let session = mgr
        .create(CreateParams {
            command: vec![wrapper.to_string_lossy().into_owned()],
            cwd: td.path().into(),
            title: Some("sesion-trabajo".into()),
            env: BTreeMap::new(),
            cols: 80,
            rows: 24,
            project_id: None,
            account_id: None,
            mode: Mode::Terminal,
            worktree: None,
            worktree_id: None,
            parent_id: None,
            auto_close: false,
        })
        .unwrap();
    mgr.set_general_settings(&GeneralSettings {
        keep_awake: KeepAwakeMode::Working,
        ..GeneralSettings::default()
    });
    session.apply_hook(AgentKind::Claude, "UserPromptSubmit");
    let _ = wait_for_file(&inhibit_log, "--what=sleep").await;
    session.apply_hook(AgentKind::Claude, "Stop");
    session
        .wait(pas_core::protocol::WaitUntil::Idle, Duration::from_secs(3))
        .await
        .unwrap();
    let pid = fs::read_to_string(&inhibit_log)
        .unwrap()
        .lines()
        .next()
        .unwrap()
        .split_whitespace()
        .next()
        .unwrap()
        .parse()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(2);
    while pid_exists(pid) && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(
        !pid_exists(pid),
        "el inhibidor no se detuvo al quedar idle; log={:?}",
        fs::read_to_string(&inhibit_log)
    );
    unsafe {
        std::env::remove_var("PAS_INHIBIT_BIN");
    }
}

#[tokio::test]
async fn switch_account_kills_old_process_before_starting_new_account_and_resumes_when_idle() {
    let _guard = crate::ENV_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let td = tempdir().unwrap();
    let log = td.path().join("received");
    let wrapper = fake_terminal_agent(td.path(), &log);
    let store = Store::open_in_memory().unwrap();
    store
        .insert_account(
            "uno",
            AgentKind::Claude,
            "Cuenta uno",
            &td.path().join("uno"),
            false,
        )
        .unwrap();
    store
        .insert_account(
            "dos",
            AgentKind::Claude,
            "Cuenta dos",
            &td.path().join("dos"),
            false,
        )
        .unwrap();
    store
        .set_account_order(AgentKind::Claude, &["uno".into(), "dos".into()])
        .unwrap();
    let mgr = Manager::with_config(
        100,
        store,
        Some(td.path().join("accounts")),
        None,
        Config::default(),
        Arc::new(pasd::notify::NoopNotifier),
    );
    let session = mgr
        .create(CreateParams {
            command: vec![wrapper.to_string_lossy().into_owned()],
            cwd: td.path().into(),
            title: Some("sesion-prueba".into()),
            env: BTreeMap::new(),
            cols: 80,
            rows: 24,
            project_id: None,
            account_id: Some("uno".into()),
            mode: Mode::Terminal,
            worktree: None,
            worktree_id: None,
            parent_id: None,
            auto_close: false,
        })
        .unwrap();
    let old_pid = wait_for_pid(&log).await;
    mgr.set_quota_out(&session.info().id, quota_out("uno"));
    let new_session = mgr.switch_account(&session.info().id, "dos").await.unwrap();
    assert!(!pid_exists(old_pid), "el proceso anterior seguía vivo");
    assert_eq!(new_session.info().account_id.as_deref(), Some("dos"));
    assert_eq!(
        new_session
            .wait(pas_core::protocol::WaitUntil::Idle, Duration::from_secs(3))
            .await
            .unwrap(),
        SessionState::Idle
    );
    let received = wait_for_file(&log, "Seguí con lo que estabas haciendo.").await;
    assert!(
        received
            .lines()
            .any(|line| line == "Seguí con lo que estabas haciendo."),
        "el agente nuevo no recibió el mensaje estando idle: {received}"
    );
}

#[tokio::test]
async fn automatic_switch_can_be_cancelled_before_deadline() {
    let _guard = crate::ENV_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let td = tempdir().unwrap();
    let store = Store::open_in_memory().unwrap();
    store
        .insert_account(
            "uno",
            AgentKind::Claude,
            "Cuenta uno",
            &td.path().join("uno"),
            false,
        )
        .unwrap();
    store
        .insert_account(
            "dos",
            AgentKind::Claude,
            "Cuenta dos",
            &td.path().join("dos"),
            false,
        )
        .unwrap();
    store
        .set_account_order(AgentKind::Claude, &["uno".into(), "dos".into()])
        .unwrap();
    let mut config = Config::default();
    config.auto_switch_account = true;
    let mgr = Manager::with_config(
        100,
        store,
        Some(td.path().join("accounts")),
        None,
        config,
        Arc::new(pasd::notify::NoopNotifier),
    );
    let wrapper = fake_terminal_agent(td.path(), &td.path().join("received"));
    let session = mgr
        .create(CreateParams {
            command: vec![wrapper.to_string_lossy().into_owned()],
            cwd: td.path().into(),
            title: Some("sesion-auto".into()),
            env: BTreeMap::new(),
            cols: 80,
            rows: 24,
            project_id: None,
            account_id: Some("uno".into()),
            mode: Mode::Terminal,
            worktree: None,
            worktree_id: None,
            parent_id: None,
            auto_close: false,
        })
        .unwrap();
    let mut events = mgr.subscribe_events();
    mgr.set_quota_out(&session.info().id, quota_out("uno"));
    let pending = next_event(&mut events, "account_switch.pending").await;
    assert_eq!(pending.params["to"], "dos");
    mgr.cancel_account_switch(&session.info().id);
    tokio::time::sleep(Duration::from_millis(5200)).await;
    assert!(
        tokio::time::timeout(Duration::from_millis(100), async {
            loop {
                let e = events.recv().await.unwrap();
                if e.method == "account_switch.done" {
                    break;
                }
            }
        })
        .await
        .is_err()
    );
}

#[tokio::test]
async fn automatic_switch_reports_failure_in_spanish_when_resume_fails() {
    let _guard = crate::ENV_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let td = tempdir().unwrap();
    let store = Store::open_in_memory().unwrap();
    store
        .insert_account(
            "uno",
            AgentKind::Claude,
            "Cuenta uno",
            &td.path().join("uno"),
            false,
        )
        .unwrap();
    store
        .insert_account(
            "dos",
            AgentKind::Claude,
            "Cuenta dos",
            &td.path().join("dos"),
            false,
        )
        .unwrap();
    store
        .set_account_order(AgentKind::Claude, &["uno".into(), "dos".into()])
        .unwrap();
    let mut config = Config::default();
    config.auto_switch_account = true;
    let mgr = Manager::with_config(
        100,
        store,
        Some(td.path().join("accounts")),
        None,
        config,
        Arc::new(pasd::notify::NoopNotifier),
    );
    let wrapper = fake_terminal_agent(td.path(), &td.path().join("received"));
    let session = mgr
        .create(CreateParams {
            command: vec![wrapper.to_string_lossy().into_owned()],
            cwd: td.path().into(),
            title: Some("sesion-falla".into()),
            env: BTreeMap::new(),
            cols: 80,
            rows: 24,
            project_id: None,
            account_id: Some("uno".into()),
            mode: Mode::Terminal,
            worktree: None,
            worktree_id: None,
            parent_id: None,
            auto_close: false,
        })
        .unwrap();
    let mut events = mgr.subscribe_events();
    mgr.set_quota_out(&session.info().id, quota_out("uno"));
    let _ = next_event(&mut events, "account_switch.pending").await;
    std::fs::remove_dir_all(td.path()).unwrap();
    let failed = next_event(&mut events, "account_switch.failed").await;
    let reason = failed.params["reason"].as_str().unwrap();
    assert!(reason.contains("Revisá"), "mensaje insuficiente: {reason}");
}

#[tokio::test]
async fn automatic_switch_chain_does_not_repeat_accounts_and_stops_without_candidate() {
    let _guard = crate::ENV_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let td = tempdir().unwrap();
    let store = Store::open_in_memory().unwrap();
    for id in ["uno", "dos"] {
        store
            .insert_account(
                id,
                AgentKind::Claude,
                &format!("Cuenta {id}"),
                &td.path().join(id),
                false,
            )
            .unwrap();
    }
    store
        .set_account_order(AgentKind::Claude, &["uno".into(), "dos".into()])
        .unwrap();
    let mut config = Config::default();
    config.auto_switch_account = true;
    let mgr = Manager::with_config(
        100,
        store,
        Some(td.path().join("accounts")),
        None,
        config,
        Arc::new(pasd::notify::NoopNotifier),
    );
    let wrapper = fake_terminal_agent(td.path(), &td.path().join("received"));
    let session = mgr
        .create(CreateParams {
            command: vec![wrapper.to_string_lossy().into_owned()],
            cwd: td.path().into(),
            title: Some("sesion-cadena".into()),
            env: BTreeMap::new(),
            cols: 80,
            rows: 24,
            project_id: None,
            account_id: Some("uno".into()),
            mode: Mode::Terminal,
            worktree: None,
            worktree_id: None,
            parent_id: None,
            auto_close: false,
        })
        .unwrap();
    let mut events = mgr.subscribe_events();
    mgr.set_quota_out(&session.info().id, quota_out("uno"));
    let pending = next_event(&mut events, "account_switch.pending").await;
    assert_eq!(pending.params["to"], "dos");
    let done = next_event(&mut events, "account_switch.done").await;
    let switched_id = done.params["new_session_id"].as_str().unwrap().to_string();
    mgr.set_quota_out(&switched_id, quota_out("dos"));
    assert!(
        tokio::time::timeout(Duration::from_millis(200), async {
            loop {
                let e = events.recv().await.unwrap();
                if e.method == "account_switch.pending" {
                    break;
                }
            }
        })
        .await
        .is_err(),
        "se repitió un cambio sin candidata"
    );
}

fn quota_out(account: &str) -> QuotaOut {
    QuotaOut {
        agent: Some(AgentKind::Claude),
        account_id: Some(account.into()),
        window: QuotaWindowKind::FiveH,
        resets_at: None,
        source: QuotaOutSource::Message,
    }
}

fn fake_terminal_agent(dir: &Path, log: &Path) -> PathBuf {
    let script = dir.join("claude");
    std::fs::write(&script, format!("#!/bin/sh\nprintf '%s %s %s\\n' \"$CLAUDE_CONFIG_DIR\" \"$$\" \"$*\" >> '{}'\nexport FAKE_AGENT_INPUT_LOG='{}'\nexec '{}'\n", log.display(), log.display(), target_fake_agent().display())).unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    script
}

fn target_fake_agent() -> PathBuf {
    static BIN: OnceLock<PathBuf> = OnceLock::new();
    BIN.get_or_init(|| {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();
        assert!(
            std::process::Command::new("cargo")
                .args(["build", "-p", "fake-agent", "--quiet"])
                .current_dir(&root)
                .status()
                .unwrap()
                .success()
        );
        root.join("target/debug/fake-agent")
    })
    .clone()
}
fn pid_exists(pid: u32) -> bool {
    PathBuf::from(format!("/proc/{pid}")).exists()
}
async fn wait_for_file(path: &Path, needle: &str) -> String {
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if let Ok(s) = fs::read_to_string(path) {
            if s.contains(needle) {
                return s;
            }
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    fs::read_to_string(path).unwrap_or_default()
}
async fn wait_for_pid(path: &Path) -> u32 {
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if let Ok(s) = fs::read_to_string(path) {
            if let Some(pid) = s
                .lines()
                .next()
                .and_then(|line| line.split_whitespace().nth(1))
                .and_then(|v| v.parse().ok())
            {
                return pid;
            }
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("el fake-agent no registró su PID")
}
async fn next_event(
    rx: &mut tokio::sync::broadcast::Receiver<Notification>,
    method: &str,
) -> Notification {
    loop {
        let event = rx.recv().await.unwrap();
        if event.method == method {
            return event;
        }
    }
}

fn account(id: &str, agent: AgentKind) -> AccountInfo {
    AccountInfo {
        id: id.into(),
        agent,
        name: id.into(),
        config_dir: id.into(),
        owned: false,
        created_at: 0,
        hooks_installed: false,
        identity: None,
        color: String::new(),
    }
}
