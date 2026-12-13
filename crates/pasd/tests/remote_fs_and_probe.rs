#![cfg(unix)]

use std::collections::HashMap;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

use pasd::remote_fs::list_home_dirs;
use pasd::ssh::SshError;
use pasd::ssh::remote_install::{RemoteInstallExecutor, RemoteOutput, probe_with_executor};
use tempfile::tempdir;

#[test]
fn list_home_dirs_lists_only_subdirs_within_home_and_marks_git() {
    let outside = tempdir().unwrap();
    let home = tempdir().unwrap();
    let canon_home = fs::canonicalize(home.path()).unwrap();

    fs::create_dir_all(home.path().join("alpha/.git")).unwrap();
    fs::create_dir_all(home.path().join("beta/nested")).unwrap();
    fs::create_dir_all(home.path().join(".hidden")).unwrap();
    fs::write(home.path().join("readme.txt"), b"hi").unwrap();
    symlink(outside.path(), home.path().join("escape_link")).unwrap();

    let root = list_home_dirs(Some(home.path()), None).unwrap();
    assert_eq!(PathBuf::from(&root.path), canon_home);
    assert_eq!(root.parent, None);
    let names: Vec<&str> = root.dirs.iter().map(|d| d.name.as_str()).collect();
    assert_eq!(names, vec!["alpha", "beta"]);
    assert!(root.dirs[0].is_git);
    assert!(!root.dirs[1].is_git);

    let sub = list_home_dirs(Some(home.path()), Some("~/beta")).unwrap();
    assert_eq!(PathBuf::from(&sub.path), canon_home.join("beta"));
    assert_eq!(sub.parent, Some(canon_home.to_string_lossy().into_owned()));
    assert_eq!(sub.dirs.len(), 1);
    assert_eq!(sub.dirs[0].name, "nested");
}

#[test]
fn list_home_dirs_rejects_paths_outside_home() {
    let outside = tempdir().unwrap();
    let home = tempdir().unwrap();
    fs::create_dir_all(home.path().join("work")).unwrap();
    symlink(outside.path(), home.path().join("escape_link")).unwrap();

    assert!(list_home_dirs(Some(home.path()), Some(outside.path().to_str().unwrap())).is_err());
    assert!(list_home_dirs(Some(home.path()), Some("../etc")).is_err());
    assert!(list_home_dirs(Some(home.path()), Some("~/escape_link")).is_err());
}

struct MockProbeExecutor {
    responses: HashMap<String, String>,
    fail_on: Vec<String>,
}

impl RemoteInstallExecutor for MockProbeExecutor {
    fn run(&mut self, command: &str) -> Result<RemoteOutput, SshError> {
        if self.fail_on.iter().any(|k| command.contains(k)) {
            return Err(SshError::Other("command failed".into()));
        }
        for (needle, stdout) in &self.responses {
            if command.contains(needle) {
                return Ok(RemoteOutput::stdout(stdout.clone()));
            }
        }
        Ok(RemoteOutput::stdout(String::new()))
    }

    fn upload_atomic(
        &mut self,
        _local: &Path,
        _remote_dir: &str,
        _file_name: &str,
    ) -> Result<(), SshError> {
        Ok(())
    }
}

#[test]
fn probe_reports_uninstalled_supported_host_and_agents() {
    let mut exec = MockProbeExecutor {
        responses: HashMap::from([
            ("uname -s".into(), "Linux\nx86_64\n".into()),
            (
                "df -Pk".into(),
                "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 10000000 6000000 3250000 65% /home\n"
                    .into(),
            ),
            (
                "for agent in claude codex agy".into(),
                "claude=1\ncodex=0\nagy=1\n".into(),
            ),
        ]),
        fail_on: vec![],
    };

    let probe = probe_with_executor(&mut exec, "0.1.0", Some(9_000_000)).unwrap();
    assert_eq!(probe.os, "Linux");
    assert_eq!(probe.arch, "x86_64");
    assert!(probe.supported);
    assert_eq!(probe.free_bytes, 3_250_000 * 1024);
    assert_eq!(probe.local_version, "0.1.0");
    assert_eq!(probe.remote_version, None);
    assert!(!probe.installed);
    assert!(!probe.up_to_date);
    assert!(probe.agents.claude);
    assert!(!probe.agents.codex);
    assert!(probe.agents.agy);
    assert_eq!(probe.live_sessions, 0);
}

#[test]
fn probe_reports_unsupported_arch_and_outdated_live_sessions() {
    let mut exec_arm = MockProbeExecutor {
        responses: HashMap::from([
            ("uname -s".into(), "Linux\naarch64\n".into()),
            (
                "df -Pk".into(),
                "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 1000 500 500 50% /home\n"
                    .into(),
            ),
            (
                "for agent in claude codex agy".into(),
                "claude=0\ncodex=0\nagy=0\n".into(),
            ),
        ]),
        fail_on: vec![],
    };
    let arm_probe = probe_with_executor(&mut exec_arm, "0.1.0", None).unwrap();
    assert_eq!(arm_probe.arch, "aarch64");
    assert!(!arm_probe.supported);

    let mut exec_outdated = MockProbeExecutor {
        responses: HashMap::from([
            ("uname -s".into(), "Linux\nx86_64\n".into()),
            (
                "df -Pk".into(),
                "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 1000000 100000 900000 10% /home\n"
                    .into(),
            ),
            (
                "for agent in claude codex agy".into(),
                "claude=1\ncodex=1\nagy=0\n".into(),
            ),
            (".install-complete".into(), "0.0.9\n".into()),
            (
                "list --json".into(),
                r#"[{"id":"s1","state":{"state":"running"}},{"id":"s2","state":{"state":"waiting"}},{"id":"s3","state":{"state":"exited","code":0}}]"#
                    .into(),
            ),
        ]),
        fail_on: vec![],
    };
    let outdated = probe_with_executor(&mut exec_outdated, "0.1.0", None).unwrap();
    assert_eq!(outdated.remote_version.as_deref(), Some("0.0.9"));
    assert!(outdated.installed);
    assert!(!outdated.up_to_date);
    assert_eq!(outdated.live_sessions, 2);
}
