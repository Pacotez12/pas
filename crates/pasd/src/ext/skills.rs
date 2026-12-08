use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use pas_core::protocol::AccountInfo;
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub enum SkillState {
    Has,
    Missing,
    Differs,
    BrokenLink,
    Builtin,
    Plugin,
}

#[derive(Debug, Clone, Serialize)]
pub struct SkillRow {
    pub name: String,
    pub desc: String,
    pub shared: bool,
    pub per_agent: BTreeMap<String, SkillState>,
}

fn metadata(dir: &Path) -> Option<(String, String)> {
    let text = fs::read_to_string(dir.join("SKILL.md")).ok()?;
    let mut lines = text.lines();
    let has_frontmatter = lines.next().is_some_and(|line| line.trim() == "---");
    let folder = dir.file_name()?.to_string_lossy().into_owned();
    if !has_frontmatter {
        return Some((folder, String::new()));
    }
    let mut name = None;
    let mut desc = None;
    for line in lines {
        if line.trim() == "---" {
            break;
        }
        if let Some((key, value)) = line.split_once(':') {
            let value = value.trim().trim_matches(['\"', '\'']);
            match key.trim() {
                "name" => name = Some(value.to_string()),
                "description" => desc = Some(value.chars().take(90).collect()),
                _ => {}
            }
        }
    }
    Some((name.unwrap_or(folder), desc.unwrap_or_default()))
}

fn list_dirs(root: &Path) -> Vec<PathBuf> {
    fs::read_dir(root)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            !p.file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with('.'))
                && (p.is_dir() || p.is_symlink())
        })
        .collect()
}

fn add_skill_path(
    rows: &mut BTreeMap<String, SkillRow>,
    path: &Path,
    agent: &str,
    state: SkillState,
) {
    let folder = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let (name, desc) = metadata(path).unwrap_or((folder, String::new()));
    rows.entry(name.clone())
        .or_insert_with(|| SkillRow {
            name,
            desc,
            shared: false,
            per_agent: BTreeMap::new(),
        })
        .per_agent
        .insert(agent.into(), state);
}

fn collect_skill_dirs(root: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path
            .file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with('.'))
        {
            continue;
        }
        if path.is_dir() {
            if path.join("SKILL.md").is_file() {
                out.push(path);
            } else {
                collect_skill_dirs(&path, out);
            }
        }
    }
}

pub fn scan_skills(home: &Path, accounts: &[AccountInfo]) -> std::io::Result<Vec<SkillRow>> {
    let shared_root = home.join(".agents/skills");
    let mut rows: BTreeMap<String, SkillRow> = BTreeMap::new();
    for path in list_dirs(&shared_root) {
        let Some((name, desc)) = metadata(&path) else {
            continue;
        };
        rows.insert(
            name.clone(),
            SkillRow {
                name,
                desc,
                shared: true,
                per_agent: BTreeMap::new(),
            },
        );
    }
    for account in accounts {
        let root = account.config_dir.join("skills");
        for path in list_dirs(&root) {
            let folder = path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            let (name, desc) = metadata(&path).unwrap_or((folder.clone(), String::new()));
            let shared_path = shared_root.join(&folder);
            let state = if path.is_symlink() && fs::canonicalize(&path).is_err() {
                SkillState::BrokenLink
            } else if path.is_symlink()
                && fs::canonicalize(&path).ok().as_ref()
                    == fs::canonicalize(&shared_path).ok().as_ref()
            {
                SkillState::Has
            } else if shared_path.exists()
                && fs::read(path.join("SKILL.md")).ok()
                    != fs::read(shared_path.join("SKILL.md")).ok()
            {
                SkillState::Differs
            } else {
                SkillState::Has
            };
            let row = rows.entry(name.clone()).or_insert_with(|| SkillRow {
                name,
                desc,
                shared: shared_path.exists(),
                per_agent: BTreeMap::new(),
            });
            row.per_agent.insert(account.agent.as_str().into(), state);
        }
        if account.agent == pas_core::protocol::AgentKind::Agy {
            let config = account.config_dir.join("skills.json");
            if let Ok(value) =
                serde_json::from_slice::<serde_json::Value>(&fs::read(config).unwrap_or_default())
            {
                if let Some(entries) = value.get("entries").and_then(|v| v.as_array()) {
                    for entry in entries {
                        if let Some(path) = entry.get("path").and_then(|v| v.as_str()) {
                            add_skill_path(&mut rows, Path::new(path), "agy", SkillState::Has);
                        }
                    }
                }
            }
            for path in list_dirs(&account.config_dir.join("antigravity-cli/builtin/skills")) {
                add_skill_path(&mut rows, &path, "agy", SkillState::Builtin);
            }
        }
        if account.agent == pas_core::protocol::AgentKind::Claude {
            let mut plugins = Vec::new();
            collect_skill_dirs(&account.config_dir.join("plugins/cache"), &mut plugins);
            for skill in plugins {
                add_skill_path(&mut rows, &skill, "claude", SkillState::Plugin);
            }
        }
    }
    Ok(rows.into_values().collect())
}
