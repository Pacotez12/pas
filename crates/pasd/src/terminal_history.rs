use std::collections::BTreeMap;
use std::fs::{self, OpenOptions, Permissions};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use sha2::{Digest, Sha256};

pub fn stable_worktree_id(
    project_id: Option<&str>,
    cwd: &Path,
    worktree_id: Option<&str>,
) -> String {
    if let Some(id) = worktree_id.filter(|id| !id.trim().is_empty()) {
        return id.to_string();
    }
    let canonical = fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
    let source = format!("{}\0{}", project_id.unwrap_or("main"), canonical.display());
    format!("main_{}", short_hash(source.as_bytes()))
}

pub fn prepare(
    _worktree_path: &Path,
    worktree_id: &str,
    shell: &str,
    enabled: bool,
    data_dir: &Path,
    inherited: &BTreeMap<String, String>,
) -> BTreeMap<String, String> {
    if !enabled || worktree_id.is_empty() {
        return BTreeMap::new();
    }

    let shell_name = Path::new(shell)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default();
    if !matches!(shell_name, "zsh" | "bash" | "fish") {
        return BTreeMap::new();
    }

    let history_key = history_key(worktree_id);
    let history_dir = data_dir.join("history").join(&history_key);
    if fs::create_dir_all(&history_dir).is_err() {
        return BTreeMap::new();
    }
    let _ = fs::set_permissions(
        history_dir.parent().unwrap_or(&history_dir),
        Permissions::from_mode(0o700),
    );
    let _ = fs::set_permissions(&history_dir, Permissions::from_mode(0o700));

    if shell_name == "fish" {
        return BTreeMap::from([(String::from("fish_history"), format!("pas_{history_key}"))]);
    }

    let target = history_dir.join(format!("{shell_name}_history"));
    let created = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target);
    if let Ok(file) = created {
        let _ = file.set_permissions(Permissions::from_mode(0o600));
        let source = inherited
            .get("HISTFILE")
            .map(std::path::PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME")
                    .map(|home| Path::new(&home).join(format!(".{shell_name}_history")))
            });
        if let Some(source) = source {
            let _ = fs::copy(source, &target);
            let _ = fs::set_permissions(&target, Permissions::from_mode(0o600));
        }
    }
    BTreeMap::from([(String::from("HISTFILE"), target.display().to_string())])
}

fn sanitize(value: &str) -> String {
    value
        .chars()
        .map(|ch| match ch {
            'Á' | 'á' => 'a',
            'É' | 'é' => 'e',
            'Í' | 'í' => 'i',
            'Ó' | 'ó' => 'o',
            'Ú' | 'ú' => 'u',
            'Ñ' | 'ñ' => 'n',
            ch if ch.is_ascii_alphanumeric() => ch.to_ascii_lowercase(),
            _ => '_',
        })
        .collect()
}

fn history_key(value: &str) -> String {
    format!("{}_{}", sanitize(value), short_hash(value.as_bytes()))
}

fn short_hash(value: &[u8]) -> String {
    let digest = Sha256::digest(value);
    digest[..4]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::fs;
    use std::path::Path;
    use tempfile::tempdir;

    use super::{prepare, stable_worktree_id};

    #[test]
    fn main_project_ids_are_stable_and_project_specific() {
        let cwd = Path::new("/tmp/projects/neutral-app");
        assert_eq!(
            stable_worktree_id(Some("project-a"), cwd, None),
            stable_worktree_id(Some("project-a"), cwd, None)
        );
        assert_ne!(
            stable_worktree_id(Some("project-a"), cwd, None),
            stable_worktree_id(Some("project-b"), cwd, None)
        );
    }

    #[test]
    fn sanitized_ids_with_different_originals_do_not_collide() {
        let dir = tempdir().unwrap();
        let a = prepare(
            Path::new("/worktree"),
            "wt-a",
            "/bin/zsh",
            true,
            dir.path(),
            &BTreeMap::new(),
        );
        let b = prepare(
            Path::new("/worktree"),
            "wt_a",
            "/bin/zsh",
            true,
            dir.path(),
            &BTreeMap::new(),
        );
        assert_ne!(a.get("HISTFILE"), b.get("HISTFILE"));
    }

    #[test]
    fn zsh_and_bash_receive_separate_history_paths() {
        let dir = tempdir().unwrap();
        let first = prepare(
            Path::new("/worktree-a"),
            "wt-a",
            "/bin/zsh",
            true,
            dir.path(),
            &BTreeMap::from([("HISTFILE".into(), "/home/user/.zsh_history".into())]),
        );
        let second = prepare(
            Path::new("/worktree-b"),
            "wt-b",
            "/bin/bash",
            true,
            dir.path(),
            &BTreeMap::from([("HISTFILE".into(), "/home/user/.bash_history".into())]),
        );

        assert!(first.get("HISTFILE").unwrap().contains("history/wt_a_"));
        assert!(second.get("HISTFILE").unwrap().contains("history/wt_b_"));
        assert_ne!(first.get("HISTFILE"), second.get("HISTFILE"));
    }

    #[test]
    fn fish_receives_a_sanitized_history_name() {
        let dir = tempdir().unwrap();
        let env = prepare(
            Path::new("/worktree"),
            "Feature/Á",
            "/usr/bin/fish",
            true,
            dir.path(),
            &BTreeMap::new(),
        );
        assert!(
            env.get("fish_history")
                .unwrap()
                .starts_with("pas_feature_a_")
        );
        assert!(!env.contains_key("HISTFILE"));
    }

    #[test]
    fn disabled_history_does_not_change_the_environment() {
        let dir = tempdir().unwrap();
        let inherited = BTreeMap::from([("HISTFILE".into(), "/home/user/.zsh_history".into())]);
        let env = prepare(
            Path::new("/worktree"),
            "wt",
            "/bin/zsh",
            false,
            dir.path(),
            &inherited,
        );
        assert!(env.is_empty());
        assert!(!dir.path().join("history").exists());
    }

    #[test]
    fn seeds_a_history_once_without_overwriting_new_commands() {
        let dir = tempdir().unwrap();
        let home = tempdir().unwrap();
        let global = home.path().join(".zsh_history");
        fs::write(&global, ": 1:0;echo original\n").unwrap();
        let inherited = BTreeMap::from([("HISTFILE".into(), global.display().to_string())]);

        let env = prepare(
            Path::new("/worktree"),
            "wt",
            "/bin/zsh",
            true,
            dir.path(),
            &inherited,
        );
        let history = Path::new(env.get("HISTFILE").unwrap());
        assert_eq!(
            fs::read_to_string(history).unwrap(),
            ": 1:0;echo original\n"
        );

        fs::write(history, ": 1:0;echo new\n").unwrap();
        let _ = prepare(
            Path::new("/worktree"),
            "wt",
            "/bin/zsh",
            true,
            dir.path(),
            &inherited,
        );
        assert_eq!(fs::read_to_string(history).unwrap(), ": 1:0;echo new\n");
    }

    #[test]
    fn real_interactive_shells_keep_the_pas_history_path() {
        let dir = tempdir().unwrap();
        let home = tempdir().unwrap();
        fs::write(home.path().join(".zsh_history"), "original\n").unwrap();
        fs::write(
            home.path().join(".zshrc"),
            "[ -z \"$HISTFILE\" ] && HISTFILE=\"$HOME/.zsh_history\"\n",
        )
        .unwrap();
        fs::write(
            home.path().join(".bashrc"),
            "[ -z \"$HISTFILE\" ] && HISTFILE=\"$HOME/.bash_history\"\n",
        )
        .unwrap();

        for shell in ["zsh", "bash"] {
            let inherited = BTreeMap::from([(
                "HISTFILE".into(),
                home.path()
                    .join(format!(".{shell}_history"))
                    .display()
                    .to_string(),
            )]);
            let env = prepare(
                Path::new("/worktree"),
                shell,
                &format!("/bin/{shell}"),
                true,
                dir.path(),
                &inherited,
            );
            let output = std::process::Command::new(shell)
                .args(["-i", "-c", "printf '%s' \"$HISTFILE\""])
                .env("HOME", home.path())
                .envs(&env)
                .output()
                .unwrap();
            assert!(output.status.success());
            assert_eq!(String::from_utf8_lossy(&output.stdout), env["HISTFILE"]);
        }
    }
}
