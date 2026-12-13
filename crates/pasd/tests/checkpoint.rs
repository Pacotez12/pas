use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use pasd::checkpoint::{
    ChangeEffect, CheckpointError, FileChange, Phase, capture, capture_with_git_and_budget,
    plan_restore, prune, restore, restore_with_hook,
};

fn init_temp_repo() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    run_git(p, &["init", "-b", "main"]);
    run_git(p, &["config", "user.email", "test@pas.local"]);
    run_git(p, &["config", "user.name", "Test"]);
    fs::write(p.join(".gitignore"), ".env\nnode_modules/\n").unwrap();
    fs::write(p.join("README.md"), "inicial\n").unwrap();
    fs::write(p.join("app.txt"), "v1\n").unwrap();
    run_git(p, &["add", ".gitignore", "README.md", "app.txt"]);
    run_git(p, &["commit", "-m", "init"]);
    dir
}

fn run_git(cwd: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(args)
        .current_dir(cwd)
        .output()
        .expect("git");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).to_string()
}

#[test]
fn capture_does_not_touch_head_index_branches_or_stash() {
    let repo = init_temp_repo();
    let p = repo.path();

    // Modificar archivo y dejar algo en el índice real del usuario
    fs::write(p.join("staged.txt"), "staged\n").unwrap();
    run_git(p, &["add", "staged.txt"]);
    fs::write(p.join("app.txt"), "v2-dirty\n").unwrap();

    let head_before = run_git(p, &["rev-parse", "HEAD"]);
    let branches_before = run_git(p, &["branch", "--list"]);
    let stash_before = run_git(p, &["stash", "list"]);
    let index_before = fs::read(p.join(".git/index")).unwrap();
    let status_before = run_git(p, &["status", "--porcelain"]);

    let cp = capture(p, "ses-1", 1, Phase::Before).unwrap();
    assert!(
        cp.ref_name
            .starts_with("refs/pas/checkpoints/ses-1/1-before")
    );

    assert_eq!(run_git(p, &["rev-parse", "HEAD"]), head_before);
    assert_eq!(run_git(p, &["branch", "--list"]), branches_before);
    assert_eq!(run_git(p, &["stash", "list"]), stash_before);
    assert_eq!(fs::read(p.join(".git/index")).unwrap(), index_before);
    assert_eq!(run_git(p, &["status", "--porcelain"]), status_before);
}

#[test]
fn capture_skips_ignored_files() {
    let repo = init_temp_repo();
    let p = repo.path();
    fs::write(p.join(".env"), "SECRET=123\n").unwrap();
    fs::create_dir_all(p.join("node_modules/pkg")).unwrap();
    fs::write(p.join("node_modules/pkg/index.js"), "console.log(1);\n").unwrap();

    let cp = capture(p, "ses-2", 1, Phase::Before).unwrap();
    let files = run_git(p, &["ls-tree", "-r", "--name-only", &cp.tree_oid]);
    assert!(!files.contains(".env"));
    assert!(!files.contains("node_modules"));
    assert!(files.contains("app.txt"));
}

#[test]
fn identical_tree_reuses_object() {
    let repo = init_temp_repo();
    let p = repo.path();
    let cp1 = capture(p, "ses-3", 1, Phase::Before).unwrap();
    let cp2 = capture_with_git_and_budget(
        p,
        "ses-3",
        1,
        Phase::After,
        Path::new("git"),
        Duration::from_secs(5),
        Some(&cp1.tree_oid),
    )
    .unwrap();
    assert_eq!(cp1.tree_oid, cp2.tree_oid);
    assert_eq!(cp1.commit_oid, cp2.commit_oid);
}

#[test]
fn plan_restore_classifies_revert_delete_recreate() {
    let repo = init_temp_repo();
    let p = repo.path();
    fs::write(p.join("to_delete_in_turn.txt"), "bye\n").unwrap();
    let before = capture(p, "ses-4", 1, Phase::Before).unwrap();

    // Turno del agente: modifica app.txt, crea new.txt, borra to_delete_in_turn.txt
    fs::write(p.join("app.txt"), "v2\n").unwrap();
    fs::write(p.join("new.txt"), "nuevo\n").unwrap();
    fs::remove_file(p.join("to_delete_in_turn.txt")).unwrap();
    let after = capture(p, "ses-4", 1, Phase::After).unwrap();

    let plan = plan_restore(p, &before, Some(&after)).unwrap();
    assert!(plan.manual_edits.is_empty());
    assert!(plan.changes.contains(&FileChange {
        path: "app.txt".into(),
        effect: ChangeEffect::Revert,
    }));
    assert!(plan.changes.contains(&FileChange {
        path: "new.txt".into(),
        effect: ChangeEffect::DeleteNew,
    }));
    assert!(plan.changes.contains(&FileChange {
        path: "to_delete_in_turn.txt".into(),
        effect: ChangeEffect::Recreate,
    }));
}

#[test]
fn plan_restore_detects_manual_edits_after_turn() {
    let repo = init_temp_repo();
    let p = repo.path();
    let before = capture(p, "ses-5", 1, Phase::Before).unwrap();
    fs::write(p.join("app.txt"), "agent-edit\n").unwrap();
    let after = capture(p, "ses-5", 1, Phase::After).unwrap();

    // Edición manual posterior del usuario
    fs::write(p.join("README.md"), "manual-edit\n").unwrap();
    let plan = plan_restore(p, &before, Some(&after)).unwrap();
    assert_eq!(plan.manual_edits, vec!["README.md".to_string()]);
}

#[test]
fn restore_then_redo_is_byte_identical() {
    let repo = init_temp_repo();
    let p = repo.path();
    let before = capture(p, "ses-6", 1, Phase::Before).unwrap();

    fs::write(p.join("app.txt"), "despues\n").unwrap();
    fs::write(p.join("extra.txt"), "nuevo\n").unwrap();
    let after = capture(p, "ses-6", 1, Phase::After).unwrap();

    let plan_undo = plan_restore(p, &before, Some(&after)).unwrap();
    let redo_ref = restore(p, "ses-6", 1, &plan_undo, &before).unwrap();

    assert_eq!(fs::read_to_string(p.join("app.txt")).unwrap(), "v1\n");
    assert!(!p.join("extra.txt").exists());

    let plan_redo = plan_restore(p, &redo_ref, None).unwrap();
    restore(p, "ses-6", 2, &plan_redo, &redo_ref).unwrap();

    assert_eq!(fs::read_to_string(p.join("app.txt")).unwrap(), "despues\n");
    assert_eq!(fs::read_to_string(p.join("extra.txt")).unwrap(), "nuevo\n");
}

#[test]
fn restore_never_touches_ignored_files() {
    let repo = init_temp_repo();
    let p = repo.path();
    fs::write(p.join(".env"), "TOKEN=original\n").unwrap();
    let before = capture(p, "ses-7", 1, Phase::Before).unwrap();

    fs::write(p.join("app.txt"), "cambiado\n").unwrap();
    fs::write(p.join(".env"), "TOKEN=actualizado\n").unwrap();
    let after = capture(p, "ses-7", 1, Phase::After).unwrap();

    let plan = plan_restore(p, &before, Some(&after)).unwrap();
    restore(p, "ses-7", 1, &plan, &before).unwrap();

    assert_eq!(fs::read_to_string(p.join("app.txt")).unwrap(), "v1\n");
    assert_eq!(
        fs::read_to_string(p.join(".env")).unwrap(),
        "TOKEN=actualizado\n"
    );
}

#[test]
fn restore_failure_rolls_back() {
    let repo = init_temp_repo();
    let p = repo.path();
    let before = capture(p, "ses-8", 1, Phase::Before).unwrap();

    fs::write(p.join("app.txt"), "antes-de-falla\n").unwrap();
    let after = capture(p, "ses-8", 1, Phase::After).unwrap();
    let plan = plan_restore(p, &before, Some(&after)).unwrap();

    let err = restore_with_hook(p, "ses-8", 1, &plan, &before, || {
        // Simula escritura parcial antes de fallar
        fs::write(p.join("app.txt"), "corrupto\n").unwrap();
        Err("disco lleno".into())
    })
    .unwrap_err();

    assert!(matches!(err, CheckpointError::RestoreFailed(_)));
    assert!(
        err.to_string()
            .contains("No pude deshacer; dejé todo como estaba.")
    );
    assert_eq!(
        fs::read_to_string(p.join("app.txt")).unwrap(),
        "antes-de-falla\n"
    );
}

#[test]
fn paths_with_spaces_and_unicode() {
    let repo = init_temp_repo();
    let p = repo.path();
    let rel = "carpeta con espacios/archivo áéíóú.txt";
    fs::create_dir_all(p.join("carpeta con espacios")).unwrap();
    fs::write(p.join(rel), "uno\n").unwrap();
    let before = capture(p, "ses-9", 1, Phase::Before).unwrap();

    fs::write(p.join(rel), "dos\n").unwrap();
    let after = capture(p, "ses-9", 1, Phase::After).unwrap();
    let plan = plan_restore(p, &before, Some(&after)).unwrap();
    assert_eq!(
        plan.changes,
        vec![FileChange {
            path: rel.to_string(),
            effect: ChangeEffect::Revert,
        }]
    );

    restore(p, "ses-9", 1, &plan, &before).unwrap();
    assert_eq!(fs::read_to_string(p.join(rel)).unwrap(), "uno\n");
}

#[test]
fn capture_times_out_after_budget() {
    let repo = init_temp_repo();
    let p = repo.path();
    let fake_dir = tempfile::tempdir().unwrap();
    let slow_git: PathBuf = fake_dir.path().join("slow-git");
    fs::write(
        &slow_git,
        "#!/usr/bin/env bash\n[ \"$1\" = probe ] && exit 0\nsleep 2\nexit 0\n",
    )
    .unwrap();
    fs::set_permissions(&slow_git, fs::Permissions::from_mode(0o755)).unwrap();
    // Con otros tests haciendo fork en paralelo, ejecutar un script recién escrito puede
    // fallar con ETXTBSY; esperamos a que se pueda ejecutar antes de medir el timeout.
    wait_until_executable(&slow_git);

    let err = capture_with_git_and_budget(
        p,
        "ses-10",
        1,
        Phase::Before,
        &slow_git,
        Duration::from_millis(120),
        None,
    )
    .unwrap_err();

    assert!(matches!(err, CheckpointError::Timeout(_)));
}

#[test]
fn prune_keeps_30_newest() {
    let repo = init_temp_repo();
    let p = repo.path();
    for seq in 1..=35_u32 {
        fs::write(p.join("app.txt"), format!("v{seq}\n")).unwrap();
        capture(p, "ses-11", seq, Phase::Before).unwrap();
    }
    let deleted = prune(p, "ses-11", 30).unwrap();
    assert_eq!(deleted, 5);

    let refs = run_git(
        p,
        &[
            "for-each-ref",
            "--format=%(refname)",
            "refs/pas/checkpoints/ses-11",
        ],
    );
    let count = refs.lines().filter(|l| !l.trim().is_empty()).count();
    assert_eq!(count, 30);
    assert!(!refs.contains("/1-before"));
    assert!(!refs.contains("/5-before"));
    assert!(refs.contains("/6-before"));
    assert!(refs.contains("/35-before"));
}

fn wait_until_executable(script: &Path) {
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        match std::process::Command::new(script).arg("probe").status() {
            Ok(status) if status.success() => return,
            Err(err) if err.raw_os_error() == Some(26) && std::time::Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(20));
            }
            other => panic!("no se pudo ejecutar {}: {other:?}", script.display()),
        }
    }
}
