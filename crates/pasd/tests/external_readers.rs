use std::fs;
use tempfile::tempdir;

use pas_core::protocol::{AccountInfo, AgentKind};
use pasd::external::{list_all, read_agy_conversations, read_codex_conversations};

#[test]
fn lee_conversaciones_codex_desde_index_y_rollout_de_fixture() {
    let td = tempdir().unwrap();
    fs::write(
        td.path().join("session_index.jsonl"),
        r#"{"id":"codex-1","thread_name":"Arreglar gastos","updated_at":"2026-12-07T10:00:00Z","cwd":"/tmp/pockt"}
"#,
    )
    .unwrap();
    let rollout = td.path().join("rollout.jsonl");
    fs::write(
        &rollout,
        r#"{"type":"event_msg","payload":{"type":"user_message","message":"revisá el formulario"}}
{"type":"event_msg","payload":{"type":"agent_message","message":"Listo, quedó validado."}}
"#,
    )
    .unwrap();

    let items = read_codex_conversations(&td.path().join("session_index.jsonl"), &[rollout]);
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].agent, AgentKind::Codex);
    assert_eq!(items[0].id, "codex-1");
    assert_eq!(items[0].title, "Arreglar gastos");
    assert_eq!(items[0].last_message, "Listo, quedó validado.");
}

#[test]
fn lee_conversaciones_agy_y_su_workspace_desde_fixture() {
    let td = tempdir().unwrap();
    let history = td.path().join("history.jsonl");
    fs::write(
        &history,
        r#"{"conversationId":"agy-1","title":"Deploy","workspace":"/tmp/proyecto","updatedAt":"2026-12-07T11:00:00Z","lastMessage":"Terminé el deploy."}
"#,
    )
    .unwrap();

    let items = read_agy_conversations(&history);
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].agent, AgentKind::Agy);
    assert_eq!(items[0].id, "agy-1");
    assert_eq!(items[0].cwd.to_string_lossy(), "/tmp/proyecto");
    assert_eq!(items[0].last_message, "Terminé el deploy.");
}

#[test]
fn lista_externa_deduplica_cuentas_y_no_deja_que_una_cuenta_llene_el_limite() {
    let td = tempdir().unwrap();
    let claude = td.path().join("claude");
    let agy = td.path().join("agy");
    fs::create_dir_all(claude.join("projects/p")).unwrap();
    fs::create_dir_all(agy.join("antigravity-cli")).unwrap();
    fs::write(
        claude.join("projects/p/shared.jsonl"),
        r#"{"cwd":"/tmp/repo","customTitle":"Compartida"}
"#,
    )
    .unwrap();
    let history = agy.join("antigravity-cli/history.jsonl");
    let mut agy_lines = String::new();
    for i in 0..3 {
        agy_lines.push_str(&format!(
            r#"{{"id":"agy-{i}","updatedAt":{},"cwd":"/tmp/repo"}}
"#,
            2_000 + i
        ));
    }
    fs::write(history, agy_lines).unwrap();
    let account =
        |id: &str, agent: AgentKind, config_dir: &std::path::Path, owned: bool| AccountInfo {
            id: id.into(),
            agent,
            name: id.into(),
            config_dir: config_dir.into(),
            owned,
            created_at: 0,
            hooks_installed: false,
            identity: None,
            color: String::new(),
        };
    let items = list_all(
        &[
            account("claude-owner", AgentKind::Claude, &claude, true),
            account("claude-copy", AgentKind::Claude, &claude, false),
            account("agy", AgentKind::Agy, &agy, true),
        ],
        &[],
    );
    assert_eq!(items.iter().filter(|i| i.id == "shared").count(), 1);
    assert_eq!(
        items
            .iter()
            .find(|i| i.id == "shared")
            .unwrap()
            .account_id
            .as_deref(),
        Some("claude-owner")
    );
    assert_eq!(
        items.iter().filter(|i| i.agent == AgentKind::Agy).count(),
        3
    );
}
