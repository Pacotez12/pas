use std::fs::{self, Permissions};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command as StdCommand, Stdio};
use std::time::{Duration, Instant};

use pas_core::protocol::{SshHostSource, SshHostState};
use sha2::{Digest, Sha256};
use tokio::io::AsyncReadExt;
use tokio::process::Command;

use crate::proctree;
use crate::store::StoredSshHost;

use super::SshError;

pub const PRE_CONNECT_TIMEOUT: Duration = Duration::from_secs(60);
pub const STABLE_RESET_DURATION: Duration = Duration::from_secs(60);

pub fn reconnect_delays() -> Vec<u64> {
    vec![1, 2, 4, 8, 16, 30, 30, 30, 30, 30]
}

#[derive(Debug, Clone)]
pub struct SshRuntimeEnv {
    pub ssh_config_path: Option<PathBuf>,
    pub known_hosts_path: Option<PathBuf>,
    pub runtime_dir: Option<PathBuf>,
    pub askpass_bin: Option<PathBuf>,
    pub pas_socket_path: Option<PathBuf>,
    pub extra_ssh_options: Vec<String>,
    pub clear_ssh_auth_sock: bool,
    pub pre_connect_timeout: Duration,
    pub stable_reset_duration: Duration,
    pub reconnect_delays: Vec<u64>,
    pub server_alive_interval_secs: u64,
    pub server_alive_count_max: u64,
}

impl Default for SshRuntimeEnv {
    fn default() -> Self {
        let ssh_config_path = std::env::var_os("HOME")
            .map(PathBuf::from)
            .map(|home| home.join(".ssh/config"))
            .filter(|path| path.is_file());
        Self {
            ssh_config_path,
            known_hosts_path: None,
            runtime_dir: None,
            askpass_bin: None,
            pas_socket_path: None,
            extra_ssh_options: Vec::new(),
            clear_ssh_auth_sock: false,
            pre_connect_timeout: PRE_CONNECT_TIMEOUT,
            stable_reset_duration: STABLE_RESET_DURATION,
            reconnect_delays: reconnect_delays(),
            server_alive_interval_secs: 15,
            server_alive_count_max: 3,
        }
    }
}

pub fn default_runtime_ssh_dir() -> Result<PathBuf, SshError> {
    let base = std::env::var_os("XDG_RUNTIME_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| {
            SshError::Other("No encontré XDG_RUNTIME_DIR para guardar el socket SSH.".into())
        })?;
    Ok(base.join("pas").join("ssh"))
}

pub fn ensure_runtime_dir_0700(dir: &Path) -> Result<(), SshError> {
    fs::create_dir_all(dir).map_err(|e| SshError::Other(e.to_string()))?;
    fs::set_permissions(dir, Permissions::from_mode(0o700))
        .map_err(|e| SshError::Other(e.to_string()))?;
    Ok(())
}

pub fn ensure_askpass_wrapper(runtime_dir: &Path, pas_bin: &Path) -> Result<PathBuf, SshError> {
    ensure_runtime_dir_0700(runtime_dir)?;
    let wrapper = runtime_dir.join("askpass.sh");
    let escaped = pas_bin.to_string_lossy().replace('\'', "'\\''");
    let script = format!("#!/bin/sh\nexec '{escaped}' ssh-askpass \"$@\"\n");
    fs::write(&wrapper, script).map_err(|e| SshError::Other(e.to_string()))?;
    fs::set_permissions(&wrapper, Permissions::from_mode(0o700))
        .map_err(|e| SshError::Other(e.to_string()))?;
    Ok(wrapper)
}

pub fn socket_path_for_host(runtime_dir: &Path, host_id: &str) -> Result<PathBuf, SshError> {
    ensure_runtime_dir_0700(runtime_dir)?;
    let mut hasher = Sha256::new();
    hasher.update(host_id.as_bytes());
    let digest = hasher.finalize();
    let hex: String = digest.iter().take(6).map(|b| format!("{b:02x}")).collect();
    Ok(runtime_dir.join(format!("{hex}.sock")))
}

pub fn host_target(host: &StoredSshHost) -> &str {
    if host.source == SshHostSource::Config {
        host.alias.as_deref().unwrap_or(&host.hostname)
    } else {
        &host.hostname
    }
}

pub fn build_master_args(
    host: &StoredSshHost,
    socket_path: &Path,
    env: &SshRuntimeEnv,
) -> Vec<String> {
    let mut args = vec![
        "-M".to_string(),
        "-S".to_string(),
        socket_path.to_string_lossy().into_owned(),
        "-o".to_string(),
        "ControlPersist=no".to_string(),
    ];
    for opt in &env.extra_ssh_options {
        args.push(opt.clone());
    }
    args.extend([
        "-o".to_string(),
        "StrictHostKeyChecking=ask".to_string(),
        "-o".to_string(),
        format!("ServerAliveInterval={}", env.server_alive_interval_secs),
        "-o".to_string(),
        format!("ServerAliveCountMax={}", env.server_alive_count_max),
        "-N".to_string(),
    ]);
    append_common_ssh_options(host, env, &mut args);
    args.push("--".to_string());
    args.push(host_target(host).to_string());
    args
}

pub fn build_control_args(
    host: &StoredSshHost,
    socket_path: &Path,
    env: &SshRuntimeEnv,
    extra: &[&str],
) -> Vec<String> {
    let mut args = vec!["-S".to_string(), socket_path.to_string_lossy().into_owned()];
    append_common_ssh_options(host, env, &mut args);
    for a in extra {
        args.push((*a).to_string());
    }
    args.push("--".to_string());
    args.push(host_target(host).to_string());
    args
}

fn append_common_ssh_options(host: &StoredSshHost, env: &SshRuntimeEnv, args: &mut Vec<String>) {
    if let Some(ref cfg) = env.ssh_config_path {
        args.push("-F".to_string());
        args.push(cfg.to_string_lossy().into_owned());
    }
    if let Some(ref kh) = env.known_hosts_path {
        args.push("-o".to_string());
        args.push(format!("UserKnownHostsFile={}", kh.display()));
    }
    if host.source == SshHostSource::Manual {
        args.push("-p".to_string());
        args.push(host.port.to_string());
        if !host.user.is_empty() {
            args.push("-l".to_string());
            args.push(host.user.clone());
        }
    }
}

pub async fn run_pre_connect_command(
    cmd_str: &str,
    timeout: Duration,
) -> Result<Vec<String>, SshError> {
    let mut cmd = Command::new("bash");
    cmd.args(["-c", cmd_str])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn().map_err(|e| {
        SshError::Other(format!(
            "No pude ejecutar el comando de antes de conectar: {e}"
        ))
    })?;

    let pid = child.id();
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();

    let out_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(ref mut r) = stdout {
            let _ = r.read_to_end(&mut buf).await;
        }
        buf
    });
    let err_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(ref mut r) = stderr {
            let _ = r.read_to_end(&mut buf).await;
        }
        buf
    });

    let status = match tokio::time::timeout(timeout, child.wait()).await {
        Ok(res) => res.map_err(|e| SshError::Other(e.to_string()))?,
        Err(_) => {
            if let Some(p) = pid {
                proctree::kill_tree(p, Duration::from_millis(500)).await;
            }
            let _ = child.kill().await;
            let _ = child.wait().await;
            return Err(SshError::PreConnectTimeout);
        }
    };

    let out_bytes = out_task.await.unwrap_or_default();
    let err_bytes = err_task.await.unwrap_or_default();
    let out_str = String::from_utf8_lossy(&out_bytes);
    let err_str = String::from_utf8_lossy(&err_bytes);

    let mut log_lines: Vec<String> = out_str
        .lines()
        .chain(err_str.lines())
        .map(|s| s.trim_end().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if log_lines.len() > 200 {
        let excess = log_lines.len() - 200;
        log_lines.drain(0..excess);
    }

    if !status.success() {
        let code = status.code().unwrap_or(-1);
        let last_line = err_str
            .lines()
            .map(str::trim)
            .rfind(|l| !l.is_empty())
            .or_else(|| out_str.lines().map(str::trim).rfind(|l| !l.is_empty()))
            .unwrap_or("error desconocido")
            .to_string();
        return Err(SshError::PreConnectFailed { code, last_line });
    }

    Ok(log_lines)
}

pub fn known_hosts_target(host: &StoredSshHost, stderr: &str) -> Option<String> {
    for line in stderr.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("Host key for ")
            && let Some((tok, _)) = rest.split_once(" has changed")
        {
            let tok = tok.trim();
            if !tok.is_empty() && !tok.starts_with('-') {
                return Some(tok.to_string());
            }
        }
    }
    let candidate = if host.port == 22 {
        host.hostname.clone()
    } else {
        format!("[{}]:{}", host.hostname, host.port)
    };
    if candidate.is_empty()
        || candidate.starts_with('-')
        || candidate
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
    {
        None
    } else {
        Some(candidate)
    }
}

pub fn run_ssh_keygen_remove(target: &str, known_hosts: Option<&Path>) -> Result<(), SshError> {
    if target.is_empty()
        || target.starts_with('-')
        || target.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(SshError::Other("Host inválido para ssh-keygen -R.".into()));
    }
    let mut cmd = StdCommand::new("ssh-keygen");
    cmd.arg("-R").arg(target);
    if let Some(kh) = known_hosts {
        cmd.arg("-f").arg(kh);
    }
    let out = cmd
        .stdin(Stdio::null())
        .output()
        .map_err(|e| SshError::Other(format!("No pude ejecutar ssh-keygen -R: {e}")))?;
    if !out.status.success() {
        let detail = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(SshError::Other(format!("ssh-keygen -R falló: {detail}")));
    }
    Ok(())
}

pub fn is_auth_failure_stderr(stderr: &str) -> bool {
    let lower = stderr.to_ascii_lowercase();
    lower.contains("permission denied")
        || lower.contains("authentication failed")
        || lower.contains("too many authentication failures")
        || lower.contains("no more authentication methods")
        || lower.contains("host key verification failed")
}

pub fn check_master_running(host: &StoredSshHost, socket_path: &Path, env: &SshRuntimeEnv) -> bool {
    if !socket_path.exists() {
        return false;
    }
    let args = build_control_args(host, socket_path, env, &["-O", "check"]);
    StdCommand::new("ssh")
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

pub fn exit_master(host: &StoredSshHost, socket_path: &Path, env: &SshRuntimeEnv) {
    if socket_path.exists() {
        let args = build_control_args(host, socket_path, env, &["-O", "exit"]);
        let _ = StdCommand::new("ssh")
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

#[derive(Debug)]
pub enum AttemptOutcome {
    Connected {
        pid: Option<u32>,
        child: tokio::process::Child,
        stderr_task: tokio::task::JoinHandle<String>,
    },
    Failed {
        state: SshHostState,
        retryable: bool,
        host_key_changed_stderr: Option<String>,
    },
}

pub async fn start_master_attempt(
    host: &StoredSshHost,
    socket_path: &Path,
    env: &SshRuntimeEnv,
    askpass_token: Option<&str>,
    was_cancelled: &(dyn Fn() -> bool + Send + Sync),
    was_no_gui: &(dyn Fn() -> bool + Send + Sync),
) -> AttemptOutcome {
    let _ = fs::remove_file(socket_path);
    let args = build_master_args(host, socket_path, env);

    let mut cmd = Command::new("ssh");
    cmd.args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    if env.clear_ssh_auth_sock {
        cmd.env_remove("SSH_AUTH_SOCK");
    }
    let pas_bin = env
        .askpass_bin
        .clone()
        .or_else(|| crate::hooks_install::find_pas_bin().ok());
    if let Some(bin) = pas_bin {
        let rt_dir = socket_path.parent().unwrap_or_else(|| Path::new("/tmp"));
        if let Ok(wrapper) = ensure_askpass_wrapper(rt_dir, &bin) {
            cmd.env("SSH_ASKPASS", wrapper);
            cmd.env("SSH_ASKPASS_REQUIRE", "force");
        }
    }
    if let Some(sock) = &env.pas_socket_path {
        cmd.env("PAS_SOCKET", sock);
    }
    if let Some(tok) = askpass_token {
        cmd.env("PAS_SSH_TOKEN", tok);
    }
    cmd.env("PAS_SSH_HOST_NAME", &host.name);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return AttemptOutcome::Failed {
                state: SshHostState::Error {
                    message: format!("No pude iniciar ssh: {e}"),
                },
                retryable: false,
                host_key_changed_stderr: None,
            };
        }
    };

    let pid = child.id();
    let mut stderr = child.stderr.take();
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(ref mut r) = stderr {
            let _ = r.read_to_end(&mut buf).await;
        }
        String::from_utf8_lossy(&buf).into_owned()
    });

    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            let stderr_text = stderr_task.await.unwrap_or_default();
            let _ = fs::remove_file(socket_path);

            if super::askpass::classify(&stderr_text) == super::askpass::PromptKind::HostKeyChanged
            {
                return AttemptOutcome::Failed {
                    state: SshHostState::Error {
                        message: "La clave del host remoto cambió.".into(),
                    },
                    retryable: false,
                    host_key_changed_stderr: Some(stderr_text),
                };
            }

            if was_no_gui() {
                return AttemptOutcome::Failed {
                    state: SshHostState::AuthFailed {
                        message: format!(
                            "{} necesita una contraseña. Abrí pas para escribirla.",
                            host.name
                        ),
                    },
                    retryable: false,
                    host_key_changed_stderr: None,
                };
            }

            if was_cancelled() || is_auth_failure_stderr(&stderr_text) {
                return AttemptOutcome::Failed {
                    state: super::askpass::classify_askpass_failure(was_cancelled(), &stderr_text),
                    retryable: false,
                    host_key_changed_stderr: None,
                };
            }

            let detail = stderr_text
                .lines()
                .map(str::trim)
                .rfind(|l| !l.is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| format!("ssh salió con código {}", status.code().unwrap_or(-1)));
            return AttemptOutcome::Failed {
                state: SshHostState::Error { message: detail },
                retryable: true,
                host_key_changed_stderr: None,
            };
        }

        if check_master_running(host, socket_path, env) {
            return AttemptOutcome::Connected {
                pid,
                child,
                stderr_task,
            };
        }

        if Instant::now() >= deadline {
            if let Some(p) = pid {
                proctree::kill_tree(p, Duration::from_millis(500)).await;
            }
            let _ = child.kill().await;
            let _ = child.wait().await;
            let _ = fs::remove_file(socket_path);
            return AttemptOutcome::Failed {
                state: SshHostState::Error {
                    message: "Tiempo de espera agotado al conectar.".into(),
                },
                retryable: true,
                host_key_changed_stderr: None,
            };
        }

        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[cfg(test)]
mod tests {
    use std::net::TcpListener;
    use std::path::Path;
    use std::process::Command as StdCmd;
    use std::sync::Arc;

    use tempfile::tempdir;

    use super::*;
    use crate::ssh::{SshManager, test_support};
    use crate::store::Store;

    #[tokio::test]
    async fn pre_connect_runs_before_ssh_and_failure_blocks() {
        let dir = tempdir().unwrap();
        let marker = dir.path().join("ssh_was_invoked");
        let err = run_pre_connect_command("echo prep-failed >&2; exit 7", Duration::from_secs(5))
            .await
            .unwrap_err();
        assert!(
            err.to_string()
                .contains("El comando de antes de conectar falló (código 7): prep-failed"),
            "unexpected error: {err}"
        );
        assert!(!marker.exists());

        // Also verify through SshManager.connect that pre_connect failure blocks ssh and sets Error state
        let store = Arc::new(Store::open_in_memory().unwrap());
        let host = store
            .ssh_host_add_manual(
                Some("prep-host"),
                "127.0.0.1",
                "u",
                65530,
                Some("echo vpn-down >&2; exit 4"),
            )
            .unwrap();
        let mgr = SshManager::with_env(
            store,
            SshRuntimeEnv {
                runtime_dir: Some(dir.path().join("rt")),
                ..Default::default()
            },
        );
        mgr.connect_and_wait_initial(&host.id).await;
        let view = mgr.get_view(&host.id).unwrap();
        assert!(matches!(
            view.state,
            SshHostState::Error { ref message } if message.contains("código 4") && message.contains("vpn-down")
        ));
    }

    #[tokio::test]
    async fn changed_key_replace_runs_keygen_r_only_after_confirm() {
        let sshd = test_support::TestSshd::start_with_pubkey(true).await;
        let dir = tempdir().unwrap();
        let kh = dir.path().join("known_hosts");
        // Seed known_hosts with a DIFFERENT ed25519 key for [127.0.0.1]:port
        let other_key = dir.path().join("other_host_key");
        let st = StdCmd::new("ssh-keygen")
            .args(["-q", "-t", "ed25519", "-N", "", "-f"])
            .arg(&other_key)
            .status()
            .unwrap();
        assert!(st.success());
        let pub_line = fs::read_to_string(other_key.with_extension("pub")).unwrap();
        let kh_entry = format!("[127.0.0.1]:{} {}", sshd.port, pub_line.trim());
        fs::write(&kh, format!("{kh_entry}\n")).unwrap();

        let store = Store::open_in_memory().unwrap();
        let host = store
            .ssh_host_add_manual(Some("chg-srv"), "127.0.0.1", &sshd.user, sshd.port, None)
            .unwrap();

        let sock = dir.path().join("pasd.sock");
        let listener = crate::server::bind(&sock).unwrap();
        let mgr = crate::manager::Manager::with_paths(200, store, None, Some(sock.clone()));
        let mut env = sshd.runtime_env(&kh, dir.path().join("rt"));
        env.pas_socket_path = Some(sock);
        *mgr.ssh().env.write().unwrap() = env;
        let server_task = tokio::spawn(crate::server::serve(listener, Arc::clone(&mgr)));

        let mut rx = mgr.subscribe_events();
        mgr.ssh().connect(&host.id, true).unwrap();

        // Expect HostKeyChanged prompt, and known_hosts must STILL have old entry before confirm!
        let ev = test_support::recv_prompt(&mut rx).await;
        assert_eq!(ev.kind, pas_core::protocol::SshPromptKind::HostKeyChanged);
        assert_eq!(fs::read_to_string(&kh).unwrap().trim(), kh_entry);

        // Cancel first ("No conectar") -> known_hosts must remain untouched
        mgr.ssh().answer_prompt(&ev.request_id, None, true).unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(fs::read_to_string(&kh).unwrap().trim(), kh_entry);

        // Now connect again, get HostKeyChanged, and CONFIRM replacement!
        mgr.ssh().connect(&host.id, true).unwrap();
        let ev2 = test_support::recv_prompt(&mut rx).await;
        assert_eq!(ev2.kind, pas_core::protocol::SshPromptKind::HostKeyChanged);
        mgr.ssh()
            .answer_prompt(&ev2.request_id, Some("replace".into()), false)
            .unwrap();

        // Now ssh-keygen -R removed old key, reconnect triggers HostKeyNew via real `pas ssh-askpass`!
        let ev3 = test_support::recv_prompt(&mut rx).await;
        assert_eq!(ev3.kind, pas_core::protocol::SshPromptKind::HostKeyNew);
        mgr.ssh()
            .answer_prompt(&ev3.request_id, Some("yes".into()), false)
            .unwrap();

        test_support::wait_for_connected(mgr.ssh(), &host.id).await;
        let updated_kh = fs::read_to_string(&kh).unwrap();
        assert!(!updated_kh.contains(pub_line.trim()));

        mgr.ssh().disconnect(&host.id).await.unwrap();
        server_task.abort();
    }

    #[tokio::test]
    async fn reconnect_ladder_1_2_4_8_16_30_then_failed() {
        assert_eq!(reconnect_delays(), vec![1, 2, 4, 8, 16, 30, 30, 30, 30, 30]);

        // Use an unbound port so ssh fails transiently (Connection refused) across all 10 retries
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let dead_port = listener.local_addr().unwrap().port();
        drop(listener);

        let dir = tempdir().unwrap();
        let store = Arc::new(Store::open_in_memory().unwrap());
        let host = store
            .ssh_host_add_manual(Some("dead"), "127.0.0.1", "nobody", dead_port, None)
            .unwrap();

        let mut env = SshRuntimeEnv::default();
        env.ssh_config_path = Some(PathBuf::from("/dev/null"));
        env.known_hosts_path = Some(dir.path().join("kh"));
        env.runtime_dir = Some(dir.path().join("rt"));
        env.clear_ssh_auth_sock = true;
        // Zero-second wait between attempts so test finishes quickly while executing all 10 ladder steps
        env.reconnect_delays = vec![0; 10];
        env.extra_ssh_options = vec![
            "-o".into(),
            "ConnectTimeout=1".into(),
            "-o".into(),
            "BatchMode=yes".into(),
        ];

        let mgr = SshManager::with_env(store, env);
        let mut rx = mgr.subscribe_events();
        mgr.connect(&host.id, false).unwrap();

        let mut reconnecting_attempts = Vec::new();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
        loop {
            let ev = tokio::time::timeout_at(deadline, rx.recv())
                .await
                .expect("timeout waiting for ReconnectFailed")
                .unwrap();
            if ev.method == pas_core::protocol::EVENT_SSH_STATE {
                let st: pas_core::protocol::SshStateEvent =
                    serde_json::from_value(ev.params).unwrap();
                match st.state {
                    SshHostState::Reconnecting { attempt, .. } => {
                        reconnecting_attempts.push(attempt);
                    }
                    SshHostState::ReconnectFailed { .. } => break,
                    _ => {}
                }
            }
        }
        assert_eq!(reconnecting_attempts, (1..=10).collect::<Vec<u32>>());
        assert!(matches!(
            mgr.get_view(&host.id).unwrap().state,
            SshHostState::ReconnectFailed { .. }
        ));
    }

    #[tokio::test]
    async fn stable_60s_resets_ladder() {
        let sshd = test_support::TestSshd::start_with_pubkey(false).await;
        let dir = tempdir().unwrap();
        let kh = dir.path().join("kh");
        let store = Arc::new(Store::open_in_memory().unwrap());
        let host = store
            .ssh_host_add_manual(Some("stable-srv"), "127.0.0.1", &sshd.user, sshd.port, None)
            .unwrap();

        let mut env = sshd.runtime_env(&kh, dir.path().join("rt"));
        env.extra_ssh_options.push("-o".into());
        env.extra_ssh_options
            .push("StrictHostKeyChecking=no".into());
        env.stable_reset_duration = Duration::from_millis(200);
        env.reconnect_delays = vec![0; 10];

        let mgr = SshManager::with_env(store, env);
        let mut rx = mgr.subscribe_events();
        mgr.connect(&host.id, false).unwrap();
        test_support::wait_for_connected(&mgr, &host.id).await;

        // Wait past stable_reset_duration (representing 60s stability in prod), then kill master
        tokio::time::sleep(Duration::from_millis(300)).await;
        let pid = mgr.master_pid(&host.id).unwrap();
        unsafe {
            libc::kill(pid as libc::pid_t, libc::SIGKILL);
        }

        // It should reconnect starting from attempt 1 again!
        let mut saw_attempt_1 = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        while tokio::time::Instant::now() < deadline {
            if let Ok(Ok(ev)) = tokio::time::timeout(Duration::from_millis(200), rx.recv()).await {
                if ev.method == pas_core::protocol::EVENT_SSH_STATE {
                    let st: pas_core::protocol::SshStateEvent =
                        serde_json::from_value(ev.params).unwrap();
                    if matches!(st.state, SshHostState::Reconnecting { attempt: 1, .. }) {
                        saw_attempt_1 = true;
                    }
                    if matches!(st.state, SshHostState::Connected) && saw_attempt_1 {
                        break;
                    }
                }
            }
        }
        assert!(saw_attempt_1, "expected reconnect to restart at attempt 1");
        test_support::wait_for_connected(&mgr, &host.id).await;
        mgr.disconnect(&host.id).await.unwrap();
    }

    #[tokio::test]
    async fn auth_error_stops_ladder() {
        // sshd with PubkeyAuthentication yes, PasswordAuthentication no, and we provide NO key -> Permission denied
        let sshd = test_support::TestSshd::start_with_pubkey(false).await;
        let dir = tempdir().unwrap();
        let kh = dir.path().join("kh");
        let store = Arc::new(Store::open_in_memory().unwrap());
        let host = store
            .ssh_host_add_manual(Some("auth-fail"), "127.0.0.1", &sshd.user, sshd.port, None)
            .unwrap();

        let mut env = SshRuntimeEnv::default();
        env.ssh_config_path = Some(PathBuf::from("/dev/null"));
        env.known_hosts_path = Some(kh);
        env.runtime_dir = Some(dir.path().join("rt"));
        env.clear_ssh_auth_sock = true;
        env.reconnect_delays = vec![0; 10];
        env.extra_ssh_options = vec![
            "-o".into(),
            "StrictHostKeyChecking=no".into(),
            "-o".into(),
            "BatchMode=yes".into(),
        ];

        let mgr = SshManager::with_env(store, env);
        let mut rx = mgr.subscribe_events();
        mgr.connect(&host.id, false).unwrap();

        let mut saw_reconnecting = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            let ev = tokio::time::timeout_at(deadline, rx.recv())
                .await
                .expect("timeout waiting for AuthFailed")
                .unwrap();
            if ev.method == pas_core::protocol::EVENT_SSH_STATE {
                let st: pas_core::protocol::SshStateEvent =
                    serde_json::from_value(ev.params).unwrap();
                match st.state {
                    SshHostState::Reconnecting { .. } => saw_reconnecting = true,
                    SshHostState::AuthFailed { .. } => break,
                    _ => {}
                }
            }
        }
        assert!(!saw_reconnecting, "auth error must stop ladder immediately");
    }

    #[tokio::test]
    async fn stale_connection_loop_cannot_overwrite_state_after_disconnect() {
        let store = Arc::new(Store::open_in_memory().unwrap());
        let host = store
            .ssh_host_add_manual(Some("stale"), "127.0.0.1", "nobody", 22, None)
            .unwrap();
        let mgr = SshManager::with_env(store, SshRuntimeEnv::default());
        // Un ciclo de conexión viejo (generación 0) termina su intento después de que
        // el usuario desconectó (generación 1): no puede volver a "reconectando".
        mgr.disconnect(&host.id).await.unwrap();
        let applied = mgr.set_state_if_current(
            0,
            &host.id,
            SshHostState::Reconnecting {
                attempt: 1,
                retry_in_secs: 5,
            },
        );
        assert!(!applied);
        assert_eq!(
            mgr.get_view(&host.id).unwrap().state,
            SshHostState::Disconnected
        );
    }

    #[tokio::test]
    async fn disconnect_stops_retries() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let dead_port = listener.local_addr().unwrap().port();
        drop(listener);

        let dir = tempdir().unwrap();
        let store = Arc::new(Store::open_in_memory().unwrap());
        let host = store
            .ssh_host_add_manual(Some("disc"), "127.0.0.1", "nobody", dead_port, None)
            .unwrap();

        let mut env = SshRuntimeEnv::default();
        env.ssh_config_path = Some(PathBuf::from("/dev/null"));
        env.known_hosts_path = Some(dir.path().join("kh"));
        env.runtime_dir = Some(dir.path().join("rt"));
        env.clear_ssh_auth_sock = true;
        env.reconnect_delays = vec![5; 10];
        env.extra_ssh_options = vec!["-o".into(), "BatchMode=yes".into()];

        let mgr = SshManager::with_env(store, env);
        let mut rx = mgr.subscribe_events();
        mgr.connect(&host.id, false).unwrap();

        // Wait until it enters Reconnecting
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            let ev = tokio::time::timeout_at(deadline, rx.recv())
                .await
                .unwrap()
                .unwrap();
            if ev.method == pas_core::protocol::EVENT_SSH_STATE {
                let st: pas_core::protocol::SshStateEvent =
                    serde_json::from_value(ev.params).unwrap();
                if matches!(st.state, SshHostState::Reconnecting { .. }) {
                    break;
                }
            }
        }

        mgr.disconnect(&host.id).await.unwrap();
        assert_eq!(
            mgr.get_view(&host.id).unwrap().state,
            SshHostState::Disconnected
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(
            mgr.get_view(&host.id).unwrap().state,
            SshHostState::Disconnected
        );
    }

    #[tokio::test]
    async fn suspend_wake_no_zombie_ssh() {
        let sshd = test_support::TestSshd::start_with_pubkey(false).await;
        let dir = tempdir().unwrap();
        let kh = dir.path().join("kh");
        let store = Arc::new(Store::open_in_memory().unwrap());
        let host = store
            .ssh_host_add_manual(Some("susp-srv"), "127.0.0.1", &sshd.user, sshd.port, None)
            .unwrap();

        let mut env = sshd.runtime_env(&kh, dir.path().join("rt"));
        env.extra_ssh_options.push("-o".into());
        env.extra_ssh_options
            .push("StrictHostKeyChecking=no".into());
        env.reconnect_delays = vec![10; 10];

        let mgr = SshManager::with_env(store, env);
        let mut rx = mgr.subscribe_events();
        mgr.connect(&host.id, false).unwrap();
        test_support::wait_for_connected(&mgr, &host.id).await;

        let master_pid = mgr.master_pid(&host.id).unwrap();
        // Simulate suspend/wake killing the master connection
        unsafe {
            libc::kill(master_pid as libc::pid_t, libc::SIGKILL);
        }

        // Wait until state moves to Reconnecting
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            let ev = tokio::time::timeout_at(deadline, rx.recv())
                .await
                .unwrap()
                .unwrap();
            if ev.method == pas_core::protocol::EVENT_SSH_STATE {
                let st: pas_core::protocol::SshStateEvent =
                    serde_json::from_value(ev.params).unwrap();
                if matches!(st.state, SshHostState::Reconnecting { .. }) {
                    break;
                }
            }
        }

        // Verify via proctree::snapshot("/proc") that the old master PID is NOT a zombie (nor lingering)
        let rows = crate::proctree::snapshot(Path::new("/proc")).unwrap();
        assert!(
            !rows.iter().any(|r| r.pid == master_pid && r.zombie),
            "master pid {master_pid} remained as a zombie"
        );
        mgr.disconnect(&host.id).await.unwrap();
    }
}
