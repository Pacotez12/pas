use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::Command;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use pas_core::protocol::{CreateParams, SessionState, WaitUntil};
use pasd::session::{Session, SessionError};

fn fake_agent_bin() -> PathBuf {
    static BIN: OnceLock<PathBuf> = OnceLock::new();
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
        target_dir.join("debug").join("fake-agent")
    })
    .clone()
}

fn params_for(cmd: Vec<String>) -> CreateParams {
    CreateParams {
        command: cmd,
        cwd: std::env::temp_dir(),
        title: Some("test".into()),
        env: BTreeMap::new(),
        cols: 120,
        rows: 40,
        project_id: None,
        account_id: None,
        mode: pas_core::protocol::Mode::Terminal,
        worktree: None,
        worktree_id: None,
        parent_id: None,
        auto_close: false,
    }
}

#[tokio::test]
async fn spawn_and_read_banner() {
    let bin = fake_agent_bin().to_string_lossy().into_owned();
    let s = Session::spawn("s1".into(), params_for(vec![bin]), 200).unwrap();

    let st = s
        .wait(WaitUntil::Idle, Duration::from_secs(5))
        .await
        .unwrap();
    assert_eq!(st, SessionState::Idle);
    assert!(s.read(None).contains("fake-agent listo"));
    s.kill();
}

#[tokio::test]
async fn send_echo_utf8() {
    let bin = fake_agent_bin().to_string_lossy().into_owned();
    let s = Session::spawn("s2".into(), params_for(vec![bin]), 200).unwrap();
    s.wait(WaitUntil::Idle, Duration::from_secs(5))
        .await
        .unwrap();

    s.send("echo canción ñandú", true).await.unwrap();
    s.wait(WaitUntil::Idle, Duration::from_secs(5))
        .await
        .unwrap();

    let out = s.read(Some(3));
    assert!(out.contains("canción ñandú"), "salida inesperada: {out:?}");
    s.kill();
}

#[tokio::test]
async fn exit_code_reported() {
    let bin = fake_agent_bin().to_string_lossy().into_owned();
    let s = Session::spawn("s3".into(), params_for(vec![bin]), 200).unwrap();
    s.wait(WaitUntil::Idle, Duration::from_secs(5))
        .await
        .unwrap();

    s.send("exit 3", true).await.unwrap();
    let st = s
        .wait(WaitUntil::Exited, Duration::from_secs(5))
        .await
        .unwrap();
    assert_eq!(st, SessionState::Exited { code: Some(3) });
}

#[tokio::test]
async fn spawn_missing_command() {
    let err = Session::spawn(
        "s4".into(),
        params_for(vec!["no-existe-pas-xyz".into()]),
        200,
    )
    .unwrap_err();

    assert!(matches!(err, SessionError::Spawn { .. }));
    assert!(err.to_string().contains("no-existe-pas-xyz"));
}

#[tokio::test]
async fn flood_is_bounded() {
    let bin = fake_agent_bin().to_string_lossy().into_owned();
    let s = Session::spawn("s5".into(), params_for(vec![bin]), 200).unwrap();
    s.wait(WaitUntil::Idle, Duration::from_secs(5))
        .await
        .unwrap();

    s.send("flood 200000", true).await.unwrap();
    s.wait(WaitUntil::Idle, Duration::from_secs(60))
        .await
        .unwrap();

    let t0 = Instant::now();
    let out = s.read(Some(5));
    let elapsed = t0.elapsed();
    assert!(elapsed < Duration::from_secs(1), "read tardó {elapsed:?}");
    assert!(out.contains("línea 200000"), "salida: {out:?}");
    s.kill();
}

#[tokio::test]
async fn wait_timeout() {
    let bin = fake_agent_bin().to_string_lossy().into_owned();
    let s = Session::spawn("s6".into(), params_for(vec![bin]), 200).unwrap();
    s.wait(WaitUntil::Idle, Duration::from_secs(5))
        .await
        .unwrap();

    s.send("sleep 3000", true).await.unwrap();
    let err = s
        .wait(WaitUntil::Exited, Duration::from_millis(500))
        .await
        .unwrap_err();
    assert!(matches!(err, SessionError::Timeout { .. }));
    assert!(
        err.to_string().contains("0.5 s"),
        "mensaje inesperado: {err}"
    );
    s.kill();
}

#[tokio::test]
async fn strips_inherited_agent_env_but_keeps_explicit() {
    if std::env::var_os("PAS_ENV_TEST_CHILD").is_none() {
        let status = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "strips_inherited_agent_env_but_keeps_explicit"])
            .env("PAS_ENV_TEST_CHILD", "1")
            .env("CLAUDECODE", "1")
            .env("CLAUDE_CODE_CHILD_SESSION", "yes")
            .env("ORCA_SESSION", "1")
            .status()
            .unwrap();
        assert!(status.success());
        return;
    }

    let bin = fake_agent_bin().to_string_lossy().into_owned();
    let mut params = params_for(vec![bin]);
    params
        .env
        .insert("CLAUDE_CODE_EXPLICIT".into(), "respetada".into());

    let s = Session::spawn("s7".into(), params, 200).unwrap();
    s.wait(WaitUntil::Idle, Duration::from_secs(5))
        .await
        .unwrap();

    for (var, expected) in [
        ("CLAUDECODE", "(vacío)"),
        ("CLAUDE_CODE_CHILD_SESSION", "(vacío)"),
        ("ORCA_SESSION", "(vacío)"),
        ("CLAUDE_CODE_EXPLICIT", "respetada"),
    ] {
        s.send(&format!("env {var}"), true).await.unwrap();
        s.wait(WaitUntil::Idle, Duration::from_secs(5))
            .await
            .unwrap();
        let out = s.read(Some(3));
        assert!(
            out.contains(expected),
            "para {var} esperaba {expected:?}, salió: {out:?}"
        );
    }
    s.kill();
}

#[tokio::test]
async fn read_lines_skips_whitespace_only_lines() {
    let s = Session::spawn(
        "s8".into(),
        params_for(vec![
            "sh".into(),
            "-c".into(),
            "printf 'linea-real\\n     \\n   \\n     \\n'".into(),
        ]),
        200,
    )
    .unwrap();
    s.wait(WaitUntil::Exited, Duration::from_secs(5))
        .await
        .unwrap();

    let out = s.read(Some(2));
    assert!(
        out.contains("linea-real"),
        "esperaba 'linea-real' en las últimas 2 líneas no vacías, salió: {out:?}"
    );
}

#[tokio::test]
async fn state_changed_at_starts_at_created_and_moves_on_change() {
    let bin = fake_agent_bin().to_string_lossy().into_owned();
    let s = Session::spawn("s-state-ts".into(), params_for(vec![bin]), 200).unwrap();

    let initial = s.info();
    assert_eq!(initial.state, SessionState::Running);
    assert_eq!(initial.state_changed_at, initial.created_at * 1000);

    let st = s
        .wait(WaitUntil::Idle, Duration::from_secs(5))
        .await
        .unwrap();
    assert_eq!(st, SessionState::Idle);

    let after_idle = s.info();
    assert!(
        after_idle.state_changed_at > initial.state_changed_at,
        "esperaba que state_changed_at avance al pasar a Idle: initial={}, after_idle={}",
        initial.state_changed_at,
        after_idle.state_changed_at
    );
    s.kill();
}

fn init_git_repo(dir: &std::path::Path, branch: &str) {
    let run = |args: &[&str]| {
        let out = Command::new("git")
            .args(args)
            .current_dir(dir)
            .output()
            .expect("falló ejecutar git");
        assert!(
            out.status.success(),
            "git {:?} falló: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    };
    run(&["init", "-b", branch]);
    run(&["config", "user.email", "test@example.com"]);
    run(&["config", "user.name", "Test"]);
    std::fs::write(dir.join("README.md"), "hola\n").unwrap();
    run(&["add", "README.md"]);
    run(&["commit", "-m", "init"]);
}

#[tokio::test]
async fn session_info_includes_current_branch_without_worktree() {
    let dir = tempfile::tempdir().unwrap();
    init_git_repo(dir.path(), "rama-checkout");

    let mut params = params_for(vec!["sh".into(), "-c".into(), "sleep 1".into()]);
    params.cwd = dir.path().to_path_buf();
    let s = Session::spawn("s-branch".into(), params, 200).unwrap();
    let info = s.info();
    assert!(info.worktree.is_none());
    assert_eq!(info.branch.as_deref(), Some("rama-checkout"));
    s.kill();
}

#[tokio::test]
async fn session_info_branch_is_none_for_non_git_or_detached() {
    let plain_dir = tempfile::tempdir().unwrap();
    let mut p1 = params_for(vec!["sh".into(), "-c".into(), "sleep 1".into()]);
    p1.cwd = plain_dir.path().to_path_buf();
    let s1 = Session::spawn("s-nogit".into(), p1, 200).unwrap();
    assert_eq!(s1.info().branch, None);
    s1.kill();

    let git_dir = tempfile::tempdir().unwrap();
    init_git_repo(git_dir.path(), "main");
    let detach = Command::new("git")
        .args(["checkout", "--detach", "HEAD"])
        .current_dir(git_dir.path())
        .output()
        .unwrap();
    assert!(detach.status.success());

    let mut p2 = params_for(vec!["sh".into(), "-c".into(), "sleep 1".into()]);
    p2.cwd = git_dir.path().to_path_buf();
    let s2 = Session::spawn("s-detached".into(), p2, 200).unwrap();
    assert_eq!(s2.info().branch, None);
    s2.kill();
}

#[tokio::test]
async fn last_line_is_last_non_empty_screen_line() {
    let mut params = params_for(vec![
        "sh".into(),
        "-c".into(),
        "printf 'uno\\ndos\\ntres\\n\\n'; sleep 1".into(),
    ]);
    params.cwd = std::env::temp_dir();
    let s = Session::spawn("s-last-line".into(), params, 200).unwrap();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    loop {
        if s.info().last_line.as_deref() == Some("tres") {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "expected last_line 'tres', got {:?}",
            s.info().last_line
        );
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    s.kill();
}

#[tokio::test]
async fn last_line_strips_ansi_and_truncates_200() {
    let long = "x".repeat(250);
    let cmd = format!("printf '\\033[31m{long}\\033[0m\\n'; sleep 1");
    let mut params = params_for(vec!["sh".into(), "-c".into(), cmd]);
    params.cwd = std::env::temp_dir();
    let s = Session::spawn("s-ansi".into(), params, 200).unwrap();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    loop {
        if let Some(line) = s.info().last_line {
            assert!(!line.contains('\x1b'), "ANSI escape leaked: {line:?}");
            assert!(
                line.chars().count() <= 200,
                "expected <= 200 chars, got {}",
                line.chars().count()
            );
            assert!(line.starts_with("xxxx"));
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "last_line did not populate"
        );
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    s.kill();
}

#[tokio::test]
async fn waiting_summary_set_on_waiting_and_cleared_on_running() {
    let mut params = params_for(vec![
        "sh".into(),
        "-c".into(),
        "printf '¿Confirmás?\\n'; sleep 2".into(),
    ]);
    params.cwd = std::env::temp_dir();
    let s = Session::spawn("s-wait-sum".into(), params, 200).unwrap();
    tokio::time::sleep(Duration::from_millis(120)).await;

    s.apply_hook(pas_core::protocol::AgentKind::Claude, "PermissionRequest");
    let info_wait = s.info();
    assert_eq!(info_wait.state, SessionState::Waiting);
    assert!(info_wait.waiting_summary.is_some());

    s.apply_hook(pas_core::protocol::AgentKind::Claude, "UserPromptSubmit");
    let info_run = s.info();
    assert_eq!(info_run.state, SessionState::Running);
    assert_eq!(info_run.waiting_summary, None);
    s.kill();
}

#[tokio::test]
async fn last_line_updates_at_most_once_per_second() {
    let mgr = pasd::manager::Manager::new(200);
    let mut events_rx = mgr.subscribe_events();
    let mut params = params_for(vec![
        "sh".into(),
        "-c".into(),
        "i=1; while [ $i -le 500 ]; do printf \"line-$i\\n\"; i=$((i+1)); done; sleep 1".into(),
    ]);
    params.cwd = std::env::temp_dir();
    let s = mgr.create(params).unwrap();
    let sid = s.info().id;

    tokio::time::sleep(Duration::from_millis(800)).await;

    let mut line_events = 0usize;
    while let Ok(notif) = events_rx.try_recv() {
        if notif.method == pas_core::protocol::EVENT_SESSION_STATE
            && notif.params.get("id").and_then(|v| v.as_str()) == Some(&sid)
            && notif.params.get("last_line").is_some_and(|v| !v.is_null())
        {
            line_events += 1;
        }
    }
    assert!(
        line_events <= 2,
        "expected <= 2 throttled last_line events in 800ms, got {line_events}"
    );
    let _ = mgr.kill(&sid);
}

#[tokio::test]
async fn chat_sessions_have_no_last_line() {
    let mut params = params_for(vec!["cat".into()]);
    params.mode = pas_core::protocol::Mode::Chat;
    params.cwd = std::env::temp_dir();
    let s = Session::spawn("s-chat-noline".into(), params, 200).unwrap();
    assert_eq!(s.info().last_line, None);
    s.kill();
}

// pasd suele arrancar sin TERM (lanzado desde el escritorio): sin TERM los
// programas de la terminal apagan los colores y todo se ve en blanco y negro.
#[tokio::test]
async fn terminal_gets_color_env_even_if_pasd_has_no_term() {
    if std::env::var_os("PAS_TERM_TEST_CHILD").is_none() {
        let status = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "terminal_gets_color_env_even_if_pasd_has_no_term",
            ])
            .env("PAS_TERM_TEST_CHILD", "1")
            .env_remove("TERM")
            .env_remove("COLORTERM")
            .status()
            .unwrap();
        assert!(status.success());
        return;
    }

    let bin = fake_agent_bin().to_string_lossy().into_owned();
    let s = Session::spawn("s-term".into(), params_for(vec![bin.clone()]), 200).unwrap();
    s.wait(WaitUntil::Idle, Duration::from_secs(5))
        .await
        .unwrap();
    for (var, expected) in [("TERM", "xterm-256color"), ("COLORTERM", "truecolor")] {
        s.send(&format!("env {var}"), true).await.unwrap();
        s.wait(WaitUntil::Idle, Duration::from_secs(5))
            .await
            .unwrap();
        let out = s.read(Some(3));
        assert!(
            out.contains(expected),
            "para {var} esperaba {expected:?}, salió: {out:?}"
        );
    }
    s.kill();

    // Un TERM explícito de la sesión manda sobre el valor por defecto.
    let mut params = params_for(vec![bin]);
    params.env.insert("TERM".into(), "screen-256color".into());
    let s = Session::spawn("s-term2".into(), params, 200).unwrap();
    s.wait(WaitUntil::Idle, Duration::from_secs(5))
        .await
        .unwrap();
    s.send("env TERM", true).await.unwrap();
    s.wait(WaitUntil::Idle, Duration::from_secs(5))
        .await
        .unwrap();
    let out = s.read(Some(3));
    assert!(
        out.contains("screen-256color"),
        "TERM explícito pisado: {out:?}"
    );
    s.kill();
}

// La pantalla guardada de una sesión interrumpida es el flujo crudo del
// agente (posiciones absolutas, pantalla alternativa, modos de mouse). Si se
// reproduce en otro ancho queda desarmada; hay que guardarla ya dibujada,
// línea por línea, sin secuencias de control de modo.
#[test]
fn render_history_turns_tui_stream_into_plain_lines() {
    let raw = b"\x1b[?1049h\x1b[2J\x1b[H\x1b[?1000h\x1b[?1003h\x1b[?2004h\
\x1b[3GEse\x1b[7Gera\x1b[11Gel\x1b[14Gbug\r\n\x1b[2C\x1b[1B\x1b[31mCausa\x1b[0m:\x1b[10Gmouse";
    let out = pasd::session::render_terminal_history(raw, 130, 40);
    let text = String::from_utf8_lossy(&out);
    let plain = String::from_utf8(strip_ansi(&out)).unwrap();
    assert!(
        plain.contains("  Ese era el bug"),
        "líneas mal armadas: {plain:?}"
    );
    assert!(
        plain.contains("  Causa: mouse"),
        "segunda línea mal armada: {plain:?}"
    );
    for modo in ["\x1b[?1049h", "\x1b[?1000h", "\x1b[?1003h", "\x1b[?2004h"] {
        assert!(!text.contains(modo), "quedó un modo de terminal {modo:?}");
    }
    assert!(
        text.contains("\x1b[31m") || text.contains(";31m"),
        "perdió el color: {text:?}"
    );
    assert!(
        !plain.ends_with("\r\n\r\n"),
        "no debe dejar filas vacías al final"
    );
    // Volver a dibujar lo ya dibujado no lo cambia (se guarda de nuevo al cerrar).
    assert_eq!(pasd::session::render_terminal_history(&out, 130, 40), out);
}

fn strip_ansi(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == 0x1b && i + 1 < bytes.len() && bytes[i + 1] == b'[' {
            i += 2;
            while i < bytes.len() && !(0x40..=0x7e).contains(&bytes[i]) {
                i += 1;
            }
            i += 1;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    out
}

#[test]
fn render_history_keeps_soft_wrapped_line_whole() {
    // Una línea que la terminal partió por ancho tiene que volver como una sola,
    // así al agrandar la ventana se ve entera y no partida en dos.
    let line = format!("{} FIN-LARGA", "0".repeat(150));
    let raw = format!("{line}\r\nLISTO\r\n");
    let out = pasd::session::render_terminal_history(raw.as_bytes(), 100, 50);
    let text = String::from_utf8(strip_ansi(&out)).unwrap();
    assert_eq!(text, format!("{line}\r\nLISTO"));
}
