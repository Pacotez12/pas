use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use pas_core::protocol::AgentKind;
use pasd::agents_version::{AgentBins, open_sessions_warning, read_versions, run_agent_update};

#[test]
fn version_check_has_a_timeout() {
    let td = tempfile::tempdir().unwrap();
    let bin = td.path().join("slow");
    std::fs::write(&bin, "#!/bin/sh\nsleep 10\necho 1.0.0\n").unwrap();
    use std::os::unix::fs::PermissionsExt;
    let mut perms = std::fs::metadata(&bin).unwrap().permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&bin, perms).unwrap();
    let started = std::time::Instant::now();
    assert!(pasd::agents_version::read_agent_version(&bin).is_err());
    assert!(started.elapsed() < std::time::Duration::from_secs(7));
}
use tempfile::tempdir;

fn write_fake_bin(dir: &Path, name: &str, script: &str) -> PathBuf {
    let p = dir.join(name);
    fs::write(&p, script).unwrap();
    let mut perms = fs::metadata(&p).unwrap().permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&p, perms).unwrap();
    p
}

#[test]
fn parses_versions_three_agents() {
    let dir = tempdir().unwrap();
    let claude = write_fake_bin(
        dir.path(),
        "claude",
        "#!/bin/sh\necho '2.1.337 (Claude Code)'\n",
    );
    let codex = write_fake_bin(dir.path(), "codex", "#!/bin/sh\necho 'codex-cli 0.174.0'\n");
    let agy = write_fake_bin(dir.path(), "agy", "#!/bin/sh\necho 'agy 1.5.25'\n");

    let bins = AgentBins { claude, codex, agy };
    let list = read_versions(&bins, &[]);
    assert_eq!(list.len(), 3);
    assert_eq!(list[0].version.as_deref(), Some("2.1.337"));
    assert_eq!(list[1].version.as_deref(), Some("0.174.0"));
    assert_eq!(list[2].version.as_deref(), Some("1.5.25"));
}

#[tokio::test]
async fn no_background_checks() {
    let dir = tempdir().unwrap();
    let counter = dir.path().join("count.txt");
    let script = format!(
        "#!/bin/sh\necho 1 >> '{}'\necho '1.0.0'\n",
        counter.display()
    );
    let claude = write_fake_bin(dir.path(), "claude", &script);
    let codex = write_fake_bin(dir.path(), "codex", &script);
    let agy = write_fake_bin(dir.path(), "agy", &script);
    let bins = AgentBins { claude, codex, agy };

    // Simply creating Manager does NOT invoke agent binaries
    let _mgr = pasd::manager::Manager::new(50);
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert!(!counter.exists(), "no background version checks allowed");

    let _ = read_versions(&bins, &[]);
    let lines = fs::read_to_string(&counter).unwrap();
    assert_eq!(lines.lines().count(), 3);
}

#[tokio::test]
async fn update_streams_and_rereads_version() {
    let dir = tempdir().unwrap();
    let ver_file = dir.path().join("ver.txt");
    fs::write(&ver_file, "1.5.25").unwrap();
    let agy = write_fake_bin(
        dir.path(),
        "agy",
        &format!(
            "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then\n  cat '{}'\n  exit 0\nfi\necho 'Downloading agy 1.5.27'\necho '1.5.27' > '{}'\necho 'Installed agy 1.5.27'\n",
            ver_file.display(),
            ver_file.display()
        ),
    );

    let mut lines = Vec::new();
    let res = run_agent_update(AgentKind::Agy, &agy, Duration::from_secs(10), |line| {
        lines.push(line)
    })
    .await;

    assert!(res.error.is_none());
    assert_eq!(res.exit_code, Some(0));
    assert_eq!(res.version.as_deref(), Some("1.5.27"));
    assert!(lines.iter().any(|l| l.contains("Downloading agy 1.5.27")));
    assert!(lines.iter().any(|l| l.contains("Installed agy 1.5.27")));
}

#[tokio::test]
async fn update_error_message() {
    let dir = tempdir().unwrap();
    let codex = write_fake_bin(
        dir.path(),
        "codex",
        "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo '0.174.0'; exit 0; fi\necho 'permiso denegado'\nexit 2\n",
    );

    let res = run_agent_update(AgentKind::Codex, &codex, Duration::from_secs(10), |_| {}).await;
    assert_eq!(res.exit_code, Some(2));
    let err = res.error.expect("error message expected");
    assert!(err.contains("terminó con código 2"), "got: {err}");
    assert!(err.contains("Mirá la salida de arriba"), "got: {err}");
}

#[tokio::test]
async fn update_timeout_5min() {
    let dir = tempdir().unwrap();
    let claude = write_fake_bin(
        dir.path(),
        "claude",
        "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo '2.1.337'; exit 0; fi\nsleep 10\n",
    );

    let res = run_agent_update(
        AgentKind::Claude,
        &claude,
        Duration::from_millis(120),
        |_| {},
    )
    .await;
    let err = res.error.expect("timeout error expected");
    assert!(
        err.contains("5 minutos") || err.contains("tardó"),
        "got: {err}"
    );
}

#[test]
fn warns_open_sessions() {
    assert!(open_sessions_warning(AgentKind::Claude, 0).is_none());
    let w2 = open_sessions_warning(AgentKind::Claude, 2).unwrap();
    assert!(w2.contains("2 sesiones de Claude abiertas"));
    assert!(w2.contains("reinicies"));
    let w1 = open_sessions_warning(AgentKind::Codex, 1).unwrap();
    assert!(w1.contains("1 sesión de Codex abierta"));
}
