use std::fs;
use std::path::PathBuf;

use pas_core::protocol::{CreateParams, Mode};
use pasd::manager::Manager;
use pasd::naming::{clean_first_prompt, derive_session_title};
use tempfile::tempdir;

#[test]
fn agent_title_preferred() {
    let dir = tempdir().unwrap();
    let transcript = dir.path().join("conv.jsonl");
    fs::write(
        &transcript,
        "{\"type\":\"custom-title\",\"customTitle\":\"Mi tarea real\"}\n{\"type\":\"ai-title\",\"aiTitle\":\"Otro título\"}\n",
    )
    .unwrap();

    let title = derive_session_title(
        Some(&transcript),
        Some("hola, por favor arreglá el seeder"),
        "Claude",
    );
    assert_eq!(title, "Mi tarea real");
}

#[test]
fn first_prompt_cleanup() {
    assert_eq!(
        clean_first_prompt("hola, por favor revisá por qué el seeder duplica turnos hoy"),
        "Revisá por qué el seeder duplica turnos…"
    );
    assert_eq!(
        clean_first_prompt("Che buenas, arreglá el bug"),
        "Arreglá el bug"
    );
    let short = clean_first_prompt("Arreglá el bug");
    assert!(!short.ends_with('…'));
    let long = clean_first_prompt(
        "Implementar exportación completa de comprobantes fiscales para el módulo contable",
    );
    assert!(long.chars().count() <= 40, "too long: {long}");
    assert!(!long.ends_with(' '));
}

#[test]
fn title_from_code_block_prompt() {
    let p1 = clean_first_prompt("arreglá este error:\n```rust\nfn main() {}\n```");
    assert_eq!(p1, "Arreglá este error:");

    let p2 = derive_session_title(
        None,
        Some("```rust\nfn main() { println!(\"hola\"); }\n```"),
        "Claude",
    );
    assert_eq!(p2, "Sesión de Claude");
}

#[tokio::test]
async fn user_rename_never_overwritten() {
    let mgr = Manager::new(50);
    let dir = tempdir().unwrap();
    let session = mgr
        .create(CreateParams {
            command: vec!["bash".into(), "--norc".into()],
            cwd: PathBuf::from(dir.path()),
            title: Some("Original".into()),
            env: Default::default(),
            cols: 80,
            rows: 24,
            project_id: None,
            account_id: None,
            mode: Mode::Terminal,
            worktree: None,
            worktree_id: None,
            parent_id: None,
            auto_close: false,
        })
        .unwrap();
    let id = session.info().id;

    let renamed = mgr.rename_session(&id, "Nombre manual").unwrap();
    assert_eq!(renamed.title, "Nombre manual");

    // Attempting auto-title update afterwards does NOT overwrite manual rename
    mgr.apply_auto_title(&id, "Título automático");
    assert_eq!(mgr.get(&id).unwrap().info().title, "Nombre manual");

    let _ = mgr.kill(&id);
}
