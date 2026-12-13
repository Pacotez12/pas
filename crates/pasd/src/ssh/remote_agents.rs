use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::SshError;

pub const REMOTE_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentAvailability {
    pub claude: bool,
    pub codex: bool,
    pub agy: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteConnectionPlan {
    pub host_id: String,
    pub version_dir: PathBuf,
    pub remote_socket: PathBuf,
    pub local_socket: PathBuf,
}

pub fn build_agent_probe_command() -> &'static str {
    "for agent in claude codex agy; do if command -v \"$agent\" >/dev/null 2>&1; then printf '%s=1\\n' \"$agent\"; else printf '%s=0\\n' \"$agent\"; fi; done"
}

pub fn parse_agent_probe_output(output: &str) -> AgentAvailability {
    let mut availability = AgentAvailability {
        claude: false,
        codex: false,
        agy: false,
    };
    for line in output.lines() {
        let Some((name, value)) = line.split_once('=') else {
            continue;
        };
        let installed = value.trim() == "1";
        match name.trim() {
            "claude" => availability.claude = installed,
            "codex" => availability.codex = installed,
            "agy" => availability.agy = installed,
            _ => {}
        }
    }
    availability
}

pub fn build_remote_connection_plan(
    host_id: &str,
    version: &str,
    runtime_dir: &Path,
    remote_home: &Path,
) -> Result<RemoteConnectionPlan, SshError> {
    validate_component(host_id, "el host")?;
    validate_component(version, "la versión remota")?;
    if !runtime_dir.is_absolute() || !remote_home.is_absolute() {
        return Err(SshError::Other(
            "Las rutas del enlace remoto deben ser absolutas.".into(),
        ));
    }

    let version_dir = remote_home.join(".local/share/pas-remote").join(version);
    Ok(RemoteConnectionPlan {
        host_id: host_id.to_string(),
        remote_socket: version_dir.join("pasd.sock"),
        local_socket: runtime_dir.join(format!("remote-{host_id}.sock")),
        version_dir,
    })
}

pub fn local_remote_binary(name: &str) -> Result<std::path::PathBuf, SshError> {
    if !matches!(name, "pasd" | "pas") {
        return Err(SshError::Other(
            "El binario remoto solicitado no es válido.".into(),
        ));
    }
    if let Some(dir) = std::env::var_os("PAS_REMOTE_BIN_DIR") {
        let path = std::path::PathBuf::from(dir).join(name);
        if path.is_file() {
            return Ok(path);
        }
    }
    let exe = std::env::current_exe()
        .map_err(|e| SshError::Other(format!("No pude ubicar los binarios remotos: {e}")))?;
    let candidates = [
        exe.parent().map(|dir| dir.join("remote").join(name)),
        exe.parent()
            .and_then(Path::parent)
            .map(|dir| dir.join("remote").join(name)),
    ];
    candidates
        .into_iter()
        .flatten()
        .find(|path| path.is_file())
        .ok_or_else(|| {
            SshError::Other(
                "No encontré pasd y pas remotos. Ejecutá scripts/build-remote.sh y volvé a intentar."
                    .into(),
            )
        })
}

fn validate_component(value: &str, label: &str) -> Result<(), SshError> {
    if value.is_empty()
        || value == "."
        || value == ".."
        || value.contains('/')
        || value.contains('\\')
        || value.chars().any(|character| {
            !(character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-'))
        })
    {
        return Err(SshError::Other(format!("{label} no es válido.")));
    }
    Ok(())
}
