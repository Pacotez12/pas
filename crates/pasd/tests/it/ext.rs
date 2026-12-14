use std::fs;
use std::os::unix::fs::symlink;

use pas_core::protocol::{AccountInfo, AgentKind};
use pasd::ext::{SkillState, scan_mcp, scan_skills};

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
fn frontmatter_name_and_desc() {
    let td = tempfile::tempdir().unwrap();
    let shared = td.path().join(".agents/skills/alpha");
    fs::create_dir_all(&shared).unwrap();
    fs::write(
        shared.join("SKILL.md"),
        "---\nname: Alpha\ndescription: Does alpha things\n---\n",
    )
    .unwrap();
    let rows = scan_skills(td.path(), &[]).unwrap();
    assert_eq!(rows[0].name, "Alpha");
    assert_eq!(rows[0].desc, "Does alpha things");
}

#[test]
fn symlink_to_shared_is_has_and_secrets_have_no_values() {
    let td = tempfile::tempdir().unwrap();
    let shared = td.path().join(".agents/skills/alpha");
    let codex = td.path().join("codex/skills");
    fs::create_dir_all(&shared).unwrap();
    fs::create_dir_all(&codex).unwrap();
    fs::write(
        shared.join("SKILL.md"),
        "---\nname: alpha\ndescription: x\n---\n",
    )
    .unwrap();
    symlink(&shared, codex.join("alpha")).unwrap();
    let rows = scan_skills(
        td.path(),
        &[account(AgentKind::Codex, &td.path().join("codex"))],
    )
    .unwrap();
    assert!(matches!(
        rows[0].per_agent.get("codex"),
        Some(SkillState::Has)
    ));

    fs::create_dir_all(td.path().join("claude")).unwrap();
    fs::write(
        td.path().join(".claude.json"),
        r#"{"mcpServers":{"db":{"command":"run","env":{"DB_PASSWORD_FILE":"/secret"}}}}"#,
    )
    .unwrap();
    let mcp = scan_mcp(
        td.path(),
        &[account(AgentKind::Claude, &td.path().join("claude"))],
    )
    .unwrap();
    assert_eq!(
        mcp[0].defs["claude"].as_ref().unwrap().secrets,
        vec!["DB_PASSWORD_FILE"]
    );
}

#[test]
fn agy_paths_plugins_and_builtins_are_read_only_and_listed() {
    let td = tempfile::tempdir().unwrap();
    let agy = td.path().join(".gemini/config");
    let external = td.path().join("external/agy-only");
    fs::create_dir_all(&external).unwrap();
    fs::write(
        external.join("SKILL.md"),
        "---\nname: agy-only\ndescription: only agy\n---\n",
    )
    .unwrap();
    fs::create_dir_all(&agy).unwrap();
    fs::write(
        agy.join("skills.json"),
        format!(r#"{{"entries":[{{"path":"{}"}}]}}"#, external.display()),
    )
    .unwrap();
    let builtin = agy.join("antigravity-cli/builtin/skills/builtin");
    fs::create_dir_all(&builtin).unwrap();
    fs::write(
        builtin.join("SKILL.md"),
        "---\nname: builtin\ndescription: factory\n---\n",
    )
    .unwrap();
    let plugin = td
        .path()
        .join(".claude/plugins/cache/vendor/pkg/skills/deep");
    fs::create_dir_all(&plugin).unwrap();
    fs::write(
        plugin.join("SKILL.md"),
        "---\nname: plugin\ndescription: plugin\n---\n",
    )
    .unwrap();
    let rows = scan_skills(
        td.path(),
        &[
            account(AgentKind::Agy, &agy),
            account(AgentKind::Claude, &td.path().join(".claude")),
        ],
    )
    .unwrap();
    assert!(matches!(
        rows.iter()
            .find(|r| r.name == "agy-only")
            .unwrap()
            .per_agent
            .get("agy"),
        Some(SkillState::Has)
    ));
    assert!(matches!(
        rows.iter()
            .find(|r| r.name == "builtin")
            .unwrap()
            .per_agent
            .get("agy"),
        Some(SkillState::Builtin)
    ));
    assert!(matches!(
        rows.iter()
            .find(|r| r.name == "plugin")
            .unwrap()
            .per_agent
            .get("claude"),
        Some(SkillState::Plugin)
    ));
    assert!(external.join("SKILL.md").is_file());
}

#[test]
fn broken_and_cyclic_skill_links_are_listed_without_following_them() {
    let td = tempfile::tempdir().unwrap();
    let root = td.path().join(".codex/skills");
    fs::create_dir_all(&root).unwrap();
    symlink(root.join("missing"), root.join("broken")).unwrap();
    symlink(root.join("cycle-b"), root.join("cycle-a")).unwrap();
    symlink(root.join("cycle-a"), root.join("cycle-b")).unwrap();
    let rows = scan_skills(
        td.path(),
        &[account(AgentKind::Codex, &td.path().join(".codex"))],
    )
    .unwrap();
    assert!(matches!(
        rows.iter()
            .find(|r| r.name == "broken")
            .unwrap()
            .per_agent
            .get("codex"),
        Some(SkillState::BrokenLink)
    ));
    assert!(rows.iter().any(|r| r.name == "cycle-a"));
}

#[test]
fn empty_agy_mcp_config_is_no_servers() {
    let td = tempfile::tempdir().unwrap();
    let agy = td.path().join(".gemini/config");
    fs::create_dir_all(&agy).unwrap();
    fs::write(agy.join("mcp_config.json"), "").unwrap();
    assert!(
        scan_mcp(td.path(), &[account(AgentKind::Agy, &agy)])
            .unwrap()
            .is_empty()
    );
}
