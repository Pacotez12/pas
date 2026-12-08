use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use pasd::proctree::{
    KillOutcome, ProcRow, descendants, kill_tree, kill_tree_with_proc_root, snapshot,
};
use tempfile::TempDir;

fn write_fake_stat(
    proc_root: &Path,
    pid: u32,
    comm: &str,
    state: char,
    ppid: u32,
    pgid: u32,
    start: u64,
) {
    let dir = proc_root.join(pid.to_string());
    fs::create_dir_all(&dir).unwrap();
    // Fields: pid (comm) state ppid pgrp session tty_nr tpgid flags minflt cminflt majflt cmajflt utime stime cutime cstime priority nice num_threads itrealvalue starttime
    let content = format!(
        "{pid} ({comm}) {state} {ppid} {pgid} 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 {start} 0 0\n"
    );
    fs::write(dir.join("stat"), content).unwrap();
}

fn row(pid: u32, ppid: u32, start_time: u64, zombie: bool) -> ProcRow {
    ProcRow {
        pid,
        ppid,
        pgid: pid,
        start_time,
        comm: format!("p{pid}"),
        zombie,
    }
}

#[test]
fn descendants_ordered_leaves_first() {
    let dir = TempDir::new().unwrap();
    write_fake_stat(dir.path(), 100, "bash", 'S', 1, 100, 10);
    write_fake_stat(dir.path(), 101, "node (v20)", 'S', 100, 100, 20);
    write_fake_stat(dir.path(), 102, "sleep", 'S', 101, 100, 30);
    write_fake_stat(dir.path(), 103, "cat", 'S', 100, 100, 40);

    let rows = snapshot(dir.path()).unwrap();
    let desc = descendants(&rows, 100);
    let pids: Vec<u32> = desc.iter().map(|r| r.pid).collect();
    // 102 is child of 101, so 102 must appear before 101, and root 100 is excluded.
    assert!(!pids.contains(&100));
    assert!(pids.contains(&101));
    assert!(pids.contains(&102));
    assert!(pids.contains(&103));
    let pos_102 = pids.iter().position(|&p| p == 102).unwrap();
    let pos_101 = pids.iter().position(|&p| p == 101).unwrap();
    assert!(
        pos_102 < pos_101,
        "leaf 102 must precede parent 101: {pids:?}"
    );
}

#[test]
fn cycle_and_duplicate_rows_ignored() {
    let rows = vec![
        row(10, 1, 100, false),
        row(20, 10, 200, false),
        row(20, 10, 200, false), // duplicate
        row(30, 20, 300, false),
        row(10, 30, 100, false), // cycle back to 10
    ];
    let desc = descendants(&rows, 10);
    let pids: Vec<u32> = desc.iter().map(|r| r.pid).collect();
    assert_eq!(pids, vec![30, 20]);
}

#[test]
fn zombie_root_skips_descendants() {
    let rows = vec![row(10, 1, 100, true), row(20, 10, 200, false)];
    let desc = descendants(&rows, 10);
    assert!(desc.is_empty());
}

#[tokio::test]
async fn reused_pid_with_other_start_time_not_killed() {
    let mut guarded = Command::new("bash")
        .args(["-c", "trap '' TERM; exec sleep 30"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let gpid = guarded.id();
    // Wait until bash has installed trap '' TERM and exec'd sleep
    tokio::time::sleep(Duration::from_millis(100)).await;

    let dir = TempDir::new().unwrap();
    write_fake_stat(dir.path(), gpid, "sleep", 'S', 1, gpid, 111);
    let path_clone = dir.path().to_path_buf();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(50)).await;
        // Simulate PID reuse by changing start_time in /proc/<pid>/stat
        write_fake_stat(&path_clone, gpid, "other", 'S', 1, gpid, 222);
    });

    let outcome = kill_tree_with_proc_root(dir.path(), gpid, Duration::from_millis(250)).await;
    assert_eq!(outcome, KillOutcome::Exited);
    // Process must STILL be alive because its start_time changed!
    assert!(
        guarded.try_wait().unwrap().is_none(),
        "reused PID with different start_time was killed!"
    );

    let _ = guarded.kill();
    let _ = guarded.wait();
}

#[tokio::test]
async fn kills_grandchildren() {
    let marker = format!("pas_test_grandchild_{}", std::process::id());
    let mut child = Command::new("bash")
        .args(["-c", &format!("sleep 1000 #{marker} &\nwait")])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let root_pid = child.id();

    // Give bash a moment to fork `sleep 1000`
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut grandchild_pid = None;
    while Instant::now() < deadline {
        if let Ok(rows) = snapshot(Path::new("/proc")) {
            let desc = descendants(&rows, root_pid);
            if let Some(gc) = desc.into_iter().find(|r| r.comm == "sleep") {
                grandchild_pid = Some(gc.pid);
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let gc_pid = grandchild_pid.expect("grandchild sleep did not spawn");

    let outcome = kill_tree(root_pid, Duration::from_secs(3)).await;
    assert_eq!(outcome, KillOutcome::Exited);
    let _ = child.wait();

    // Verify grandchild is gone from /proc (or zombie)
    let rows = snapshot(Path::new("/proc")).unwrap();
    assert!(
        !rows.iter().any(|r| r.pid == gc_pid && !r.zombie),
        "grandchild {gc_pid} still alive"
    );
}

#[tokio::test]
async fn sigterm_ignored_gets_sigkill() {
    let mut child = Command::new("bash")
        .args(["-c", "trap '' TERM; exec sleep 1000"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let pid = child.id();
    // Wait until bash has exec'd or installed trap
    tokio::time::sleep(Duration::from_millis(100)).await;

    let outcome = kill_tree(pid, Duration::from_millis(250)).await;
    assert_eq!(outcome, KillOutcome::Exited);

    let status = child.wait().unwrap();
    assert!(!status.success());
}

#[tokio::test]
async fn unreadable_proc_returns_unverifiable() {
    let dir = TempDir::new().unwrap();
    let missing = dir.path().join("no_such_proc");
    let outcome = kill_tree_with_proc_root(&missing, 12345, Duration::from_millis(50)).await;
    assert_eq!(outcome, KillOutcome::Unverifiable);
}
