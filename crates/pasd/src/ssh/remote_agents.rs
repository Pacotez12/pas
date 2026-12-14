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
    let exe = std::env::current_exe()
        .map_err(|e| SshError::Other(format!("No pude ubicar los binarios remotos: {e}")))?;
    resolve_remote_binary(
        name,
        std::env::var_os("PAS_REMOTE_BIN_DIR")
            .as_deref()
            .map(Path::new),
        None,
        &exe,
    )
}

fn resolve_remote_binary(
    name: &str,
    configured_dir: Option<&Path>,
    resource_dir: Option<&Path>,
    exe: &Path,
) -> Result<PathBuf, SshError> {
    let candidates = [
        configured_dir.map(|dir| dir.join(name)),
        resource_dir.map(|dir| dir.join(name)),
        exe.parent().map(|dir| dir.join("remote").join(name)),
        exe.parent()
            .and_then(Path::parent)
            .map(|dir| dir.join("remote").join(name)),
        // rpm/deb install pasd in /usr/bin and the remote binaries in /usr/lib/pas/remote.
        exe.parent()
            .and_then(Path::parent)
            .map(|dir| dir.join("lib/pas/remote").join(name)),
    ];
    candidates.into_iter().flatten().find(|path| path.is_file()).ok_or_else(|| {
        SshError::Other(format!(
            "No encontré el binario remoto {name}. Configurá PAS_REMOTE_BIN_DIR o ejecutá scripts/build-remote.sh para generarlo."
        ))
    })
}

#[cfg(test)]
mod tests {
    use super::resolve_remote_binary;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn resolves_binary_from_configured_directory_first() {
        let dir = tempdir().unwrap();
        let resources = tempdir().unwrap();
        let exe = tempdir().unwrap().path().join("pasd");
        let configured = dir.path().join("pasd");
        fs::write(&configured, b"configured").unwrap();
        fs::write(resources.path().join("pasd"), b"resource").unwrap();

        assert_eq!(
            resolve_remote_binary("pasd", Some(dir.path()), Some(resources.path()), &exe).unwrap(),
            configured
        );
    }

    #[test]
    fn resolves_binary_from_app_resources_before_executable_neighbors() {
        let resources = tempdir().unwrap();
        let exe_dir = tempdir().unwrap();
        let exe = exe_dir.path().join("pasd");
        let resource = resources.path().join("pasd");
        let sibling = exe_dir.path().join("remote/pasd");
        fs::create_dir_all(sibling.parent().unwrap()).unwrap();
        fs::write(&resource, b"resource").unwrap();
        fs::write(&sibling, b"sibling").unwrap();

        assert_eq!(
            resolve_remote_binary("pasd", None, Some(resources.path()), &exe).unwrap(),
            resource
        );
    }

    #[test]
    fn resolves_binary_next_to_executable_when_resources_are_absent() {
        let exe_dir = tempdir().unwrap();
        let exe = exe_dir.path().join("bin/pasd");
        let sibling = exe_dir.path().join("remote/pas");
        fs::create_dir_all(sibling.parent().unwrap()).unwrap();
        fs::write(&sibling, b"sibling").unwrap();

        assert_eq!(
            resolve_remote_binary("pas", None, None, &exe).unwrap(),
            sibling
        );
    }

    #[test]
    fn resolves_binary_from_package_lib_dir() {
        let root = tempdir().unwrap();
        let exe = root.path().join("usr/bin/pasd");
        let packaged = root.path().join("usr/lib/pas/remote/pasd");
        fs::create_dir_all(packaged.parent().unwrap()).unwrap();
        fs::write(&packaged, b"packaged").unwrap();

        assert_eq!(resolve_remote_binary("pasd", None, None, &exe).unwrap(), packaged);
    }

    #[test]
    fn reports_actionable_error_when_binary_is_missing() {
        let exe = tempdir().unwrap().path().join("pasd");
        let error = resolve_remote_binary("pasd", None, None, &exe).unwrap_err();

        assert!(error.to_string().contains("scripts/build-remote.sh"));
        assert!(error.to_string().contains("PAS_REMOTE_BIN_DIR"));
    }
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
