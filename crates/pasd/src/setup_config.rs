use std::fs;
use std::path::{Component, Path};

use pas_core::protocol::{SetupConfig, SetupSource};
use serde::Deserialize;
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetupStepSpec {
    pub label: String,
    pub command: String,
    pub source: SetupSource,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedSetup {
    pub copy: Vec<String>,
    pub link: Vec<String>,
    pub setup: Vec<SetupStepSpec>,
    pub teardown: Vec<String>,
    pub wait_for_setup: bool,
    pub repo_hash: Option<String>,
    pub repo_file: Option<String>,
    pub rejected_paths: Vec<String>,
}

#[derive(Debug, Clone, thiserror::Error, PartialEq, Eq)]
#[error("No pude leer {file}: {reason}. Corregilo o arrancá el agente igual.")]
pub struct SetupConfigError {
    pub file: String,
    pub reason: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct OrcaScripts {
    setup: Option<String>,
    archive: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct OrcaWorktree {
    #[serde(rename = "sharedDirectories")]
    shared_directories: Vec<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct OrcaYaml {
    scripts: OrcaScripts,
    #[serde(rename = "setupAgentStartupPolicy")]
    setup_agent_startup_policy: Option<String>,
    worktree: OrcaWorktree,
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

fn one_line(msg: impl ToString) -> String {
    msg.to_string()
        .lines()
        .next()
        .unwrap_or("error desconocido")
        .trim()
        .to_string()
}

pub fn is_safe_repo_relative_path(repo_root: &Path, raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    let rel = Path::new(trimmed);
    if rel.is_absolute() {
        return false;
    }
    if rel.components().any(|c| {
        matches!(
            c,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        )
    }) {
        return false;
    }
    let Ok(canon_root) = fs::canonicalize(repo_root) else {
        return false;
    };
    let candidate = repo_root.join(rel);
    if candidate.exists() || fs::symlink_metadata(&candidate).is_ok() {
        match fs::canonicalize(&candidate) {
            Ok(canon_target) => canon_target.starts_with(&canon_root),
            Err(_) => false,
        }
    } else {
        // Walk up to nearest existing ancestor and verify it stays inside canon_root
        let mut cur = candidate.as_path();
        while let Some(parent) = cur.parent() {
            if parent.exists() {
                return fs::canonicalize(parent)
                    .map(|p| p.starts_with(&canon_root))
                    .unwrap_or(false);
            }
            cur = parent;
        }
        false
    }
}

fn filter_safe_paths(
    repo_root: &Path,
    paths: Vec<String>,
    rejected: &mut Vec<String>,
) -> Vec<String> {
    let mut out = Vec::new();
    for raw in paths {
        let p = raw.trim().to_string();
        if p.is_empty() {
            continue;
        }
        if is_safe_repo_relative_path(repo_root, &p) {
            if !out.contains(&p) {
                out.push(p);
            }
        } else {
            let msg = format!("La ruta {p} sale del repo; la salteé.");
            tracing::warn!("{msg}");
            rejected.push(msg);
        }
    }
    out
}

pub fn parse_orca_yaml(bytes: &[u8]) -> Result<SetupConfig, String> {
    // Parse to Value first so YAML anchors/aliases resolve cleanly, then deserialize ignoring unknown keys.
    let val: serde_yaml::Value = serde_yaml::from_slice(bytes).map_err(|e| one_line(e))?;
    let parsed: OrcaYaml = serde_yaml::from_value(val).map_err(|e| one_line(e))?;
    let mut cfg = SetupConfig::default();
    cfg.link = parsed
        .worktree
        .shared_directories
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if let Some(setup_cmd) = parsed
        .scripts
        .setup
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        cfg.setup.push(setup_cmd);
    }
    if let Some(archive_cmd) = parsed
        .scripts
        .archive
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        cfg.teardown.push(archive_cmd);
    }
    cfg.wait_for_setup = parsed.setup_agent_startup_policy.as_deref() != Some("start-immediately");
    Ok(cfg)
}

pub struct RawRepoSetup {
    pub config: Option<SetupConfig>,
    pub source_file: Option<String>,
    pub hash: Option<String>,
    pub has_orca_yaml: bool,
    pub has_pas_toml: bool,
}

pub fn read_repo_setup_raw(repo_root: &Path) -> Result<RawRepoSetup, SetupConfigError> {
    let toml_path = repo_root.join(".pas").join("worktree.toml");
    let orca_path = repo_root.join("orca.yaml");
    let has_pas_toml = toml_path.exists();
    let has_orca_yaml = orca_path.exists();

    if has_pas_toml {
        let bytes = fs::read(&toml_path).map_err(|e| SetupConfigError {
            file: ".pas/worktree.toml".into(),
            reason: one_line(e),
        })?;
        let text = String::from_utf8(bytes.clone()).map_err(|e| SetupConfigError {
            file: ".pas/worktree.toml".into(),
            reason: one_line(e),
        })?;
        let cfg: SetupConfig = toml::from_str(&text).map_err(|e| SetupConfigError {
            file: ".pas/worktree.toml".into(),
            reason: one_line(e),
        })?;
        return Ok(RawRepoSetup {
            config: Some(cfg),
            source_file: Some(".pas/worktree.toml".into()),
            hash: Some(sha256_hex(&bytes)),
            has_orca_yaml,
            has_pas_toml,
        });
    }

    if has_orca_yaml {
        let bytes = fs::read(&orca_path).map_err(|e| SetupConfigError {
            file: "orca.yaml".into(),
            reason: one_line(e),
        })?;
        let cfg = parse_orca_yaml(&bytes).map_err(|reason| SetupConfigError {
            file: "orca.yaml".into(),
            reason,
        })?;
        return Ok(RawRepoSetup {
            config: Some(cfg),
            source_file: Some("orca.yaml".into()),
            hash: Some(sha256_hex(&bytes)),
            has_orca_yaml,
            has_pas_toml,
        });
    }

    Ok(RawRepoSetup {
        config: None,
        source_file: None,
        hash: None,
        has_orca_yaml,
        has_pas_toml,
    })
}

pub fn load_setup(
    repo_root: &Path,
    local: Option<SetupConfig>,
) -> Result<ResolvedSetup, SetupConfigError> {
    let raw = read_repo_setup_raw(repo_root)?;
    let mut rejected_paths = Vec::new();
    let mut copy_raw = Vec::new();
    let mut link_raw = Vec::new();
    let mut setup = Vec::new();
    let mut teardown = Vec::new();
    let mut wait_for_setup = true;

    if let Some(repo_cfg) = raw.config {
        copy_raw.extend(repo_cfg.copy);
        link_raw.extend(repo_cfg.link);
        let is_orca = raw.source_file.as_deref() == Some("orca.yaml");
        for cmd in repo_cfg.setup {
            let trimmed = cmd.trim();
            if trimmed.is_empty() {
                continue;
            }
            setup.push(SetupStepSpec {
                label: if is_orca {
                    "setup de orca.yaml".to_string()
                } else {
                    trimmed.to_string()
                },
                command: trimmed.to_string(),
                source: SetupSource::Repo,
            });
        }
        teardown.extend(
            repo_cfg
                .teardown
                .into_iter()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
        );
        wait_for_setup = repo_cfg.wait_for_setup;
    }

    let include_path = repo_root.join(".worktreeinclude");
    if include_path.exists()
        && let Ok(text) = fs::read_to_string(&include_path)
    {
        for line in text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            copy_raw.push(trimmed.to_string());
        }
    }

    if let Some(local_cfg) = local {
        copy_raw.extend(local_cfg.copy);
        link_raw.extend(local_cfg.link);
        for cmd in local_cfg.setup {
            let trimmed = cmd.trim();
            if trimmed.is_empty() {
                continue;
            }
            setup.push(SetupStepSpec {
                label: trimmed.to_string(),
                command: trimmed.to_string(),
                source: SetupSource::Local,
            });
        }
        teardown.extend(
            local_cfg
                .teardown
                .into_iter()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
        );
        if !local_cfg.wait_for_setup {
            wait_for_setup = false;
        }
    }

    let copy = filter_safe_paths(repo_root, copy_raw, &mut rejected_paths);
    let link = filter_safe_paths(repo_root, link_raw, &mut rejected_paths);

    Ok(ResolvedSetup {
        copy,
        link,
        setup,
        teardown,
        wait_for_setup,
        repo_hash: raw.hash,
        repo_file: raw.source_file,
        rejected_paths,
    })
}

pub fn save_repo_setup(repo_root: &Path, config: &SetupConfig) -> Result<String, SetupConfigError> {
    let toml_path = repo_root.join(".pas").join("worktree.toml");
    let toml_str = toml::to_string_pretty(config).map_err(|e| SetupConfigError {
        file: ".pas/worktree.toml".into(),
        reason: one_line(e),
    })?;
    let bytes = toml_str.as_bytes();
    crate::jsonl::atomic_write_file(&toml_path, bytes).map_err(|e| SetupConfigError {
        file: ".pas/worktree.toml".into(),
        reason: one_line(e),
    })?;
    Ok(sha256_hex(bytes))
}
