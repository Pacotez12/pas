use std::fs;
use std::path::Path;
use std::process::Command;

use pas_core::protocol::{
    DiffFileStatus, DiffScope, NoteSide, NotesCreateParams, NotesUpdateParams,
};
use pasd::checkpoint::{self, Phase};
use pasd::gitdiff::{self, GitDiffError};
use pasd::manager::Manager;
use pasd::store::Store;
use tempfile::TempDir;

fn git(cwd: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .current_dir(cwd)
        .args(args)
        .output()
        .expect("git failed to spawn");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).to_string()
}

fn init_temp_repo() -> TempDir {
    let dir = TempDir::new().unwrap();
    let p = dir.path();
    git(p, &["init"]);
    git(p, &["config", "user.name", "Test"]);
    git(p, &["config", "user.email", "test@example.com"]);
    fs::write(p.join("README.md"), "hola\n").unwrap();
    git(p, &["add", "."]);
    git(p, &["commit", "-m", "init"]);
    dir
}

#[test]
fn uncommitted_includes_untracked_as_added() {
    let repo = init_temp_repo();
    let p = repo.path();
    fs::write(p.join("nuevo archivo.txt"), "linea 1\nlinea 2\n").unwrap();

    let res = gitdiff::diff_uncommitted(p).unwrap();
    let f = res
        .files
        .iter()
        .find(|f| f.path == "nuevo archivo.txt")
        .expect("untracked file should appear as Added");
    assert_eq!(f.status, DiffFileStatus::Added);
    assert!(f.unified.contains("+linea 1"));
    assert!(f.lines > 0);
}

#[test]
fn uncommitted_excludes_ignored() {
    let repo = init_temp_repo();
    let p = repo.path();
    fs::write(p.join(".gitignore"), "*.log\n").unwrap();
    git(p, &["add", ".gitignore"]);
    git(p, &["commit", "-m", "gitignore"]);

    fs::write(p.join("debug.log"), "secreto\n").unwrap();
    fs::write(p.join("visible.txt"), "ok\n").unwrap();

    let res = gitdiff::diff_uncommitted(p).unwrap();
    assert!(!res.files.iter().any(|f| f.path == "debug.log"));
    assert!(res.files.iter().any(|f| f.path == "visible.txt"));
}

#[test]
fn last_turn_uses_checkpoint_refs() {
    let repo = init_temp_repo();
    let p = repo.path();
    let before = checkpoint::capture(p, "ses-diff-1", 1, Phase::Before).unwrap();
    fs::write(p.join("README.md"), "hola\neditado\n").unwrap();
    let after = checkpoint::capture(p, "ses-diff-1", 1, Phase::After).unwrap();

    // Even if we edit again afterwards, LastTurn compares before vs after trees.
    fs::write(p.join("README.md"), "hola\neditado\notro\n").unwrap();

    let res = gitdiff::diff_trees(p, &before.tree_oid, &after.tree_oid).unwrap();
    let f = res.files.iter().find(|f| f.path == "README.md").unwrap();
    assert!(f.unified.contains("+editado"));
    assert!(!f.unified.contains("+otro"));
}

#[test]
fn binary_file_has_no_unified() {
    let repo = init_temp_repo();
    let p = repo.path();
    fs::write(p.join("img.bin"), b"\x00\x01\x02\xff\x00").unwrap();

    let res = gitdiff::diff_uncommitted(p).unwrap();
    let f = res.files.iter().find(|f| f.path == "img.bin").unwrap();
    assert_eq!(f.status, DiffFileStatus::Binary);
    assert_eq!(f.unified, "");
}

#[test]
fn rename_reports_old_path() {
    let repo = init_temp_repo();
    let p = repo.path();
    let lines: Vec<String> = (1..=20).map(|i| format!("linea {i}")).collect();
    fs::write(p.join("viejo.txt"), lines.join("\n") + "\n").unwrap();
    git(p, &["add", "viejo.txt"]);
    git(p, &["commit", "-m", "add viejo"]);

    git(p, &["mv", "viejo.txt", "nuevo.txt"]);
    let res = gitdiff::diff_uncommitted(p).unwrap();
    let f = res.files.iter().find(|f| f.path == "nuevo.txt").unwrap();
    assert_eq!(f.status, DiffFileStatus::Renamed);
    assert_eq!(f.old_path.as_deref(), Some("viejo.txt"));
}

#[test]
fn non_git_returns_not_git() {
    let dir = TempDir::new().unwrap();
    let err = gitdiff::diff_uncommitted(dir.path()).unwrap_err();
    assert!(matches!(err, GitDiffError::NotGit(_)));
}

#[test]
fn diff_never_changes_index_or_head() {
    let repo = init_temp_repo();
    let p = repo.path();
    let head_before = git(p, &["rev-parse", "HEAD"]);
    let status_before = git(p, &["status", "--porcelain"]);
    fs::write(p.join("extra.txt"), "contenido\n").unwrap();
    let status_mid = git(p, &["status", "--porcelain"]);

    let _ = gitdiff::diff_uncommitted(p).unwrap();
    let head_after = git(p, &["rev-parse", "HEAD"]);
    let status_after = git(p, &["status", "--porcelain"]);

    assert_eq!(head_before, head_after);
    assert_ne!(status_before, status_mid);
    assert_eq!(status_mid, status_after);
}

#[test]
fn notes_roundtrip_survives_restart() {
    let tmp = TempDir::new().unwrap();
    let db = tmp.path().join("pas.db");

    let created = {
        let store = Store::open(&db).unwrap();
        store
            .create_note(
                &NotesCreateParams {
                    session_id: "s-1".into(),
                    path: "src/app.ts".into(),
                    side: NoteSide::New,
                    start_line: 10,
                    end_line: 12,
                    quoted: "const a = 1;".into(),
                    body: "Revisar esto".into(),
                },
                "/tmp/repo",
            )
            .unwrap()
    };

    let reopened = Store::open(&db).unwrap();
    let list = reopened.list_notes("s-1").unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, created.id);
    assert_eq!(list[0].body, "Revisar esto");
    assert_eq!(list[0].start_line, 10);
    assert_eq!(list[0].end_line, 12);
    assert!(list[0].sent_at.is_none());
}

#[test]
fn update_clears_sent_at() {
    let tmp = TempDir::new().unwrap();
    let store = Store::open(&tmp.path().join("pas.db")).unwrap();
    let note = store
        .create_note(
            &NotesCreateParams {
                session_id: "s-2".into(),
                path: "a.rs".into(),
                side: NoteSide::New,
                start_line: 1,
                end_line: 1,
                quoted: "fn main() {}".into(),
                body: "inicial".into(),
            },
            "/tmp/repo",
        )
        .unwrap();
    store.mark_notes_sent(&[note.id]).unwrap();
    let after_send = store.list_notes("s-2").unwrap();
    assert!(after_send[0].sent_at.is_some());

    let updated = store
        .update_note(&NotesUpdateParams {
            id: note.id,
            body: "editada".into(),
        })
        .unwrap()
        .unwrap();
    assert_eq!(updated.body, "editada");
    assert!(updated.sent_at.is_none());
}

#[test]
fn mark_sent_sets_time_only_on_given_ids() {
    let tmp = TempDir::new().unwrap();
    let store = Store::open(&tmp.path().join("pas.db")).unwrap();
    let n1 = store
        .create_note(
            &NotesCreateParams {
                session_id: "s-3".into(),
                path: "a.rs".into(),
                side: NoteSide::New,
                start_line: 1,
                end_line: 1,
                quoted: "a".into(),
                body: "uno".into(),
            },
            "/tmp/repo",
        )
        .unwrap();
    let n2 = store
        .create_note(
            &NotesCreateParams {
                session_id: "s-3".into(),
                path: "b.rs".into(),
                side: NoteSide::New,
                start_line: 2,
                end_line: 2,
                quoted: "b".into(),
                body: "dos".into(),
            },
            "/tmp/repo",
        )
        .unwrap();

    store.mark_notes_sent(&[n1.id]).unwrap();
    let list = store.list_notes("s-3").unwrap();
    let got1 = list.iter().find(|n| n.id == n1.id).unwrap();
    let got2 = list.iter().find(|n| n.id == n2.id).unwrap();
    assert!(got1.sent_at.is_some());
    assert!(got2.sent_at.is_none());
}

#[test]
fn notes_of_closed_session_pruned_after_7_days() {
    let tmp = TempDir::new().unwrap();
    let store = Store::open(&tmp.path().join("pas.db")).unwrap();
    store
        .create_note(
            &NotesCreateParams {
                session_id: "s-old".into(),
                path: "a.rs".into(),
                side: NoteSide::New,
                start_line: 1,
                end_line: 1,
                quoted: "a".into(),
                body: "vieja".into(),
            },
            "/tmp/repo",
        )
        .unwrap();
    store
        .create_note(
            &NotesCreateParams {
                session_id: "s-recent".into(),
                path: "a.rs".into(),
                side: NoteSide::New,
                start_line: 1,
                end_line: 1,
                quoted: "a".into(),
                body: "reciente".into(),
            },
            "/tmp/repo",
        )
        .unwrap();

    // Mark s-old closed 8 days ago and s-recent closed 2 days ago via checkpoints table or notes closed_at.
    let now = 1_800_000_000_u64;
    store
        .mark_notes_closed_at("s-old", now - 8 * 86_400)
        .unwrap();
    store
        .mark_notes_closed_at("s-recent", now - 2 * 86_400)
        .unwrap();

    store.prune_expired_notes(now - 7 * 86_400).unwrap();
    assert!(store.list_notes("s-old").unwrap().is_empty());
    assert_eq!(store.list_notes("s-recent").unwrap().len(), 1);
}

#[test]
fn worktree_notes_use_worktree_root() {
    let repo = init_temp_repo();
    let p = repo.path();
    let wt_dir = TempDir::new().unwrap();
    let wt_path = wt_dir.path().join("wt-branch");
    git(
        p,
        &[
            "worktree",
            "add",
            "-b",
            "feat/wt",
            wt_path.to_str().unwrap(),
        ],
    );
    fs::write(wt_path.join("wt.txt"), "en worktree\n").unwrap();

    let res = gitdiff::diff_uncommitted(&wt_path).unwrap();
    let canon_wt = fs::canonicalize(&wt_path).unwrap();
    let canon_root = fs::canonicalize(&res.repo_root).unwrap();
    assert_eq!(canon_root, canon_wt);
    assert!(res.files.iter().any(|f| f.path == "wt.txt"));

    // Check DiffScope::Uncommitted type compiles cleanly
    let _scope = DiffScope::Uncommitted;
    let _mgr = std::any::type_name::<Manager>();
}
