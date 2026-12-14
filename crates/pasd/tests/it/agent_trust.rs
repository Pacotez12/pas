use pasd::agent_trust::{mark_agy, mark_claude, mark_codex};
use std::fs;

#[test]
fn writes_trust_atomically_without_duplicates_or_losing_keys() {
    let td = tempfile::tempdir().unwrap();
    let project = td.path().join("repo");
    fs::create_dir(&project).unwrap();
    let claude = td.path().join("claude.json");
    fs::write(&claude, r#"{"other":1}"#).unwrap();
    assert!(mark_claude(&claude, &project).unwrap());
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&fs::read_to_string(&claude).unwrap()).unwrap()["other"],
        1
    );
    let agy = td.path().join("agy.json");
    assert!(mark_agy(&agy, &project).unwrap());
    assert!(!mark_agy(&agy, &project).unwrap());
    let codex = td.path().join("config.toml");
    fs::write(&codex, "# keep\n[projects]\n").unwrap();
    assert!(mark_codex(&codex, &project).unwrap());
    assert!(
        fs::read_to_string(codex)
            .unwrap()
            .contains("trust_level = \"trusted\"")
    );
}

#[test]
fn creates_missing_agent_configuration_before_first_trust() {
    let td = tempfile::tempdir().unwrap();
    let project = td.path().join("repo");
    fs::create_dir(&project).unwrap();

    let claude = td.path().join("home/.claude.json");
    assert!(mark_claude(&claude, &project).unwrap());
    assert!(claude.is_file());

    let codex = td.path().join("home/.codex/config.toml");
    assert!(mark_codex(&codex, &project).unwrap());
    assert!(codex.is_file());

    let agy = td.path().join("home/.gemini/antigravity-cli/settings.json");
    assert!(mark_agy(&agy, &project).unwrap());
    assert!(agy.is_file());
}
