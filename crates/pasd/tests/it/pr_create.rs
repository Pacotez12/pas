use pasd::pr::create::SystemGit;
use pasd::pr::{
    create::{CreateRequest, GitRunner, create},
    gh::{GhError, GhRunner},
    rules::Violation,
};
use std::{
    os::unix::{fs::PermissionsExt, process::ExitStatusExt},
    sync::Mutex,
};
use std::{path::Path, process::Output, time::Duration};

struct NoCalls;
impl GitRunner for NoCalls {
    fn push(&self, _: &Path, _: &str) -> Result<(), String> {
        panic!("no debe subir con violaciones")
    }
}
impl GhRunner for NoCalls {
    fn run(&self, _: &Path, _: &[&str], _: Duration) -> Result<Output, GhError> {
        panic!("no debe llamar gh con violaciones")
    }
}
#[test]
fn create_refused_when_violations() {
    let violations = [Violation {
        commit: Some("abc".into()),
        rule: "x".into(),
        text: "Corregilo antes de subir.".into(),
    }];
    let request = CreateRequest {
        base: "main",
        branch: "feature",
        title: "titulo",
        body: "cuerpo",
        draft: false,
    };
    let error = create(&NoCalls, &NoCalls, Path::new("."), &request, &violations).unwrap_err();
    assert!(error.to_string().contains("Corregí"));
}

struct Rejected;
impl GitRunner for Rejected {
    fn push(&self, _: &Path, branch: &str) -> Result<(), String> {
        assert_eq!(branch, "feature");
        Err("rejected".into())
    }
}
#[test]
fn push_rejected_message_no_force_retry() {
    let request = CreateRequest {
        base: "main",
        branch: "feature",
        title: "titulo",
        body: "cuerpo",
        draft: false,
    };
    let error = create(&Rejected, &NoCalls, Path::new("."), &request, &[]).unwrap_err();
    assert!(error.to_string().contains("git pull --rebase"));
}

#[test]
fn invalid_branch_cannot_be_interpreted_as_option() {
    let request = CreateRequest {
        base: "main",
        branch: "-f",
        title: "titulo",
        body: "cuerpo",
        draft: false,
    };
    assert!(create(&NoCalls, &NoCalls, Path::new("."), &request, &[]).is_err());
}

#[test]
fn system_git_invokes_push_with_safe_arguments() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let executable = dir.path().join("fake-git");
    std::fs::write(&executable, "#!/bin/sh\nprintf '%s\\n' \"$@\" > args\n").unwrap();
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
    let runner = SystemGit::new(executable);
    runner.push(dir.path(), "feature").unwrap();
    assert_eq!(
        std::fs::read_to_string(dir.path().join("args")).unwrap(),
        "push\n-u\norigin\nfeature\n"
    );
}

struct Successful {
    calls: Mutex<Vec<String>>,
}
impl GitRunner for Successful {
    fn push(&self, _: &Path, branch: &str) -> Result<(), String> {
        self.calls.lock().unwrap().push(format!("push:{branch}"));
        Ok(())
    }
}
impl GhRunner for Successful {
    fn run(&self, _: &Path, args: &[&str], _: Duration) -> Result<Output, GhError> {
        assert_eq!(
            &args[..6],
            &["pr", "create", "--base", "main", "--head", "feature"]
        );
        assert_eq!(args[7], "$(touch /tmp/not-executed)\n\"quoted\"");
        assert_eq!(args[8], "--body-file");
        let path = Path::new(args[9]);
        assert_eq!(
            std::fs::metadata(path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(std::fs::read_to_string(path).unwrap(), "body\n$(false)");
        assert_eq!(args[10], "--draft");
        self.calls.lock().unwrap().push(path.display().to_string());
        Ok(Output {
            status: std::process::ExitStatus::from_raw(0),
            stdout: b"https://github.com/o/r/pull/42\n".to_vec(),
            stderr: vec![],
        })
    }
}
#[test]
fn title_with_shell_chars_passed_literally_and_body_file_removed() {
    let runner = Successful {
        calls: Mutex::new(vec![]),
    };
    let request = CreateRequest {
        base: "main",
        branch: "feature",
        title: "$(touch /tmp/not-executed)\n\"quoted\"",
        body: "body\n$(false)",
        draft: true,
    };
    let result = create(&runner, &runner, Path::new("."), &request, &[]).unwrap();
    assert_eq!(result.number, 42);
    assert_eq!(result.url, "https://github.com/o/r/pull/42");
    let calls = runner.calls.lock().unwrap();
    assert_eq!(calls[0], "push:feature");
    assert!(!Path::new(&calls[1]).exists());
}

#[test]
fn create_reports_gh_timeout_with_connection_guidance() {
    struct Timeout;
    impl GhRunner for Timeout {
        fn run(&self, _: &Path, _: &[&str], _: Duration) -> Result<Output, GhError> {
            Err(GhError::Timeout)
        }
    }
    let git = Successful {
        calls: Mutex::new(vec![]),
    };
    let request = CreateRequest {
        base: "main",
        branch: "feature",
        title: "titulo",
        body: "cuerpo",
        draft: false,
    };
    let error = create(&git, &Timeout, Path::new("."), &request, &[]).unwrap_err();
    assert!(error.to_string().contains("GitHub no respondió en 20 s"));
}
