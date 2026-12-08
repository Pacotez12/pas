use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

const DEFAULT_BUDGET: Duration = Duration::from_secs(5);
static TEMP_INDEX_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempIndexDir(PathBuf);

impl TempIndexDir {
    fn new() -> Result<Self, String> {
        let n = TEMP_INDEX_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("pas-cp-idx-{}-{n}", std::process::id()));
        fs::create_dir_all(&dir).map_err(|e| format!("No pude crear el índice temporal: {e}"))?;
        Ok(Self(dir))
    }

    fn index_path(&self) -> PathBuf {
        self.0.join("index")
    }
}

impl Drop for TempIndexDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Before,
    After,
    BeforeUndo,
}

impl Phase {
    fn suffix(self) -> &'static str {
        match self {
            Self::Before => "before",
            Self::After => "after",
            Self::BeforeUndo => "before-undo",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckpointRef {
    pub ref_name: String,
    pub commit_oid: String,
    pub tree_oid: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeEffect {
    Revert,
    DeleteNew,
    Recreate,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileChange {
    pub path: String,
    pub effect: ChangeEffect,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RestorePlan {
    pub changes: Vec<FileChange>,
    pub manual_edits: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CheckpointError {
    NonGit(String),
    IndexLock(String),
    Timeout(String),
    RefMissing(String),
    Unavailable(String),
    RestoreFailed(String),
}

impl std::fmt::Display for CheckpointError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NonGit(m)
            | Self::IndexLock(m)
            | Self::Timeout(m)
            | Self::RefMissing(m)
            | Self::Unavailable(m)
            | Self::RestoreFailed(m) => f.write_str(m),
        }
    }
}

impl std::error::Error for CheckpointError {}

struct GitOutput {
    success: bool,
    stdout: Vec<u8>,
    stderr: String,
}

fn run_git_cmd(
    git_bin: &Path,
    cwd: &Path,
    envs: &[(&str, &Path)],
    args: &[&str],
    stdin_bytes: Option<&[u8]>,
    budget: Duration,
) -> Result<GitOutput, CheckpointError> {
    let mut cmd = Command::new(git_bin);
    cmd.args(args)
        .current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if stdin_bytes.is_some() {
        cmd.stdin(Stdio::piped());
    } else {
        cmd.stdin(Stdio::null());
    }
    for (k, v) in envs {
        cmd.env(k, v);
    }

    let mut child = cmd.spawn().map_err(|e| {
        CheckpointError::Unavailable(format!("No pude ejecutar git para guardar el punto: {e}"))
    })?;

    if let Some(bytes) = stdin_bytes {
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(bytes);
        }
    }

    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => {
                let output = child.wait_with_output().map_err(|e| {
                    CheckpointError::Unavailable(format!("Falló al leer la salida de git: {e}"))
                })?;
                return Ok(GitOutput {
                    success: output.status.success(),
                    stdout: output.stdout,
                    stderr: String::from_utf8_lossy(&output.stderr).trim().to_string(),
                });
            }
            Ok(None) => {
                if start.elapsed() >= budget {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(CheckpointError::Timeout(
                        "La foto tardó más de 5 s y quedó no disponible.".into(),
                    ));
                }
                thread::sleep(Duration::from_millis(10));
            }
            Err(e) => {
                return Err(CheckpointError::Unavailable(format!(
                    "Error esperando a git: {e}"
                )));
            }
        }
    }
}

struct RepoPaths {
    toplevel: PathBuf,
    git_dir: PathBuf,
}

fn resolve_repo(
    git_bin: &Path,
    cwd: &Path,
    budget: Duration,
) -> Result<RepoPaths, CheckpointError> {
    let top_out = run_git_cmd(
        git_bin,
        cwd,
        &[],
        &["rev-parse", "--show-toplevel"],
        None,
        budget,
    )?;
    if !top_out.success {
        return Err(CheckpointError::NonGit(
            "Deshacer necesita git en esta carpeta".into(),
        ));
    }
    let toplevel = PathBuf::from(String::from_utf8_lossy(&top_out.stdout).trim());

    let dir_out = run_git_cmd(git_bin, cwd, &[], &["rev-parse", "--git-dir"], None, budget)?;
    if !dir_out.success {
        return Err(CheckpointError::NonGit(
            "Deshacer necesita git en esta carpeta".into(),
        ));
    }
    let raw_dir = PathBuf::from(String::from_utf8_lossy(&dir_out.stdout).trim());
    let git_dir = if raw_dir.is_absolute() {
        raw_dir
    } else {
        cwd.join(raw_dir)
    };
    Ok(RepoPaths { toplevel, git_dir })
}

fn ensure_no_index_lock(git_dir: &Path) -> Result<(), CheckpointError> {
    if git_dir.join("index.lock").exists() {
        return Err(CheckpointError::IndexLock(
            "Git está ocupado en esta carpeta (hay un index.lock). Probá de nuevo en unos segundos."
                .into(),
        ));
    }
    Ok(())
}

fn write_worktree_tree(
    git_bin: &Path,
    toplevel: &Path,
    budget: Duration,
) -> Result<String, CheckpointError> {
    let idx_dir = TempIndexDir::new().map_err(CheckpointError::Unavailable)?;
    let idx_path = idx_dir.index_path();
    let envs = [("GIT_INDEX_FILE", idx_path.as_path())];

    let add_out = run_git_cmd(
        git_bin,
        toplevel,
        &envs,
        &["-c", "core.quotePath=false", "add", "-A", "--", "."],
        None,
        budget,
    )?;
    if !add_out.success {
        let lower = add_out.stderr.to_lowercase();
        if lower.contains("submodule") || lower.contains("lfs") {
            return Err(CheckpointError::Unavailable(format!(
                "No pude fotografiar submódulos o archivos LFS: {}",
                add_out.stderr
            )));
        }
        return Err(CheckpointError::Unavailable(format!(
            "No pude indexar los archivos: {}",
            add_out.stderr
        )));
    }

    let tree_out = run_git_cmd(git_bin, toplevel, &envs, &["write-tree"], None, budget)?;
    if !tree_out.success {
        return Err(CheckpointError::Unavailable(format!(
            "No pude guardar el árbol git: {}",
            tree_out.stderr
        )));
    }
    Ok(String::from_utf8_lossy(&tree_out.stdout).trim().to_string())
}

fn find_commit_for_tree(
    git_bin: &Path,
    toplevel: &Path,
    session_id: &str,
    tree_oid: &str,
    budget: Duration,
) -> Result<Option<String>, CheckpointError> {
    let prefix = format!("refs/pas/checkpoints/{session_id}/");
    let refs_out = run_git_cmd(
        git_bin,
        toplevel,
        &[],
        &["for-each-ref", "--format=%(objectname)", &prefix],
        None,
        budget,
    )?;
    if !refs_out.success {
        return Ok(None);
    }
    let commits = String::from_utf8_lossy(&refs_out.stdout);
    let mut seen = HashSet::new();
    for commit in commits.lines().map(str::trim).filter(|l| !l.is_empty()) {
        if !seen.insert(commit.to_string()) {
            continue;
        }
        let spec = format!("{commit}^{{tree}}");
        let t_out = run_git_cmd(git_bin, toplevel, &[], &["rev-parse", &spec], None, budget)?;
        if t_out.success && String::from_utf8_lossy(&t_out.stdout).trim() == tree_oid {
            return Ok(Some(commit.to_string()));
        }
    }
    Ok(None)
}

pub fn capture(
    repo_cwd: &Path,
    session_id: &str,
    seq: u32,
    phase: Phase,
) -> Result<CheckpointRef, CheckpointError> {
    capture_with_git_and_budget(
        repo_cwd,
        session_id,
        seq,
        phase,
        Path::new("git"),
        DEFAULT_BUDGET,
        None,
    )
}

pub fn capture_with_git_and_budget(
    repo_cwd: &Path,
    session_id: &str,
    seq: u32,
    phase: Phase,
    git_bin: &Path,
    budget: Duration,
    previous_tree: Option<&str>,
) -> Result<CheckpointRef, CheckpointError> {
    let repo = resolve_repo(git_bin, repo_cwd, budget)?;
    let tree_oid = write_worktree_tree(git_bin, &repo.toplevel, budget)?;

    let reused_commit = if previous_tree == Some(tree_oid.as_str()) {
        find_commit_for_tree(git_bin, &repo.toplevel, session_id, &tree_oid, budget)?
    } else {
        None
    };

    let commit_oid = match reused_commit {
        Some(existing) => existing,
        None => {
            let msg = format!("pas checkpoint {session_id} {seq} {}", phase.suffix());
            let c_out = run_git_cmd(
                git_bin,
                &repo.toplevel,
                &[],
                &[
                    "-c",
                    "user.name=pas",
                    "-c",
                    "user.email=pas@local",
                    "commit-tree",
                    &tree_oid,
                    "-m",
                    &msg,
                ],
                None,
                budget,
            )?;
            if !c_out.success {
                return Err(CheckpointError::Unavailable(format!(
                    "No pude crear el commit del punto: {}",
                    c_out.stderr
                )));
            }
            String::from_utf8_lossy(&c_out.stdout).trim().to_string()
        }
    };

    let ref_name = format!("refs/pas/checkpoints/{session_id}/{seq}-{}", phase.suffix());
    let up_out = run_git_cmd(
        git_bin,
        &repo.toplevel,
        &[],
        &["update-ref", &ref_name, &commit_oid],
        None,
        budget,
    )?;
    if !up_out.success {
        return Err(CheckpointError::Unavailable(format!(
            "No pude registrar la referencia del punto: {}",
            up_out.stderr
        )));
    }

    Ok(CheckpointRef {
        ref_name,
        commit_oid,
        tree_oid,
    })
}

pub fn diff_stats(
    repo_cwd: &Path,
    from_tree_or_ref: &str,
    to_tree_or_ref: &str,
) -> Result<(u32, u32, u32), CheckpointError> {
    let git_bin = Path::new("git");
    let repo = resolve_repo(git_bin, repo_cwd, DEFAULT_BUDGET)?;
    let out = run_git_cmd(
        git_bin,
        &repo.toplevel,
        &[],
        &[
            "-c",
            "core.quotePath=false",
            "diff",
            "--numstat",
            "--no-renames",
            from_tree_or_ref,
            to_tree_or_ref,
        ],
        None,
        DEFAULT_BUDGET,
    )?;
    if !out.success {
        return Err(CheckpointError::Unavailable(out.stderr));
    }
    let mut files = 0_u32;
    let mut added = 0_u32;
    let mut removed = 0_u32;
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        let mut parts = line.split('\t');
        let Some(a) = parts.next() else { continue };
        let Some(r) = parts.next() else { continue };
        if parts.next().is_none() {
            continue;
        }
        files += 1;
        added += a.parse::<u32>().unwrap_or(0);
        removed += r.parse::<u32>().unwrap_or(0);
    }
    Ok((files, added, removed))
}

fn parse_name_status_z(bytes: &[u8]) -> Vec<FileChange> {
    let mut out = Vec::new();
    let mut parts = bytes.split(|&b| b == 0).filter(|s| !s.is_empty());
    while let Some(status_raw) = parts.next() {
        let status = String::from_utf8_lossy(status_raw);
        let Some(path_raw) = parts.next() else {
            break;
        };
        let path = String::from_utf8_lossy(path_raw).to_string();
        let effect = match status.chars().next() {
            Some('D') => ChangeEffect::DeleteNew,
            Some('A') => ChangeEffect::Recreate,
            _ => ChangeEffect::Revert,
        };
        out.push(FileChange { path, effect });
    }
    out
}

fn parse_name_only_z(bytes: &[u8]) -> Vec<String> {
    bytes
        .split(|&b| b == 0)
        .filter(|s| !s.is_empty())
        .map(|s| String::from_utf8_lossy(s).to_string())
        .collect()
}

pub fn plan_restore(
    repo_cwd: &Path,
    target: &CheckpointRef,
    last_after: Option<&CheckpointRef>,
) -> Result<RestorePlan, CheckpointError> {
    let git_bin = Path::new("git");
    let repo = resolve_repo(git_bin, repo_cwd, DEFAULT_BUDGET)?;

    let verify_spec = format!("{}^{{tree}}", target.commit_oid);
    let verify_out = run_git_cmd(
        git_bin,
        &repo.toplevel,
        &[],
        &["rev-parse", "--verify", &verify_spec],
        None,
        DEFAULT_BUDGET,
    )?;
    if !verify_out.success {
        return Err(CheckpointError::RefMissing(
            "Ese punto ya no está disponible.".into(),
        ));
    }

    let current_tree = write_worktree_tree(git_bin, &repo.toplevel, DEFAULT_BUDGET)?;
    let diff_out = run_git_cmd(
        git_bin,
        &repo.toplevel,
        &[],
        &[
            "-c",
            "core.quotePath=false",
            "diff",
            "--name-status",
            "--no-renames",
            "-z",
            &current_tree,
            &target.tree_oid,
        ],
        None,
        DEFAULT_BUDGET,
    )?;
    if !diff_out.success {
        return Err(CheckpointError::Unavailable(diff_out.stderr));
    }
    let changes = parse_name_status_z(&diff_out.stdout);

    let manual_edits = if let Some(after) = last_after {
        let manual_out = run_git_cmd(
            git_bin,
            &repo.toplevel,
            &[],
            &[
                "-c",
                "core.quotePath=false",
                "diff",
                "--name-only",
                "--no-renames",
                "-z",
                &after.tree_oid,
                &current_tree,
            ],
            None,
            DEFAULT_BUDGET,
        )?;
        if !manual_out.success {
            return Err(CheckpointError::Unavailable(manual_out.stderr));
        }
        parse_name_only_z(&manual_out.stdout)
    } else {
        Vec::new()
    };

    Ok(RestorePlan {
        changes,
        manual_edits,
    })
}

fn apply_changes_to_worktree(
    toplevel: &Path,
    changes: &[FileChange],
    target_tree: &str,
) -> Result<(), String> {
    let git_bin = Path::new("git");

    for ch in changes {
        if ch.effect == ChangeEffect::DeleteNew {
            let full = toplevel.join(&ch.path);
            if full.exists() {
                fs::remove_file(&full).map_err(|e| format!("No pude borrar {}: {e}", ch.path))?;
            }
            let mut cur = full.parent();
            while let Some(dir) = cur {
                if dir == toplevel {
                    break;
                }
                if fs::remove_dir(dir).is_err() {
                    break;
                }
                cur = dir.parent();
            }
        }
    }

    let checkout_paths: Vec<&str> = changes
        .iter()
        .filter(|c| c.effect != ChangeEffect::DeleteNew)
        .map(|c| c.path.as_str())
        .collect();
    if checkout_paths.is_empty() {
        return Ok(());
    }

    let idx_dir = TempIndexDir::new()?;
    let idx_path = idx_dir.index_path();
    let envs = [
        ("GIT_INDEX_FILE", idx_path.as_path()),
        ("GIT_WORK_TREE", toplevel),
    ];

    let read_out = run_git_cmd(
        git_bin,
        toplevel,
        &envs,
        &["read-tree", target_tree],
        None,
        DEFAULT_BUDGET,
    )
    .map_err(|e| e.to_string())?;
    if !read_out.success {
        return Err(read_out.stderr);
    }

    let mut stdin_buf = Vec::new();
    for p in checkout_paths {
        stdin_buf.extend_from_slice(p.as_bytes());
        stdin_buf.push(0);
    }

    let co_out = run_git_cmd(
        git_bin,
        toplevel,
        &envs,
        &["checkout-index", "-f", "-z", "--stdin"],
        Some(&stdin_buf),
        DEFAULT_BUDGET,
    )
    .map_err(|e| e.to_string())?;
    if !co_out.success {
        return Err(co_out.stderr);
    }
    Ok(())
}

pub fn restore(
    repo_cwd: &Path,
    session_id: &str,
    seq: u32,
    plan: &RestorePlan,
    target: &CheckpointRef,
) -> Result<CheckpointRef, CheckpointError> {
    restore_with_hook(repo_cwd, session_id, seq, plan, target, || Ok(()))
}

pub fn restore_with_hook<F>(
    repo_cwd: &Path,
    session_id: &str,
    seq: u32,
    plan: &RestorePlan,
    target: &CheckpointRef,
    after_backup_hook: F,
) -> Result<CheckpointRef, CheckpointError>
where
    F: FnOnce() -> Result<(), String>,
{
    let git_bin = Path::new("git");
    let repo = resolve_repo(git_bin, repo_cwd, DEFAULT_BUDGET)?;
    ensure_no_index_lock(&repo.git_dir)?;

    let verify_spec = format!("{}^{{tree}}", target.commit_oid);
    let verify_out = run_git_cmd(
        git_bin,
        &repo.toplevel,
        &[],
        &["rev-parse", "--verify", &verify_spec],
        None,
        DEFAULT_BUDGET,
    )?;
    if !verify_out.success {
        return Err(CheckpointError::RefMissing(
            "Ese punto ya no está disponible.".into(),
        ));
    }

    let backup = capture(repo_cwd, session_id, seq, Phase::BeforeUndo)?;

    let attempt = apply_changes_to_worktree(&repo.toplevel, &plan.changes, &target.tree_oid)
        .and_then(|()| after_backup_hook());

    if let Err(err_msg) = attempt {
        if let Ok(rollback_plan) = plan_restore(&repo.toplevel, &backup, None) {
            let _ =
                apply_changes_to_worktree(&repo.toplevel, &rollback_plan.changes, &backup.tree_oid);
        }
        return Err(CheckpointError::RestoreFailed(format!(
            "No pude deshacer; dejé todo como estaba. ({err_msg})"
        )));
    }

    Ok(backup)
}

pub fn prune(repo_cwd: &Path, session_id: &str, keep: usize) -> Result<usize, CheckpointError> {
    let git_bin = Path::new("git");
    let repo = resolve_repo(git_bin, repo_cwd, DEFAULT_BUDGET)?;
    let prefix = format!("refs/pas/checkpoints/{session_id}/");
    let out = run_git_cmd(
        git_bin,
        &repo.toplevel,
        &[],
        &["for-each-ref", "--format=%(refname)", &prefix],
        None,
        DEFAULT_BUDGET,
    )?;
    if !out.success {
        return Ok(0);
    }

    let mut by_seq: BTreeMap<u32, Vec<String>> = BTreeMap::new();
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        let ref_name = line.trim();
        if ref_name.is_empty() {
            continue;
        }
        let tail = ref_name.strip_prefix(&prefix).unwrap_or(ref_name);
        let seq_num = tail
            .split('-')
            .next()
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(0);
        by_seq
            .entry(seq_num)
            .or_default()
            .push(ref_name.to_string());
    }

    if by_seq.len() <= keep {
        return Ok(0);
    }

    let to_remove_groups = by_seq.len() - keep;
    let mut deleted = 0_usize;
    for (_, refs) in by_seq.into_iter().take(to_remove_groups) {
        for r in refs {
            let del = run_git_cmd(
                git_bin,
                &repo.toplevel,
                &[],
                &["update-ref", "-d", &r],
                None,
                DEFAULT_BUDGET,
            )?;
            if del.success {
                deleted += 1;
            }
        }
    }
    Ok(deleted)
}

pub fn delete_session_refs(repo_cwd: &Path, session_id: &str) -> Result<usize, CheckpointError> {
    prune(repo_cwd, session_id, 0)
}
