// Aceptación 2026-12-06: filas falsas en Skills y MCP (.system, .trash, <name>, Skill-Name-With-Hyphens).
use std::fs;

use pas_core::protocol::{AccountInfo, AgentKind};
use pasd::ext::scan_skills;

fn account(agent: AgentKind, dir: &std::path::Path) -> AccountInfo {
    AccountInfo {
        id: agent.as_str().into(),
        agent,
        name: agent.as_str().into(),
        config_dir: dir.into(),
        owned: false,
        created_at: 0,
        hooks_installed: false,
        identity: None,
        color: String::new(),
    }
}

#[test]
fn only_the_first_frontmatter_block_names_the_skill() {
    let td = tempfile::tempdir().unwrap();
    let dir = td.path().join(".agents/skills/writing-skills");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("SKILL.md"), "---\nname: writing-skills\ndescription: Real one\n---\n\n# Template\n\n```\n---\nname: Skill-Name-With-Hyphens\ndescription: Use when [x]\n---\n```\n").unwrap();
    let rows = scan_skills(td.path(), &[]).unwrap();
    let names: Vec<_> = rows.iter().map(|r| r.name.as_str()).collect();
    assert_eq!(names, vec!["writing-skills"]);
    assert_eq!(rows[0].desc, "Real one");
}

#[test]
fn hidden_folders_are_not_skills() {
    let td = tempfile::tempdir().unwrap();
    for p in [
        ".agents/skills/.system",
        "claude/skills/.trash",
        "codex/skills/.system",
    ] {
        let d = td.path().join(p);
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join("SKILL.md"), "---\nname: hidden\n---\n").unwrap();
    }
    let ok = td.path().join("codex/skills/visible");
    fs::create_dir_all(&ok).unwrap();
    fs::write(ok.join("SKILL.md"), "---\nname: visible\n---\n").unwrap();
    let accounts = [
        account(AgentKind::Claude, &td.path().join("claude")),
        account(AgentKind::Codex, &td.path().join("codex")),
    ];
    let rows = scan_skills(td.path(), &accounts).unwrap();
    let names: Vec<_> = rows.iter().map(|r| r.name.as_str()).collect();
    assert_eq!(names, vec!["visible"]);
}

#[test]
fn skill_without_frontmatter_uses_folder_name_not_body_text() {
    let td = tempfile::tempdir().unwrap();
    let dir = td.path().join(".agents/skills/plain");
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("SKILL.md"), "# Plain\n\n---\nname: <name>\n---\n").unwrap();
    let rows = scan_skills(td.path(), &[]).unwrap();
    assert_eq!(rows[0].name, "plain");
}
