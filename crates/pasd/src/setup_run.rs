use std::collections::VecDeque;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use pas_core::protocol::{SetupState, SetupStepInfo, SetupStepState};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::{mpsc, watch};

use crate::proctree::{DEFAULT_GRACE, KillOutcome, kill_tree};
use crate::setup_config::ResolvedSetup;

pub const DEFAULT_STEP_TIMEOUT: Duration = Duration::from_secs(600);
pub const MAX_LOG_FILE_BYTES: u64 = 5 * 1024 * 1024;
pub const LOG_TAIL_LINES: usize = 20;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SetupOutcome {
    Done,
    Failed { step_index: usize },
    Cancelled,
}

pub fn recover_interrupted_setup(state: &mut SetupState) {
    let mut changed = false;
    for step in &mut state.steps {
        if step.state == SetupStepState::Running {
            step.state = SetupStepState::Failed;
            changed = true;
        }
    }
    if changed {
        state.failed_message = Some("fallida: pas se reinició".to_string());
        state.failed_hint =
            Some("Mirá el log, corregilo y reintentá, o arrancá el agente igual.".to_string());
        state.finished = false;
    }
}

pub fn failure_hint_for_log(log: &str) -> String {
    for line in log.lines().rev() {
        let lower = line.to_ascii_lowercase();
        if let Some(pos) = lower.find(": command not found") {
            let prefix = &line[..pos];
            let prog = prefix
                .rsplit(':')
                .next()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("el programa");
            return format!("Falta instalar {prog}.");
        }
        if lower.contains("command not found") {
            return "Falta instalar un comando requerido.".to_string();
        }
        if lower.contains("requires php") {
            return "La versión de PHP no coincide.".to_string();
        }
        if lower.contains("enospc") {
            return "No queda espacio en disco.".to_string();
        }
    }
    "Mirá el log, corregilo y reintentá, o arrancá el agente igual.".to_string()
}

fn copy_entry_deref(src: &Path, dst: &Path) -> io::Result<()> {
    let meta = fs::metadata(src)?; // follows symlinks
    if meta.is_dir() {
        fs::create_dir_all(dst)?;
        for entry in fs::read_dir(src)? {
            let entry = entry?;
            copy_entry_deref(&entry.path(), &dst.join(entry.file_name()))?;
        }
    } else {
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(src, dst)?;
    }
    Ok(())
}

fn link_entry(src: &Path, dst: &Path) -> io::Result<()> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    if let Ok(meta) = fs::symlink_metadata(dst) {
        if meta.is_dir() && !meta.file_type().is_symlink() {
            fs::remove_dir_all(dst)?;
        } else {
            fs::remove_file(dst)?;
        }
    }
    std::os::unix::fs::symlink(src, dst)
}

struct BoundedLog {
    file: Option<File>,
    written: u64,
    tail: VecDeque<String>,
}

impl BoundedLog {
    fn open(path: &Path, append: bool) -> Self {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let file = if append {
            OpenOptions::new().create(true).append(true).open(path).ok()
        } else {
            File::create(path).ok()
        };
        let written = file
            .as_ref()
            .and_then(|f| f.metadata().ok())
            .map(|m| m.len())
            .unwrap_or(0);
        Self {
            file,
            written,
            tail: VecDeque::with_capacity(LOG_TAIL_LINES),
        }
    }

    fn push_line(&mut self, line: &str) {
        if self.tail.len() == LOG_TAIL_LINES {
            self.tail.pop_front();
        }
        self.tail.push_back(line.to_string());

        if let Some(ref mut f) = self.file
            && self.written < MAX_LOG_FILE_BYTES
        {
            let bytes = line.as_bytes();
            let remaining = (MAX_LOG_FILE_BYTES - self.written) as usize;
            if bytes.len() + 1 <= remaining {
                let _ = f.write_all(bytes);
                let _ = f.write_all(b"\n");
                self.written += (bytes.len() + 1) as u64;
            } else if remaining > 0 {
                let take = remaining.min(bytes.len());
                let _ = f.write_all(&bytes[..take]);
                self.written += take as u64;
            }
        }
    }

    fn tail_vec(&self) -> Vec<String> {
        self.tail.iter().cloned().collect()
    }
}

enum StepKind {
    Copy(Vec<String>),
    Link(Vec<String>),
    Command(String),
}

fn build_steps(resolved: &ResolvedSetup) -> Vec<(SetupStepInfo, StepKind)> {
    let mut steps = Vec::new();
    if !resolved.copy.is_empty() {
        steps.push((
            SetupStepInfo {
                label: format!("copiar {}", resolved.copy.join(", ")),
                state: SetupStepState::Pending,
                secs: None,
                exit_code: None,
            },
            StepKind::Copy(resolved.copy.clone()),
        ));
    }
    if !resolved.link.is_empty() {
        steps.push((
            SetupStepInfo {
                label: format!("enlazar {}", resolved.link.join(", ")),
                state: SetupStepState::Pending,
                secs: None,
                exit_code: None,
            },
            StepKind::Link(resolved.link.clone()),
        ));
    }
    for s in &resolved.setup {
        steps.push((
            SetupStepInfo {
                label: s.label.clone(),
                state: SetupStepState::Pending,
                secs: None,
                exit_code: None,
            },
            StepKind::Command(s.command.clone()),
        ));
    }
    steps
}

#[allow(clippy::too_many_arguments)]
async fn run_bash_step(
    command: &str,
    worktree_path: &Path,
    main_path: &Path,
    branch: &str,
    worktree_name: &str,
    step_timeout: Duration,
    cancel_rx: &mut watch::Receiver<bool>,
    mut on_line: impl FnMut(&str),
) -> Result<i32, &'static str> {
    let mut cmd = Command::new("bash");
    cmd.args(["-c", command])
        .current_dir(worktree_path)
        .env("PAS_WORKTREE_PATH", worktree_path)
        .env("PAS_WORKTREE_NAME", worktree_name)
        .env("PAS_BRANCH", branch)
        .env("PAS_MAIN_PATH", main_path)
        .env("ORCA_ROOT_PATH", main_path)
        .env("ORCA_WORKTREE_PATH", worktree_path)
        .env("ORCA_WORKSPACE_NAME", worktree_name)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            on_line(&format!("No se pudo iniciar bash: {e}"));
            return Ok(127);
        }
    };

    let pid = child.id();
    let (line_tx, mut line_rx) = mpsc::channel::<String>(256);

    if let Some(stdout) = child.stdout.take() {
        let tx = line_tx.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = tx.send(line).await;
            }
        });
    }
    if let Some(stderr) = child.stderr.take() {
        let tx = line_tx.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = tx.send(line).await;
            }
        });
    }
    drop(line_tx);

    let deadline = tokio::time::sleep(step_timeout);
    tokio::pin!(deadline);

    let result: Result<i32, &'static str> = loop {
        tokio::select! {
            maybe_line = line_rx.recv() => {
                if let Some(line) = maybe_line {
                    on_line(&line);
                } else {
                    // Both stdout and stderr closed; wait for process exit status
                    match child.wait().await {
                        Ok(st) => break Ok(st.code().unwrap_or(1)),
                        Err(_) => break Ok(1),
                    }
                }
            }
            _ = &mut deadline => {
                if let Some(p) = pid
                    && kill_tree(p, DEFAULT_GRACE).await == KillOutcome::Unverifiable
                {
                    let _ = child.kill().await;
                }
                let _ = child.wait().await;
                break Err("timeout");
            }
            changed = cancel_rx.changed() => {
                if changed.is_ok() && *cancel_rx.borrow() {
                    if let Some(p) = pid
                        && kill_tree(p, DEFAULT_GRACE).await == KillOutcome::Unverifiable
                    {
                        let _ = child.kill().await;
                    }
                    let _ = child.wait().await;
                    break Err("cancelled");
                }
            }
        }
    };

    while let Ok(line) = line_rx.try_recv() {
        on_line(&line);
    }

    result
}

#[allow(clippy::too_many_arguments)]
pub async fn run_setup(
    session_id: &str,
    worktree_path: &Path,
    main_path: &Path,
    branch: &str,
    worktree_name: &str,
    resolved: &ResolvedSetup,
    log_dir: &Path,
    step_timeout: Duration,
    from_step: usize,
    mut cancel_rx: watch::Receiver<bool>,
    mut on_update: impl FnMut(SetupState) + Send,
) -> SetupOutcome {
    let log_path = log_dir.join(format!("{session_id}.log"));
    let mut log = BoundedLog::open(&log_path, from_step > 0);
    let pairs = build_steps(resolved);
    let mut infos: Vec<SetupStepInfo> = pairs.iter().map(|(i, _)| i.clone()).collect();
    let kinds: Vec<StepKind> = pairs.into_iter().map(|(_, k)| k).collect();

    for (idx, info) in infos.iter_mut().enumerate() {
        if idx < from_step {
            info.state = SetupStepState::Skipped;
        }
    }

    let emit = |infos: &[SetupStepInfo],
                current: usize,
                log: &BoundedLog,
                failed_message: Option<String>,
                failed_hint: Option<String>,
                finished: bool,
                on_update: &mut dyn FnMut(SetupState)| {
        on_update(SetupState {
            steps: infos.to_vec(),
            current,
            log_tail: log.tail_vec(),
            failed_message,
            failed_hint,
            error_message: None,
            trust_required: None,
            finished,
            waiting_for_agent: resolved.wait_for_setup,
            log_path: Some(log_path.clone()),
        });
    };

    emit(&infos, from_step, &log, None, None, false, &mut on_update);

    for (idx, kind) in kinds.into_iter().enumerate() {
        if idx < from_step {
            continue;
        }
        if *cancel_rx.borrow() {
            return SetupOutcome::Cancelled;
        }

        infos[idx].state = SetupStepState::Running;
        emit(&infos, idx, &log, None, None, false, &mut on_update);

        let started = Instant::now();
        match kind {
            StepKind::Copy(paths) => {
                for rel in &paths {
                    let src = main_path.join(rel);
                    let dst = worktree_path.join(rel);
                    if src.exists()
                        && let Err(e) = copy_entry_deref(&src, &dst)
                    {
                        log.push_line(&format!("Error copiando {rel}: {e}"));
                        infos[idx].state = SetupStepState::Failed;
                        infos[idx].secs = Some(started.elapsed().as_secs_f64());
                        infos[idx].exit_code = Some(1);
                        emit(
                            &infos,
                            idx,
                            &log,
                            Some(format!("copiar {rel} falló: {e}")),
                            Some("Revisá los permisos de la carpeta principal.".into()),
                            false,
                            &mut on_update,
                        );
                        return SetupOutcome::Failed { step_index: idx };
                    }
                }
                infos[idx].state = SetupStepState::Done;
                infos[idx].secs = Some(started.elapsed().as_secs_f64());
                infos[idx].exit_code = Some(0);
            }
            StepKind::Link(paths) => {
                for rel in &paths {
                    let src = main_path.join(rel);
                    let dst = worktree_path.join(rel);
                    if src.exists()
                        && let Err(e) = link_entry(&src, &dst)
                    {
                        log.push_line(&format!("Error enlazando {rel}: {e}"));
                        infos[idx].state = SetupStepState::Failed;
                        infos[idx].secs = Some(started.elapsed().as_secs_f64());
                        infos[idx].exit_code = Some(1);
                        emit(
                            &infos,
                            idx,
                            &log,
                            Some(format!("enlazar {rel} falló: {e}")),
                            Some("Revisá los permisos del worktree.".into()),
                            false,
                            &mut on_update,
                        );
                        return SetupOutcome::Failed { step_index: idx };
                    }
                }
                infos[idx].state = SetupStepState::Done;
                infos[idx].secs = Some(started.elapsed().as_secs_f64());
                infos[idx].exit_code = Some(0);
            }
            StepKind::Command(command) => {
                log.push_line(&format!("$ {command}"));
                let mut step_log = String::new();
                let res = run_bash_step(
                    &command,
                    worktree_path,
                    main_path,
                    branch,
                    worktree_name,
                    step_timeout,
                    &mut cancel_rx,
                    |line| {
                        log.push_line(line);
                        if step_log.len() < 32 * 1024 {
                            step_log.push_str(line);
                            step_log.push('\n');
                        }
                    },
                )
                .await;
                let elapsed = started.elapsed().as_secs_f64();
                match res {
                    Ok(0) => {
                        infos[idx].state = SetupStepState::Done;
                        infos[idx].secs = Some(elapsed);
                        infos[idx].exit_code = Some(0);
                    }
                    Ok(code) => {
                        infos[idx].state = SetupStepState::Failed;
                        infos[idx].secs = Some(elapsed);
                        infos[idx].exit_code = Some(code);
                        let msg = format!("{command} terminó con código {code}.");
                        let hint = failure_hint_for_log(&step_log);
                        emit(
                            &infos,
                            idx,
                            &log,
                            Some(msg),
                            Some(hint),
                            false,
                            &mut on_update,
                        );
                        return SetupOutcome::Failed { step_index: idx };
                    }
                    Err("timeout") => {
                        infos[idx].state = SetupStepState::Failed;
                        infos[idx].secs = Some(elapsed);
                        emit(
                            &infos,
                            idx,
                            &log,
                            Some("Se pasó de 10 minutos.".into()),
                            Some(
                                "Mirá el log, corregilo y reintentá, o arrancá el agente igual."
                                    .into(),
                            ),
                            false,
                            &mut on_update,
                        );
                        return SetupOutcome::Failed { step_index: idx };
                    }
                    Err(_) => {
                        infos[idx].state = SetupStepState::Failed;
                        infos[idx].secs = Some(elapsed);
                        emit(
                            &infos,
                            idx,
                            &log,
                            Some("Preparación cancelada.".into()),
                            None,
                            false,
                            &mut on_update,
                        );
                        return SetupOutcome::Cancelled;
                    }
                }
            }
        }
        emit(&infos, idx, &log, None, None, false, &mut on_update);
    }

    emit(&infos, infos.len(), &log, None, None, true, &mut on_update);
    SetupOutcome::Done
}

pub async fn run_teardown(
    worktree_path: &Path,
    main_path: &Path,
    branch: &str,
    worktree_name: &str,
    commands: &[String],
    step_timeout: Duration,
) -> Result<(), String> {
    let (_tx, mut rx) = watch::channel(false);
    for cmd in commands {
        let trimmed = cmd.trim();
        if trimmed.is_empty() {
            continue;
        }
        match run_bash_step(
            trimmed,
            worktree_path,
            main_path,
            branch,
            worktree_name,
            step_timeout,
            &mut rx,
            |_| {},
        )
        .await
        {
            Ok(0) => {}
            Ok(code) => {
                return Err(format!(
                    "El comando de borrado {trimmed} falló (código {code}). ¿Borrar el worktree igual?"
                ));
            }
            Err(_) => {
                return Err(format!(
                    "El comando de borrado {trimmed} se pasó de 10 minutos. ¿Borrar el worktree igual?"
                ));
            }
        }
    }
    Ok(())
}
