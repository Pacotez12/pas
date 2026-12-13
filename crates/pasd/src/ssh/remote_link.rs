use std::path::{Path, PathBuf};

use super::master::{SshRuntimeEnv, build_control_args};
use super::{SshError, StoredSshHost};

pub fn build_remote_home_command() -> &'static str {
    r#"printf %s "$HOME""#
}

pub fn remote_socket_path(remote_home: &Path, version: &str) -> Result<PathBuf, SshError> {
    validate_version(version)?;
    Ok(remote_home
        .join(".local/share/pas-remote")
        .join(version)
        .join("pasd.sock"))
}

pub fn build_remote_start_command(version_dir: &Path, remote_socket: &Path) -> String {
    let marker = version_dir.join(".install-complete");
    let pasd = version_dir.join("pasd");
    format!(
        "if [ -f {} ]; then PAS_SOCKET={} nohup {} >/dev/null 2>&1 </dev/null & fi",
        shell_quote(&marker.display().to_string()),
        shell_quote(&remote_socket.display().to_string()),
        shell_quote(&pasd.display().to_string()),
    )
}

pub fn build_socket_forward_args(
    host: &StoredSshHost,
    master_socket: &Path,
    local_socket: &Path,
    remote_socket: &Path,
    env: &SshRuntimeEnv,
) -> Vec<String> {
    let forward = format!("{}:{}", local_socket.display(), remote_socket.display());
    build_control_args(host, master_socket, env, &["-L", &forward, "-N"])
}

pub fn remote_link_socket_path(runtime_dir: &Path, host_id: &str) -> PathBuf {
    runtime_dir.join(format!("remote-{host_id}.sock"))
}

fn validate_version(version: &str) -> Result<(), SshError> {
    if version.is_empty()
        || version == "."
        || version == ".."
        || version.contains('/')
        || version
            .chars()
            .any(|c| !(c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')))
    {
        return Err(SshError::Other("La versión remota no es válida.".into()));
    }
    Ok(())
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\\', "'\\\\'").replace('\'', "'\\''"))
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;
    use std::process::Command;

    use super::{build_remote_home_command, build_remote_start_command, build_socket_forward_args};
    use crate::store::StoredSshHost;
    use pas_core::protocol::SshHostSource;

    fn host() -> StoredSshHost {
        StoredSshHost {
            id: "host-test".into(),
            name: "Servidor de prueba".into(),
            source: SshHostSource::Manual,
            alias: None,
            hostname: "example.invalid".into(),
            user: "tester".into(),
            port: 2222,
            pre_connect: None,
            config_error: None,
            tunnels: Vec::new(),
            created_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn remote_start_uses_absolute_socket_and_pas_socket() {
        assert_eq!(build_remote_home_command(), r#"printf %s "$HOME""#);
        let command = build_remote_start_command(
            Path::new("/srv/tester/.local/share/pas-remote/1.2.3"),
            Path::new("/srv/tester/.local/share/pas-remote/1.2.3/pasd.sock"),
        );

        assert!(
            command.contains("PAS_SOCKET='/srv/tester/.local/share/pas-remote/1.2.3/pasd.sock'")
        );
        assert!(!command.contains("--socket"));
        assert!(!command.contains('~'));
    }

    #[test]
    fn socket_forward_uses_absolute_remote_path() {
        let args = build_socket_forward_args(
            &host(),
            Path::new("/run/user/1000/pas/master.sock"),
            Path::new("/run/user/1000/pas/remote.sock"),
            Path::new("/srv/tester/.local/share/pas-remote/1.2.3/pasd.sock"),
            &Default::default(),
        );
        let forward = args.windows(2).find(|pair| pair[0] == "-L").unwrap()[1].clone();
        assert!(forward.ends_with(":/srv/tester/.local/share/pas-remote/1.2.3/pasd.sock"));
        assert!(!forward.contains('~'));
    }

    #[test]
    fn remote_start_script_passes_socket_to_pasd() {
        let dir = tempfile::tempdir().unwrap();
        let version_dir = dir.path().join("remote/1.2.3");
        fs::create_dir_all(&version_dir).unwrap();
        fs::write(version_dir.join(".install-complete"), b"").unwrap();
        let received = dir.path().join("received");
        let fake = version_dir.join("pasd");
        fs::write(
            &fake,
            format!(
                "#!/bin/sh\nprintf '%s' \"$PAS_SOCKET\" > '{}'\n",
                received.display()
            ),
        )
        .unwrap();
        fs::set_permissions(&fake, fs::Permissions::from_mode(0o700)).unwrap();
        let socket = version_dir.join("pasd.sock");
        let command = build_remote_start_command(&version_dir, &socket);

        let status = Command::new("sh")
            .arg("-c")
            .arg(command)
            .env("HOME", dir.path())
            .status()
            .unwrap();
        assert!(status.success());
        for _ in 0..20 {
            if received.exists() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert_eq!(
            fs::read_to_string(received).unwrap(),
            socket.display().to_string()
        );
    }
}
