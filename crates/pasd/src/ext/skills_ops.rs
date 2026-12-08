use pas_core::protocol::AgentKind;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, thiserror::Error)]
pub enum SkillOpError {
    #[error("No encontré la skill solicitada. Actualizá la vista y volvé a intentar.")]
    NotFound,
    #[error(
        "Ya hay una carpeta {0}; no la reemplacé. Si querés usar la compartida, borrala vos y reintentá."
    )]
    Existing(String),
    #[error("No pude modificar la skill: {0}. Revisá los permisos y volvé a intentar.")]
    Io(#[from] std::io::Error),
}

fn target(home: &Path, agent: AgentKind, name: &str) -> PathBuf {
    home.join(match agent {
        AgentKind::Claude => ".claude/skills",
        AgentKind::Codex => ".codex/skills",
        AgentKind::Agy => ".gemini/config/skills",
    })
    .join(name)
}
pub fn link_skill(home: &Path, name: &str, agent: AgentKind) -> Result<(), SkillOpError> {
    let shared = home.join(".agents/skills").join(name);
    if !shared.is_dir() {
        return Err(SkillOpError::NotFound);
    }
    let dest = target(home, agent, name);
    fs::create_dir_all(dest.parent().unwrap())?;
    if dest.exists() || dest.is_symlink() {
        return Err(SkillOpError::Existing(name.into()));
    }
    std::os::unix::fs::symlink(shared, dest)?;
    Ok(())
}
pub fn promote_skill(home: &Path, name: &str, agent: AgentKind) -> Result<(), SkillOpError> {
    let source = target(home, agent, name);
    if !source.exists() {
        return Err(SkillOpError::NotFound);
    }
    let shared = home.join(".agents/skills").join(name);
    if shared.exists() {
        return Err(SkillOpError::Existing(name.into()));
    }
    copy_tree(&source, &shared)?;
    Ok(())
}
fn copy_tree(from: &Path, to: &Path) -> Result<(), SkillOpError> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let p = entry?.path();
        let d = to.join(p.file_name().unwrap());
        if p.is_dir() {
            copy_tree(&p, &d)?;
        } else {
            fs::copy(p, d)?;
        }
    }
    Ok(())
}
pub fn diff_skill(home: &Path, name: &str, agent: AgentKind) -> Result<String, SkillOpError> {
    let shared = fs::read_to_string(home.join(".agents/skills").join(name).join("SKILL.md"))
        .map_err(|_| SkillOpError::NotFound)?;
    let local = fs::read_to_string(target(home, agent, name).join("SKILL.md"))
        .map_err(|_| SkillOpError::NotFound)?;
    let mut diff = format!("--- shared\n+++ {}\n", agent.as_str());
    let shared_lines: Vec<_> = shared.lines().collect();
    let local_lines: Vec<_> = local.lines().collect();
    let common = shared_lines.len().min(local_lines.len());
    for index in 0..common {
        if shared_lines[index] == local_lines[index] {
            diff.push_str(" ");
            diff.push_str(shared_lines[index]);
        } else {
            diff.push_str("-");
            diff.push_str(shared_lines[index]);
            diff.push('\n');
            diff.push_str("+");
            diff.push_str(local_lines[index]);
        }
        diff.push('\n');
    }
    for line in &shared_lines[common..] {
        diff.push('-');
        diff.push_str(line);
        diff.push('\n');
    }
    for line in &local_lines[common..] {
        diff.push('+');
        diff.push_str(line);
        diff.push('\n');
    }
    Ok(diff)
}
