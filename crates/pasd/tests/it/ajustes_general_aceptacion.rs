// Aceptación 2026-12-07: Ajustes · General (mockup aprobado ajustes-general-2325.html).
// Interfaz pedida en pasd::config:
//   pub struct GeneralSettings { notifications: bool, quota_warn_percent: f32, editor: Option<String>,
//     worktrees_dir: Option<PathBuf>, discover_dirs: Option<Vec<PathBuf>>, scheduled_morning: String, max_worker_depth: u8 }
//   pub fn read_general(path: &Path) -> Result<GeneralSettings, ConfigError>
//   pub fn write_general(path: &Path, g: &GeneralSettings) -> Result<(), ConfigError>
use std::fs;
use std::path::PathBuf;

use pasd::config::{Config, read_general, write_general};

const ORIGINAL: &str = "# mis notas, no borrar\nquota_warn_percent = 80\n\n[waiting_patterns]\nclaude = [\"Do you want\"]\n";

#[test]
fn defaults_when_file_missing() {
    let td = tempfile::tempdir().unwrap();
    let g = read_general(&td.path().join("config.toml")).unwrap();
    assert!(g.notifications);
    assert_eq!(g.quota_warn_percent, 80.0);
    assert_eq!(g.scheduled_morning, "08:30");
    assert_eq!(g.max_worker_depth, 2);
    assert_eq!(g.editor, None);
}

#[test]
fn write_keeps_comments_and_patterns_and_round_trips() {
    let td = tempfile::tempdir().unwrap();
    let p = td.path().join("config.toml");
    fs::write(&p, ORIGINAL).unwrap();
    let mut g = read_general(&p).unwrap();
    g.notifications = false;
    g.quota_warn_percent = 70.0;
    g.editor = Some("code -g".into());
    g.worktrees_dir = Some(PathBuf::from("/tmp/wts"));
    g.discover_dirs = Some(vec![
        PathBuf::from("/home/x/Proyectos"),
        PathBuf::from("/home/x/Trabajo"),
    ]);
    g.scheduled_morning = "07:45".into();
    g.max_worker_depth = 3;
    write_general(&p, &g).unwrap();

    let text = fs::read_to_string(&p).unwrap();
    assert!(
        text.contains("# mis notas, no borrar"),
        "se perdió el comentario:\n{text}"
    );
    let cfg: Config = toml::from_str(&text).unwrap();
    assert_eq!(
        cfg.waiting_patterns["claude"],
        vec!["Do you want".to_string()]
    );
    assert_eq!(read_general(&p).unwrap(), g);
}

#[test]
fn rejects_invalid_values_without_touching_file() {
    let td = tempfile::tempdir().unwrap();
    let p = td.path().join("config.toml");
    fs::write(&p, ORIGINAL).unwrap();
    let base = read_general(&p).unwrap();
    for bad in [
        {
            let mut g = base.clone();
            g.quota_warn_percent = 120.0;
            g
        },
        {
            let mut g = base.clone();
            g.quota_warn_percent = -1.0;
            g
        },
        {
            let mut g = base.clone();
            g.scheduled_morning = "25:00".into();
            g
        },
        {
            let mut g = base.clone();
            g.scheduled_morning = "manana".into();
            g
        },
        {
            let mut g = base.clone();
            g.max_worker_depth = 0;
            g
        },
    ] {
        let err = write_general(&p, &bad).unwrap_err().to_string();
        assert!(!err.is_empty());
        assert_eq!(fs::read_to_string(&p).unwrap(), ORIGINAL);
    }
}
