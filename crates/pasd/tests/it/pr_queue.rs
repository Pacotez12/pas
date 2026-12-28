use pasd::pr::send::{Queue, QueueState};

#[test]
fn busy_session_queues_fifo_until_ready() {
    let mut queue = Queue::default();
    queue.enqueue("one", "primero".into()).unwrap();
    queue.enqueue("one", "segundo".into()).unwrap();
    assert_eq!(queue.take_ready("one", QueueState::Running), None);
    assert_eq!(
        queue.take_ready("one", QueueState::Waiting).as_deref(),
        Some("primero")
    );
    assert_eq!(
        queue.take_ready("one", QueueState::Idle).as_deref(),
        Some("segundo")
    );
}

#[test]
fn queue_limit_and_exit_discard_are_per_session() {
    let mut queue = Queue::default();
    for n in 0..20 {
        queue.enqueue("one", n.to_string()).unwrap();
    }
    assert!(
        queue
            .enqueue("one", "exceso".into())
            .unwrap_err()
            .to_string()
            .contains("Esperá")
    );
    queue.enqueue("two", "otro".into()).unwrap();
    assert_eq!(queue.discard("one"), 20);
    assert_eq!(
        queue.take_ready("two", QueueState::Idle).as_deref(),
        Some("otro")
    );
}

#[tokio::test]
async fn running_session_receives_queued_messages_after_it_becomes_idle() {
    use pas_core::protocol::{CreateParams, Mode, SessionState, WaitUntil};
    use pasd::manager::Manager;
    use std::{collections::BTreeMap, path::PathBuf, time::Duration};
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .to_owned();
    let status = std::process::Command::new("cargo")
        .args(["build", "-p", "fake-agent", "--quiet"])
        .current_dir(&root)
        .status()
        .unwrap();
    assert!(status.success());
    let bin = std::env::var_os("CARGO_TARGET_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| root.join("target"))
        .join("debug/fake-agent");
    let temp = tempfile::tempdir().unwrap();
    let fake_agy = temp.path().join("agy");
    std::os::unix::fs::symlink(&bin, &fake_agy).unwrap();
    let manager = Manager::new(150);
    let session = manager
        .create(CreateParams {
            command: vec![fake_agy.to_string_lossy().into_owned()],
            cwd: temp.path().to_owned(),
            title: Some("fake".into()),
            env: BTreeMap::new(),
            cols: 120,
            rows: 40,
            project_id: None,
            account_id: None,
            mode: Mode::Terminal,
            worktree: None,
            worktree_id: None,
            parent_id: None,
            auto_close: false,
        })
        .unwrap();
    session
        .wait(WaitUntil::Idle, Duration::from_secs(5))
        .await
        .unwrap();
    session.send("busy 1500", true).await.unwrap();
    tokio::time::timeout(Duration::from_secs(2), async {
        while session.state() != SessionState::Running
            || !session.read(None).contains("esc to cancel")
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let id = session.info().id;
    manager
        .queue_pr_message(&id, "echo PR-FIRST".into())
        .unwrap();
    manager
        .queue_pr_message(&id, "echo PR-SECOND".into())
        .unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(
        !session.read(None).contains("PR-FIRST"),
        "state={:?} screen={:?}",
        session.state(),
        session.read(None)
    );
    tokio::time::timeout(Duration::from_secs(6), async {
        while !session.read(None).contains("PR-SECOND") {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
    let text = session.read(None);
    assert!(text.find("PR-FIRST").unwrap() < text.find("PR-SECOND").unwrap());
    session.kill();
}
