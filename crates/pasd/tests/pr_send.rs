use pasd::pr::send::{comment_message, failure_message};

#[test]
fn failed_log_is_read_from_the_selected_run() {
    use pasd::pr::{
        gh::{GhError, GhRunner},
        send::read_failed_log,
    };
    use std::{os::unix::process::ExitStatusExt, path::Path, process::Output, time::Duration};
    struct Fake;
    impl GhRunner for Fake {
        fn run(&self, _: &Path, args: &[&str], _: Duration) -> Result<Output, GhError> {
            assert_eq!(args, &["run", "view", "42", "--log-failed"]);
            Ok(Output {
                status: std::process::ExitStatus::from_raw(0),
                stdout: b"failed line".to_vec(),
                stderr: vec![],
            })
        }
    }
    assert_eq!(
        read_failed_log(&Fake, Path::new("."), 42).unwrap(),
        "failed line"
    );
}

#[test]
fn failure_message_keeps_last_80_lines_and_removes_ansi() {
    let log = (0..100)
        .map(|n| format!("\x1b[31mline {n}\x1b[0m\n"))
        .collect::<String>();
    let text = failure_message("tests", 54, &log);
    assert!(text.starts_with("Falló el check «tests» del PR #54. Log:\n```\nline 20\n"));
    assert!(!text.contains("\x1b"));
    assert!(text.ends_with("line 99\n```\nArreglalo, corré los tests y hacé commit."));
}

#[test]
fn review_comment_message() {
    assert_eq!(
        comment_message("app/file.rs", 18, "Falta algo"),
        "Comentario de revisión en app/file.rs:18: «Falta algo». Atendelo y hacé commit."
    );
}

#[test]
fn failure_log_strips_terminal_title_and_hyperlink_sequences() {
    let text = failure_message(
        "tests",
        54,
        "\x1b]0;title\x07falló \x1b]8;;https://example.test\x1b\\enlace\x1b]8;;\x1b\\",
    );
    assert!(!text.contains('\x1b'));
    assert!(!text.contains("title"));
    assert!(text.contains("falló enlace"));
}

#[test]
fn clean_failure_log_caps_utf8_safely() {
    let log = format!("{}fin", "ñ".repeat(10_000));
    let clean = pasd::pr::send::clean_failure_log(&log);
    assert!(clean.len() <= 16 * 1024);
    assert!(clean.ends_with("fin"));
}
