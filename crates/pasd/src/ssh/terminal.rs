use std::path::Path;

use crate::store::StoredSshHost;

use super::master::{SshRuntimeEnv, build_control_args};

pub const TERMINAL_DROP_MESSAGE: &str = "Se cortó la conexión. Abrir otra terminal";

pub fn build_terminal_command(
    host: &StoredSshHost,
    socket_path: &Path,
    env: &SshRuntimeEnv,
) -> Vec<String> {
    let mut cmd = vec!["ssh".to_string()];
    cmd.extend(build_control_args(host, socket_path, env, &["-t"]));
    cmd
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use pas_core::protocol::{SessionState, SshTerminalOpenParams};
    use tempfile::tempdir;

    use super::*;
    use crate::manager::Manager;
    use crate::ssh::test_support;
    use crate::store::Store;

    #[tokio::test]
    async fn ssh_terminal_uses_master_socket() {
        let sshd = test_support::TestSshd::start_with_pubkey(false).await;
        let dir = tempdir().unwrap();
        let kh = dir.path().join("kh");
        let store = Store::open_in_memory().unwrap();
        let host = store
            .ssh_host_add_manual(Some("term-srv"), "127.0.0.1", &sshd.user, sshd.port, None)
            .unwrap();

        let mgr = Manager::with_store(200, store);
        let mut env = sshd.runtime_env(&kh, dir.path().join("rt"));
        env.extra_ssh_options.push("-o".into());
        env.extra_ssh_options
            .push("StrictHostKeyChecking=no".into());
        *mgr.ssh().env.write().unwrap() = env;

        mgr.ssh().connect(&host.id, false).unwrap();
        test_support::wait_for_connected(mgr.ssh(), &host.id).await;

        let expected_sock = mgr.ssh().master_socket(&host.id).unwrap();
        let res = mgr
            .ssh_terminal_open(SshTerminalOpenParams {
                id: host.id.clone(),
                cols: 120,
                rows: 40,
                title: None,
            })
            .unwrap();

        let sess = mgr.get(&res.id).unwrap();
        let info = sess.info();
        assert_eq!(info.command[0], "ssh");
        let s_idx = info.command.iter().position(|a| a == "-S").unwrap();
        assert_eq!(
            info.command[s_idx + 1],
            expected_sock.to_string_lossy().as_ref()
        );
        assert!(info.command.contains(&"-t".to_string()));
        assert!(info.command.contains(&"--".to_string()));

        // Verify multiple terminals can open over the same master socket
        let res2 = mgr
            .ssh_terminal_open(SshTerminalOpenParams {
                id: host.id.clone(),
                cols: 120,
                rows: 40,
                title: Some("term-2".into()),
            })
            .unwrap();
        assert_ne!(res.id, res2.id);
        assert_eq!(
            mgr.ssh()
                .get_view(&host.id)
                .unwrap()
                .terminal_session_ids
                .len(),
            2
        );

        mgr.kill_all_async().await;
    }

    #[tokio::test]
    async fn terminal_ends_on_drop_with_message() {
        let sshd = test_support::TestSshd::start_with_pubkey(false).await;
        let dir = tempdir().unwrap();
        let kh = dir.path().join("kh");
        let store = Store::open_in_memory().unwrap();
        let host = store
            .ssh_host_add_manual(Some("drop-srv"), "127.0.0.1", &sshd.user, sshd.port, None)
            .unwrap();

        let mgr = Manager::with_store(200, store);
        let mut env = sshd.runtime_env(&kh, dir.path().join("rt"));
        env.extra_ssh_options.push("-o".into());
        env.extra_ssh_options
            .push("StrictHostKeyChecking=no".into());
        env.reconnect_delays = vec![10; 10];
        *mgr.ssh().env.write().unwrap() = env;

        mgr.ssh().connect(&host.id, false).unwrap();
        test_support::wait_for_connected(mgr.ssh(), &host.id).await;

        let res = mgr
            .ssh_terminal_open(SshTerminalOpenParams {
                id: host.id.clone(),
                cols: 120,
                rows: 40,
                title: None,
            })
            .unwrap();
        let sess = mgr.get(&res.id).unwrap();

        // Wait briefly for ssh -t remote shell to start, then kill master PID to simulate drop
        tokio::time::sleep(Duration::from_millis(400)).await;
        let pid = mgr.ssh().master_pid(&host.id).unwrap();
        unsafe {
            libc::kill(pid as libc::pid_t, libc::SIGKILL);
        }

        // Wait for terminal session to exit and verify drop message appears
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if matches!(sess.state(), SessionState::Exited { .. }) {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "terminal did not exit after master drop"
            );
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        // Small yield so the exit watcher appends the system notice
        let notice_deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < notice_deadline {
            if sess.read(None).contains(TERMINAL_DROP_MESSAGE) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(
            sess.read(None).contains(TERMINAL_DROP_MESSAGE),
            "expected drop message in terminal output, got: {:?}",
            sess.read(None)
        );

        let _ = Arc::clone(&mgr);
        mgr.kill_all_async().await;
    }
}
