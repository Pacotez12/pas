use assert_cmd::Command;
use tempfile::tempdir;

#[test]
fn ssh_askpass_is_hidden_from_help() {
    let out = Command::new(env!("CARGO_BIN_EXE_pas"))
        .arg("--help")
        .output()
        .unwrap();
    assert!(out.status.success());
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(
        !stdout.contains("ssh-askpass"),
        "should be hidden: {stdout}"
    );
}

#[test]
fn ssh_askpass_without_daemon_reports_open_pas_message() {
    let dir = tempdir().unwrap();
    let missing_sock = dir.path().join("missing.sock");
    let out = Command::new(env!("CARGO_BIN_EXE_pas"))
        .env("PAS_SOCKET", &missing_sock)
        .env("PAS_SSH_HOST_NAME", "srv-alfa")
        .args(["ssh-askpass", "root@10.0.0.1's password: "])
        .output()
        .unwrap();
    assert!(!out.status.success());
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(
        stderr.contains("srv-alfa necesita una contraseña. Abrí pas para escribirla."),
        "stderr={stderr:?}"
    );
}
