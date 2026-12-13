use std::path::Path;
use std::process::Stdio;

use serde::{Deserialize, Serialize};

use super::master::{SshRuntimeEnv, build_control_args};
use super::remote_agents::{
    AgentAvailability, build_agent_probe_command, parse_agent_probe_output,
};
use super::upload::upload_file;
use super::{SshError, StoredSshHost};

pub const CHECK_ARCH_COMMAND: &str = "uname -m";
pub const CHECK_OS_ARCH_COMMAND: &str = "uname -s && uname -m";
pub const CHECK_SPACE_COMMAND: &str = "df -Pk \"$HOME\"";
pub const REMOTE_ROOT: &str = "$HOME/.local/share/pas-remote";
pub const MIN_FREE_BYTES: u64 = 50 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteProbeResult {
    pub os: String,
    pub arch: String,
    pub supported: bool,
    pub free_bytes: u64,
    pub local_version: String,
    pub remote_version: Option<String>,
    pub installed: bool,
    pub up_to_date: bool,
    pub install_dir: String,
    pub binary_size_bytes: Option<u64>,
    pub agents: AgentAvailability,
    pub live_sessions: usize,
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct RemoteOutput {
    pub stdout: String,
}

impl RemoteOutput {
    pub fn stdout(stdout: String) -> Self {
        Self { stdout }
    }
}

pub trait RemoteInstallExecutor {
    fn run(&mut self, command: &str) -> Result<RemoteOutput, SshError>;

    fn upload_atomic(
        &mut self,
        local: &Path,
        remote_dir: &str,
        file_name: &str,
    ) -> Result<(), SshError>;
}

pub fn install_with_executor<E: RemoteInstallExecutor>(
    executor: &mut E,
    version: &str,
    pasd: &Path,
    pas: &Path,
) -> Result<(), SshError> {
    validate_version(version)?;

    let arch = executor.run(CHECK_ARCH_COMMAND)?.stdout.trim().to_string();
    if arch != "x86_64" {
        return Err(SshError::Other(format!(
            "pas todavía no tiene versión para {arch}. La Terminal SSH funciona igual."
        )));
    }

    let available = parse_available_bytes(&executor.run(CHECK_SPACE_COMMAND)?.stdout)?;
    if available < MIN_FREE_BYTES {
        let missing = MIN_FREE_BYTES - available;
        return Err(SshError::Other(format!(
            "No hay espacio suficiente para instalar pasd remoto: faltan {} MB. Liberá espacio en el servidor y volvé a intentar.",
            missing.div_ceil(1024 * 1024)
        )));
    }

    let version_dir = format!("{REMOTE_ROOT}/{version}");
    let upload_dir = format!("~/.local/share/pas-remote/{version}");
    executor.run(&format!(
        "rm -rf -- {version_dir} && mkdir -p -- {version_dir}"
    ))?;
    executor.upload_atomic(pasd, &upload_dir, "pasd")?;
    executor.upload_atomic(pas, &upload_dir, "pas")?;
    executor.run(&format!(
        "chmod 700 -- {version_dir}/pasd {version_dir}/pas"
    ))?;
    executor.run(&format!(
        ": > {version_dir}/.install-complete && previous=$(find {REMOTE_ROOT} -mindepth 2 -maxdepth 2 -name .install-complete -printf '%T@ %h\\n' | sort -nr | head -n 2 | tail -n 1 | cut -d' ' -f2-) && for d in {REMOTE_ROOT}/*; do [ \"$d\" = \"{version_dir}\" ] || [ \"$d\" = \"$previous\" ] || rm -rf -- \"$d\"; done"
    ))?;

    Ok(())
}

pub fn probe_with_executor<E: RemoteInstallExecutor>(
    executor: &mut E,
    local_version: &str,
    binary_size_bytes: Option<u64>,
) -> Result<RemoteProbeResult, SshError> {
    validate_version(local_version)?;

    let os_arch = executor.run(CHECK_OS_ARCH_COMMAND)?.stdout;
    let mut os_arch_lines = os_arch.lines().map(str::trim).filter(|l| !l.is_empty());
    let os = os_arch_lines.next().unwrap_or("Linux").to_string();
    let arch = os_arch_lines.next().unwrap_or("unknown").to_string();
    let supported = arch == "x86_64";

    let free_bytes = parse_available_bytes(&executor.run(CHECK_SPACE_COMMAND)?.stdout)?;
    let agents_raw = executor.run(build_agent_probe_command())?.stdout;
    let agents = parse_agent_probe_output(&agents_raw);

    let version_cmd = format!(
        "if [ -f {REMOTE_ROOT}/{local_version}/.install-complete ]; then printf '%s\\n' '{local_version}'; else find {REMOTE_ROOT} -mindepth 2 -maxdepth 2 -name .install-complete -printf '%T@ %h\\n' 2>/dev/null | sort -nr | head -n 1 | cut -d' ' -f2- | xargs -r basename; fi"
    );
    let remote_version = executor
        .run(&version_cmd)
        .ok()
        .map(|out| out.stdout.trim().to_string())
        .filter(|v| !v.is_empty() && validate_version(v).is_ok());

    let installed = remote_version.is_some();
    let up_to_date = remote_version.as_deref() == Some(local_version);

    let live_sessions = match remote_version.as_deref() {
        Some(ver) if ver != local_version => {
            let list_cmd = format!(
                "sock={REMOTE_ROOT}/{ver}/pasd.sock; bin={REMOTE_ROOT}/{ver}/pas; if [ -S \"$sock\" ] && [ -x \"$bin\" ]; then PAS_SOCKET=\"$sock\" \"$bin\" list --json 2>/dev/null; fi"
            );
            executor
                .run(&list_cmd)
                .ok()
                .map(|out| count_live_sessions_json(&out.stdout))
                .unwrap_or(0)
        }
        _ => 0,
    };

    Ok(RemoteProbeResult {
        os,
        arch,
        supported,
        free_bytes,
        local_version: local_version.to_string(),
        remote_version,
        installed,
        up_to_date,
        install_dir: format!("~/.local/share/pas-remote/{local_version}"),
        binary_size_bytes,
        agents,
        live_sessions,
    })
}

fn count_live_sessions_json(raw: &str) -> usize {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return 0;
    }
    let Ok(items) = serde_json::from_str::<Vec<serde_json::Value>>(trimmed) else {
        return 0;
    };
    items
        .iter()
        .filter(|item| {
            let state = item
                .get("state")
                .and_then(|s| s.get("state"))
                .and_then(|s| s.as_str());
            !matches!(state, Some("exited") | Some("interrupted"))
        })
        .count()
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

fn parse_available_bytes(df_output: &str) -> Result<u64, SshError> {
    let available_blocks = df_output
        .lines()
        .skip(1)
        .find_map(|line| line.split_whitespace().nth(3))
        .ok_or_else(|| SshError::Other("No pude comprobar el espacio libre del servidor. Liberá espacio o volvé a intentar.".into()))?
        .parse::<u64>()
        .map_err(|_| SshError::Other("No pude comprobar el espacio libre del servidor. Liberá espacio o volvé a intentar.".into()))?;
    Ok(available_blocks.saturating_mul(1024))
}

pub struct SshRemoteInstallExecutor<'a> {
    host: &'a StoredSshHost,
    socket_path: &'a Path,
    env: &'a SshRuntimeEnv,
}

impl<'a> SshRemoteInstallExecutor<'a> {
    pub fn new(host: &'a StoredSshHost, socket_path: &'a Path, env: &'a SshRuntimeEnv) -> Self {
        Self {
            host,
            socket_path,
            env,
        }
    }
}

impl RemoteInstallExecutor for SshRemoteInstallExecutor<'_> {
    fn run(&mut self, command: &str) -> Result<RemoteOutput, SshError> {
        let mut args = build_control_args(self.host, self.socket_path, self.env, &[]);
        args.push(command.to_string());
        let output = std::process::Command::new("ssh")
            .args(args)
            .stdin(Stdio::null())
            .output()
            .map_err(|e| SshError::Other(format!("No pude ejecutar la instalación remota: {e}")))?;
        if !output.status.success() {
            return Err(SshError::Other(format!(
                "Falló un comando de instalación remota: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            )));
        }
        Ok(RemoteOutput::stdout(
            String::from_utf8_lossy(&output.stdout).into_owned(),
        ))
    }

    fn upload_atomic(
        &mut self,
        local: &Path,
        remote_dir: &str,
        _file_name: &str,
    ) -> Result<(), SshError> {
        let runtime = tokio::runtime::Handle::try_current().map_err(|_| {
            SshError::Other("La instalación remota necesita un runtime de pasd.".into())
        })?;
        tokio::task::block_in_place(|| {
            runtime.block_on(upload_file(
                self.host,
                self.socket_path,
                self.env,
                local,
                remote_dir,
            ))
        })?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::io::Write;
    use std::path::{Path, PathBuf};

    use tempfile::tempdir;

    use super::*;
    use crate::ssh::SshError;

    struct FakeServer {
        root: PathBuf,
        arch: &'static str,
        commands: Vec<String>,
    }

    impl FakeServer {
        fn new(arch: &'static str) -> Self {
            Self {
                root: tempdir().unwrap().keep(),
                arch,
                commands: Vec::new(),
            }
        }
    }

    impl RemoteInstallExecutor for FakeServer {
        fn run(&mut self, command: &str) -> Result<RemoteOutput, SshError> {
            self.commands.push(command.to_string());
            if command == CHECK_ARCH_COMMAND {
                return Ok(RemoteOutput::stdout(format!("{}\n", self.arch)));
            }
            let output = std::process::Command::new("sh")
                .args(["-c", command])
                .env("HOME", &self.root)
                .output()
                .map_err(|error| SshError::Other(error.to_string()))?;
            if !output.status.success() {
                return Err(SshError::Other(
                    String::from_utf8_lossy(&output.stderr).into_owned(),
                ));
            }
            Ok(RemoteOutput::stdout(
                String::from_utf8_lossy(&output.stdout).into_owned(),
            ))
        }

        fn upload_atomic(
            &mut self,
            local: &Path,
            remote_dir: &str,
            file_name: &str,
        ) -> Result<(), SshError> {
            let (stream_command, mv_command, _, _) =
                crate::ssh::upload::build_remote_upload_script(remote_dir, file_name)?;
            self.commands.push(format!(
                "UPLOAD {} {}/{}.pas-part && mv {}/{}.pas-part {}/{}",
                local.display(),
                remote_dir,
                file_name,
                remote_dir,
                file_name,
                remote_dir,
                file_name
            ));
            let mut child = std::process::Command::new("sh")
                .args(["-c", &stream_command])
                .env("HOME", &self.root)
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .spawn()
                .map_err(|error| SshError::Other(error.to_string()))?;
            child
                .stdin
                .take()
                .unwrap()
                .write_all(&fs::read(local).unwrap())
                .unwrap();
            let output = child
                .wait_with_output()
                .map_err(|error| SshError::Other(error.to_string()))?;
            if !output.status.success() {
                return Err(SshError::Other(
                    String::from_utf8_lossy(&output.stderr).into_owned(),
                ));
            }
            let output = std::process::Command::new("sh")
                .args(["-c", &mv_command])
                .env("HOME", &self.root)
                .output()
                .map_err(|error| SshError::Other(error.to_string()))?;
            if !output.status.success() {
                return Err(SshError::Other(
                    String::from_utf8_lossy(&output.stderr).into_owned(),
                ));
            }
            Ok(())
        }
    }

    fn binaries(dir: &Path) -> (PathBuf, PathBuf) {
        let pasd = dir.join("pasd");
        let pas = dir.join("pas");
        fs::write(&pasd, b"pasd").unwrap();
        fs::write(&pas, b"pas").unwrap();
        (pasd, pas)
    }

    #[test]
    fn checks_arch_and_space() {
        let mut server = FakeServer::new("x86_64");
        let dir = tempdir().unwrap();
        let (pasd, pas) = binaries(dir.path());

        install_with_executor(&mut server, "1.2.3", &pasd, &pas).unwrap();

        assert_eq!(server.commands[0], CHECK_ARCH_COMMAND);
        assert_eq!(server.commands[1], CHECK_SPACE_COMMAND);
    }

    #[test]
    fn unsupported_arch_message() {
        let mut server = FakeServer::new("aarch64");
        let dir = tempdir().unwrap();
        let (pasd, pas) = binaries(dir.path());

        let error = install_with_executor(&mut server, "1.2.3", &pasd, &pas).unwrap_err();

        assert_eq!(
            error.to_string(),
            "pas todavía no tiene versión para aarch64. La Terminal SSH funciona igual."
        );
    }

    #[test]
    fn install_atomic_with_install_complete() {
        let mut server = FakeServer::new("x86_64");
        let dir = tempdir().unwrap();
        let (pasd, pas) = binaries(dir.path());

        install_with_executor(&mut server, "1.2.3", &pasd, &pas).unwrap();

        let commands = server.commands.join("\n");
        assert!(commands.contains(".pas-part"));
        assert!(commands.contains("mv"));
        assert!(commands.contains("chmod 700"));
        assert!(commands.contains(".install-complete"));
        assert!(
            server
                .root
                .join(".local/share/pas-remote/1.2.3/.install-complete")
                .exists()
        );
        assert_eq!(
            fs::read(server.root.join(".local/share/pas-remote/1.2.3/pasd")).unwrap(),
            b"pasd"
        );
        assert!(
            !server
                .root
                .join(".local/share/pas-remote/1.2.3/pasd.pas-part")
                .exists()
        );
    }

    #[test]
    fn keeps_previous_version() {
        let mut server = FakeServer::new("x86_64");
        let dir = tempdir().unwrap();
        let (pasd, pas) = binaries(dir.path());

        install_with_executor(&mut server, "1.2.3", &pasd, &pas).unwrap();
        install_with_executor(&mut server, "1.2.4", &pasd, &pas).unwrap();

        let commands = server.commands.join("\n");
        assert!(commands.contains("head -n 2"));
        assert!(
            server
                .root
                .join(".local/share/pas-remote/1.2.3/.install-complete")
                .exists()
        );
        assert!(
            server
                .root
                .join(".local/share/pas-remote/1.2.4/.install-complete")
                .exists()
        );
    }

    #[test]
    fn no_sudo_no_network_commands() {
        let mut server = FakeServer::new("x86_64");
        let dir = tempdir().unwrap();
        let (pasd, pas) = binaries(dir.path());

        install_with_executor(&mut server, "1.2.3", &pasd, &pas).unwrap();

        for command in server.commands {
            for forbidden in ["sudo", "curl", "wget", "apt", "dnf", "pip"] {
                assert!(!command.split_whitespace().any(|part| part == forbidden));
            }
        }
    }
}
