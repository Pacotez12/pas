use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use pas_core::protocol::{AgentKind, ChatEvent, ERR_INVALID_PARAMS, Mode, RpcError};

use crate::notify::{FocusState, Notifier, NotifyGate, RecurringNotice};
use crate::quota::QuotaTracker;
use crate::recurring::{
    Clock, MAX_RUNS_PER_TASK, RecurringCreateParams, RecurringRun, RecurringTask, RunState,
    local_at,
};
use crate::rpc::store_error_to_rpc;
use crate::scheduled::SessionStatus;
use crate::store::Store;

pub const MAX_CONCURRENT_RECURRING: usize = 3;
pub const CONCURRENCY_WAIT_SECS: i64 = 600;
pub const FIXED_SESSION_WAIT_SECS: i64 = 1800;
pub const SUSPEND_GRACE_SECS: i64 = 120;
pub const SUMMARY_MAX_CHARS: usize = 80;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Run,
    Skip(String),
    Fail(String),
    Wait,
}

#[derive(Debug, Clone)]
pub struct DecisionContext {
    pub now: i64,
    pub ignore_skip_next: bool,
    pub waiting_for_slot: bool,
    pub previous_running: bool,
    pub account_exists: bool,
    pub account_name: Option<String>,
    pub quota_out: bool,
    pub target_folder: Option<PathBuf>,
    pub folder_exists: bool,
    pub running_count: usize,
    pub fixed_session_status: Option<SessionStatus>,
}

fn agent_display_name(agent: AgentKind) -> &'static str {
    match agent {
        AgentKind::Claude => "Claude",
        AgentKind::Codex => "Codex",
        AgentKind::Agy => "agy",
    }
}

pub fn decide(task: &RecurringTask, due_at: i64, ctx: &DecisionContext) -> Decision {
    if ctx.now < due_at {
        return Decision::Wait;
    }

    // 1. Saltear la próxima si coincide con este vencimiento.
    if !ctx.ignore_skip_next && task.skip_next_at == Some(due_at) {
        return Decision::Skip("La salteaste.".into());
    }

    // Si pasaron más de 2 min desde el vencimiento sin estar esperando cupo ni sesión fija activa,
    // el equipo estuvo suspendido o cerrado: no correr tarde.
    let fixed_waiting =
        !task.fresh_session && matches!(ctx.fixed_session_status, Some(SessionStatus::Running));
    if !ctx.ignore_skip_next
        && !ctx.waiting_for_slot
        && !fixed_waiting
        && ctx.now.saturating_sub(due_at) > SUSPEND_GRACE_SECS
    {
        let hhmm = local_at(due_at).format("%H:%M");
        return Decision::Skip(format!("pas estaba cerrado a las {hhmm}"));
    }

    // 2. La corrida anterior sigue trabajando.
    if ctx.previous_running {
        return Decision::Skip("La corrida anterior seguía trabajando.".into());
    }

    // Cuenta borrada antes de verificar cuota.
    if task.account_id.is_some() && !ctx.account_exists {
        return Decision::Fail("La cuenta de esta tarea ya no existe. Editá la tarea.".into());
    }

    // 3. Cuenta sin cuota.
    if ctx.quota_out {
        let agent_name = agent_display_name(task.agent);
        return match ctx.account_name.as_deref().filter(|s| !s.is_empty()) {
            Some(acc) => Decision::Skip(format!("Sin cuota de {agent_name} · {acc}.")),
            None => Decision::Skip(format!("Sin cuota de {agent_name}.")),
        };
    }

    // 4. Proyecto o carpeta de worktree faltante.
    if !ctx.folder_exists {
        let path_str = ctx
            .target_folder
            .as_ref()
            .map(|p| p.display().to_string())
            .unwrap_or_else(|| task.project_id.clone());
        return Decision::Fail(format!(
            "La carpeta {path_str} ya no existe. Editá la tarea."
        ));
    }

    // Sesión fija: esperar hasta 30 min si está trabajando, o fallar si está cerrada.
    if !task.fresh_session {
        match ctx.fixed_session_status {
            None | Some(SessionStatus::Closed) => {
                return Decision::Fail(
                    "La sesión de esta tarea está cerrada. Elegí otra o usá sesión nueva.".into(),
                );
            }
            Some(SessionStatus::Running) => {
                if ctx.now.saturating_sub(due_at) >= FIXED_SESSION_WAIT_SECS {
                    return Decision::Skip(
                        "El agente siguió trabajando 30 min; no lo mandé.".into(),
                    );
                }
                return Decision::Wait;
            }
            Some(SessionStatus::Idle) => {}
        }
    }

    // 5. Máximo 3 corridas recurrentes en running.
    if ctx.running_count >= MAX_CONCURRENT_RECURRING {
        if ctx.now.saturating_sub(due_at) >= CONCURRENCY_WAIT_SECS {
            return Decision::Skip("Había 3 tareas corriendo.".into());
        }
        return Decision::Wait;
    }

    // 6. Lanzar.
    Decision::Run
}

pub fn format_terminal_payload(agent: AgentKind, prompt: &str) -> Vec<u8> {
    let profile = crate::send_profile::profile_for(Some(agent));
    let use_bracketed = matches!(profile.bracketed, crate::send_profile::Bracketed::Always)
        && prompt.contains('\n');
    crate::send_profile::wrap_paste(prompt, use_bracketed)
}

pub fn extract_summary(text: &str) -> Option<String> {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty())?;
    let truncated: String = line.chars().take(SUMMARY_MAX_CHARS).collect();
    Some(truncated)
}

pub fn extract_chat_summary(events: &[ChatEvent]) -> Option<String> {
    let start = events
        .iter()
        .rposition(|ev| matches!(ev, ChatEvent::UserMessage { .. }))
        .map(|idx| idx + 1)
        .unwrap_or(0);
    let mut combined = String::new();
    for ev in &events[start..] {
        if let ChatEvent::AgentChunk { text } = ev {
            combined.push_str(text);
        }
    }
    extract_summary(&combined)
}

pub fn extract_terminal_summary(screen: &str, prompt: &str) -> Option<String> {
    let lines: Vec<&str> = screen.lines().map(str::trim).collect();
    let prompt_first = prompt.lines().map(str::trim).find(|l| !l.is_empty());
    let start = prompt_first
        .and_then(|pf| lines.iter().rposition(|l| l.contains(pf)).map(|i| i + 1))
        .unwrap_or(0);
    let candidate = lines[start..]
        .iter()
        .copied()
        .find(|l| !l.is_empty() && !matches!(*l, ">" | "›" | "$" | "%"));
    candidate.and_then(extract_summary)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchSessionSpec {
    pub task_id: String,
    pub run_id: Option<String>,
    pub title: String,
    pub cwd: PathBuf,
    pub project_id: String,
    pub agent: AgentKind,
    pub account_id: Option<String>,
    pub mode: Mode,
    pub prompt: String,
    pub terminal_payload: Option<Vec<u8>>,
    pub auto_close: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SendFixedSpec {
    pub task_id: String,
    pub run_id: Option<String>,
    pub session_id: String,
    pub agent: AgentKind,
    pub mode: Mode,
    pub prompt: String,
    pub terminal_payload: Option<Vec<u8>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchOutcome {
    pub session_id: String,
}

pub trait RunLauncher: Send + Sync {
    fn launch_fresh<'a>(
        &'a self,
        spec: LaunchSessionSpec,
    ) -> Pin<Box<dyn Future<Output = Result<LaunchOutcome, String>> + Send + 'a>>;

    fn send_fixed<'a>(
        &'a self,
        spec: SendFixedSpec,
    ) -> Pin<Box<dyn Future<Output = Result<LaunchOutcome, String>> + Send + 'a>>;

    fn fixed_session_status(&self, session_id: &str) -> SessionStatus;
}

pub struct RunnerDeps {
    pub store: Arc<Store>,
    pub quotas: Arc<QuotaTracker>,
    pub clock: Arc<dyn Clock>,
    pub launcher: Arc<dyn RunLauncher>,
    pub notifier: Arc<dyn Notifier>,
    pub notify_gate: Arc<Mutex<NotifyGate>>,
    pub focus: Arc<Mutex<FocusState>>,
    pub dbus_available: Arc<AtomicBool>,
    pub notifications_enabled: bool,
    pub on_changed: Arc<dyn Fn(&str) + Send + Sync>,
}

pub struct RecurringRunner {
    deps: RunnerDeps,
    waiting_slots: Mutex<HashMap<(String, i64), i64>>,
    tick_lock: tokio::sync::Mutex<()>,
}

impl RecurringRunner {
    pub fn new(deps: RunnerDeps) -> Self {
        Self {
            deps,
            waiting_slots: Mutex::new(HashMap::new()),
            tick_lock: tokio::sync::Mutex::new(()),
        }
    }

    pub fn startup(&self) {
        let now = self.deps.clock.now_unix();
        if let Err(err) = self
            .deps
            .store
            .recurring_fail_stale_running(now, "pas se cerró mientras la tarea corría.")
        {
            tracing::error!(%err, "No pude cerrar corridas recurrentes pendientes al arrancar");
        }
        let Ok(tasks) = self.deps.store.recurring_list() else {
            return;
        };
        for task in tasks.into_iter().filter(|t| t.enabled) {
            let overdue = self.overdue_slots(&task, now);
            let Some(&last_due) = overdue.last() else {
                continue;
            };
            let hhmm = local_at(last_due).format("%H:%M");
            let reason = format!("pas estaba cerrado a las {hhmm}");
            if let Ok(run_id) = self.deps.store.recurring_next_run_id() {
                if self
                    .deps
                    .store
                    .recurring_insert_run(
                        &run_id,
                        &task.id,
                        last_due,
                        RunState::Skipped,
                        Some(&reason),
                        None,
                        None,
                        Some(now),
                        Some(now),
                        false,
                    )
                    .unwrap_or(false)
                {
                    if task.skip_next_at.is_some_and(|s| s <= last_due) {
                        let _ = self.deps.store.recurring_set_skip_next(&task.id, None, now);
                    }
                    (self.deps.on_changed)(&task.id);
                    self.notify_outcome(&task, RunState::Skipped, Some(&reason), None, None);
                }
            }
        }
    }

    pub async fn tick(&self) {
        let _guard = self.tick_lock.lock().await;
        let now = self.deps.clock.now_unix();
        let Ok(tasks) = self.deps.store.recurring_list() else {
            return;
        };
        for task in tasks.into_iter().filter(|t| t.enabled) {
            let overdue = self.overdue_slots(&task, now);
            let Some(&due_at) = overdue.last() else {
                continue;
            };
            let ctx = self.build_context(&task, due_at, now, false);
            let decision = decide(&task, due_at, &ctx);
            match decision {
                Decision::Wait => {
                    if let Ok(mut w) = self.waiting_slots.lock() {
                        w.entry((task.id.clone(), due_at)).or_insert(now);
                    }
                }
                Decision::Skip(reason) => {
                    if let Ok(mut w) = self.waiting_slots.lock() {
                        w.remove(&(task.id.clone(), due_at));
                    }
                    if let Ok(run_id) = self.deps.store.recurring_next_run_id() {
                        if self
                            .deps
                            .store
                            .recurring_insert_run(
                                &run_id,
                                &task.id,
                                due_at,
                                RunState::Skipped,
                                Some(&reason),
                                None,
                                None,
                                Some(now),
                                Some(now),
                                false,
                            )
                            .unwrap_or(false)
                        {
                            if task.skip_next_at == Some(due_at)
                                || task.skip_next_at.is_some_and(|s| s <= due_at)
                            {
                                let _ =
                                    self.deps.store.recurring_set_skip_next(&task.id, None, now);
                            }
                            (self.deps.on_changed)(&task.id);
                            self.notify_outcome(
                                &task,
                                RunState::Skipped,
                                Some(&reason),
                                None,
                                None,
                            );
                        }
                    }
                }
                Decision::Fail(reason) => {
                    if let Ok(mut w) = self.waiting_slots.lock() {
                        w.remove(&(task.id.clone(), due_at));
                    }
                    if let Ok(run_id) = self.deps.store.recurring_next_run_id() {
                        if self
                            .deps
                            .store
                            .recurring_insert_run(
                                &run_id,
                                &task.id,
                                due_at,
                                RunState::Failed,
                                Some(&reason),
                                None,
                                None,
                                Some(now),
                                Some(now),
                                false,
                            )
                            .unwrap_or(false)
                        {
                            (self.deps.on_changed)(&task.id);
                            self.notify_outcome(&task, RunState::Failed, Some(&reason), None, None);
                        }
                    }
                }
                Decision::Run => {
                    if let Ok(mut w) = self.waiting_slots.lock() {
                        w.remove(&(task.id.clone(), due_at));
                    }
                    let _ = self
                        .execute_run(&task, due_at, now, false, ctx.target_folder)
                        .await;
                }
            }
        }
    }

    pub async fn run_now(&self, task_id: &str) -> Result<RecurringRun, RpcError> {
        let task = self
            .deps
            .store
            .recurring_get(task_id)
            .map_err(store_error_to_rpc)?;
        let now = self.deps.clock.now_unix();
        let ctx = self.build_context(&task, now, now, true);
        let decision = decide(&task, now, &ctx);
        let mut due_at = now;
        while self
            .deps
            .store
            .recurring_run_exists(&task.id, due_at)
            .unwrap_or(false)
        {
            due_at += 1;
        }
        match decision {
            Decision::Run => self
                .execute_run(&task, due_at, now, true, ctx.target_folder)
                .await?
                .ok_or_else(|| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "Ya existe una corrida en este instante.".into(),
                }),
            Decision::Skip(reason) => {
                let run_id = self
                    .deps
                    .store
                    .recurring_next_run_id()
                    .map_err(store_error_to_rpc)?;
                self.deps
                    .store
                    .recurring_insert_run(
                        &run_id,
                        &task.id,
                        due_at,
                        RunState::Skipped,
                        Some(&reason),
                        None,
                        None,
                        Some(now),
                        Some(now),
                        true,
                    )
                    .map_err(store_error_to_rpc)?;
                (self.deps.on_changed)(&task.id);
                self.notify_outcome(&task, RunState::Skipped, Some(&reason), None, None);
                self.find_run(&task.id, &run_id)
            }
            Decision::Fail(reason) => {
                let run_id = self
                    .deps
                    .store
                    .recurring_next_run_id()
                    .map_err(store_error_to_rpc)?;
                self.deps
                    .store
                    .recurring_insert_run(
                        &run_id,
                        &task.id,
                        due_at,
                        RunState::Failed,
                        Some(&reason),
                        None,
                        None,
                        Some(now),
                        Some(now),
                        true,
                    )
                    .map_err(store_error_to_rpc)?;
                (self.deps.on_changed)(&task.id);
                self.notify_outcome(&task, RunState::Failed, Some(&reason), None, None);
                self.find_run(&task.id, &run_id)
            }
            Decision::Wait => {
                let reason = if !task.fresh_session
                    && matches!(ctx.fixed_session_status, Some(SessionStatus::Running))
                {
                    "La sesión de esta tarea está trabajando."
                } else {
                    "Había 3 tareas corriendo."
                };
                Err(RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: reason.into(),
                })
            }
        }
    }

    pub async fn try_draft(
        &self,
        draft: &RecurringCreateParams,
    ) -> Result<LaunchOutcome, RpcError> {
        let project = self
            .deps
            .store
            .get_project(&draft.project_id)
            .map_err(store_error_to_rpc)?;
        let cwd = draft
            .worktree_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or(project.path);
        if !cwd.is_dir() {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: format!("La carpeta {} ya no existe. Editá la tarea.", cwd.display()),
            });
        }
        let account_id = draft
            .account_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        if let Some(ref aid) = account_id {
            self.deps.store.get_account(aid).map_err(|_| RpcError {
                code: ERR_INVALID_PARAMS,
                message: "La cuenta de esta tarea ya no existe. Editá la tarea.".into(),
            })?;
        }
        let terminal_payload = (draft.mode == Mode::Terminal)
            .then(|| format_terminal_payload(draft.agent, &draft.prompt));

        if draft.fresh_session {
            self.deps
                .launcher
                .launch_fresh(LaunchSessionSpec {
                    task_id: String::new(),
                    run_id: None,
                    title: draft.name.trim().to_string(),
                    cwd,
                    project_id: draft.project_id.clone(),
                    agent: draft.agent,
                    account_id,
                    mode: draft.mode,
                    prompt: draft.prompt.trim().to_string(),
                    terminal_payload,
                    auto_close: true,
                })
                .await
                .map_err(|message| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message,
                })
        } else {
            let session_id = draft
                .session_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "Elegí una sesión existente o activá sesión nueva cada vez.".into(),
                })?;
            if self.deps.launcher.fixed_session_status(session_id) == SessionStatus::Closed {
                return Err(RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "La sesión de esta tarea está cerrada. Elegí otra o usá sesión nueva."
                        .into(),
                });
            }
            self.deps
                .launcher
                .send_fixed(SendFixedSpec {
                    task_id: String::new(),
                    run_id: None,
                    session_id: session_id.to_string(),
                    agent: draft.agent,
                    mode: draft.mode,
                    prompt: draft.prompt.trim().to_string(),
                    terminal_payload,
                })
                .await
                .map_err(|message| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message,
                })
        }
    }

    pub fn finish_run(
        &self,
        task_id: &str,
        run_id: &str,
        state: RunState,
        reason: Option<&str>,
        summary: Option<&str>,
    ) {
        let now = self.deps.clock.now_unix();
        let Ok(changed) = self
            .deps
            .store
            .recurring_finish_run(run_id, state, reason, summary, now)
        else {
            return;
        };
        if !changed {
            return;
        }
        (self.deps.on_changed)(task_id);
        if let Ok(task) = self.deps.store.recurring_get(task_id) {
            let sid = self
                .deps
                .store
                .recurring_list_runs(task_id, MAX_RUNS_PER_TASK)
                .ok()
                .and_then(|runs| runs.into_iter().find(|r| r.id == run_id))
                .and_then(|r| r.session_id);
            self.notify_outcome(&task, state, reason, summary, sid.as_deref());
        }
    }

    fn overdue_slots(&self, task: &RecurringTask, now: i64) -> Vec<i64> {
        let last_due = self
            .deps
            .store
            .recurring_latest_scheduled_due_at(&task.id)
            .ok()
            .flatten();
        let baseline = match last_due {
            Some(prev) => task.anchor_at.max(prev),
            None => task.anchor_at,
        };
        let mut out = Vec::new();
        let mut cursor = local_at(baseline);
        for _ in 0..500 {
            let next = task.schedule.next_after(cursor);
            let ts = next.timestamp();
            if ts > now {
                break;
            }
            out.push(ts);
            cursor = next;
        }
        out
    }

    fn build_context(
        &self,
        task: &RecurringTask,
        due_at: i64,
        now: i64,
        ignore_skip_next: bool,
    ) -> DecisionContext {
        let waiting_for_slot = self
            .waiting_slots
            .lock()
            .map(|w| w.contains_key(&(task.id.clone(), due_at)))
            .unwrap_or(false);
        let previous_running = self
            .deps
            .store
            .recurring_has_running_run(&task.id)
            .unwrap_or(false);

        let (account_exists, account_name, quota_out) = match task.account_id.as_deref() {
            None => (true, None, false),
            Some(aid) => match self.deps.store.get_account(aid) {
                Ok(acc) => {
                    let quota = self.deps.quotas.get(aid);
                    let exhausted =
                        crate::quota_exhausted::detect_data(quota.as_ref(), now).is_some();
                    (true, Some(acc.name), exhausted)
                }
                Err(_) => (false, None, false),
            },
        };

        let target_folder = task
            .worktree_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .or_else(|| {
                self.deps
                    .store
                    .get_project(&task.project_id)
                    .ok()
                    .map(|p| p.path)
            });
        let folder_exists = target_folder.as_ref().is_some_and(|p| p.is_dir());
        let running_count = self.deps.store.recurring_count_running_runs().unwrap_or(0);
        let fixed_session_status = if !task.fresh_session {
            Some(
                task.session_id
                    .as_deref()
                    .map(|sid| self.deps.launcher.fixed_session_status(sid))
                    .unwrap_or(SessionStatus::Closed),
            )
        } else {
            None
        };

        DecisionContext {
            now,
            ignore_skip_next,
            waiting_for_slot,
            previous_running,
            account_exists,
            account_name,
            quota_out,
            target_folder,
            folder_exists,
            running_count,
            fixed_session_status,
        }
    }

    async fn execute_run(
        &self,
        task: &RecurringTask,
        due_at: i64,
        now: i64,
        is_manual: bool,
        target_folder: Option<PathBuf>,
    ) -> Result<Option<RecurringRun>, RpcError> {
        let run_id = self
            .deps
            .store
            .recurring_next_run_id()
            .map_err(store_error_to_rpc)?;
        let inserted = self
            .deps
            .store
            .recurring_insert_run(
                &run_id,
                &task.id,
                due_at,
                RunState::Running,
                None,
                None,
                None,
                Some(now),
                None,
                is_manual,
            )
            .map_err(store_error_to_rpc)?;
        if !inserted {
            return Ok(None);
        }
        (self.deps.on_changed)(&task.id);

        let terminal_payload = (task.mode == Mode::Terminal)
            .then(|| format_terminal_payload(task.agent, &task.prompt));
        let outcome = if task.fresh_session {
            let cwd = target_folder.unwrap_or_default();
            self.deps
                .launcher
                .launch_fresh(LaunchSessionSpec {
                    task_id: task.id.clone(),
                    run_id: Some(run_id.clone()),
                    title: task.name.clone(),
                    cwd,
                    project_id: task.project_id.clone(),
                    agent: task.agent,
                    account_id: task.account_id.clone(),
                    mode: task.mode,
                    prompt: task.prompt.clone(),
                    terminal_payload,
                    auto_close: true,
                })
                .await
        } else {
            let session_id = task.session_id.clone().unwrap_or_default();
            self.deps
                .launcher
                .send_fixed(SendFixedSpec {
                    task_id: task.id.clone(),
                    run_id: Some(run_id.clone()),
                    session_id,
                    agent: task.agent,
                    mode: task.mode,
                    prompt: task.prompt.clone(),
                    terminal_payload,
                })
                .await
        };

        match outcome {
            Ok(out) => {
                let _ = self
                    .deps
                    .store
                    .recurring_update_run_session(&run_id, &out.session_id);
                (self.deps.on_changed)(&task.id);
            }
            Err(reason) => {
                let finished_at = self.deps.clock.now_unix();
                let _ = self.deps.store.recurring_finish_run(
                    &run_id,
                    RunState::Failed,
                    Some(&reason),
                    None,
                    finished_at,
                );
                (self.deps.on_changed)(&task.id);
                self.notify_outcome(task, RunState::Failed, Some(&reason), None, None);
            }
        }
        self.find_run(&task.id, &run_id).map(Some)
    }

    fn find_run(&self, task_id: &str, run_id: &str) -> Result<RecurringRun, RpcError> {
        self.deps
            .store
            .recurring_list_runs(task_id, MAX_RUNS_PER_TASK)
            .map_err(store_error_to_rpc)?
            .into_iter()
            .find(|r| r.id == run_id)
            .ok_or_else(|| RpcError {
                code: ERR_INVALID_PARAMS,
                message: "No encontré la corrida recién creada.".into(),
            })
    }

    fn notify_outcome(
        &self,
        task: &RecurringTask,
        state: RunState,
        reason: Option<&str>,
        summary: Option<&str>,
        session_id: Option<&str>,
    ) {
        if !task.notify
            || !self.deps.notifications_enabled
            || !self.deps.dbus_available.load(Ordering::Acquire)
        {
            return;
        }
        let (summary_text, body_text) = match state {
            RunState::Done => {
                let s = summary.map(str::trim).filter(|v| !v.is_empty());
                match s {
                    Some(text) => (format!("{} terminó: {text}", task.name), text.to_string()),
                    None => (format!("{} terminó", task.name), String::new()),
                }
            }
            RunState::Failed => {
                let r = reason.unwrap_or("Error desconocido");
                (format!("{} falló: {r}", task.name), r.to_string())
            }
            RunState::Skipped => {
                let r = reason.unwrap_or("");
                if !(r.starts_with("Sin cuota de") || r.starts_with("pas estaba cerrado")) {
                    return;
                }
                (format!("{} no corrió: {r}", task.name), r.to_string())
            }
            RunState::Running => return,
        };

        let key = session_id.unwrap_or(&task.id);
        let allow = {
            let focus = self.deps.focus.lock().expect("focus lock poisoned");
            let mut gate = self
                .deps
                .notify_gate
                .lock()
                .expect("notify_gate lock poisoned");
            gate.should_notify(key, &summary_text, Instant::now(), &focus)
        };
        if !allow {
            return;
        }
        self.deps.notifier.notify_recurring(RecurringNotice {
            task_id: task.id.clone(),
            session_id: session_id.map(ToOwned::to_owned),
            summary: summary_text,
            body: body_text,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{Local, TimeZone};
    use pas_core::protocol::Quota;
    use std::fs;
    use std::sync::atomic::AtomicI64;
    use tempfile::tempdir;

    use crate::recurring::schedule::Schedule;

    struct FakeClock(AtomicI64);
    impl FakeClock {
        fn new(ts: i64) -> Self {
            Self(AtomicI64::new(ts))
        }
        fn set(&self, ts: i64) {
            self.0.store(ts, Ordering::Release);
        }
    }
    impl Clock for FakeClock {
        fn now_unix(&self) -> i64 {
            self.0.load(Ordering::Acquire)
        }
    }

    #[derive(Default)]
    struct FakeNotifier {
        notices: Mutex<Vec<RecurringNotice>>,
    }
    impl FakeNotifier {
        fn notices(&self) -> Vec<RecurringNotice> {
            self.notices.lock().unwrap().clone()
        }
    }
    impl Notifier for FakeNotifier {
        fn notify_waiting(
            &self,
            _notice: crate::notify::WaitingNotice,
            _on_open: Box<dyn FnOnce() + Send>,
        ) {
        }
        fn notify_recurring(&self, notice: RecurringNotice) {
            self.notices.lock().unwrap().push(notice);
        }
    }

    #[derive(Default)]
    struct FakeLauncher {
        fresh_calls: Mutex<Vec<LaunchSessionSpec>>,
        fixed_calls: Mutex<Vec<SendFixedSpec>>,
        fixed_statuses: Mutex<HashMap<String, SessionStatus>>,
        on_launch: Mutex<Option<Box<dyn Fn(&LaunchSessionSpec) + Send + Sync>>>,
        next_id: AtomicI64,
        fail_launch: Mutex<Option<String>>,
    }
    impl FakeLauncher {
        fn fresh_calls(&self) -> Vec<LaunchSessionSpec> {
            self.fresh_calls.lock().unwrap().clone()
        }
        fn fixed_calls(&self) -> Vec<SendFixedSpec> {
            self.fixed_calls.lock().unwrap().clone()
        }
        fn set_fixed_status(&self, sid: &str, status: SessionStatus) {
            self.fixed_statuses
                .lock()
                .unwrap()
                .insert(sid.to_string(), status);
        }
    }
    impl RunLauncher for FakeLauncher {
        fn launch_fresh<'a>(
            &'a self,
            spec: LaunchSessionSpec,
        ) -> Pin<Box<dyn Future<Output = Result<LaunchOutcome, String>> + Send + 'a>> {
            Box::pin(async move {
                if let Some(ref cb) = *self.on_launch.lock().unwrap() {
                    cb(&spec);
                }
                self.fresh_calls.lock().unwrap().push(spec);
                if let Some(ref err) = *self.fail_launch.lock().unwrap() {
                    return Err(err.clone());
                }
                let n = self.next_id.fetch_add(1, Ordering::AcqRel) + 1;
                Ok(LaunchOutcome {
                    session_id: format!("sess-{n}"),
                })
            })
        }

        fn send_fixed<'a>(
            &'a self,
            spec: SendFixedSpec,
        ) -> Pin<Box<dyn Future<Output = Result<LaunchOutcome, String>> + Send + 'a>> {
            Box::pin(async move {
                let sid = spec.session_id.clone();
                self.fixed_calls.lock().unwrap().push(spec);
                Ok(LaunchOutcome { session_id: sid })
            })
        }

        fn fixed_session_status(&self, session_id: &str) -> SessionStatus {
            self.fixed_statuses
                .lock()
                .unwrap()
                .get(session_id)
                .copied()
                .unwrap_or(SessionStatus::Closed)
        }
    }

    struct Harness {
        _root: tempfile::TempDir,
        project_id: String,
        store: Arc<Store>,
        quotas: Arc<QuotaTracker>,
        clock: Arc<FakeClock>,
        launcher: Arc<FakeLauncher>,
        notifier: Arc<FakeNotifier>,
        runner: RecurringRunner,
    }

    impl Harness {
        fn new(start_ts: i64) -> Self {
            let root = tempdir().unwrap();
            let project_dir = root.path().join("repo");
            fs::create_dir_all(project_dir.join(".git")).unwrap();
            let store = Arc::new(Store::open(&root.path().join("pas.db")).unwrap());
            let proj = store.add_project(&project_dir, Some("repo")).unwrap();
            let quotas = Arc::new(QuotaTracker::default());
            let clock = Arc::new(FakeClock::new(start_ts));
            let launcher = Arc::new(FakeLauncher::default());
            let notifier = Arc::new(FakeNotifier::default());
            let runner = RecurringRunner::new(RunnerDeps {
                store: Arc::clone(&store),
                quotas: Arc::clone(&quotas),
                clock: clock.clone(),
                launcher: launcher.clone(),
                notifier: notifier.clone(),
                notify_gate: Arc::new(Mutex::new(NotifyGate::default())),
                focus: Arc::new(Mutex::new(FocusState::default())),
                dbus_available: Arc::new(AtomicBool::new(true)),
                notifications_enabled: true,
                on_changed: Arc::new(|_| {}),
            });
            Self {
                _root: root,
                project_id: proj.id,
                store,
                quotas,
                clock,
                launcher,
                notifier,
                runner,
            }
        }

        fn rebuild_runner(&self) -> RecurringRunner {
            RecurringRunner::new(RunnerDeps {
                store: Arc::clone(&self.store),
                quotas: Arc::clone(&self.quotas),
                clock: self.clock.clone(),
                launcher: self.launcher.clone(),
                notifier: self.notifier.clone(),
                notify_gate: Arc::new(Mutex::new(NotifyGate::default())),
                focus: Arc::new(Mutex::new(FocusState::default())),
                dbus_available: Arc::new(AtomicBool::new(true)),
                notifications_enabled: true,
                on_changed: Arc::new(|_| {}),
            })
        }

        fn create_every_hour(&self, name: &str) -> RecurringTask {
            let now = self.clock.now_unix();
            self.store
                .recurring_create(
                    &RecurringCreateParams {
                        name: name.into(),
                        prompt: "Revisá PRs".into(),
                        schedule: Schedule::EveryHours {
                            n: 1,
                            from: chrono::NaiveTime::from_hms_opt(8, 0, 0).unwrap(),
                            to: chrono::NaiveTime::from_hms_opt(20, 0, 0).unwrap(),
                        },
                        project_id: self.project_id.clone(),
                        worktree_path: None,
                        agent: AgentKind::Claude,
                        account_id: None,
                        mode: Mode::Chat,
                        fresh_session: true,
                        session_id: None,
                        notify: true,
                        enabled: true,
                    },
                    now,
                )
                .unwrap()
        }
    }

    fn ts(y: i32, m: u32, d: u32, h: u32, min: u32, s: u32) -> i64 {
        Local
            .with_ymd_and_hms(y, m, d, h, min, s)
            .single()
            .unwrap()
            .timestamp()
    }

    #[tokio::test]
    async fn run_row_written_before_launch() {
        let h = Harness::new(ts(2026, 12, 7, 8, 59, 0));
        let task = h.create_every_hour("PRs");
        let store_clone = Arc::clone(&h.store);
        let tid = task.id.clone();
        let saw_running_during_launch = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&saw_running_during_launch);
        *h.launcher.on_launch.lock().unwrap() = Some(Box::new(move |_| {
            let runs = store_clone.recurring_list_runs(&tid, 10).unwrap();
            if runs.len() == 1 && runs[0].state == RunState::Running {
                flag.store(true, Ordering::Release);
            }
        }));

        h.clock.set(ts(2026, 12, 7, 9, 0, 0));
        h.runner.tick().await;
        assert!(saw_running_during_launch.load(Ordering::Acquire));
        assert_eq!(h.launcher.fresh_calls().len(), 1);
    }

    #[tokio::test]
    async fn once_per_due_even_with_restart() {
        let due = ts(2026, 12, 7, 9, 0, 0);
        let h = Harness::new(ts(2026, 12, 7, 8, 59, 0));
        let task = h.create_every_hour("PRs");
        h.clock.set(due);
        h.runner.tick().await;
        assert_eq!(h.launcher.fresh_calls().len(), 1);

        // Reinicio en el mismo segundo del vencimiento.
        let restarted = h.rebuild_runner();
        restarted.startup();
        restarted.tick().await;
        assert_eq!(h.launcher.fresh_calls().len(), 1);
        assert_eq!(h.store.recurring_list_runs(&task.id, 10).unwrap().len(), 1);
    }

    #[tokio::test]
    async fn pasd_down_3_dues_one_skipped_no_launch() {
        let h = Harness::new(ts(2026, 12, 7, 7, 30, 0));
        let task = h.create_every_hour("PRs");
        // pasd apagado durante 08:00, 09:00 y 10:00; arranca a las 10:15.
        h.clock.set(ts(2026, 12, 7, 10, 15, 0));
        h.runner.startup();
        h.runner.tick().await;

        assert_eq!(h.launcher.fresh_calls().len(), 0);
        let runs = h.store.recurring_list_runs(&task.id, 10).unwrap();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].state, RunState::Skipped);
        assert_eq!(runs[0].due_at, ts(2026, 12, 7, 10, 0, 0));
        assert!(
            runs[0]
                .reason
                .as_deref()
                .unwrap()
                .contains("pas estaba cerrado")
        );
    }

    #[tokio::test]
    async fn previous_running_skips() {
        let h = Harness::new(ts(2026, 12, 7, 8, 55, 0));
        let task = h.create_every_hour("PRs");
        h.clock.set(ts(2026, 12, 7, 9, 0, 0));
        h.runner.tick().await;
        assert_eq!(h.launcher.fresh_calls().len(), 1);

        h.clock.set(ts(2026, 12, 7, 10, 0, 0));
        h.runner.tick().await;
        assert_eq!(h.launcher.fresh_calls().len(), 1);

        let runs = h.store.recurring_list_runs(&task.id, 10).unwrap();
        assert_eq!(runs[0].state, RunState::Skipped);
        assert_eq!(
            runs[0].reason.as_deref(),
            Some("La corrida anterior seguía trabajando.")
        );
    }

    #[tokio::test]
    async fn no_quota_skips_with_account_name() {
        let h = Harness::new(ts(2026, 12, 7, 8, 55, 0));
        let acc_dir = h._root.path().join("acc/trabajo");
        fs::create_dir_all(&acc_dir).unwrap();
        let acc = h
            .store
            .insert_account("a1", AgentKind::Claude, "trabajo", &acc_dir, true)
            .unwrap();
        let now = h.clock.now_unix();
        h.quotas.record(
            &acc.id,
            Quota {
                five_h: Some(pas_core::protocol::QuotaWindow {
                    used_percent: 100.0,
                    resets_at: now + 3600,
                }),
                week: None,
                updated_at: now,
            },
        );
        let task = h
            .store
            .recurring_create(
                &RecurringCreateParams {
                    name: "PRs".into(),
                    prompt: "Revisá".into(),
                    schedule: Schedule::EveryHours {
                        n: 1,
                        from: chrono::NaiveTime::from_hms_opt(8, 0, 0).unwrap(),
                        to: chrono::NaiveTime::from_hms_opt(20, 0, 0).unwrap(),
                    },
                    project_id: h.project_id.clone(),
                    worktree_path: None,
                    agent: AgentKind::Claude,
                    account_id: Some(acc.id),
                    mode: Mode::Chat,
                    fresh_session: true,
                    session_id: None,
                    notify: true,
                    enabled: true,
                },
                now,
            )
            .unwrap();

        h.clock.set(ts(2026, 12, 7, 9, 0, 0));
        h.runner.tick().await;

        assert_eq!(h.launcher.fresh_calls().len(), 0);
        let runs = h.store.recurring_list_runs(&task.id, 10).unwrap();
        assert_eq!(runs[0].state, RunState::Skipped);
        assert_eq!(
            runs[0].reason.as_deref(),
            Some("Sin cuota de Claude · trabajo.")
        );
    }

    #[tokio::test]
    async fn no_quota_data_runs() {
        let h = Harness::new(ts(2026, 12, 7, 8, 55, 0));
        let acc_dir = h._root.path().join("acc/personal");
        fs::create_dir_all(&acc_dir).unwrap();
        let acc = h
            .store
            .insert_account("a2", AgentKind::Claude, "personal", &acc_dir, true)
            .unwrap();
        let now = h.clock.now_unix();
        let _task = h
            .store
            .recurring_create(
                &RecurringCreateParams {
                    name: "PRs".into(),
                    prompt: "Revisá".into(),
                    schedule: Schedule::EveryHours {
                        n: 1,
                        from: chrono::NaiveTime::from_hms_opt(8, 0, 0).unwrap(),
                        to: chrono::NaiveTime::from_hms_opt(20, 0, 0).unwrap(),
                    },
                    project_id: h.project_id.clone(),
                    worktree_path: None,
                    agent: AgentKind::Claude,
                    account_id: Some(acc.id),
                    mode: Mode::Chat,
                    fresh_session: true,
                    session_id: None,
                    notify: true,
                    enabled: true,
                },
                now,
            )
            .unwrap();

        h.clock.set(ts(2026, 12, 7, 9, 0, 0));
        h.runner.tick().await;
        assert_eq!(h.launcher.fresh_calls().len(), 1);
    }

    #[tokio::test]
    async fn missing_folder_fails() {
        let h = Harness::new(ts(2026, 12, 7, 8, 55, 0));
        let wt_missing = h._root.path().join("no_existe");
        let now = h.clock.now_unix();
        let task = h
            .store
            .recurring_create(
                &RecurringCreateParams {
                    name: "PRs".into(),
                    prompt: "Revisá".into(),
                    schedule: Schedule::EveryHours {
                        n: 1,
                        from: chrono::NaiveTime::from_hms_opt(8, 0, 0).unwrap(),
                        to: chrono::NaiveTime::from_hms_opt(20, 0, 0).unwrap(),
                    },
                    project_id: h.project_id.clone(),
                    worktree_path: Some(wt_missing.to_string_lossy().into_owned()),
                    agent: AgentKind::Claude,
                    account_id: None,
                    mode: Mode::Chat,
                    fresh_session: true,
                    session_id: None,
                    notify: true,
                    enabled: true,
                },
                now,
            )
            .unwrap();

        h.clock.set(ts(2026, 12, 7, 9, 0, 0));
        h.runner.tick().await;

        assert_eq!(h.launcher.fresh_calls().len(), 0);
        let runs = h.store.recurring_list_runs(&task.id, 10).unwrap();
        assert_eq!(runs[0].state, RunState::Failed);
        assert!(
            runs[0]
                .reason
                .as_deref()
                .unwrap()
                .contains("ya no existe. Editá la tarea.")
        );
    }

    #[tokio::test]
    async fn deleted_account_fails_with_text() {
        let h = Harness::new(ts(2026, 12, 7, 8, 55, 0));
        let acc_dir = h._root.path().join("acc/temp");
        fs::create_dir_all(&acc_dir).unwrap();
        let acc = h
            .store
            .insert_account("a3", AgentKind::Claude, "temp", &acc_dir, true)
            .unwrap();
        let now = h.clock.now_unix();
        let task = h
            .store
            .recurring_create(
                &RecurringCreateParams {
                    name: "PRs".into(),
                    prompt: "Revisá".into(),
                    schedule: Schedule::EveryHours {
                        n: 1,
                        from: chrono::NaiveTime::from_hms_opt(8, 0, 0).unwrap(),
                        to: chrono::NaiveTime::from_hms_opt(20, 0, 0).unwrap(),
                    },
                    project_id: h.project_id.clone(),
                    worktree_path: None,
                    agent: AgentKind::Claude,
                    account_id: Some(acc.id.clone()),
                    mode: Mode::Chat,
                    fresh_session: true,
                    session_id: None,
                    notify: true,
                    enabled: true,
                },
                now,
            )
            .unwrap();
        h.store.delete_account(&acc.id).unwrap();

        h.clock.set(ts(2026, 12, 7, 9, 0, 0));
        h.runner.tick().await;

        assert_eq!(h.launcher.fresh_calls().len(), 0);
        let runs = h.store.recurring_list_runs(&task.id, 10).unwrap();
        assert_eq!(runs[0].state, RunState::Failed);
        assert_eq!(
            runs[0].reason.as_deref(),
            Some("La cuenta de esta tarea ya no existe. Editá la tarea.")
        );
    }

    #[tokio::test]
    async fn max_3_running_waits_then_skips() {
        let h = Harness::new(ts(2026, 12, 7, 8, 55, 0));
        let t1 = h.create_every_hour("T1");
        let t2 = h.create_every_hour("T2");
        let t3 = h.create_every_hour("T3");
        let t4 = h.create_every_hour("T4");

        // Dejamos 3 corridas previas en running.
        let earlier = ts(2026, 12, 7, 8, 0, 0);
        for (i, t) in [&t1, &t2, &t3].iter().enumerate() {
            h.store
                .recurring_insert_run(
                    &format!("run-{i}"),
                    &t.id,
                    earlier,
                    RunState::Running,
                    None,
                    None,
                    None,
                    Some(earlier),
                    None,
                    false,
                )
                .unwrap();
        }

        h.clock.set(ts(2026, 12, 7, 9, 0, 0));
        h.runner.tick().await;
        // T4 espera (no escribe corrida todavía).
        assert!(h.store.recurring_list_runs(&t4.id, 10).unwrap().is_empty());

        h.clock.set(ts(2026, 12, 7, 9, 5, 0));
        h.runner.tick().await;
        assert!(h.store.recurring_list_runs(&t4.id, 10).unwrap().is_empty());

        // A los 10 min (600 s), pasa a skipped.
        h.clock.set(ts(2026, 12, 7, 9, 10, 0));
        h.runner.tick().await;
        let runs4 = h.store.recurring_list_runs(&t4.id, 10).unwrap();
        assert_eq!(runs4.len(), 1);
        assert_eq!(runs4[0].state, RunState::Skipped);
        assert_eq!(
            runs4[0].reason.as_deref(),
            Some("Había 3 tareas corriendo.")
        );
    }

    #[tokio::test]
    async fn fresh_session_auto_close_done_with_summary() {
        let h = Harness::new(ts(2026, 12, 7, 8, 55, 0));
        let task = h.create_every_hour("Revisar PRs");
        h.clock.set(ts(2026, 12, 7, 9, 0, 0));
        h.runner.tick().await;

        let calls = h.launcher.fresh_calls();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].title, "Revisar PRs");
        assert!(calls[0].auto_close);

        let run = &h.store.recurring_list_runs(&task.id, 10).unwrap()[0];
        assert_eq!(run.state, RunState::Running);

        let long_first_line = "Primera línea del resumen que supera por mucho los ochenta caracteres permitidos en la tarjeta";
        let summary = extract_summary(&format!("\n  \n{long_first_line}\nSegunda línea"));
        h.runner
            .finish_run(&task.id, &run.id, RunState::Done, None, summary.as_deref());

        let done_run = &h.store.recurring_list_runs(&task.id, 10).unwrap()[0];
        assert_eq!(done_run.state, RunState::Done);
        assert_eq!(done_run.summary.as_deref().unwrap().chars().count(), 80);
    }

    #[tokio::test]
    async fn fixed_session_closed_fails() {
        let h = Harness::new(ts(2026, 12, 7, 8, 55, 0));
        let now = h.clock.now_unix();
        let task = h
            .store
            .recurring_create(
                &RecurringCreateParams {
                    name: "Fija".into(),
                    prompt: "Seguí".into(),
                    schedule: Schedule::EveryHours {
                        n: 1,
                        from: chrono::NaiveTime::from_hms_opt(8, 0, 0).unwrap(),
                        to: chrono::NaiveTime::from_hms_opt(20, 0, 0).unwrap(),
                    },
                    project_id: h.project_id.clone(),
                    worktree_path: None,
                    agent: AgentKind::Claude,
                    account_id: None,
                    mode: Mode::Chat,
                    fresh_session: false,
                    session_id: Some("sess-dead".into()),
                    notify: true,
                    enabled: true,
                },
                now,
            )
            .unwrap();
        h.launcher
            .set_fixed_status("sess-dead", SessionStatus::Closed);

        h.clock.set(ts(2026, 12, 7, 9, 0, 0));
        h.runner.tick().await;

        let runs = h.store.recurring_list_runs(&task.id, 10).unwrap();
        assert_eq!(runs[0].state, RunState::Failed);
        assert_eq!(
            runs[0].reason.as_deref(),
            Some("La sesión de esta tarea está cerrada. Elegí otra o usá sesión nueva.")
        );
    }

    #[tokio::test]
    async fn skip_next_only_once() {
        let h = Harness::new(ts(2026, 12, 7, 8, 55, 0));
        let task = h.create_every_hour("PRs");
        let skip_at = ts(2026, 12, 7, 9, 0, 0);
        h.store
            .recurring_set_skip_next(&task.id, Some(skip_at), h.clock.now_unix())
            .unwrap();

        h.clock.set(skip_at);
        h.runner.tick().await;
        assert_eq!(h.launcher.fresh_calls().len(), 0);
        let runs = h.store.recurring_list_runs(&task.id, 10).unwrap();
        assert_eq!(runs[0].state, RunState::Skipped);
        assert_eq!(runs[0].reason.as_deref(), Some("La salteaste."));
        assert_eq!(h.store.recurring_get(&task.id).unwrap().skip_next_at, None);

        // El siguiente vencimiento corre normal.
        h.clock.set(ts(2026, 12, 7, 10, 0, 0));
        h.runner.tick().await;
        assert_eq!(h.launcher.fresh_calls().len(), 1);
    }

    #[tokio::test]
    async fn exit_nonzero_failed() {
        let h = Harness::new(ts(2026, 12, 7, 8, 55, 0));
        let task = h.create_every_hour("PRs");
        h.clock.set(ts(2026, 12, 7, 9, 0, 0));
        h.runner.tick().await;
        let run = &h.store.recurring_list_runs(&task.id, 10).unwrap()[0];

        h.runner.finish_run(
            &task.id,
            &run.id,
            RunState::Failed,
            Some("El agente salió con código 1."),
            None,
        );
        let failed = &h.store.recurring_list_runs(&task.id, 10).unwrap()[0];
        assert_eq!(failed.state, RunState::Failed);
        assert_eq!(
            failed.reason.as_deref(),
            Some("El agente salió con código 1.")
        );
    }

    #[tokio::test]
    async fn clock_backwards_no_duplicate() {
        let due = ts(2026, 12, 7, 9, 0, 0);
        let h = Harness::new(ts(2026, 12, 7, 8, 55, 0));
        let task = h.create_every_hour("PRs");
        h.clock.set(due);
        h.runner.tick().await;
        assert_eq!(h.launcher.fresh_calls().len(), 1);

        // El reloj salta para atrás (NTP) y vuelve a pasar por `due`.
        h.clock.set(due - 10);
        h.runner.tick().await;
        h.clock.set(due);
        h.runner.tick().await;
        assert_eq!(h.launcher.fresh_calls().len(), 1);
        assert_eq!(h.store.recurring_list_runs(&task.id, 10).unwrap().len(), 1);
    }

    #[tokio::test]
    async fn wake_after_suspend_skips() {
        let h = Harness::new(ts(2026, 12, 7, 8, 55, 0));
        let task = h.create_every_hour("PRs");
        // La notebook se suspende antes de las 09:00 y despierta a las 09:03 (> 2 min).
        h.clock.set(ts(2026, 12, 7, 9, 3, 0));
        h.runner.tick().await;

        assert_eq!(h.launcher.fresh_calls().len(), 0);
        let runs = h.store.recurring_list_runs(&task.id, 10).unwrap();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].state, RunState::Skipped);
        assert_eq!(
            runs[0].reason.as_deref(),
            Some("pas estaba cerrado a las 09:00")
        );
    }

    #[tokio::test]
    async fn multiline_prompt_terminal() {
        let h = Harness::new(ts(2026, 12, 7, 8, 55, 0));
        let multiline = "Línea 1: revisá PRs\nLínea 2: corré tests\nLínea 3: resumí";
        let now = h.clock.now_unix();
        let _task = h
            .store
            .recurring_create(
                &RecurringCreateParams {
                    name: "Term".into(),
                    prompt: multiline.into(),
                    schedule: Schedule::EveryHours {
                        n: 1,
                        from: chrono::NaiveTime::from_hms_opt(8, 0, 0).unwrap(),
                        to: chrono::NaiveTime::from_hms_opt(20, 0, 0).unwrap(),
                    },
                    project_id: h.project_id.clone(),
                    worktree_path: None,
                    agent: AgentKind::Claude,
                    account_id: None,
                    mode: Mode::Terminal,
                    fresh_session: true,
                    session_id: None,
                    notify: true,
                    enabled: true,
                },
                now,
            )
            .unwrap();

        h.clock.set(ts(2026, 12, 7, 9, 0, 0));
        h.runner.tick().await;

        let calls = h.launcher.fresh_calls();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].prompt, multiline);
        let payload = calls[0]
            .terminal_payload
            .as_ref()
            .expect("bracketed paste payload");
        let text = String::from_utf8_lossy(payload);
        assert!(text.starts_with("\x1b[200~"));
        assert!(text.ends_with("\x1b[201~"));
        assert!(text.contains(multiline));
    }

    #[tokio::test]
    async fn notify_rules() {
        let h = Harness::new(ts(2026, 12, 7, 8, 55, 0));
        let task = h.create_every_hour("PRs");
        // Skip por "La salteaste." -> NO avisa.
        h.store
            .recurring_set_skip_next(&task.id, Some(ts(2026, 12, 7, 9, 0, 0)), h.clock.now_unix())
            .unwrap();
        h.clock.set(ts(2026, 12, 7, 9, 0, 0));
        h.runner.tick().await;
        assert!(h.notifier.notices().is_empty());

        // Corre a las 10:00 y termina done -> avisa "<nombre> terminó: <summary>".
        h.clock.set(ts(2026, 12, 7, 10, 0, 0));
        h.runner.tick().await;
        let run = &h.store.recurring_list_runs(&task.id, 10).unwrap()[0];
        h.runner.finish_run(
            &task.id,
            &run.id,
            RunState::Done,
            None,
            Some("3 PRs listos"),
        );
        let notices = h.notifier.notices();
        assert_eq!(notices.len(), 1);
        assert_eq!(notices[0].summary, "PRs terminó: 3 PRs listos");

        // Corre a las 11:00 y falla -> avisa "<nombre> falló: <reason>".
        h.clock.set(ts(2026, 12, 7, 11, 0, 0));
        h.runner.tick().await;
        let run2 = &h.store.recurring_list_runs(&task.id, 10).unwrap()[0];
        h.runner.finish_run(
            &task.id,
            &run2.id,
            RunState::Failed,
            Some("salió con código 1"),
            None,
        );
        let notices = h.notifier.notices();
        assert_eq!(notices.len(), 2);
        assert_eq!(notices[1].summary, "PRs falló: salió con código 1");

        // Despierta tras suspensión (> 2 min) -> skipped por pas cerrado -> SÍ avisa.
        h.clock.set(ts(2026, 12, 7, 12, 5, 0));
        h.runner.tick().await;
        let notices = h.notifier.notices();
        assert_eq!(notices.len(), 3);
        assert!(notices[2].summary.contains("pas estaba cerrado"));
    }

    #[tokio::test]
    async fn try_not_in_history() {
        let h = Harness::new(ts(2026, 12, 7, 8, 55, 0));
        let draft = RecurringCreateParams {
            name: "Prueba".into(),
            prompt: "Decí hola".into(),
            schedule: Schedule::EveryHours {
                n: 1,
                from: chrono::NaiveTime::from_hms_opt(8, 0, 0).unwrap(),
                to: chrono::NaiveTime::from_hms_opt(20, 0, 0).unwrap(),
            },
            project_id: h.project_id.clone(),
            worktree_path: None,
            agent: AgentKind::Claude,
            account_id: None,
            mode: Mode::Chat,
            fresh_session: true,
            session_id: None,
            notify: true,
            enabled: true,
        };
        let out = h.runner.try_draft(&draft).await.unwrap();
        assert_eq!(out.session_id, "sess-1");
        assert_eq!(h.launcher.fresh_calls().len(), 1);
        assert!(h.store.recurring_list().unwrap().is_empty());
        assert_eq!(h.store.recurring_count_all_runs().unwrap(), 0);
    }

    #[tokio::test]
    async fn fixed_session_waits_while_running_and_sends_when_idle() {
        let h = Harness::new(ts(2026, 12, 7, 8, 55, 0));
        let now = h.clock.now_unix();
        let task = h
            .store
            .recurring_create(
                &RecurringCreateParams {
                    name: "Fija".into(),
                    prompt: "Seguí".into(),
                    schedule: Schedule::EveryHours {
                        n: 1,
                        from: chrono::NaiveTime::from_hms_opt(8, 0, 0).unwrap(),
                        to: chrono::NaiveTime::from_hms_opt(20, 0, 0).unwrap(),
                    },
                    project_id: h.project_id.clone(),
                    worktree_path: None,
                    agent: AgentKind::Claude,
                    account_id: None,
                    mode: Mode::Chat,
                    fresh_session: false,
                    session_id: Some("sess-live".into()),
                    notify: true,
                    enabled: true,
                },
                now,
            )
            .unwrap();
        h.launcher
            .set_fixed_status("sess-live", SessionStatus::Running);
        h.clock.set(ts(2026, 12, 7, 9, 0, 0));
        h.runner.tick().await;
        assert!(h.launcher.fixed_calls().is_empty());

        h.launcher
            .set_fixed_status("sess-live", SessionStatus::Idle);
        h.clock.set(ts(2026, 12, 7, 9, 5, 0));
        h.runner.tick().await;
        assert_eq!(h.launcher.fixed_calls().len(), 1);
        assert_eq!(
            h.store.recurring_list_runs(&task.id, 10).unwrap()[0].state,
            RunState::Running
        );
    }

    #[tokio::test]
    async fn run_now_ignores_skip_next_and_trims_to_100() {
        let h = Harness::new(ts(2026, 12, 7, 8, 55, 0));
        let task = h.create_every_hour("PRs");
        for i in 0..105 {
            h.store
                .recurring_insert_run(
                    &format!("old-{i}"),
                    &task.id,
                    ts(2026, 12, 1, 0, 0, 0) + i * 60,
                    RunState::Done,
                    None,
                    None,
                    Some("ok"),
                    Some(ts(2026, 12, 1, 0, 0, 0) + i * 60),
                    Some(ts(2026, 12, 1, 0, 0, 0) + i * 60 + 1),
                    false,
                )
                .unwrap();
        }
        assert_eq!(h.store.recurring_count_all_runs().unwrap(), 100);

        let next_due = ts(2026, 12, 7, 9, 0, 0);
        h.store
            .recurring_set_skip_next(&task.id, Some(next_due), h.clock.now_unix())
            .unwrap();
        let run = h.runner.run_now(&task.id).await.unwrap();
        assert_eq!(run.state, RunState::Running);
        assert_eq!(h.launcher.fresh_calls().len(), 1);
        assert_eq!(h.store.recurring_count_all_runs().unwrap(), 100);
    }
}
