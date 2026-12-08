use pas_core::protocol::AgentKind;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, thiserror::Error)]
pub enum TrustError {
    #[error(
        "No pude marcar la carpeta como confiable en {agent}: su configuración ({path}) tiene un error. El agente te va a preguntar la primera vez; respondé en su terminal."
    )]
    Invalid { agent: String, path: PathBuf },
    #[error("No pude guardar la confianza: {0}. Revisá los permisos y volvé a intentar.")]
    Io(#[from] std::io::Error),
}

fn atomic(path: &Path, bytes: &[u8]) -> Result<(), TrustError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("pas.tmp");
    fs::write(&tmp, bytes)?;
    fs::rename(tmp, path)?;
    Ok(())
}
pub fn mark_claude(path: &Path, project: &Path) -> Result<bool, TrustError> {
    let raw = fs::read(path).unwrap_or_else(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            b"{}".to_vec()
        } else {
            Vec::new()
        }
    });
    let mut root: Value = serde_json::from_slice(&raw).map_err(|_| TrustError::Invalid {
        agent: "Claude".into(),
        path: path.into(),
    })?;
    let projects = root
        .as_object_mut()
        .unwrap()
        .entry("projects")
        .or_insert_with(|| Value::Object(Default::default()));
    let map = projects.as_object_mut().unwrap();
    let entry = map
        .entry(project.to_string_lossy().into_owned())
        .or_insert_with(|| Value::Object(Default::default()));
    entry
        .as_object_mut()
        .unwrap()
        .insert("hasTrustDialogAccepted".into(), Value::Bool(true));
    atomic(path, serde_json::to_vec_pretty(&root).unwrap().as_slice())?;
    Ok(true)
}
pub fn mark_agy(path: &Path, project: &Path) -> Result<bool, TrustError> {
    let raw = fs::read(path).unwrap_or_else(|_| b"{}".to_vec());
    let mut root: Value = serde_json::from_slice(&raw).map_err(|_| TrustError::Invalid {
        agent: "agy".into(),
        path: path.into(),
    })?;
    let list = root
        .as_object_mut()
        .unwrap()
        .entry("trustedWorkspaces")
        .or_insert_with(|| Value::Array(Vec::new()));
    let arr = list.as_array_mut().unwrap();
    let p = project.to_string_lossy().into_owned();
    if !arr.iter().any(|v| v.as_str() == Some(&p)) {
        arr.push(Value::String(p));
        atomic(path, serde_json::to_vec_pretty(&root).unwrap().as_slice())?;
        Ok(true)
    } else {
        Ok(false)
    }
}
pub fn mark_codex(path: &Path, project: &Path) -> Result<bool, TrustError> {
    let raw = fs::read_to_string(path).unwrap_or_default();
    let mut doc = raw
        .parse::<toml_edit::Document>()
        .map_err(|_| TrustError::Invalid {
            agent: "Codex".into(),
            path: path.into(),
        })?;
    let key = project.to_string_lossy().into_owned();
    let projects = doc
        .entry("projects")
        .or_insert(toml_edit::Item::Table(toml_edit::Table::new()));
    let table = projects.as_table_mut().ok_or_else(|| TrustError::Invalid {
        agent: "Codex".into(),
        path: path.into(),
    })?;
    let entry = table
        .entry(&key)
        .or_insert(toml_edit::Item::Table(toml_edit::Table::new()));
    let project_table = entry.as_table_mut().ok_or_else(|| TrustError::Invalid {
        agent: "Codex".into(),
        path: path.into(),
    })?;
    if project_table.get("trust_level").is_some() {
        return Ok(false);
    }
    project_table.insert("trust_level", toml_edit::value("trusted"));
    atomic(path, doc.to_string().as_bytes())?;
    Ok(true)
}

/// Marks a canonical project in the selected account configuration before launch.
pub fn mark_trusted(
    agent: AgentKind,
    account_dir: &Path,
    project: &Path,
) -> Result<bool, TrustError> {
    let project = fs::canonicalize(project).unwrap_or_else(|_| project.to_path_buf());
    match agent {
        AgentKind::Claude => mark_claude(&account_dir.join(".claude.json"), &project),
        AgentKind::Codex => mark_codex(&account_dir.join("config.toml"), &project),
        AgentKind::Agy => mark_agy(&account_dir.join("antigravity-cli/settings.json"), &project),
    }
}

/// Removes only the trust entry shape written by pas. Existing non-pas values stay untouched.
pub fn unmark_if_ours(
    agent: AgentKind,
    account_dir: &Path,
    project: &Path,
) -> Result<bool, TrustError> {
    let project = fs::canonicalize(project).unwrap_or_else(|_| project.to_path_buf());
    let path = match agent {
        AgentKind::Claude => account_dir.join(".claude.json"),
        AgentKind::Codex => account_dir.join("config.toml"),
        AgentKind::Agy => account_dir.join("antigravity-cli/settings.json"),
    };
    if !path.exists() {
        return Ok(false);
    }
    match agent {
        AgentKind::Claude => {
            let mut root: Value =
                serde_json::from_slice(&fs::read(&path)?).map_err(|_| TrustError::Invalid {
                    agent: "Claude".into(),
                    path: path.clone(),
                })?;
            let key = project.to_string_lossy();
            let Some(entry) = root
                .get_mut("projects")
                .and_then(|v| v.get_mut(key.as_ref()))
                .and_then(Value::as_object_mut)
            else {
                return Ok(false);
            };
            if entry.get("hasTrustDialogAccepted") != Some(&Value::Bool(true)) {
                return Ok(false);
            }
            entry.remove("hasTrustDialogAccepted");
            atomic(&path, serde_json::to_vec_pretty(&root).unwrap().as_slice())?;
            Ok(true)
        }
        AgentKind::Agy => {
            let mut root: Value =
                serde_json::from_slice(&fs::read(&path)?).map_err(|_| TrustError::Invalid {
                    agent: "agy".into(),
                    path: path.clone(),
                })?;
            let Some(arr) = root
                .get_mut("trustedWorkspaces")
                .and_then(Value::as_array_mut)
            else {
                return Ok(false);
            };
            let key = project.to_string_lossy();
            let before = arr.len();
            arr.retain(|v| v.as_str() != Some(key.as_ref()));
            if arr.len() == before {
                return Ok(false);
            }
            atomic(&path, serde_json::to_vec_pretty(&root).unwrap().as_slice())?;
            Ok(true)
        }
        AgentKind::Codex => {
            let mut doc = fs::read_to_string(&path)?
                .parse::<toml_edit::Document>()
                .map_err(|_| TrustError::Invalid {
                    agent: "Codex".into(),
                    path: path.clone(),
                })?;
            let key = project.to_string_lossy();
            let Some(entry) = doc
                .get_mut("projects")
                .and_then(|v| v.get_mut(key.as_ref()))
                .and_then(|v| v.as_table_mut())
            else {
                return Ok(false);
            };
            if entry.get("trust_level").and_then(|v| v.as_str()) != Some("trusted") {
                return Ok(false);
            }
            entry.remove("trust_level");
            atomic(&path, doc.to_string().as_bytes())?;
            Ok(true)
        }
    }
}
