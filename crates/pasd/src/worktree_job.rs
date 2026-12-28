use std::collections::HashMap;
use std::fs;
use std::io::{BufReader, Read};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use pas_core::protocol::{
    ERR_INVALID_PARAMS, ERR_WORKTREE_BRANCH_EXISTS, ERR_WORKTREE_GIT_FAILED, EVENT_WORKTREE_JOB,
    Notification, SetupStepState, WorktreeCreateParams, WorktreeJob, WorktreeJobOutcome,
    WorktreeJobProgress, WorktreeJobStep, WorktreeJobStepKind, WorktreeSource, WorktreeStartParams,
};
use serde_json::json;
use tokio::sync::broadcast;

use crate::project_ops::{self, ProjectOpsError};
use crate::store::Store;
use crate::worktree::{self, WorktreeError};

const MAX_LOG_LINES: usize = 200;
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(100);
const JOB_RETENTION: Duration = Duration::from_secs(10 * 60);
const CANCEL_KILL_GRACE: Duration = Duration::from_secs(2);
const PIPE_DRAIN_TIMEOUT: Duration = Duration::from_millis(500);

static NEXT_JOB_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone)]
pub struct CmdOutput {
    pub success: bool,
    pub stdout: String,
    pub stderr: String,
    pub cancelled: bool,
}

#[derive(Clone, Default)]
pub struct CancelHandle {
    cancelled: Arc<AtomicBool>,
    active_pgid: Arc<AtomicI32>,
}

impl CancelHandle {
    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        let pgid = self.active_pgid.load(Ordering::SeqCst);
        if pgid > 0 {
            send_group_signal(pgid, libc::SIGTERM);
            thread::spawn(move || {
                let start = Instant::now();
                while start.elapsed() < CANCEL_KILL_GRACE {
                    if !group_alive(pgid) {
                        return;
                    }
                    thread::sleep(Duration::from_millis(50));
                }
                if group_alive(pgid) {
                    send_group_signal(pgid, libc::SIGKILL);
                }
            });
        }
    }

    fn set_pgid(&self, pgid: i32) {
        self.active_pgid.store(pgid, Ordering::SeqCst);
        if self.is_cancelled() && pgid > 0 {
            send_group_signal(pgid, libc::SIGTERM);
        }
    }

    fn clear_pgid(&self) {
        self.active_pgid.store(0, Ordering::SeqCst);
    }
}

fn send_group_signal(pgid: i32, sig: i32) {
    if pgid > 0 {
        // SAFETY: pgid is a positive process group created by us via process_group(0).
        unsafe { libc::kill(-pgid, sig) };
    }
}

fn group_alive(pgid: i32) -> bool {
    pgid > 0 && unsafe { libc::kill(-pgid, 0) == 0 }
}

/// Elimina credenciales embebidas en URLs: `https://usuario:token@host/r` -> `https://host/r`.
pub fn redact_credentials(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(scheme_pos) = rest.find("://") {
        let prefix_end = scheme_pos + 3;
        out.push_str(&rest[..prefix_end]);
        let after_scheme = &rest[prefix_end..];
        let token_end = after_scheme
            .find(|c: char| c.is_whitespace() || c == '\'' || c == '"' || c == ')')
            .unwrap_or(after_scheme.len());
        let authority_and_path = &after_scheme[..token_end];
        let host_end = authority_and_path
            .find(['/', '?', '#'])
            .unwrap_or(authority_and_path.len());
        let authority = &authority_and_path[..host_end];
        if let Some(at_pos) = authority.rfind('@') {
            out.push_str(&authority[at_pos + 1..]);
            out.push_str(&authority_and_path[host_end..]);
        } else {
            out.push_str(authority_and_path);
        }
        rest = &after_scheme[token_end..];
    }
    out.push_str(rest);
    out
}

/// Parsea líneas de progreso de archivos de git (`Updating files:` / `Checking out files:`).
pub fn parse_git_progress(line: &str) -> Option<WorktreeJobProgress> {
    let trimmed = line.trim();
    if !trimmed.starts_with("Updating files:") && !trimmed.starts_with("Checking out files:") {
        return None;
    }
    let open = trimmed.rfind('(')?;
    let close = trimmed[open..].find(')')? + open;
    let (done_raw, total_raw) = trimmed[open + 1..close].trim().split_once('/')?;
    let done = done_raw.trim().parse::<u64>().ok()?;
    let total = total_raw.trim().parse::<u64>().ok()?;
    (total > 0).then_some(WorktreeJobProgress { done, total })
}

pub fn push_log_line(tail: &mut Vec<String>, line: String, is_progress: bool) {
    let clean = redact_credentials(&line);
    if is_progress
        && tail
            .last()
            .is_some_and(|last| parse_git_progress(last).is_some())
    {
        if let Some(last) = tail.last_mut() {
            *last = clean;
        }
        return;
    }
    tail.push(clean);
    if tail.len() > MAX_LOG_LINES {
        tail.drain(..tail.len() - MAX_LOG_LINES);
    }
}

pub trait CommandRunner {
    fn run(&mut self, program: &str, cwd: &Path, args: &[&str]) -> std::io::Result<CmdOutput>;
    fn is_cancelled(&self) -> bool {
        false
    }
}

struct JobCommandRunner<'a> {
    cancel: CancelHandle,
    on_line: &'a mut dyn FnMut(String, Option<WorktreeJobProgress>),
}

impl CommandRunner for JobCommandRunner<'_> {
    fn is_cancelled(&self) -> bool {
        self.cancel.is_cancelled()
    }

    fn run(&mut self, program: &str, cwd: &Path, args: &[&str]) -> std::io::Result<CmdOutput> {
        (self.on_line)(format!("$ {} {}", program, args.join(" ")), None);
        if self.cancel.is_cancelled() {
            return Ok(CmdOutput {
                success: false,
                stdout: String::new(),
                stderr: String::new(),
                cancelled: true,
            });
        }

        let mut child = Command::new(program)
            .current_dir(cwd)
            .args(args)
            .env("LC_ALL", "C")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_PROGRESS_DELAY", "0")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .process_group(0)
            .spawn()?;

        self.cancel.set_pgid(child.id() as i32);

        let (stdout_tx, stdout_rx) = mpsc::channel();
        if let Some(mut stdout) = child.stdout.take() {
            thread::spawn(move || {
                let mut buf = String::new();
                let _ = stdout.read_to_string(&mut buf);
                let _ = stdout_tx.send(buf);
            });
        } else {
            let _ = stdout_tx.send(String::new());
        }

        let (stderr_tx, stderr_rx) = mpsc::channel();
        if let Some(stderr) = child.stderr.take() {
            thread::spawn(move || {
                let mut reader = BufReader::new(stderr);
                let mut chunk = Vec::new();
                let mut byte = [0u8; 1];
                loop {
                    match reader.read(&mut byte) {
                        Ok(0) => break,
                        Ok(_) if byte[0] == b'\n' || byte[0] == b'\r' => {
                            if !chunk.is_empty() {
                                let line = String::from_utf8_lossy(&chunk).trim_end().to_string();
                                chunk.clear();
                                if !line.is_empty() && stderr_tx.send(line).is_err() {
                                    break;
                                }
                            }
                        }
                        Ok(_) => chunk.push(byte[0]),
                        Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(_) => break,
                    }
                }
                if !chunk.is_empty() {
                    let line = String::from_utf8_lossy(&chunk).trim_end().to_string();
                    if !line.is_empty() {
                        let _ = stderr_tx.send(line);
                    }
                }
            });
        }

        let mut stderr_lines = Vec::new();
        let mut handle_stderr = |line: String| {
            let progress = parse_git_progress(&line);
            if progress.is_none() {
                stderr_lines.push(redact_credentials(&line));
            }
            (self.on_line)(line, progress);
        };

        let status = loop {
            while let Ok(line) = stderr_rx.try_recv() {
                handle_stderr(line);
            }
            match child.try_wait() {
                Ok(Some(s)) => break Ok(s),
                Ok(None) => {
                    if let Ok(line) = stderr_rx.recv_timeout(Duration::from_millis(20)) {
                        handle_stderr(line);
                    }
                }
                Err(e) => break Err(e),
            }
        };
        self.cancel.clear_pgid();

        // Drenar stdout y stderr en paralelo hasta 500 ms: si un nieto separado heredó un pipe,
        // no colgar el trabajo y no perder stdout ya emitido por el proceso principal.
        let deadline = Instant::now() + PIPE_DRAIN_TIMEOUT;
        let mut stdout_text: Option<String> = None;
        let mut stderr_open = true;
        loop {
            if stderr_open {
                loop {
                    match stderr_rx.try_recv() {
                        Ok(line) => handle_stderr(line),
                        Err(mpsc::TryRecvError::Empty) => break,
                        Err(mpsc::TryRecvError::Disconnected) => {
                            stderr_open = false;
                            break;
                        }
                    }
                }
            }
            if stdout_text.is_none() {
                match stdout_rx.try_recv() {
                    Ok(s) => stdout_text = Some(s),
                    Err(mpsc::TryRecvError::Disconnected) => stdout_text = Some(String::new()),
                    Err(mpsc::TryRecvError::Empty) => {}
                }
            }
            if (stdout_text.is_some() && !stderr_open) || Instant::now() >= deadline {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
        let stdout_text = stdout_text.unwrap_or_default();

        let cancelled = self.cancel.is_cancelled();
        let success = !cancelled && status.map(|s| s.success()).unwrap_or(false);
        Ok(CmdOutput {
            success,
            stdout: stdout_text,
            stderr: stderr_lines.join("\n"),
            cancelled,
        })
    }
}

struct JobEntry {
    snapshot: WorktreeJob,
    cancel: CancelHandle,
    finished_at: Option<Instant>,
}

struct CreatedTarget {
    branch: String,
    path: PathBuf,
    target_existed_before: bool,
    branch_created_here: bool,
    start_commit: Option<String>,
}

pub struct WorktreeJobManager {
    jobs: Mutex<HashMap<String, JobEntry>>,
    events_tx: broadcast::Sender<Notification>,
}

impl WorktreeJobManager {
    pub fn new(events_tx: broadcast::Sender<Notification>) -> Self {
        Self {
            jobs: Mutex::new(HashMap::new()),
            events_tx,
        }
    }

    pub fn get(&self, job_id: &str) -> Option<WorktreeJob> {
        let mut guard = self.jobs.lock().expect("worktree jobs lock poisoned");
        prune_expired(&mut guard);
        guard.get(job_id).map(|e| e.snapshot.clone())
    }

    pub fn cancel(&self, job_id: &str) {
        let handle = {
            let mut guard = self.jobs.lock().expect("worktree jobs lock poisoned");
            prune_expired(&mut guard);
            let Some(entry) = guard.get(job_id) else {
                return;
            };
            if entry.finished_at.is_some() {
                return;
            }
            entry.cancel.clone()
        };
        handle.cancel();
    }

    pub fn cancel_all(&self) {
        let handles: Vec<CancelHandle> = {
            let guard = self.jobs.lock().expect("worktree jobs lock poisoned");
            guard
                .values()
                .filter(|e| e.finished_at.is_none())
                .map(|e| e.cancel.clone())
                .collect()
        };
        for handle in handles {
            handle.cancel();
        }
    }

    pub fn start(
        self: &Arc<Self>,
        store: Arc<Store>,
        worktrees_dir: Option<PathBuf>,
        params: WorktreeStartParams,
    ) -> Result<String, WorktreeError> {
        let wt_dir = worktrees_dir.ok_or(WorktreeError::NoWorktreesDir)?;
        let project = store.get_project(&params.project_id)?;

        if let WorktreeSource::Branch {
            branch: Some(ref b),
            base: ref base_opt,
            ..
        } = params.source
        {
            let trimmed = b.trim();
            if !trimmed.is_empty() && !worktree::is_valid_branch_name(&project.path, trimmed) {
                return Err(WorktreeError::InvalidBranchName {
                    branch: trimmed.to_string(),
                });
            }
            if let Some(base) = base_opt.as_deref().map(str::trim).filter(|s| !s.is_empty())
                && !worktree::ref_exists(&project.path, base)
            {
                return Err(WorktreeError::BaseNotFound {
                    base: base.to_string(),
                });
            }
        }

        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let job_id = format!(
            "wtj-{}-{}-{}",
            std::process::id(),
            now_ms,
            NEXT_JOB_SEQ.fetch_add(1, Ordering::Relaxed)
        );
        let cancel = CancelHandle::default();
        let snapshot = WorktreeJob {
            id: job_id.clone(),
            project_id: params.project_id.clone(),
            steps: initial_steps(&params.source),
            progress: None,
            log_tail: Vec::new(),
            outcome: WorktreeJobOutcome::Running,
        };

        {
            let mut guard = self.jobs.lock().expect("worktree jobs lock poisoned");
            prune_expired(&mut guard);
            guard.insert(
                job_id.clone(),
                JobEntry {
                    snapshot: snapshot.clone(),
                    cancel: cancel.clone(),
                    finished_at: None,
                },
            );
        }
        self.emit(&snapshot);

        let manager = Arc::clone(self);
        let jid = job_id.clone();
        thread::spawn(move || {
            manager.execute(jid, store, wt_dir, project.path, params, cancel);
        });
        Ok(job_id)
    }

    fn emit(&self, job: &WorktreeJob) {
        let _ = self
            .events_tx
            .send(Notification::new(EVENT_WORKTREE_JOB, json!(job)));
    }

    fn mutate_and_emit<F: FnOnce(&mut WorktreeJob)>(&self, job_id: &str, f: F, force_emit: bool) {
        let snapshot = {
            let mut guard = self.jobs.lock().expect("worktree jobs lock poisoned");
            let Some(entry) = guard.get_mut(job_id) else {
                return;
            };
            f(&mut entry.snapshot);
            force_emit.then(|| entry.snapshot.clone())
        };
        if let Some(job) = snapshot {
            self.emit(&job);
        }
    }

    fn finish(&self, job_id: &str, outcome: WorktreeJobOutcome) {
        let snapshot = {
            let mut guard = self.jobs.lock().expect("worktree jobs lock poisoned");
            let Some(entry) = guard.get_mut(job_id) else {
                return;
            };
            entry.snapshot.outcome = outcome;
            entry.finished_at = Some(Instant::now());
            entry.snapshot.clone()
        };
        self.emit(&snapshot);
    }

    fn set_step_state(
        &self,
        job_id: &str,
        kind: WorktreeJobStepKind,
        state: SetupStepState,
        ms: Option<u64>,
    ) {
        self.mutate_and_emit(
            job_id,
            |job| {
                if let Some(step) = job.steps.iter_mut().find(|s| s.kind == kind) {
                    step.state = state;
                    if ms.is_some() {
                        step.ms = ms;
                    }
                }
            },
            true,
        );
    }

    fn run_step<T>(
        &self,
        job_id: &str,
        kind: WorktreeJobStepKind,
        cancel: &CancelHandle,
        f: impl FnOnce() -> Result<T, WorktreeJobOutcome>,
    ) -> Option<T> {
        let started = Instant::now();
        self.set_step_state(job_id, kind, SetupStepState::Running, None);
        let outcome = f();
        let ms = Some(started.elapsed().as_millis() as u64);
        match outcome {
            Ok(val) => {
                // Si el paso completó con éxito, se marca Done aunque la cancelación haya llegado en ese instante.
                self.set_step_state(job_id, kind, SetupStepState::Done, ms);
                Some(val)
            }
            Err(_) if cancel.is_cancelled() => {
                self.set_step_state(job_id, kind, SetupStepState::Failed, ms);
                self.finish(job_id, WorktreeJobOutcome::Cancelled);
                None
            }
            Err(failed_outcome) => {
                self.set_step_state(job_id, kind, SetupStepState::Failed, ms);
                self.finish(job_id, failed_outcome);
                None
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn execute(
        &self,
        job_id: String,
        store: Arc<Store>,
        wt_dir: PathBuf,
        project_path: PathBuf,
        params: WorktreeStartParams,
        cancel: CancelHandle,
    ) {
        let mut last_emit = Instant::now() - PROGRESS_EMIT_INTERVAL;
        let mut on_line = |line: String, progress: Option<WorktreeJobProgress>| {
            let is_cmd = line.starts_with("$ ");
            let now = Instant::now();
            let should_emit = if is_cmd {
                last_emit = now;
                true
            } else if now.duration_since(last_emit) >= PROGRESS_EMIT_INTERVAL {
                last_emit = now;
                true
            } else {
                false
            };
            self.mutate_and_emit(
                &job_id,
                |job| {
                    push_log_line(&mut job.log_tail, line, progress.is_some());
                    if let Some(p) = progress {
                        job.progress = Some(p);
                    }
                },
                should_emit,
            );
        };
        let mut runner = JobCommandRunner {
            cancel: cancel.clone(),
            on_line: &mut on_line,
        };

        let mut first_message: Option<String> = None;
        let create_params = match params.source {
            WorktreeSource::Branch {
                branch,
                base,
                agent,
                title,
                remote,
            } => {
                let remote_clean = remote.filter(|r| !r.trim().is_empty());
                if let Some(ref remote_ref) = remote_clean {
                    let ok = self.run_step(&job_id, WorktreeJobStepKind::Fetch, &cancel, || {
                        let (remote_name, remote_branch) =
                            resolve_configured_remote(&project_path, remote_ref).map_err(
                                |message| WorktreeJobOutcome::Failed {
                                    code: ERR_INVALID_PARAMS,
                                    message,
                                    existing_worktree: None,
                                },
                            )?;
                        let mut args = vec!["fetch", remote_name.as_str()];
                        if let Some(ref rb) = remote_branch {
                            args.push(rb.as_str());
                        }
                        match runner.run("git", &project_path, &args) {
                            Ok(out) if out.cancelled => Err(WorktreeJobOutcome::Cancelled),
                            Ok(out) if out.success => Ok(()),
                            Ok(out) => Err(WorktreeJobOutcome::Failed {
                                code: ERR_WORKTREE_GIT_FAILED,
                                message: format_fetch_error(&redact_credentials(out.stderr.trim())),
                                existing_worktree: None,
                            }),
                            Err(e) => Err(WorktreeJobOutcome::Failed {
                                code: ERR_WORKTREE_GIT_FAILED,
                                message: format_fetch_error(&e.to_string()),
                                existing_worktree: None,
                            }),
                        }
                    });
                    if ok.is_none() {
                        return;
                    }
                }
                WorktreeCreateParams {
                    project_id: params.project_id.clone(),
                    branch,
                    base,
                    agent,
                    title,
                    remote: remote_clean,
                }
            }
            WorktreeSource::Pr { number } => {
                let Some(branch) =
                    self.run_step(&job_id, WorktreeJobStepKind::ReadPr, &cancel, || {
                        project_ops::read_pr_branch_with_runner(&project_path, number, &mut runner)
                            .map_err(|e| WorktreeJobOutcome::Failed {
                                code: ERR_WORKTREE_GIT_FAILED,
                                message: redact_credentials(&e.to_string()),
                                existing_worktree: None,
                            })
                    })
                else {
                    return;
                };
                let remote = format!("refs/remotes/origin/pas-pr-{number}");
                let Some(()) = self.run_step(&job_id, WorktreeJobStepKind::Fetch, &cancel, || {
                    project_ops::fetch_pr_ref_with_runner(
                        &project_path,
                        number,
                        &remote,
                        &mut runner,
                    )
                    .map_err(|e| {
                        let message = match e {
                            ProjectOpsError::Git { detail, .. } => {
                                format_fetch_error(&redact_credentials(&detail))
                            }
                            other => redact_credentials(&other.to_string()),
                        };
                        WorktreeJobOutcome::Failed {
                            code: ERR_WORKTREE_GIT_FAILED,
                            message,
                            existing_worktree: None,
                        }
                    })
                }) else {
                    return;
                };
                WorktreeCreateParams {
                    project_id: params.project_id.clone(),
                    branch: Some(branch),
                    base: None,
                    agent: Some("github".into()),
                    title: Some(format!("PR {number}")),
                    remote: Some(remote),
                }
            }
            WorktreeSource::Issue { number } => {
                let Some((title, body)) =
                    self.run_step(&job_id, WorktreeJobStepKind::ReadIssue, &cancel, || {
                        project_ops::read_issue_with_runner(&project_path, number, &mut runner)
                            .map_err(|e| WorktreeJobOutcome::Failed {
                                code: ERR_WORKTREE_GIT_FAILED,
                                message: redact_credentials(&e.to_string()),
                                existing_worktree: None,
                            })
                    })
                else {
                    return;
                };
                first_message = Some(format!("# {title}\n\n{body}"));
                let branch = project_ops::issue_branch_name(number, &title);
                WorktreeCreateParams {
                    project_id: params.project_id.clone(),
                    branch: Some(branch),
                    base: None,
                    agent: Some("github".into()),
                    title: Some(title),
                    remote: None,
                }
            }
        };

        if cancel.is_cancelled() {
            self.finish(&job_id, WorktreeJobOutcome::Cancelled);
            return;
        }

        let created_target: Mutex<Option<CreatedTarget>> = Mutex::new(None);
        let create_result = self.run_step(&job_id, WorktreeJobStepKind::Create, &cancel, || {
            let wt = worktree::create_with_runner(
                &store,
                Some(&wt_dir),
                create_params,
                |repo, args, action| {
                    if action == "worktree add"
                        && let Some((branch, path, branch_created_here, start_ref)) =
                            extract_worktree_add_info(args)
                    {
                        let target_existed_before = path.exists();
                        let start_commit =
                            start_ref.and_then(|r| worktree::rev_parse_commit(repo, &r));
                        if let Ok(mut slot) = created_target.lock() {
                            *slot = Some(CreatedTarget {
                                branch,
                                path,
                                target_existed_before,
                                branch_created_here,
                                start_commit,
                            });
                        }
                    }
                    match runner.run("git", repo, args) {
                        Ok(out) if out.cancelled => Err(WorktreeError::GitFailed {
                            action,
                            detail: "cancelado".into(),
                        }),
                        Ok(out) if out.success => Ok(out.stdout.trim().to_string()),
                        Ok(out) => Err(WorktreeError::GitFailed {
                            action,
                            detail: if out.stderr.trim().is_empty() {
                                out.stdout.trim().to_string()
                            } else {
                                out.stderr.trim().to_string()
                            },
                        }),
                        Err(e) => Err(WorktreeError::Io(e)),
                    }
                },
            );
            match wt {
                Ok(info) => Ok(info),
                Err(err) => {
                    // Solo limpiar si ESTE trabajo llegó a ejecutar `git worktree add` y la carpeta no existía antes.
                    if let Some(target) = created_target.lock().ok().and_then(|mut s| s.take()) {
                        cleanup_created_worktree(&project_path, &target);
                    }
                    let existing_worktree = match &err {
                        WorktreeError::BranchAlreadyCheckedOut { path, .. } => Some(path.clone()),
                        _ => None,
                    };
                    let rpc = worktree::worktree_error_to_rpc(err);
                    let message = if matches!(rpc.code, ERR_WORKTREE_GIT_FAILED) {
                        "Git no pudo crear la carpeta del worktree. Mirá el detalle y reintentá."
                            .into()
                    } else {
                        redact_credentials(&rpc.message)
                    };
                    Err(WorktreeJobOutcome::Failed {
                        code: if existing_worktree.is_some() {
                            ERR_WORKTREE_BRANCH_EXISTS
                        } else {
                            rpc.code
                        },
                        message,
                        existing_worktree,
                    })
                }
            }
        });

        if let Some(worktree) = create_result {
            self.finish(
                &job_id,
                WorktreeJobOutcome::Done {
                    worktree,
                    first_message,
                },
            );
        }
    }
}

fn cleanup_created_worktree(repo: &Path, target: &CreatedTarget) {
    if !target.target_existed_before && !target.path.as_os_str().is_empty() {
        let path_str = target.path.to_string_lossy();
        let _ = Command::new("git")
            .arg("-C")
            .arg(repo)
            .args(["worktree", "remove", "--force", &path_str])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        if target.path.exists() {
            let _ = fs::remove_dir_all(&target.path);
        }
    }

    // La rama se borra solo si la creó este trabajo (-b) y su punta sigue siendo el commit de partida.
    if target.branch_created_here
        && !target.branch.is_empty()
        && let Some(ref start_sha) = target.start_commit
    {
        let ref_name = format!("refs/heads/{}", target.branch);
        if worktree::rev_parse_commit(repo, &ref_name).as_deref() == Some(start_sha.as_str()) {
            let _ = Command::new("git")
                .arg("-C")
                .arg(repo)
                .args(["branch", "-D", &target.branch])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }
}

fn extract_worktree_add_info(args: &[&str]) -> Option<(String, PathBuf, bool, Option<String>)> {
    if let Some(pos) = args.iter().position(|a| *a == "-b") {
        let branch = (*args.get(pos + 1)?).to_string();
        let path = PathBuf::from(args.get(pos + 2)?);
        let start_ref = args.get(pos + 3).map(|s| (*s).to_string());
        return Some((branch, path, true, start_ref));
    }
    if args.len() >= 4 {
        let path = PathBuf::from(args[args.len() - 2]);
        let branch = args[args.len() - 1].to_string();
        return Some((branch, path, false, None));
    }
    None
}

fn resolve_configured_remote(
    repo: &Path,
    remote_ref: &str,
) -> Result<(String, Option<String>), String> {
    let trimmed = remote_ref.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return Err(
            "El remoto indicado no es válido. Elegí un remoto configurado y volvé a intentar."
                .into(),
        );
    }
    let out = Command::new("git")
        .arg("-C")
        .arg(repo)
        .arg("remote")
        .output()
        .map_err(|e| {
            format!("No pude leer los remotos del repo: {e}. Revisá git y volvé a intentar.")
        })?;
    let mut remotes: Vec<String> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .collect();
    remotes.sort_by_key(|r| std::cmp::Reverse(r.len()));

    for remote in remotes {
        if trimmed == remote {
            return Ok((remote, None));
        }
        if let Some(branch) = trimmed
            .strip_prefix(&remote)
            .and_then(|rest| rest.strip_prefix('/'))
            && !branch.is_empty()
        {
            if branch.starts_with('-') {
                return Err(
                    "La rama remota no es válida. Elegí otra rama y volvé a intentar.".into(),
                );
            }
            return Ok((remote, Some(branch.to_string())));
        }
    }
    Err(format!(
        "El remoto `{trimmed}` no está configurado en este repositorio. Revisá `git remote` y volvé a intentar."
    ))
}

fn initial_steps(source: &WorktreeSource) -> Vec<WorktreeJobStep> {
    let step = |kind| WorktreeJobStep {
        kind,
        state: SetupStepState::Pending,
        ms: None,
    };
    match source {
        WorktreeSource::Branch { remote, .. } => {
            if remote.as_deref().is_some_and(|r| !r.trim().is_empty()) {
                vec![
                    step(WorktreeJobStepKind::Fetch),
                    step(WorktreeJobStepKind::Create),
                ]
            } else {
                vec![step(WorktreeJobStepKind::Create)]
            }
        }
        WorktreeSource::Pr { .. } => vec![
            step(WorktreeJobStepKind::ReadPr),
            step(WorktreeJobStepKind::Fetch),
            step(WorktreeJobStepKind::Create),
        ],
        WorktreeSource::Issue { .. } => vec![
            step(WorktreeJobStepKind::ReadIssue),
            step(WorktreeJobStepKind::Create),
        ],
    }
}

fn format_fetch_error(_detail: &str) -> String {
    "No pude llegar al remoto. Revisá tu conexión y que tengas acceso al repositorio, y reintentá."
        .into()
}

fn prune_expired(jobs: &mut HashMap<String, JobEntry>) {
    jobs.retain(|_, entry| {
        entry
            .finished_at
            .map(|t| t.elapsed() < JOB_RETENTION)
            .unwrap_or(true)
    });
}
