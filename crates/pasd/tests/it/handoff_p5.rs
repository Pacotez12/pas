#[path = "../../src/handoff.rs"]
mod handoff;

#[test]
fn summary_has_last_prompt_reply_600_files_and_new_request() {
    let reply = "á".repeat(700);
    let result = handoff::summary(
        "Sesión",
        "Claude",
        "/tmp/proyecto",
        "pedido previo",
        &reply,
        &["a.rs".into()],
        "pedido nuevo",
    );
    assert!(result.contains("pedido previo"));
    assert!(result.contains(&"á".repeat(600)));
    assert!(!result.contains(&"á".repeat(601)));
    assert!(result.contains("a.rs"));
    assert!(result.contains("pedido nuevo"));
}
#[test]
fn full_copies_transcript_streaming() {
    let content = vec![b'x'; 3 * 1024 * 1024];
    let mut output = Vec::new();
    assert_eq!(
        handoff::copy_transcript(&content[..], &mut output).unwrap(),
        content.len() as u64
    );
    assert_eq!(output, content);
}

#[test]
fn transcript_copy_is_streamed_in_bounded_chunks() {
    use std::io::{self, Read};
    struct LimitedReader {
        left: usize,
        max_request: usize,
    }
    impl Read for LimitedReader {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            assert!(buf.len() <= self.max_request, "read request too large");
            let n = self.left.min(buf.len());
            buf[..n].fill(b'x');
            self.left -= n;
            Ok(n)
        }
    }
    let size = 4 * 1024 * 1024;
    let mut out = io::sink();
    assert_eq!(
        handoff::copy_transcript(
            LimitedReader {
                left: size,
                max_request: 8192
            },
            &mut out
        )
        .unwrap(),
        size as u64
    );
}

#[test]
fn handoff_copy_is_independent_and_kept_inside_destination() {
    use std::fs;
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("original.jsonl");
    fs::write(&source, b"private transcript").unwrap();
    let destination = temp.path().join("handoff");
    let copy = handoff::copy_to_handoff(&source, &destination, "id-123").unwrap();
    assert_eq!(copy, destination.join("id-123.jsonl"));
    assert_eq!(fs::read(&copy).unwrap(), b"private transcript");
    fs::write(&source, b"changed").unwrap();
    assert_eq!(fs::read(&copy).unwrap(), b"private transcript");
    assert!(handoff::copy_to_handoff(&source, &destination, "../escape").is_err());
}

#[test]
fn handoff_copies_pruned_after_7_days() {
    use std::fs::{self, File};
    use std::time::{Duration, SystemTime};
    let dir = tempfile::tempdir().unwrap();
    let old = dir.path().join("old.jsonl");
    let recent = dir.path().join("recent.jsonl");
    File::create(&old)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(8 * 86400))
        .unwrap();
    File::create(&recent).unwrap();
    fs::write(dir.path().join("unrelated.txt"), "keep").unwrap();
    handoff::prune_handoffs(dir.path(), SystemTime::now()).unwrap();
    assert!(!old.exists());
    assert!(recent.exists());
    assert!(dir.path().join("unrelated.txt").exists());
}

#[test]
fn target_revalidated_before_send() {
    use pas_core::protocol::SessionState;
    assert!(handoff::validate_target(Some(&SessionState::Idle)).is_ok());
    assert_eq!(
        handoff::validate_target(Some(&SessionState::Running)).unwrap_err(),
        "Esa sesión empezó a trabajar. Elegí otra o esperá."
    );
    assert!(handoff::validate_target(Some(&SessionState::Waiting)).is_err());
}

#[test]
fn closed_target_errors_and_creates_nothing() {
    use pas_core::protocol::SessionState;
    let message = "Esa sesión ya no está abierta. Elegí otra.";
    assert_eq!(handoff::validate_target(None).unwrap_err(), message);
    assert_eq!(
        handoff::validate_target(Some(&SessionState::Exited { code: None })).unwrap_err(),
        message
    );
}
