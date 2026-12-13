use std::io::ErrorKind;
use std::net::TcpListener;
use std::path::Path;
use std::process::{Command, Stdio};

use pas_core::protocol::SshTunnelConfig;

use crate::store::StoredSshHost;

use super::SshError;
use super::master::{SshRuntimeEnv, build_control_args};

pub const WEB_PORTS: &[u16] = &[80, 443, 3000, 5173, 8000, 8080];

pub fn open_url_for_tunnel(tunnel: &SshTunnelConfig) -> Option<String> {
    if tunnel.is_web || WEB_PORTS.contains(&tunnel.remote_port) {
        Some(format!("http://localhost:{}", tunnel.local_port))
    } else {
        None
    }
}

pub fn validate_tunnel_config(
    local_port: u16,
    remote_host: &str,
    remote_port: u16,
) -> Result<(), SshError> {
    if local_port == 0 || remote_port == 0 {
        return Err(SshError::Other(
            "Los puertos del túnel tienen que estar entre 1 y 65535.".into(),
        ));
    }
    let host = remote_host.trim();
    if host.is_empty()
        || host
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == ':')
    {
        return Err(SshError::Other(
            "El host remoto del túnel no es válido.".into(),
        ));
    }
    Ok(())
}

pub fn is_local_port_busy(port: u16) -> bool {
    match TcpListener::bind(("127.0.0.1", port)) {
        Ok(listener) => {
            drop(listener);
            false
        }
        Err(e) if e.kind() == ErrorKind::AddrInUse => true,
        Err(_) => false,
    }
}

fn forward_spec(tunnel: &SshTunnelConfig) -> String {
    format!(
        "127.0.0.1:{}:{}:{}",
        tunnel.local_port, tunnel.remote_host, tunnel.remote_port
    )
}

pub fn build_forward_args(
    host: &StoredSshHost,
    socket_path: &Path,
    env: &SshRuntimeEnv,
    tunnel: &SshTunnelConfig,
) -> Vec<String> {
    let spec = forward_spec(tunnel);
    build_control_args(host, socket_path, env, &["-O", "forward", "-L", &spec])
}

pub fn build_cancel_args(
    host: &StoredSshHost,
    socket_path: &Path,
    env: &SshRuntimeEnv,
    tunnel: &SshTunnelConfig,
) -> Vec<String> {
    let spec = forward_spec(tunnel);
    build_control_args(host, socket_path, env, &["-O", "cancel", "-L", &spec])
}

pub fn forward_tunnel(
    host: &StoredSshHost,
    socket_path: &Path,
    env: &SshRuntimeEnv,
    tunnel: &SshTunnelConfig,
) -> Result<(), SshError> {
    validate_tunnel_config(tunnel.local_port, &tunnel.remote_host, tunnel.remote_port)?;
    if is_local_port_busy(tunnel.local_port) {
        return Err(SshError::BusyLocalPort {
            port: tunnel.local_port,
        });
    }

    let args = build_forward_args(host, socket_path, env, tunnel);
    let out = Command::new("ssh")
        .args(&args)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| SshError::Other(format!("No pude abrir el túnel SSH: {e}")))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        if is_local_port_busy(tunnel.local_port)
            || stderr.contains("Address already in use")
            || stderr.contains("Port forwarding failed")
        {
            return Err(SshError::BusyLocalPort {
                port: tunnel.local_port,
            });
        }
        let detail = stderr
            .lines()
            .map(str::trim)
            .rfind(|l| !l.is_empty())
            .unwrap_or("falló el reenvío de puerto");
        return Err(SshError::Other(detail.to_string()));
    }

    Ok(())
}

pub fn cancel_tunnel(
    host: &StoredSshHost,
    socket_path: &Path,
    env: &SshRuntimeEnv,
    tunnel: &SshTunnelConfig,
) -> Result<(), SshError> {
    let args = build_cancel_args(host, socket_path, env, tunnel);
    let out = Command::new("ssh")
        .args(&args)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| SshError::Other(format!("No pude cerrar el túnel SSH: {e}")))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let detail = stderr
            .lines()
            .map(str::trim)
            .rfind(|l| !l.is_empty())
            .unwrap_or("falló al cancelar el túnel");
        return Err(SshError::Other(detail.to_string()));
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use std::net::{TcpListener, TcpStream};
    use std::sync::Arc;
    use std::time::Duration;

    use pas_core::protocol::{SshHostState, SshTunnelAddParams, SshTunnelState};
    use tempfile::tempdir;

    use super::*;
    use crate::ssh::{SshManager, test_support};
    use crate::store::Store;

    fn free_port() -> u16 {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    }

    #[tokio::test]
    #[allow(non_snake_case)]
    async fn tunnel_forward_and_cancel_via_ssh_O() {
        let sshd = test_support::TestSshd::start_with_pubkey(false).await;
        let dir = tempdir().unwrap();
        let kh = dir.path().join("kh");
        let store = Arc::new(Store::open_in_memory().unwrap());
        let host = store
            .ssh_host_add_manual(Some("tun-srv"), "127.0.0.1", &sshd.user, sshd.port, None)
            .unwrap();

        let mut env = sshd.runtime_env(&kh, dir.path().join("rt"));
        env.extra_ssh_options.push("-o".into());
        env.extra_ssh_options
            .push("StrictHostKeyChecking=no".into());

        let mgr = SshManager::with_env(store, env);
        mgr.connect(&host.id, false).unwrap();
        test_support::wait_for_connected(&mgr, &host.id).await;

        let local_port = free_port();
        let tun = mgr
            .tunnel_add(SshTunnelAddParams {
                host_id: host.id.clone(),
                local_port,
                remote_host: "127.0.0.1".into(),
                remote_port: sshd.port,
                is_web: false,
                enabled: true,
            })
            .unwrap();
        assert_eq!(tun.state, SshTunnelState::Active);
        // Verify local forwarded port actually accepts TCP connections through master
        assert!(TcpStream::connect(("127.0.0.1", local_port)).is_ok());

        let stopped = mgr.tunnel_stop(&host.id, &tun.id).unwrap();
        assert_eq!(stopped.state, SshTunnelState::Stopped);
        // After -O cancel, local port should no longer be listening
        assert!(TcpStream::connect(("127.0.0.1", local_port)).is_err());

        mgr.disconnect(&host.id).await.unwrap();
    }

    #[tokio::test]
    async fn tunnels_restored_on_reconnect() {
        let sshd = test_support::TestSshd::start_with_pubkey(false).await;
        let dir = tempdir().unwrap();
        let kh = dir.path().join("kh");
        let store = Arc::new(Store::open_in_memory().unwrap());
        let host = store
            .ssh_host_add_manual(Some("rest-srv"), "127.0.0.1", &sshd.user, sshd.port, None)
            .unwrap();

        let mut env = sshd.runtime_env(&kh, dir.path().join("rt"));
        env.extra_ssh_options.push("-o".into());
        env.extra_ssh_options
            .push("StrictHostKeyChecking=no".into());
        env.reconnect_delays = vec![0; 10];

        let mgr = SshManager::with_env(store, env);
        let mut rx = mgr.subscribe_events();
        mgr.connect(&host.id, false).unwrap();
        test_support::wait_for_connected(&mgr, &host.id).await;

        let local_port = free_port();
        let tun = mgr
            .tunnel_add(SshTunnelAddParams {
                host_id: host.id.clone(),
                local_port,
                remote_host: "127.0.0.1".into(),
                remote_port: sshd.port,
                is_web: false,
                enabled: true,
            })
            .unwrap();
        assert_eq!(tun.state, SshTunnelState::Active);

        // Kill master to simulate drop + automatic reconnect
        let pid = mgr.master_pid(&host.id).unwrap();
        unsafe {
            libc::kill(pid as libc::pid_t, libc::SIGKILL);
        }

        // Wait for Reconnecting then Connected again
        let mut saw_reconnect = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        while tokio::time::Instant::now() < deadline {
            if let Ok(ev) = tokio::time::timeout_at(deadline, rx.recv()).await.unwrap() {
                if ev.method == pas_core::protocol::EVENT_SSH_STATE {
                    let st: pas_core::protocol::SshStateEvent =
                        serde_json::from_value(ev.params).unwrap();
                    if matches!(st.state, SshHostState::Reconnecting { .. }) {
                        saw_reconnect = true;
                    } else if saw_reconnect && matches!(st.state, SshHostState::Connected) {
                        break;
                    }
                }
            }
        }
        assert!(saw_reconnect);

        // Give restore_tunnels_for_host a moment to complete and emit tunnels event
        let t_deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        while tokio::time::Instant::now() < t_deadline {
            let view = mgr.get_view(&host.id).unwrap();
            if view
                .tunnels
                .iter()
                .any(|t| t.id == tun.id && t.state == SshTunnelState::Active)
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        let view = mgr.get_view(&host.id).unwrap();
        assert_eq!(view.tunnels[0].state, SshTunnelState::Active);
        assert!(TcpStream::connect(("127.0.0.1", local_port)).is_ok());

        mgr.disconnect(&host.id).await.unwrap();
    }

    #[tokio::test]
    async fn busy_local_port_error_text() {
        let sshd = test_support::TestSshd::start_with_pubkey(false).await;
        let dir = tempdir().unwrap();
        let kh = dir.path().join("kh");
        let store = Arc::new(Store::open_in_memory().unwrap());
        let host = store
            .ssh_host_add_manual(Some("busy-srv"), "127.0.0.1", &sshd.user, sshd.port, None)
            .unwrap();

        let mut env = sshd.runtime_env(&kh, dir.path().join("rt"));
        env.extra_ssh_options.push("-o".into());
        env.extra_ssh_options
            .push("StrictHostKeyChecking=no".into());

        let mgr = SshManager::with_env(store, env);
        mgr.connect(&host.id, false).unwrap();
        test_support::wait_for_connected(&mgr, &host.id).await;

        let busy_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let busy_port = busy_listener.local_addr().unwrap().port();

        let tun = mgr
            .tunnel_add(SshTunnelAddParams {
                host_id: host.id.clone(),
                local_port: busy_port,
                remote_host: "127.0.0.1".into(),
                remote_port: sshd.port,
                is_web: false,
                enabled: false,
            })
            .unwrap();

        let err = mgr.tunnel_start(&host.id, &tun.id).unwrap_err();
        assert_eq!(
            err.to_string(),
            format!("El puerto local {busy_port} ya está en uso. Elegí otro.")
        );

        drop(busy_listener);
        mgr.disconnect(&host.id).await.unwrap();
    }

    #[test]
    fn open_url_for_web_ports() {
        for &p in &[80u16, 443, 3000, 5173, 8000, 8080] {
            let t = SshTunnelConfig {
                id: "t1".into(),
                local_port: 9000,
                remote_host: "127.0.0.1".into(),
                remote_port: p,
                is_web: false,
                enabled: true,
            };
            assert_eq!(
                open_url_for_tunnel(&t),
                Some("http://localhost:9000".into())
            );
        }
        let non_web = SshTunnelConfig {
            id: "t2".into(),
            local_port: 5432,
            remote_host: "127.0.0.1".into(),
            remote_port: 5432,
            is_web: false,
            enabled: true,
        };
        assert_eq!(open_url_for_tunnel(&non_web), None);
        let forced_web = SshTunnelConfig {
            is_web: true,
            ..non_web
        };
        assert_eq!(
            open_url_for_tunnel(&forced_web),
            Some("http://localhost:5432".into())
        );
    }
}
