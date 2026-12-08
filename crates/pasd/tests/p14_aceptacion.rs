// Aceptación P14 (escritos por el orquestador a partir de la spec 2026-12-05-pas-p14-skills-mcp.md).
// No se cambian para que pasen: se cambia el código.
use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::symlink;

use pas_core::protocol::{AccountInfo, AgentKind};
use pasd::ext::mcp::McpDef;
use pasd::ext::mcp_ops::build_argv;
use pasd::ext::skills_ops::{diff_skill, link_skill, promote_skill};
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

fn skill(dir: &std::path::Path, name: &str, body: &str) {
    fs::create_dir_all(dir.join(name)).unwrap();
    fs::write(
        dir.join(name).join("SKILL.md"),
        format!("---\nname: {name}\ndescription: d\n---\n{body}\n"),
    )
    .unwrap();
}

#[test]
fn p14_promote_copies_to_shared_and_leaves_original_untouched() {
    let td = tempfile::tempdir().unwrap();
    let codex_skills = td.path().join(".codex/skills");
    skill(&codex_skills, "beta", "propia de codex");
    fs::write(codex_skills.join("beta/extra.md"), "referencia").unwrap();
    promote_skill(td.path(), "beta", AgentKind::Codex).expect("promote");
    let shared = td.path().join(".agents/skills/beta");
    assert!(
        fs::read_to_string(shared.join("SKILL.md"))
            .unwrap()
            .contains("propia de codex")
    );
    assert_eq!(
        fs::read_to_string(shared.join("extra.md")).unwrap(),
        "referencia"
    );
    let original = codex_skills.join("beta");
    let meta = fs::symlink_metadata(&original).expect("la original tiene que seguir existiendo");
    assert!(
        meta.is_dir() && !meta.file_type().is_symlink(),
        "la spec dice que la original queda intacta, no reemplazada"
    );
    assert_eq!(
        fs::read_to_string(original.join("extra.md")).unwrap(),
        "referencia"
    );
}

#[test]
fn p14_link_creates_symlink_to_shared() {
    let td = tempfile::tempdir().unwrap();
    skill(&td.path().join(".agents/skills"), "alpha", "x");
    fs::create_dir_all(td.path().join(".codex/skills")).unwrap();
    link_skill(td.path(), "alpha", AgentKind::Codex).expect("link");
    let dest = td.path().join(".codex/skills/alpha");
    assert!(
        fs::symlink_metadata(&dest)
            .unwrap()
            .file_type()
            .is_symlink()
    );
    assert_eq!(
        fs::read_link(&dest).unwrap(),
        td.path().join(".agents/skills/alpha")
    );
}

#[test]
fn p14_link_refuses_existing_folder_and_does_not_touch_it() {
    let td = tempfile::tempdir().unwrap();
    skill(&td.path().join(".agents/skills"), "alpha", "compartida");
    skill(&td.path().join(".codex/skills"), "alpha", "local");
    let err =
        link_skill(td.path(), "alpha", AgentKind::Codex).expect_err("no debe pisar una carpeta");
    assert!(
        err.to_string().contains("no la reemplacé"),
        "mensaje: {err}"
    );
    assert!(
        fs::read_to_string(td.path().join(".codex/skills/alpha/SKILL.md"))
            .unwrap()
            .contains("local")
    );
}

#[test]
fn p14_diff_shows_both_versions_of_skill_md() {
    let td = tempfile::tempdir().unwrap();
    skill(
        &td.path().join(".agents/skills"),
        "alpha",
        "linea compartida",
    );
    skill(&td.path().join(".codex/skills"), "alpha", "linea local");
    let diff = diff_skill(td.path(), "alpha", AgentKind::Codex).expect("diff");
    assert!(
        diff.contains("linea compartida") && diff.contains("linea local"),
        "el diff no muestra los cambios: {diff}"
    );
}

#[test]
fn p14_copy_with_other_content_is_differs() {
    let td = tempfile::tempdir().unwrap();
    skill(&td.path().join(".agents/skills"), "alpha", "uno");
    skill(&td.path().join(".codex/skills"), "alpha", "dos");
    let rows = scan_skills(
        td.path(),
        &[account(AgentKind::Codex, &td.path().join(".codex"))],
    )
    .unwrap();
    let row = rows.iter().find(|r| r.name == "alpha").unwrap();
    assert!(
        matches!(row.per_agent.get("codex"), Some(SkillState::Differs)),
        "{:?}",
        row.per_agent
    );
}

#[test]
fn p14_codex_toml_and_claude_project_mcp_are_listed() {
    let td = tempfile::tempdir().unwrap();
    fs::create_dir_all(td.path().join(".codex")).unwrap();
    fs::write(
        td.path().join(".codex/config.toml"),
        "[mcp_servers.docs]\ncommand = \"docs-mcp\"\nargs = [\"--stdio\"]\n",
    )
    .unwrap();
    fs::create_dir_all(td.path().join(".claude")).unwrap();
    fs::write(
        td.path().join(".claude.json"),
        r#"{"projects":{"/repo":{"mcpServers":{"db":{"command":"db-mcp"}}}}}"#,
    )
    .unwrap();
    let rows = scan_mcp(
        td.path(),
        &[
            account(AgentKind::Codex, &td.path().join(".codex")),
            account(AgentKind::Claude, &td.path().join(".claude")),
        ],
    )
    .unwrap();
    let docs = rows
        .iter()
        .find(|r| r.name == "docs")
        .expect("falta el MCP de config.toml de Codex");
    assert_eq!(
        docs.defs["codex"].as_ref().unwrap().command.as_deref(),
        Some("docs-mcp")
    );
    assert!(
        rows.iter().any(|r| r.name == "db"),
        "falta el MCP por proyecto de ~/.claude.json"
    );
}

#[test]
fn p14_secrets_are_blank_and_reported_never_copied() {
    let mut env = BTreeMap::new();
    env.insert(
        "API_TOKEN".to_string(),
        Some("valor-secreto-123".to_string()),
    );
    env.insert("PORT".to_string(), Some("8080".to_string()));
    let def = McpDef {
        kind: "stdio".into(),
        command: Some("srv".into()),
        args: vec!["--x; rm -rf /".into()],
        url: None,
        env,
        secrets: vec!["API_TOKEN".into()],
    };
    for to in [AgentKind::Claude, AgentKind::Codex] {
        let (argv, skipped) = build_argv(&def, to, "srv");
        assert!(
            !argv.join(" ").contains("valor-secreto-123"),
            "{to:?}: el secreto se copió: {argv:?}"
        );
        assert_eq!(skipped, vec!["API_TOKEN".to_string()]);
        assert!(
            argv.iter().any(|a| a.contains("--x; rm -rf /")),
            "{to:?}: el argumento tiene que pasar literal: {argv:?}"
        );
        assert!(
            argv.join(" ").contains("8080"),
            "{to:?}: las variables no secretas se copian: {argv:?}"
        );
    }
}
