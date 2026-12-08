use std::fs;
use std::os::unix::fs::symlink;

use pas_core::protocol::{SetupConfig, SetupSource};
use pasd::setup_config::load_setup;
use tempfile::tempdir;

#[test]
fn pas_toml_wins_over_orca_yaml() {
    let dir = tempdir().unwrap();
    fs::create_dir_all(dir.path().join(".pas")).unwrap();
    fs::write(
        dir.path().join(".pas/worktree.toml"),
        "copy = [\".env\"]\nsetup = [\"echo from-toml\"]\nwait_for_setup = true\n",
    )
    .unwrap();
    fs::write(
        dir.path().join("orca.yaml"),
        "scripts:\n  setup: echo from-orca\nsetupAgentStartupPolicy: start-immediately\n",
    )
    .unwrap();

    let res = load_setup(dir.path(), None).unwrap();
    assert_eq!(res.copy, vec![".env"]);
    assert_eq!(res.setup.len(), 1);
    assert_eq!(res.setup[0].command, "echo from-toml");
    assert!(res.wait_for_setup);
}

#[test]
fn orca_yaml_maps_setup_archive_policy_shared_dirs() {
    let dir = tempdir().unwrap();
    fs::write(
        dir.path().join("orca.yaml"),
        r#"
scripts:
  setup: |
    composer install
    npm ci
  archive: docker compose down
setupAgentStartupPolicy: start-immediately
worktree:
  sharedDirectories:
    - node_modules
    - vendor
"#,
    )
    .unwrap();

    let res = load_setup(dir.path(), None).unwrap();
    assert_eq!(res.link, vec!["node_modules", "vendor"]);
    assert_eq!(res.setup.len(), 1);
    assert_eq!(res.setup[0].label, "setup de orca.yaml");
    assert!(res.setup[0].command.contains("composer install"));
    assert!(res.setup[0].command.contains("npm ci"));
    assert_eq!(res.setup[0].source, SetupSource::Repo);
    assert_eq!(res.teardown, vec!["docker compose down"]);
    assert!(!res.wait_for_setup);
}

#[test]
fn orca_yaml_unknown_keys_ignored() {
    let dir = tempdir().unwrap();
    fs::write(
        dir.path().join("orca.yaml"),
        r#"
x-defaults: &def
  foo: bar
custom_section:
  <<: *def
  extra: 123
scripts:
  setup: echo ok
  other: ignored
"#,
    )
    .unwrap();

    let res = load_setup(dir.path(), None).unwrap();
    assert_eq!(res.setup.len(), 1);
    assert_eq!(res.setup[0].command, "echo ok");
}

#[test]
fn worktreeinclude_adds_to_copy() {
    let dir = tempdir().unwrap();
    fs::create_dir_all(dir.path().join(".pas")).unwrap();
    fs::write(dir.path().join(".pas/worktree.toml"), "copy = [\".env\"]\n").unwrap();
    fs::write(
        dir.path().join(".worktreeinclude"),
        "# comentario\n\n.env.local\nstorage/certs\n",
    )
    .unwrap();

    let res = load_setup(dir.path(), None).unwrap();
    assert_eq!(res.copy, vec![".env", ".env.local", "storage/certs"]);
}

#[test]
fn local_steps_run_after_repo() {
    let dir = tempdir().unwrap();
    fs::create_dir_all(dir.path().join(".pas")).unwrap();
    fs::write(
        dir.path().join(".pas/worktree.toml"),
        "copy = [\".env\"]\nsetup = [\"repo-step\"]\n",
    )
    .unwrap();

    let local = SetupConfig {
        copy: vec![".env.local".into()],
        link: vec!["cache".into()],
        setup: vec!["local-step".into()],
        teardown: vec!["local-down".into()],
        wait_for_setup: true,
    };

    let res = load_setup(dir.path(), Some(local)).unwrap();
    assert_eq!(res.copy, vec![".env", ".env.local"]);
    assert_eq!(res.link, vec!["cache"]);
    assert_eq!(res.setup.len(), 2);
    assert_eq!(res.setup[0].command, "repo-step");
    assert_eq!(res.setup[0].source, SetupSource::Repo);
    assert_eq!(res.setup[1].command, "local-step");
    assert_eq!(res.setup[1].source, SetupSource::Local);
    assert_eq!(res.teardown, vec!["local-down"]);
}

#[test]
fn bad_toml_returns_error_with_reason() {
    let dir = tempdir().unwrap();
    fs::create_dir_all(dir.path().join(".pas")).unwrap();
    fs::write(dir.path().join(".pas/worktree.toml"), "copy = [unclosed\n").unwrap();

    let err = load_setup(dir.path(), None).unwrap_err();
    assert_eq!(err.file, ".pas/worktree.toml");
    assert!(err.to_string().contains("No pude leer .pas/worktree.toml:"));
    assert!(
        err.to_string()
            .contains("Corregilo o arrancá el agente igual.")
    );
}

#[test]
fn trust_hash_changes_when_file_changes() {
    let dir = tempdir().unwrap();
    fs::create_dir_all(dir.path().join(".pas")).unwrap();
    let toml_path = dir.path().join(".pas/worktree.toml");
    fs::write(&toml_path, "setup = [\"echo one\"]\n").unwrap();
    let h1 = load_setup(dir.path(), None).unwrap().repo_hash.unwrap();

    fs::write(&toml_path, "setup = [\"echo two\"]\n").unwrap();
    let h2 = load_setup(dir.path(), None).unwrap().repo_hash.unwrap();
    assert_ne!(h1, h2);
}

#[test]
fn paths_outside_repo_rejected() {
    let outer = tempdir().unwrap();
    let repo = outer.path().join("repo");
    fs::create_dir_all(repo.join(".pas")).unwrap();
    let secret = outer.path().join("secret.txt");
    fs::write(&secret, "top-secret").unwrap();
    symlink(&secret, repo.join("link-out")).unwrap();

    fs::write(
        repo.join(".pas/worktree.toml"),
        "copy = [\"/etc/passwd\", \"../secret.txt\", \"link-out\", \".env\"]\nlink = [\"../node_modules\", \"vendor\"]\n",
    )
    .unwrap();

    let res = load_setup(&repo, None).unwrap();
    assert_eq!(res.copy, vec![".env"]);
    assert_eq!(res.link, vec!["vendor"]);
    assert_eq!(res.rejected_paths.len(), 4);
    assert!(res.rejected_paths[0].contains("sale del repo; la salteé."));
}
