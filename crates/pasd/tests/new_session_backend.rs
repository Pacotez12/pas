use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::sync::{Mutex, OnceLock};

use pas_core::protocol::{GithubItem, ProjectCloneParams, ProjectCreateParams};
use pasd::discover::discover_projects_fs;
use pasd::project_ops::{
    ProjectOpsError, clone_project, create_project, github_list, worktree_from_issue,
    worktree_from_pr,
};
use pasd::store::Store;
use tempfile::tempdir;

static GH_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn gh_guard() -> std::sync::MutexGuard<'static, ()> {
    GH_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git")
        .current_dir(dir)
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {:?}: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
}

fn repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-q"]);
    git(dir, &["config", "user.name", "Tester"]);
    git(dir, &["config", "user.email", "tester@example.test"]);
    fs::write(dir.join("README.md"), "prueba\n").unwrap();
    git(dir, &["add", "."]);
    git(dir, &["commit", "-qm", "inicio"]);
}

fn repo_with_commit_date(dir: &Path, email: &str, date: &str, remote: Option<&str>) {
    fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-q", "-b", "main"]);
    git(dir, &["config", "user.name", "Tester"]);
    git(dir, &["config", "user.email", email]);
    if let Some(remote) = remote {
        git(dir, &["remote", "add", "origin", remote]);
    }
    fs::write(dir.join("README.md"), date).unwrap();
    let out = Command::new("git")
        .current_dir(dir)
        .args(["add", "."])
        .output()
        .unwrap();
    assert!(out.status.success());
    let out = Command::new("git")
        .current_dir(dir)
        .args(["commit", "-qm", "inicio"])
        .env("GIT_AUTHOR_DATE", date)
        .env("GIT_COMMITTER_DATE", date)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn fake_gh(dir: &Path, body: &str) -> std::path::PathBuf {
    let fake = dir.join("gh-falso");
    fs::write(
        &fake,
        format!(
            "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$PAS_GH_CALLS\"\nprintf '%s' '{}'\n",
            body
        ),
    )
    .unwrap();
    fs::set_permissions(&fake, fs::Permissions::from_mode(0o755)).unwrap();
    fake
}

fn gh_env(fake: &Path, calls: &Path) {
    unsafe {
        std::env::set_var("PAS_GH_BIN", fake);
        std::env::set_var("PAS_GH_CALLS", calls);
    }
}

fn clear_gh_env() {
    unsafe {
        std::env::remove_var("PAS_GH_BIN");
        std::env::remove_var("PAS_GH_CALLS");
    }
}

#[test]
fn create_and_clone_register_projects() {
    let tmp = tempdir().unwrap();
    let store = Store::open_in_memory().unwrap();
    let created = create_project(
        &store,
        ProjectCreateParams {
            name: "demo".into(),
            dest: tmp.path().join("demo"),
            git_init: true,
            github_private: false,
        },
    )
    .unwrap();
    assert_eq!(created.name, "demo");
    let source = tmp.path().join("source");
    repo(&source);
    let cloned = clone_project(
        &store,
        ProjectCloneParams {
            url: source.to_string_lossy().into_owned(),
            dest: tmp.path().join("clone"),
        },
    )
    .unwrap();
    assert_eq!(cloned.name, "clone");
}

#[test]
fn github_list_uses_project_cwd_and_maps_pr_fields() {
    let _guard = gh_guard();
    let tmp = tempdir().unwrap();
    let repo_dir = tmp.path().join("repo");
    repo(&repo_dir);
    let store = Store::open_in_memory().unwrap();
    let project = store.add_project(&repo_dir, None).unwrap();
    let fake = tmp.path().join("gh");
    fs::write(&fake, "#!/bin/sh\nprintf '%s' '[{\"number\":7,\"title\":\"Arreglo\",\"author\":{\"login\":\"tester\"},\"headRefName\":\"fix/demo\",\"url\":\"https://example.test/pr/7\",\"updatedAt\":\"2026-12-13T12:00:00Z\"}]'\n").unwrap();
    fs::set_permissions(&fake, fs::Permissions::from_mode(0o755)).unwrap();
    unsafe {
        std::env::set_var("PAS_GH_BIN", &fake);
    }
    let items: Vec<GithubItem> = github_list(&store, &project.id, "pr", None).unwrap();
    unsafe {
        std::env::remove_var("PAS_GH_BIN");
    }
    assert_eq!(items[0].number, 7);
    assert_eq!(items[0].author, "tester");
    assert_eq!(items[0].branch.as_deref(), Some("fix/demo"));
}

#[test]
fn discover_filters_sdk_hidden_prepar_and_stale_repos_and_sorts_by_commit() {
    let tmp = tempdir().unwrap();
    let root = tmp.path().join("repos");
    let recent = root.join("reciente");
    let stale = root.join("viejo");
    let sdk = root.join("flutter");
    let hidden = root.join(".oculto");
    let prepar = root.join(".orca-prepar-123");
    repo_with_commit_date(&recent, "tester@example.test", "2026-12-13T12:00:00Z", None);
    repo_with_commit_date(&stale, "other@example.test", "2026-12-13T11:00:00Z", None);
    git(&stale, &["config", "user.email", "tester@example.test"]);
    repo_with_commit_date(
        &sdk,
        "tester@example.test",
        "2026-12-13T10:00:00Z",
        Some("https://github.com/flutter/flutter.git"),
    );
    repo_with_commit_date(&hidden, "tester@example.test", "2026-12-13T09:00:00Z", None);
    repo_with_commit_date(&prepar, "tester@example.test", "2026-12-13T08:00:00Z", None);
    let found = discover_projects_fs(
        std::collections::HashSet::new(),
        Some(vec![root]),
        None,
        20,
        std::time::Duration::from_secs(2),
    );
    assert_eq!(found.len(), 1, "encontrados: {found:?}");
    assert_eq!(found[0].path, fs::canonicalize(recent).unwrap());
    assert!(found[0].last_commit_at.is_some());
}

#[test]
fn create_rejects_invalid_names_and_busy_destinations() {
    let tmp = tempdir().unwrap();
    let store = Store::open_in_memory().unwrap();
    for name in ["..", "a/b"] {
        let error = create_project(
            &store,
            ProjectCreateParams {
                name: name.into(),
                dest: tmp.path().join("dest"),
                git_init: false,
                github_private: false,
            },
        )
        .unwrap_err();
        assert!(matches!(error, ProjectOpsError::InvalidName(_)));
    }
    let busy = tmp.path().join("ocupado");
    fs::create_dir(&busy).unwrap();
    fs::write(busy.join("archivo"), "x").unwrap();
    let error = create_project(
        &store,
        ProjectCreateParams {
            name: "demo".into(),
            dest: busy,
            git_init: false,
            github_private: false,
        },
    )
    .unwrap_err();
    assert!(matches!(error, ProjectOpsError::DestinationBusy(_)));
}

#[test]
fn clone_rejects_empty_and_option_like_urls() {
    let tmp = tempdir().unwrap();
    let store = Store::open_in_memory().unwrap();
    for url in ["", "-not-a-url"] {
        let error = clone_project(
            &store,
            ProjectCloneParams {
                url: url.into(),
                dest: tmp.path().join("dest"),
            },
        )
        .unwrap_err();
        assert!(matches!(error, ProjectOpsError::InvalidUrl));
    }
}

#[test]
fn create_private_repository_calls_gh_with_expected_arguments() {
    let _guard = gh_guard();
    let tmp = tempdir().unwrap();
    let calls = tmp.path().join("calls");
    let fake = fake_gh(&tmp.path(), "");
    gh_env(&fake, &calls);
    let store = Store::open_in_memory().unwrap();
    let dest = tmp.path().join("privado");
    create_project(
        &store,
        ProjectCreateParams {
            name: "demo-privado".into(),
            dest: dest.clone(),
            git_init: false,
            github_private: true,
        },
    )
    .unwrap();
    clear_gh_env();
    let received = fs::read_to_string(calls).unwrap();
    assert!(received.contains("repo create demo-privado --private --source"));
    assert!(received.contains("--remote origin"));
}

#[test]
fn worktree_from_issue_uses_number_slug_and_first_message() {
    let _guard = gh_guard();
    let tmp = tempdir().unwrap();
    let repo_dir = tmp.path().join("repo");
    repo(&repo_dir);
    let store = Store::open_in_memory().unwrap();
    let project = store.add_project(&repo_dir, None).unwrap();
    let calls = tmp.path().join("calls");
    let fake = fake_gh(
        &tmp.path(),
        r#"{"title":"Arreglar parser","body":"Detalle neutral"}"#,
    );
    gh_env(&fake, &calls);
    let result =
        worktree_from_issue(&store, Some(&tmp.path().join("worktrees")), &project.id, 12).unwrap();
    clear_gh_env();
    assert_eq!(result.worktree.branch, "12-arreglar-parser");
    assert!(result.first_message.contains("Arreglar parser"));
    assert!(result.first_message.contains("Detalle neutral"));
}

#[test]
fn worktree_from_pr_uses_the_pull_request_head_branch() {
    let _guard = gh_guard();
    let tmp = tempdir().unwrap();
    let origin = tmp.path().join("origin.git");
    fs::create_dir(&origin).unwrap();
    let out = Command::new("git")
        .current_dir(&origin)
        .args(["init", "--bare", "-q"])
        .output()
        .unwrap();
    assert!(out.status.success());
    let repo_dir = tmp.path().join("repo");
    repo_with_commit_date(
        &repo_dir,
        "tester@example.test",
        "2026-12-13T12:00:00Z",
        Some(origin.to_str().unwrap()),
    );
    git(
        &repo_dir,
        &["push", "-q", "origin", "HEAD:refs/pull/7/head"],
    );
    let store = Store::open_in_memory().unwrap();
    let project = store.add_project(&repo_dir, None).unwrap();
    let calls = tmp.path().join("calls");
    let fake = fake_gh(&tmp.path(), r#"{"headRefName":"feature/pr"}"#);
    gh_env(&fake, &calls);
    let result =
        worktree_from_pr(&store, Some(&tmp.path().join("worktrees")), &project.id, 7).unwrap();
    clear_gh_env();
    assert_eq!(result.branch, "feature/pr");
    assert!(
        fs::read_to_string(calls)
            .unwrap()
            .contains("pr view 7 --json headRefName")
    );
}

#[test]
fn missing_gh_returns_actionable_error_in_spanish() {
    let _guard = gh_guard();
    let tmp = tempdir().unwrap();
    let repo_dir = tmp.path().join("repo");
    repo(&repo_dir);
    let store = Store::open_in_memory().unwrap();
    let project = store.add_project(&repo_dir, None).unwrap();
    unsafe {
        std::env::set_var("PAS_GH_BIN", tmp.path().join("no-existe"));
    }
    let error = github_list(&store, &project.id, "pr", None).unwrap_err();
    clear_gh_env();
    assert!(error.to_string().contains("No encontré gh"));
    assert!(error.to_string().contains("gh auth login"));
}
