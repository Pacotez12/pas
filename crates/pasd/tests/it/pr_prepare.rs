use pasd::pr::{prepare::prepare, rules::Commit};

#[test]
fn title_first_commit_when_many() {
    let commits = vec![
        Commit {
            id: "abc".into(),
            message: "Primer cambio\n\nDetalle".into(),
        },
        Commit {
            id: "def".into(),
            message: "Segundo cambio".into(),
        },
    ];
    let draft = prepare("main", commits, &[], &[]).unwrap();
    assert_eq!(draft.title, "Primer cambio");
    assert_eq!(draft.base, "main");
}

#[test]
fn prepare_reads_real_history_and_diff_in_an_isolated_repository() {
    use pasd::pr::{
        prepare::prepare_repo,
        rules::{GitRule, RuleKind},
    };
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    let dir = tempfile::tempdir().unwrap();
    let git = |args: &[&str], input: &str| -> String {
        let mut child = Command::new("git")
            .current_dir(dir.path())
            .env("HOME", dir.path())
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(input.as_bytes())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    };
    git(&["init", "-q"], "");
    let empty = git(&["mktree"], "");
    let base = git(
        &["hash-object", "-w", "-t", "commit", "--stdin"],
        &format!(
            "tree {empty}\nauthor Test <test@example.test> 1 +0000\ncommitter Test <test@example.test> 1 +0000\n\nBase\n"
        ),
    );
    git(&["update-ref", "refs/heads/main", &base], "");
    let blob = git(&["hash-object", "-w", "--stdin"], "contenido");
    let tree = git(&["mktree"], &format!("100644 blob {blob}\tsecret.txt\n"));
    let tip = git(
        &["hash-object", "-w", "-t", "commit", "--stdin"],
        &format!(
            "tree {tree}\nparent {base}\nauthor Test <test@example.test> 2 +0000\ncommitter Test <test@example.test> 2 +0000\n\nNuevo cambio\n\nCo-Authored-By: Claude\n"
        ),
    );
    git(&["update-ref", "refs/heads/feature", &tip], "");
    git(&["symbolic-ref", "HEAD", "refs/heads/feature"], "");
    let rules = [
        GitRule {
            kind: RuleKind::Message,
            pattern: "Co-Authored-By: Claude".into(),
            is_regex: false,
        },
        GitRule {
            kind: RuleKind::Path,
            pattern: "secret".into(),
            is_regex: false,
        },
    ];
    let draft = prepare_repo(dir.path(), "main", &rules).unwrap();
    assert_eq!(draft.title, "Nuevo cambio");
    assert_eq!(draft.commits.len(), 1);
    assert_eq!(draft.violations.len(), 2);
}
