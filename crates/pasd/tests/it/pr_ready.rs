use pasd::pr::gh::{GhError, GhRunner, check_ready};
use std::{path::Path, process::Output, time::Duration};

struct Missing;
impl GhRunner for Missing {
    fn run(&self, _: &Path, _: &[&str], _: Duration) -> Result<Output, GhError> {
        Err(GhError::Missing)
    }
}

#[test]
fn missing_gh_message() {
    let error = check_ready(&Missing, Path::new(".")).unwrap_err();
    assert_eq!(
        error.to_string(),
        "No encontré gh. Instalalo (https://cli.github.com) y corré gh auth login."
    );
}

#[test]
fn existing_pr_detected() {
    use pasd::pr::gh::find_open_pr;
    use std::os::unix::process::ExitStatusExt;
    struct Existing;
    impl GhRunner for Existing {
        fn run(&self, _: &Path, args: &[&str], _: Duration) -> Result<Output, GhError> {
            assert_eq!(
                args,
                &[
                    "pr",
                    "list",
                    "--head",
                    "topic",
                    "--state",
                    "open",
                    "--json",
                    "number,url"
                ]
            );
            Ok(Output {
                status: std::process::ExitStatus::from_raw(0),
                stdout: br#"[{"number":42,"url":"https://github.com/o/r/pull/42"}]"#.to_vec(),
                stderr: vec![],
            })
        }
    }
    let found = find_open_pr(&Existing, Path::new("."), "topic")
        .unwrap()
        .unwrap();
    assert_eq!(found.number, 42);
}

#[test]
fn system_runner_stops_a_hung_process() {
    use pasd::pr::gh::ProgramGh;
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("fake-gh");
    std::fs::write(&path, "#!/bin/sh\nexec sleep 5\n").unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
    let started = std::time::Instant::now();
    let err = ProgramGh::new(path)
        .run(dir.path(), &["auth", "status"], Duration::from_millis(80))
        .unwrap_err();
    assert!(matches!(err, GhError::Timeout));
    assert!(started.elapsed() < Duration::from_secs(2));
}

#[test]
fn unauthenticated_gh_reports_login_instructions() {
    use pasd::pr::gh::ProgramGh;
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("fake-gh");
    std::fs::write(&path, "#!/bin/sh\nexit 1\n").unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
    let err = check_ready(&ProgramGh::new(path), dir.path()).unwrap_err();
    assert!(err.to_string().contains("gh auth login"));
}

#[test]
fn timeout_also_covers_inherited_output_pipes() {
    use pasd::pr::gh::ProgramGh;
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("fake-gh");
    std::fs::write(&path, "#!/bin/sh\nsleep 1 &\nexit 0\n").unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
    let start = std::time::Instant::now();
    assert!(matches!(
        ProgramGh::new(path).run(dir.path(), &[], Duration::from_millis(80)),
        Err(GhError::Timeout)
    ));
    assert!(start.elapsed() < Duration::from_millis(700));
}
