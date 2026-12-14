use std::fmt;
use std::io::{Read, Write};
use std::num::NonZeroU16;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use bytes::Bytes;
use pas_core::protocol::{
    AgentKind, AutoClose, ChatEvent, ChatOptions, CreateParams, Mode, Notification,
    PermissionChoice, PresenceState, RpcError, SessionInfo, SessionState, SetupState, WaitUntil,
    WorktreeInfo,
};
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use regex::Regex;
use tokio::sync::{broadcast, watch};

use crate::chat::ChatSession;

const SCROLLBACK_LINES: usize = 10_000;
pub const SESSION_HISTORY_LIMIT: usize = 5 * 1024 * 1024;
const OUTPUT_BROADCAST_CAPACITY: usize = 1024;
const SEND_ECHO_TIMEOUT: Duration = Duration::from_millis(1500);
const SEND_NEEDLE_CHARS: usize = 20;

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn detect_git_branch(cwd: &Path) -> Option<String> {
    let output = std::process::Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args(["symbolic-ref", "--short", "HEAD"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let branch = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if branch.is_empty() {
        None
    } else {
        Some(branch)
    }
}

#[derive(Clone)]
pub(crate) struct StateChannel {
    tx: watch::Sender<SessionState>,
    changed_at: Arc<AtomicU64>,
}

impl StateChannel {
    pub(crate) fn new(
        initial: SessionState,
        initial_changed_at_ms: u64,
    ) -> (Self, watch::Receiver<SessionState>) {
        let (tx, rx) = watch::channel(initial);
        (
            Self {
                tx,
                changed_at: Arc::new(AtomicU64::new(initial_changed_at_ms)),
            },
            rx,
        )
    }

    pub(crate) fn send_if_modified<F: FnOnce(&mut SessionState) -> bool>(&self, f: F) -> bool {
        self.tx.send_if_modified(|s| {
            let changed = f(s);
            if changed {
                self.changed_at.store(now_epoch_ms(), Ordering::Release);
            }
            changed
        })
    }

    pub(crate) fn send_exited(&self, code: Option<i32>) {
        self.send_if_modified(|s| {
            if matches!(s, SessionState::Exited { .. }) {
                false
            } else {
                *s = SessionState::Exited { code };
                true
            }
        });
    }

    pub(crate) fn borrow(&self) -> watch::Ref<'_, SessionState> {
        self.tx.borrow()
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<SessionState> {
        self.tx.subscribe()
    }

    pub(crate) fn changed_at(&self) -> u64 {
        self.changed_at.load(Ordering::Acquire)
    }
}

#[derive(Debug, thiserror::Error)]
pub enum SessionError {
    #[error("No se pudo iniciar `{command}`: {cause}. Revisá que esté instalado y en el PATH.")]
    Spawn { command: String, cause: String },

    #[error("La sesión {title} ya terminó. Abrí una nueva con `pas new`.")]
    Exited { title: String },

    #[error("La sesión {title} no llegó a {state} en {secs:.1} s.")]
    Timeout {
        title: String,
        state: &'static str,
        secs: f64,
    },

    #[error("El tamaño de la terminal tiene que ser mayor a cero. Pasá columnas y filas válidas.")]
    InvalidSize,

    #[error("La sesión {title} no es de tipo {expected}. Usá el método que corresponde a su modo.")]
    WrongMode {
        title: String,
        expected: &'static str,
    },

    #[error(
        "No hay ningún permiso pendiente con id {request_id}. Quizás ya se resolvió o se canceló."
    )]
    PermissionNotFound { request_id: String },

    #[error(
        "La sesión {title} ya está respondiendo. Esperá a que termine o cancelala antes de mandar otro mensaje."
    )]
    ChatBusy { title: String },

    #[error("{0}")]
    Io(#[from] std::io::Error),

    #[error(
        "La sesión fue interrumpida por el reinicio de pasd. Seguí la conversación o abrila de nuevo para enviar mensajes."
    )]
    Restored,
}

struct TerminalSession {
    parser: Arc<Mutex<vt100::Parser>>,
    writer: Mutex<Box<dyn Write + Send>>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    pid: Option<u32>,
    killer: Arc<Mutex<Box<dyn ChildKiller + Send + Sync>>>,
    output_tx: broadcast::Sender<Bytes>,
    started_at: Instant,
    last_activity_ms: Arc<AtomicU64>,
    hooks_active: Arc<AtomicBool>,
    busy_patterns: Arc<Vec<Regex>>,
    idle_pending: Arc<AtomicBool>,
    /// Hasta este instante (ms desde started_at) la salida es eco de mouse o foco, no trabajo.
    quiet_until_ms: Arc<AtomicU64>,
    presence: Arc<AtomicU8>,
    presence_source: Arc<AtomicU8>,
    hook_last_ms: Arc<AtomicU64>,
    idle_ms: u64,
}

const PRESENCE_SILENCE: u8 = 0;
const PRESENCE_OSC: u8 = 1;
const PRESENCE_HOOK: u8 = 2;

fn presence_code(state: PresenceState) -> u8 {
    match state {
        PresenceState::Working => 1,
        PresenceState::Blocked => 2,
        PresenceState::Waiting => 3,
        PresenceState::Done => 4,
    }
}

fn presence_from_code(code: u8) -> PresenceState {
    match code {
        1 => PresenceState::Working,
        2 => PresenceState::Blocked,
        3 => PresenceState::Waiting,
        4 => PresenceState::Done,
        _ => PresenceState::Done,
    }
}

struct Osc7501Parser {
    pending: Vec<u8>,
}

impl Osc7501Parser {
    fn new() -> Self {
        Self {
            pending: Vec::new(),
        }
    }

    fn feed(&mut self, input: &[u8]) -> (Vec<u8>, Option<PresenceState>) {
        self.pending.extend_from_slice(input);
        let mut visible = Vec::new();
        let mut found = None;
        loop {
            let Some(start) = self.pending.windows(7).position(|w| w == b"\x1b]7501;") else {
                let prefix = b"\x1b]7501;";
                let keep = (1..prefix.len())
                    .rev()
                    .find(|&len| self.pending.ends_with(&prefix[..len]))
                    .unwrap_or(0);
                let emit_len = self.pending.len().saturating_sub(keep);
                visible.extend_from_slice(&self.pending[..emit_len]);
                let suffix = self.pending[emit_len..].to_vec();
                self.pending = suffix;
                break;
            };
            visible.extend_from_slice(&self.pending[..start]);
            let end = self.pending[start + 7..]
                .iter()
                .position(|&b| b == 0x07 || b == 0x1b);
            let Some(offset) = end else {
                self.pending.drain(..start);
                break;
            };
            let end = start + 7 + offset;
            let terminator_len = if self.pending[end] == 0x1b {
                if self.pending.get(end + 1) != Some(&b'\\') {
                    break;
                }
                2
            } else {
                1
            };
            let value = String::from_utf8_lossy(&self.pending[start + 7..end]);
            found = match value
                .trim()
                .split([';', ':', ','])
                .next()
                .unwrap_or_default()
            {
                "working" => Some(PresenceState::Working),
                "blocked" => Some(PresenceState::Blocked),
                "waiting" => Some(PresenceState::Waiting),
                "done" => Some(PresenceState::Done),
                _ => found,
            };
            self.pending.drain(..end + terminator_len);
        }
        (visible, found)
    }
}

pub struct DeferredLaunch {
    pub params: CreateParams,
    pub mode: Mode,
    pub agent: Option<AgentKind>,
    pub chats_dir: Option<PathBuf>,
    pub search_index: Option<Arc<crate::search::index::SearchIndex>>,
    pub events_tx: Option<broadcast::Sender<Notification>>,
    pub initial_chat_history: Vec<ChatEvent>,
    pub initial_prefs: Option<crate::store::ChatSessionPrefs>,
    pub idle_ms: u64,
    pub waiting_patterns: Vec<Regex>,
    pub busy_patterns: Vec<Regex>,
    pub inject_pas_env: bool,
}

enum SessionKind {
    Terminal(TerminalSession),
    Chat(ChatSession),
}

pub struct Session {
    id: String,
    title: std::sync::RwLock<String>,
    user_renamed: AtomicBool,
    cwd: PathBuf,
    command: Vec<String>,
    created_at: u64,
    project_id: Option<String>,
    account_id: Option<String>,
    mode: Mode,
    worktree: Option<WorktreeInfo>,
    branch: Option<String>,
    state_tx: StateChannel,
    kind: OnceLock<SessionKind>,
    output_tx: broadcast::Sender<Bytes>,
    session_kind: pas_core::protocol::SessionKind,
    place: Option<pas_core::protocol::PlaceRef>,
    quick_ordinal: u32,
    parent_id: Option<String>,
    depth: AtomicU8,
    auto_close: Mutex<Option<AutoClose>>,
    setup: Mutex<Option<SetupState>>,
    deferred_launch: Mutex<Option<DeferredLaunch>>,
    setup_cancel: Mutex<Option<watch::Sender<bool>>>,
    pr: Mutex<Option<serde_json::Value>>,
    conversation_id: Arc<RwLock<Option<String>>>,
    agent: RwLock<Option<AgentKind>>,
    model: RwLock<Option<String>>,
    restored_history: Mutex<Option<Vec<u8>>>,
    restored_chat_history: Vec<ChatEvent>,
    restored: bool,
    history_truncated: bool,
    persistence_enabled: AtomicBool,
    kill_requested: AtomicBool,
}

impl fmt::Debug for Session {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Session")
            .field("id", &self.id)
            .field("title", &self.title_text())
            .field("mode", &self.mode)
            .finish()
    }
}

#[allow(clippy::too_many_arguments)]
fn spawn_terminal_session(
    id: &str,
    p: &CreateParams,
    idle_ms: u64,
    waiting_patterns: Vec<Regex>,
    busy_patterns: Vec<Regex>,
    inject_pas_env: bool,
    state_tx: StateChannel,
    output_tx: broadcast::Sender<Bytes>,
) -> Result<TerminalSession, SessionError> {
    let Some(program) = p.command.first().cloned() else {
        return Err(SessionError::Spawn {
            command: String::new(),
            cause: "comando vacío".into(),
        });
    };

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: p.rows,
            cols: p.cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| SessionError::Spawn {
            command: program.clone(),
            cause: e.to_string(),
        })?;

    let mut cmd = CommandBuilder::new(&program);
    cmd.args(&p.command[1..]);
    cmd.cwd(&p.cwd);
    for (key, _) in std::env::vars_os() {
        if let Some(name) = key.to_str()
            && (name == "CLAUDECODE"
                || name.starts_with("CLAUDE_CODE_")
                || name.starts_with("ORCA_"))
        {
            cmd.env_remove(&key);
        }
    }
    // xterm.js entiende 256 colores y truecolor; sin TERM (pasd lanzado desde
    // el escritorio) los programas apagan el color.
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    for (k, v) in &p.env {
        cmd.env(k, v);
    }
    if inject_pas_env {
        cmd.env("PAS_SESSION_ID", id);
    } else {
        cmd.env_remove("PAS_SESSION_ID");
    }

    let mut child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| SessionError::Spawn {
            command: program.clone(),
            cause: e.to_string(),
        })?;
    drop(pair.slave);

    let pid = child.process_id();
    let killer = Arc::new(Mutex::new(child.clone_killer()));
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| SessionError::Spawn {
            command: program.clone(),
            cause: e.to_string(),
        })?;
    let writer = pair.master.take_writer().map_err(|e| SessionError::Spawn {
        command: program.clone(),
        cause: e.to_string(),
    })?;

    let mut state_rx = state_tx.subscribe();
    let started_at = Instant::now();
    let last_activity_ms = Arc::new(AtomicU64::new(0));
    let quiet_until_ms = Arc::new(AtomicU64::new(0));
    let r_quiet_until = Arc::clone(&quiet_until_ms);
    let parser = Arc::new(Mutex::new(vt100::Parser::new(
        NonZeroU16::new(p.rows).unwrap_or(vt100::Parser::DEFAULT_ROWS),
        NonZeroU16::new(p.cols).unwrap_or(vt100::Parser::DEFAULT_COLS),
        SCROLLBACK_LINES,
    )));
    let busy_patterns = Arc::new(busy_patterns);
    let idle_pending = Arc::new(AtomicBool::new(false));
    let presence = Arc::new(AtomicU8::new(presence_code(PresenceState::Working)));
    let presence_source = Arc::new(AtomicU8::new(PRESENCE_SILENCE));
    let hook_last_ms = Arc::new(AtomicU64::new(0));

    let r_parser = Arc::clone(&parser);
    let r_activity = Arc::clone(&last_activity_ms);
    let r_state = state_tx.clone();
    let r_output = output_tx.clone();
    let r_busy_patterns = Arc::clone(&busy_patterns);
    let r_idle_pending = Arc::clone(&idle_pending);
    let r_presence = Arc::clone(&presence);
    let r_presence_source = Arc::clone(&presence_source);
    let r_hook_last_ms = Arc::clone(&hook_last_ms);
    let r_idle_ms = idle_ms;
    let mut osc_parser = Osc7501Parser::new();
    let hooks_active = Arc::new(AtomicBool::new(false));
    let r_hooks_active = Arc::clone(&hooks_active);
    thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let now = started_at.elapsed().as_millis() as u64;
                    r_activity.store(now, Ordering::Release);
                    let (visible, osc_state) = osc_parser.feed(&buf[..n]);
                    if let Some(state) = osc_state
                        && (r_presence_source.load(Ordering::Acquire) != PRESENCE_HOOK
                            || now.saturating_sub(r_hook_last_ms.load(Ordering::Acquire))
                                >= r_idle_ms)
                    {
                        r_presence.store(presence_code(state), Ordering::Release);
                        r_presence_source.store(PRESENCE_OSC, Ordering::Release);
                    }
                    if let Ok(mut guard) = r_parser.lock() {
                        guard.process(&visible);
                        if r_idle_pending.load(Ordering::Acquire) {
                            if !screen_matches_any_locked(&guard, &r_busy_patterns) {
                                r_idle_pending.store(false, Ordering::Release);
                                r_state.send_if_modified(|s| {
                                    if matches!(s, SessionState::Running) {
                                        *s = SessionState::Idle;
                                        true
                                    } else {
                                        false
                                    }
                                });
                            }
                        } else if !r_hooks_active.load(Ordering::Acquire)
                            && now >= r_quiet_until.load(Ordering::Acquire)
                        {
                            // Con hooks, mandan los hooks: un repintado del TUI no es trabajo.
                            r_state.send_if_modified(|s| {
                                if matches!(s, SessionState::Idle) {
                                    *s = SessionState::Running;
                                    true
                                } else {
                                    false
                                }
                            });
                        }
                    }
                    let _ = r_output.send(Bytes::copy_from_slice(&buf[..n]));
                }
            }
        }

        let code = child.wait().ok().and_then(|st| {
            if st.signal().is_some() {
                None
            } else {
                Some(st.exit_code() as i32)
            }
        });
        r_state.send_exited(code);
    });

    let w_activity = Arc::clone(&last_activity_ms);
    let w_state = state_tx;
    let w_parser = Arc::clone(&parser);
    let w_hooks_active = Arc::clone(&hooks_active);
    let w_busy_patterns = Arc::clone(&busy_patterns);
    let w_idle_pending = Arc::clone(&idle_pending);
    tokio::spawn(async move {
        loop {
            if w_hooks_active.load(Ordering::Acquire) {
                break;
            }
            let state = state_rx.borrow_and_update().clone();
            match state {
                SessionState::Exited { .. } => break,
                SessionState::Starting | SessionState::Idle | SessionState::Waiting => {
                    if state_rx.changed().await.is_err() {
                        break;
                    }
                    continue;
                }
                SessionState::Running => {}
                SessionState::Interrupted => break,
            }

            let now = started_at.elapsed().as_millis() as u64;
            let last = w_activity.load(Ordering::Acquire);
            let elapsed = now.saturating_sub(last);
            if elapsed >= idle_ms {
                if w_hooks_active.load(Ordering::Acquire) {
                    break;
                }
                let is_waiting = !waiting_patterns.is_empty()
                    && last_visible_line_from_parser(&w_parser)
                        .is_some_and(|line| waiting_patterns.iter().any(|re| re.is_match(&line)));
                if is_waiting {
                    w_idle_pending.store(false, Ordering::Release);
                    w_state.send_if_modified(|s| {
                        if matches!(s, SessionState::Running) {
                            *s = SessionState::Waiting;
                            true
                        } else {
                            false
                        }
                    });
                    continue;
                }

                let deferred = if let Ok(guard) = w_parser.lock() {
                    if screen_matches_any_locked(&guard, &w_busy_patterns) {
                        w_idle_pending.store(true, Ordering::Release);
                        true
                    } else {
                        w_idle_pending.store(false, Ordering::Release);
                        w_state.send_if_modified(|s| {
                            if matches!(s, SessionState::Running) {
                                *s = SessionState::Idle;
                                true
                            } else {
                                false
                            }
                        });
                        false
                    }
                } else {
                    false
                };
                if deferred {
                    tokio::select! {
                        _ = tokio::time::sleep(Duration::from_millis(idle_ms)) => {}
                        res = state_rx.changed() => {
                            if res.is_err() {
                                break;
                            }
                        }
                    }
                }
            } else {
                let remaining = Duration::from_millis(idle_ms - elapsed);
                tokio::select! {
                    _ = tokio::time::sleep(remaining) => {}
                    res = state_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                    }
                }
            }
        }
    });

    Ok(TerminalSession {
        parser,
        writer: Mutex::new(writer),
        master: Mutex::new(pair.master),
        pid,
        killer,
        output_tx,
        started_at,
        last_activity_ms,
        hooks_active,
        busy_patterns,
        idle_pending,
        quiet_until_ms,
        presence,
        presence_source,
        hook_last_ms,
        idle_ms,
    })
}

impl Session {
    #[allow(clippy::too_many_arguments)]
    pub fn restore(
        id: String,
        title: String,
        cwd: PathBuf,
        command: Vec<String>,
        created_at: u64,
        state: SessionState,
        project_id: Option<String>,
        account_id: Option<String>,
        mode: Mode,
        conversation_id: Option<String>,
        history: Vec<u8>,
        history_truncated: bool,
        restored_chat_history: Vec<ChatEvent>,
    ) -> Arc<Self> {
        let changed_at = created_at.saturating_mul(1000);
        let (state_tx, _) = StateChannel::new(state, changed_at);
        let branch = detect_git_branch(&cwd);
        let (output_tx, _) = broadcast::channel(1);
        Arc::new(Self {
            id,
            title: std::sync::RwLock::new(title),
            user_renamed: AtomicBool::new(false),
            cwd,
            command,
            created_at,
            project_id,
            account_id,
            mode,
            worktree: None,
            branch,
            state_tx,
            kind: OnceLock::new(),
            output_tx,
            session_kind: pas_core::protocol::SessionKind::Agent,
            place: None,
            quick_ordinal: 0,
            parent_id: None,
            depth: AtomicU8::new(0),
            auto_close: Mutex::new(None),
            setup: Mutex::new(None),
            deferred_launch: Mutex::new(None),
            setup_cancel: Mutex::new(None),
            pr: Mutex::new(None),
            conversation_id: Arc::new(RwLock::new(conversation_id)),
            agent: RwLock::new(None),
            model: RwLock::new(None),
            restored_history: Mutex::new(Some(history)),
            restored_chat_history,
            restored: true,
            history_truncated,
            persistence_enabled: AtomicBool::new(true),
            kill_requested: AtomicBool::new(false),
        })
    }

    pub fn spawn(id: String, p: CreateParams, idle_ms: u64) -> Result<Arc<Self>, SessionError> {
        Self::spawn_with_waiting_patterns(id, p, idle_ms, Vec::new())
    }

    pub fn spawn_chat(
        id: String,
        p: CreateParams,
        agent: Option<AgentKind>,
        chats_dir: Option<&Path>,
        events_tx: broadcast::Sender<Notification>,
        worktree: Option<WorktreeInfo>,
    ) -> Result<Arc<Self>, SessionError> {
        Self::spawn_chat_with_history(id, p, agent, chats_dir, events_tx, worktree, Vec::new())
    }

    pub fn spawn_chat_with_history(
        id: String,
        p: CreateParams,
        agent: Option<AgentKind>,
        chats_dir: Option<&Path>,
        events_tx: broadcast::Sender<Notification>,
        worktree: Option<WorktreeInfo>,
        initial_history: Vec<ChatEvent>,
    ) -> Result<Arc<Self>, SessionError> {
        Self::spawn_chat_with_history_and_prefs(
            id,
            p,
            agent,
            chats_dir,
            events_tx,
            worktree,
            initial_history,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn spawn_chat_with_history_and_prefs(
        id: String,
        p: CreateParams,
        agent: Option<AgentKind>,
        chats_dir: Option<&Path>,
        events_tx: broadcast::Sender<Notification>,
        worktree: Option<WorktreeInfo>,
        initial_history: Vec<ChatEvent>,
        initial_prefs: Option<crate::store::ChatSessionPrefs>,
    ) -> Result<Arc<Self>, SessionError> {
        Self::spawn_chat_with_history_prefs_and_search(
            id,
            p,
            agent,
            chats_dir,
            None,
            events_tx,
            worktree,
            initial_history,
            initial_prefs,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn spawn_chat_with_history_prefs_and_search(
        id: String,
        p: CreateParams,
        agent: Option<AgentKind>,
        chats_dir: Option<&Path>,
        search_index: Option<Arc<crate::search::index::SearchIndex>>,
        events_tx: broadcast::Sender<Notification>,
        worktree: Option<WorktreeInfo>,
        initial_history: Vec<ChatEvent>,
        initial_prefs: Option<crate::store::ChatSessionPrefs>,
    ) -> Result<Arc<Self>, SessionError> {
        let program = p.command.first().cloned().unwrap_or_default();
        let title = p.title.clone().unwrap_or(program);
        let created_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let (state_tx, _) =
            StateChannel::new(SessionState::Starting, created_at.saturating_mul(1000));
        let conversation_id = Arc::new(RwLock::new(p.env.get("PAS_LOAD_CONVERSATION_ID").cloned()));

        let chat = ChatSession::spawn(
            id.clone(),
            title.clone(),
            agent,
            &p,
            chats_dir,
            search_index,
            state_tx.clone(),
            events_tx,
            Arc::clone(&conversation_id),
            initial_history,
            initial_prefs,
        )?;

        let branch = worktree
            .as_ref()
            .map(|w| w.branch.clone())
            .or_else(|| detect_git_branch(&p.cwd));
        let (output_tx, _) = broadcast::channel(1);
        let kind = OnceLock::new();
        let _ = kind.set(SessionKind::Chat(chat));

        Ok(Arc::new(Self {
            id,
            title: std::sync::RwLock::new(title),
            user_renamed: AtomicBool::new(false),
            cwd: p.cwd,
            command: p.command,
            created_at,
            project_id: p.project_id,
            account_id: p.account_id,
            mode: Mode::Chat,
            worktree,
            branch,
            state_tx,
            kind,
            output_tx,
            session_kind: pas_core::protocol::SessionKind::Agent,
            place: None,
            quick_ordinal: 0,
            parent_id: p.parent_id,
            depth: AtomicU8::new(0),
            auto_close: Mutex::new(if p.auto_close {
                Some(AutoClose {
                    closes_at: None,
                    kept: false,
                })
            } else {
                None
            }),
            setup: Mutex::new(None),
            deferred_launch: Mutex::new(None),
            setup_cancel: Mutex::new(None),
            pr: Mutex::new(None),
            conversation_id,
            agent: RwLock::new(agent),
            model: RwLock::new(None),
            restored_history: Mutex::new(None),
            restored_chat_history: Vec::new(),
            restored: false,
            history_truncated: false,
            persistence_enabled: AtomicBool::new(true),
            kill_requested: AtomicBool::new(false),
        }))
    }

    pub fn spawn_pending(
        id: String,
        p: CreateParams,
        mode: Mode,
        worktree: Option<WorktreeInfo>,
        deferred: DeferredLaunch,
        setup_state: SetupState,
    ) -> Arc<Self> {
        let program = p.command.first().cloned().unwrap_or_default();
        let title = p.title.clone().unwrap_or(program);
        let created_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let (state_tx, _) =
            StateChannel::new(SessionState::Running, created_at.saturating_mul(1000));
        let (output_tx, _) = broadcast::channel(OUTPUT_BROADCAST_CAPACITY);
        let branch = worktree
            .as_ref()
            .map(|w| w.branch.clone())
            .or_else(|| detect_git_branch(&p.cwd));

        Arc::new(Self {
            id,
            title: std::sync::RwLock::new(title),
            user_renamed: AtomicBool::new(false),
            cwd: p.cwd,
            command: p.command,
            created_at,
            project_id: p.project_id,
            account_id: p.account_id,
            mode,
            worktree,
            branch,
            state_tx,
            kind: OnceLock::new(),
            output_tx,
            session_kind: pas_core::protocol::SessionKind::Agent,
            place: None,
            quick_ordinal: 0,
            parent_id: p.parent_id,
            depth: AtomicU8::new(0),
            auto_close: Mutex::new(if p.auto_close {
                Some(AutoClose {
                    closes_at: None,
                    kept: false,
                })
            } else {
                None
            }),
            setup: Mutex::new(Some(setup_state)),
            deferred_launch: Mutex::new(Some(deferred)),
            setup_cancel: Mutex::new(None),
            pr: Mutex::new(None),
            conversation_id: Arc::new(RwLock::new(p.env.get("PAS_LOAD_CONVERSATION_ID").cloned())),
            agent: RwLock::new(None),
            model: RwLock::new(None),
            restored_history: Mutex::new(None),
            restored_chat_history: Vec::new(),
            restored: false,
            history_truncated: false,
            persistence_enabled: AtomicBool::new(true),
            kill_requested: AtomicBool::new(false),
        })
    }

    pub fn start_deferred_agent(&self) -> Result<(), SessionError> {
        if self.kind.get().is_some() {
            return Ok(());
        }
        let Some(deferred) = self.deferred_launch.lock().ok().and_then(|mut g| g.take()) else {
            return Ok(());
        };

        match deferred.mode {
            Mode::Chat => {
                let events_tx = deferred.events_tx.ok_or_else(|| SessionError::Spawn {
                    command: deferred.params.command.first().cloned().unwrap_or_default(),
                    cause: "events channel missing".into(),
                })?;
                let chat = ChatSession::spawn(
                    self.id.clone(),
                    self.title_text(),
                    deferred.agent,
                    &deferred.params,
                    deferred.chats_dir.as_deref(),
                    deferred.search_index,
                    self.state_tx.clone(),
                    events_tx,
                    Arc::clone(&self.conversation_id),
                    deferred.initial_chat_history,
                    deferred.initial_prefs,
                )?;
                let _ = self.kind.set(SessionKind::Chat(chat));
            }
            Mode::Terminal => {
                let term = spawn_terminal_session(
                    &self.id,
                    &deferred.params,
                    deferred.idle_ms,
                    deferred.waiting_patterns,
                    deferred.busy_patterns,
                    deferred.inject_pas_env,
                    self.state_tx.clone(),
                    self.output_tx.clone(),
                )?;
                let _ = self.kind.set(SessionKind::Terminal(term));
            }
        }
        Ok(())
    }

    pub fn setup(&self) -> Option<SetupState> {
        self.setup.lock().ok().and_then(|g| g.clone())
    }

    pub fn set_setup(&self, state: Option<SetupState>) {
        if let Ok(mut g) = self.setup.lock() {
            *g = state;
        }
    }

    pub fn set_setup_cancel(&self, tx: watch::Sender<bool>) {
        if let Ok(mut g) = self.setup_cancel.lock() {
            *g = Some(tx);
        }
    }

    pub fn cancel_setup(&self) {
        if let Ok(mut g) = self.setup_cancel.lock()
            && let Some(tx) = g.take()
        {
            let _ = tx.send(true);
        }
    }

    pub fn spawn_with_waiting_patterns(
        id: String,
        p: CreateParams,
        idle_ms: u64,
        waiting_patterns: Vec<Regex>,
    ) -> Result<Arc<Self>, SessionError> {
        Self::spawn_terminal(id, p, idle_ms, waiting_patterns, Vec::new(), None)
    }

    pub fn spawn_terminal(
        id: String,
        p: CreateParams,
        idle_ms: u64,
        waiting_patterns: Vec<Regex>,
        busy_patterns: Vec<Regex>,
        worktree: Option<WorktreeInfo>,
    ) -> Result<Arc<Self>, SessionError> {
        Self::spawn_terminal_inner(
            id,
            p,
            idle_ms,
            waiting_patterns,
            busy_patterns,
            worktree,
            true,
            pas_core::protocol::SessionKind::Agent,
            None,
            0,
        )
    }

    pub fn spawn_quick(
        id: String,
        p: CreateParams,
        idle_ms: u64,
        place: pas_core::protocol::PlaceRef,
        ordinal: u32,
    ) -> Result<Arc<Self>, SessionError> {
        Self::spawn_terminal_inner(
            id,
            p,
            idle_ms,
            Vec::new(),
            Vec::new(),
            None,
            false,
            pas_core::protocol::SessionKind::Quick,
            Some(place),
            ordinal,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn spawn_terminal_inner(
        id: String,
        p: CreateParams,
        idle_ms: u64,
        waiting_patterns: Vec<Regex>,
        busy_patterns: Vec<Regex>,
        worktree: Option<WorktreeInfo>,
        inject_pas_env: bool,
        session_kind: pas_core::protocol::SessionKind,
        place: Option<pas_core::protocol::PlaceRef>,
        quick_ordinal: u32,
    ) -> Result<Arc<Self>, SessionError> {
        let Some(program) = p.command.first().cloned() else {
            return Err(SessionError::Spawn {
                command: String::new(),
                cause: "comando vacío".into(),
            });
        };

        let title = p.title.clone().unwrap_or(program);
        let created_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let (state_tx, _) =
            StateChannel::new(SessionState::Running, created_at.saturating_mul(1000));
        let (output_tx, _) = broadcast::channel(OUTPUT_BROADCAST_CAPACITY);
        let term = spawn_terminal_session(
            &id,
            &p,
            idle_ms,
            waiting_patterns,
            busy_patterns,
            inject_pas_env,
            state_tx.clone(),
            output_tx.clone(),
        )?;

        let branch = worktree
            .as_ref()
            .map(|w| w.branch.clone())
            .or_else(|| detect_git_branch(&p.cwd));
        let kind = OnceLock::new();
        let _ = kind.set(SessionKind::Terminal(term));

        Ok(Arc::new(Self {
            id,
            title: std::sync::RwLock::new(title),
            user_renamed: AtomicBool::new(false),
            cwd: p.cwd,
            command: p.command,
            created_at,
            project_id: p.project_id,
            account_id: p.account_id,
            mode: Mode::Terminal,
            worktree,
            branch,
            state_tx,
            kind,
            output_tx,
            session_kind,
            place,
            quick_ordinal,
            parent_id: p.parent_id,
            depth: AtomicU8::new(0),
            auto_close: Mutex::new(if p.auto_close {
                Some(AutoClose {
                    closes_at: None,
                    kept: false,
                })
            } else {
                None
            }),
            setup: Mutex::new(None),
            deferred_launch: Mutex::new(None),
            setup_cancel: Mutex::new(None),
            pr: Mutex::new(None),
            conversation_id: Arc::new(RwLock::new(None)),
            agent: RwLock::new(None),
            model: RwLock::new(None),
            restored_history: Mutex::new(None),
            restored_chat_history: Vec::new(),
            restored: false,
            history_truncated: false,
            persistence_enabled: AtomicBool::new(true),
            kill_requested: AtomicBool::new(false),
        }))
    }

    fn as_terminal(&self) -> Result<&TerminalSession, SessionError> {
        match self.kind.get() {
            Some(SessionKind::Terminal(t)) => Ok(t),
            _ => Err(SessionError::WrongMode {
                title: self.title_text(),
                expected: "terminal",
            }),
        }
    }

    fn as_chat(&self) -> Result<&ChatSession, SessionError> {
        match self.kind.get() {
            Some(SessionKind::Chat(c)) => Ok(c),
            _ => Err(SessionError::WrongMode {
                title: self.title_text(),
                expected: "chat",
            }),
        }
    }

    pub fn subscribe_output(&self) -> broadcast::Receiver<Bytes> {
        match self.mode {
            Mode::Terminal => self.output_tx.subscribe(),
            Mode::Chat => {
                let (tx, rx) = broadcast::channel(1);
                drop(tx);
                rx
            }
        }
    }

    pub fn subscribe_state(&self) -> watch::Receiver<SessionState> {
        self.state_tx.subscribe()
    }

    pub async fn send(&self, text: &str, enter: bool) -> Result<Option<String>, SessionError> {
        if self.restored {
            return Err(SessionError::Restored);
        }
        let term = self.as_terminal()?;
        if matches!(self.state(), SessionState::Exited { .. }) {
            return Err(SessionError::Exited {
                title: self.title_text(),
            });
        }

        let agent = self
            .command
            .first()
            .and_then(|cmd| Path::new(cmd).file_name())
            .and_then(|name| name.to_str())
            .and_then(AgentKind::parse);
        let profile = crate::send_profile::profile_for(agent);
        let payload = crate::send_profile::wrap_paste(
            text,
            matches!(profile.bracketed, crate::send_profile::Bracketed::Always)
                && text.contains('\n'),
        );
        if let Some(signal) = profile.ready
            && !screen_contains(&term.parser, signal)
            && !(agent == Some(AgentKind::Codex) && screen_contains(&term.parser, ">"))
        {
            let mut ready_rx = term.output_tx.subscribe();
            if !wait_for_ready(
                &term.parser,
                signal,
                &mut ready_rx,
                &mut self.state_tx.subscribe(),
                profile.ready_timeout,
            )
            .await
            {
                return Ok(Some(format!(
                    "{} todavía no está listo para recibir texto (esperé 20 s). Probá de nuevo cuando veas su prompt.",
                    self.title_text()
                )));
            }
        }
        let needle = send_needle(text);
        if needle.is_empty() {
            if enter {
                let mut buf = Vec::with_capacity(text.len() + 1);
                buf.extend_from_slice(&payload);
                buf.push(b'\r');
                self.input(&buf)?;
            } else {
                self.input(&payload)?;
            }
            return Ok(None);
        }

        let before_count = screen_match_count(&term.parser, &needle);
        let mut output_rx = term.output_tx.subscribe();
        let mut state_rx = self.state_tx.subscribe();

        self.input(&payload)?;
        let mut appeared = wait_for_needle(
            &term.parser,
            &needle,
            before_count,
            &mut output_rx,
            &mut state_rx,
            SEND_ECHO_TIMEOUT,
        )
        .await;

        if !appeared && !matches!(self.state(), SessionState::Exited { .. }) {
            self.input(&payload)?;
            appeared = wait_for_needle(
                &term.parser,
                &needle,
                before_count,
                &mut output_rx,
                &mut state_rx,
                SEND_ECHO_TIMEOUT,
            )
            .await;
        }

        if !appeared {
            // A blind Enter could confirm whatever dialog swallowed the text.
            return Ok(Some(format!(
                "{} no mostró el texto en su prompt y no mandé Enter; revisá la sesión con pas read",
                self.title_text()
            )));
        }
        if enter {
            if !profile.settle_per_line.is_zero() {
                let delay = profile
                    .settle_per_line
                    .saturating_mul(text.lines().count() as u32)
                    .min(profile.settle_max);
                tokio::time::sleep(delay).await;
            }
            self.input(b"\r")?;
        }
        Ok(None)
    }

    pub fn input(&self, data: &[u8]) -> Result<(), SessionError> {
        if self.restored {
            return Err(SessionError::Restored);
        }
        let term = self.as_terminal()?;
        if matches!(self.state(), SessionState::Exited { .. }) {
            return Err(SessionError::Exited {
                title: self.title_text(),
            });
        }

        let now = term.started_at.elapsed().as_millis() as u64;
        let pointer = is_pointer_report(data);
        if pointer {
            // Mover el mouse o cambiar el foco no es trabajo, ni el redibujo que provoca.
            term.quiet_until_ms.store(now + 500, Ordering::Release);
        } else {
            term.last_activity_ms.store(now, Ordering::Release);
        }
        if !pointer && let Ok(_guard) = term.parser.lock() {
            term.idle_pending.store(false, Ordering::Release);
            self.state_tx.send_if_modified(|s| {
                if matches!(s, SessionState::Idle | SessionState::Waiting) {
                    *s = SessionState::Running;
                    true
                } else {
                    false
                }
            });
        }

        let mut writer = term.writer.lock().expect("writer lock poisoned");
        let write_res = (|| -> std::io::Result<()> {
            writer.write_all(data)?;
            writer.flush()
        })();

        if let Err(e) = write_res {
            if matches!(self.state(), SessionState::Exited { .. }) {
                return Err(SessionError::Exited {
                    title: self.title_text(),
                });
            }
            return Err(SessionError::Io(e));
        }

        Ok(())
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), SessionError> {
        if self.restored {
            return Err(SessionError::Restored);
        }
        let term = self.as_terminal()?;
        let Some(cols_nz) = NonZeroU16::new(cols) else {
            return Err(SessionError::InvalidSize);
        };
        let Some(rows_nz) = NonZeroU16::new(rows) else {
            return Err(SessionError::InvalidSize);
        };

        if matches!(self.state(), SessionState::Exited { .. }) {
            return Err(SessionError::Exited {
                title: self.title_text(),
            });
        }

        let master = term.master.lock().expect("master lock poisoned");
        if let Err(e) = master.resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        }) {
            if matches!(self.state(), SessionState::Exited { .. }) {
                return Err(SessionError::Exited {
                    title: self.title_text(),
                });
            }
            return Err(SessionError::Io(std::io::Error::other(e.to_string())));
        }
        drop(master);

        let mut parser = term.parser.lock().expect("parser lock poisoned");
        parser.set_size(rows_nz, cols_nz);
        Ok(())
    }

    pub fn snapshot(&self) -> Vec<u8> {
        if let Some(history) = self
            .restored_history
            .lock()
            .expect("history lock poisoned")
            .as_ref()
        {
            let mut snapshot = Vec::with_capacity(history.len() + 12);
            snapshot.extend_from_slice(b"\x1b[?7l");
            snapshot.extend_from_slice(history);
            snapshot.extend_from_slice(b"\x1b[?25l");
            return snapshot;
        }
        let Some(SessionKind::Terminal(term)) = self.kind.get() else {
            return Vec::new();
        };
        let mut parser = term.parser.lock().expect("parser lock poisoned");
        let (rows, cols) = parser.screen().size();
        let rows_usize = usize::from(rows.get());
        let cols_u16 = cols.get();
        let alternate_screen = parser.screen().alternate_screen();

        let mut out = String::from("\x1b[3J\x1b[2J\x1b[H");

        if alternate_screen {
            out.push_str("\x1b[?1049h");
        }

        if !alternate_screen {
            parser.screen_mut().set_scrollback(usize::MAX);
            let total_sb = parser.screen().scrollback();

            if total_sb > 0 {
                let mut offset = total_sb;
                while offset > 0 {
                    parser.screen_mut().set_scrollback(offset);
                    let take = offset.min(rows_usize);
                    let wrapped: Vec<bool> = (0..take as u16)
                        .map(|r| parser.screen().row_wrapped(r))
                        .collect();
                    for (row, wrapped) in parser.screen().rows_formatted(0, cols_u16).zip(wrapped) {
                        out.push_str(&row);
                        // Fila partida por ancho: sin salto, así xterm la une al agrandar.
                        out.push_str(if wrapped { "\x1b[0m" } else { "\x1b[0m\r\n" });
                    }
                    offset -= take;
                }
                parser.screen_mut().set_scrollback(0);
                for _ in 0..rows.get().saturating_sub(1) {
                    out.push_str("\r\n");
                }
            } else {
                parser.screen_mut().set_scrollback(0);
            }
        }

        out.push_str(&parser.screen().contents_formatted());
        out.push_str(&parser.screen().input_mode_formatted());
        out.into_bytes()
    }

    pub fn clear_scrollback(&self) -> Result<(), SessionError> {
        let mut restored = self.restored_history.lock().expect("history lock poisoned");
        if let Some(history) = restored.as_mut() {
            history.clear();
            return Ok(());
        }
        drop(restored);
        let terminal = self.as_terminal()?;
        let mut parser = terminal.parser.lock().expect("parser lock poisoned");
        parser.process(b"\x1b[3J\x1b[2J\x1b[H");
        Ok(())
    }

    /// true si el scrollback de la terminal se llenó y ya perdió lo más viejo.
    pub fn scrollback_full(&self) -> bool {
        let Some(SessionKind::Terminal(term)) = self.kind.get() else {
            return false;
        };
        let Ok(mut parser) = term.parser.lock() else {
            return false;
        };
        parser.screen_mut().set_scrollback(usize::MAX);
        let full = parser.screen().scrollback() >= SCROLLBACK_LINES;
        parser.screen_mut().set_scrollback(0);
        full
    }

    pub fn history_for_persistence(&self) -> Vec<u8> {
        if let Some(history) = self
            .restored_history
            .lock()
            .expect("history lock poisoned")
            .as_ref()
        {
            return history.clone();
        }
        match self.kind.get() {
            Some(SessionKind::Terminal(term)) => term
                .parser
                .lock()
                .map(|mut p| render_parser_lines(&mut p))
                .unwrap_or_else(|_| self.snapshot()),
            _ => self.snapshot(),
        }
    }

    pub fn read(&self, lines: Option<usize>) -> String {
        if let Some(history) = self
            .restored_history
            .lock()
            .expect("history lock poisoned")
            .as_ref()
        {
            let text = String::from_utf8_lossy(history);
            return match lines {
                Some(lines) => text
                    .lines()
                    .rev()
                    .take(lines)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect::<Vec<_>>()
                    .join("\n"),
                None => text.into_owned(),
            };
        }
        let Some(SessionKind::Terminal(term)) = self.kind.get() else {
            return String::new();
        };
        let mut parser = term.parser.lock().expect("parser lock poisoned");
        let (rows, cols) = parser.screen().size();
        let rows = usize::from(rows.get());
        let cols = cols.get();

        parser.screen_mut().set_scrollback(usize::MAX);
        let total_sb = parser.screen().scrollback();

        let mut all = Vec::with_capacity(total_sb + rows);
        let mut offset = total_sb;
        while offset > 0 {
            parser.screen_mut().set_scrollback(offset);
            let take = offset.min(rows);
            all.extend(parser.screen().rows(0, cols).take(take));
            offset -= take;
        }
        parser.screen_mut().set_scrollback(0);
        all.extend(parser.screen().rows(0, cols));

        match lines {
            Some(n) => {
                let non_empty: Vec<&str> = all
                    .iter()
                    .map(String::as_str)
                    .filter(|l| !l.trim_end().is_empty())
                    .collect();
                let start = non_empty.len().saturating_sub(n);
                non_empty[start..].join("\n")
            }
            None => {
                while all.last().is_some_and(|l| l.trim_end().is_empty()) {
                    all.pop();
                }
                all.join("\n")
            }
        }
    }

    pub fn chat_prompt(&self, text: String) -> Result<(), SessionError> {
        self.as_chat()?.prompt(text)
    }

    pub fn chat_permission(
        &self,
        request_id: &str,
        choice: PermissionChoice,
    ) -> Result<(), SessionError> {
        self.as_chat()?.resolve_permission(request_id, choice)
    }

    pub fn chat_cancel(&self) -> Result<(), SessionError> {
        self.as_chat()?.cancel()
    }

    pub fn chat_history(&self) -> Result<Vec<ChatEvent>, SessionError> {
        if self.restored && self.mode == Mode::Chat {
            return Ok(self.restored_chat_history.clone());
        }
        Ok(self.as_chat()?.history())
    }

    pub fn chat_terminal_command(&self) -> Result<Option<Vec<String>>, SessionError> {
        if self.restored && self.mode == Mode::Chat {
            return Ok(None);
        }
        Ok(self.as_chat()?.terminal_command())
    }

    pub fn chat_options(&self) -> Option<ChatOptions> {
        match self.kind.get() {
            Some(SessionKind::Chat(c)) => c.chat_options(),
            _ => None,
        }
    }

    pub async fn chat_set_mode(&self, mode_id: String) -> Result<ChatOptions, RpcError> {
        if self.restored && self.mode == Mode::Chat {
            return Err(crate::manager::session_error_to_rpc(SessionError::Restored));
        }
        let chat = self
            .as_chat()
            .map_err(crate::manager::session_error_to_rpc)?;
        chat.set_mode(mode_id).await
    }

    pub async fn chat_set_model(
        &self,
        config_id: Option<String>,
        value: String,
    ) -> Result<(String, ChatOptions), RpcError> {
        if self.restored && self.mode == Mode::Chat {
            return Err(crate::manager::session_error_to_rpc(SessionError::Restored));
        }
        let chat = self
            .as_chat()
            .map_err(crate::manager::session_error_to_rpc)?;
        chat.set_model(config_id, value).await
    }

    pub fn state(&self) -> SessionState {
        self.state_tx.borrow().clone()
    }

    pub fn last_visible_line(&self) -> Option<String> {
        match self.kind.get() {
            Some(SessionKind::Terminal(t)) => last_visible_line_from_parser(&t.parser),
            Some(SessionKind::Chat(c)) => c.last_visible_line(),
            None => None,
        }
    }

    pub fn last_line(&self) -> Option<String> {
        match self.kind.get() {
            Some(SessionKind::Terminal(t)) => {
                last_visible_line_from_parser(&t.parser).map(|l| truncate_chars(&l, 200))
            }
            Some(SessionKind::Chat(_)) | None => None,
        }
    }

    pub fn waiting_summary(&self) -> Option<String> {
        if self.state() != SessionState::Waiting {
            return None;
        }
        let summary = self
            .last_visible_line()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .map(|l| truncate_chars(&l, 160))
            .unwrap_or_else(|| "Esperando tu respuesta".to_string());
        Some(summary)
    }

    pub fn hooks_active(&self) -> bool {
        match self.kind.get() {
            Some(SessionKind::Terminal(t)) => t.hooks_active.load(Ordering::Acquire),
            Some(SessionKind::Chat(_)) | None => false,
        }
    }

    pub fn apply_hook(&self, agent: AgentKind, event: &str) {
        let Some(SessionKind::Terminal(term)) = self.kind.get() else {
            return;
        };
        term.hooks_active.store(true, Ordering::Release);
        let Some(next) = state_for_hook(agent, event) else {
            return;
        };
        let now = term.started_at.elapsed().as_millis() as u64;
        term.hook_last_ms.store(now, Ordering::Release);
        term.presence_source.store(PRESENCE_HOOK, Ordering::Release);
        if let Some(presence) = presence_for_hook(agent, event) {
            term.presence
                .store(presence_code(presence), Ordering::Release);
        }
        term.last_activity_ms.store(now, Ordering::Release);
        let Ok(guard) = term.parser.lock() else {
            return;
        };
        if next == SessionState::Idle && screen_matches_any_locked(&guard, &term.busy_patterns) {
            term.idle_pending.store(true, Ordering::Release);
            self.state_tx.send_if_modified(|s| {
                if matches!(s, SessionState::Exited { .. } | SessionState::Running) {
                    false
                } else {
                    *s = SessionState::Running;
                    true
                }
            });
        } else {
            term.idle_pending.store(false, Ordering::Release);
            self.state_tx.send_if_modified(|s| {
                if matches!(s, SessionState::Exited { .. }) || *s == next {
                    false
                } else {
                    *s = next.clone();
                    true
                }
            });
        }
    }

    pub fn apply_osc_presence(&self, state: PresenceState) {
        let Some(SessionKind::Terminal(term)) = self.kind.get() else {
            return;
        };
        let now = term.started_at.elapsed().as_millis() as u64;
        if term.presence_source.load(Ordering::Acquire) == PRESENCE_HOOK
            && now.saturating_sub(term.hook_last_ms.load(Ordering::Acquire)) < term.idle_ms
        {
            return;
        }
        term.presence.store(presence_code(state), Ordering::Release);
        term.presence_source.store(PRESENCE_OSC, Ordering::Release);
    }

    pub fn presence(&self) -> PresenceState {
        match self.kind.get() {
            Some(SessionKind::Terminal(term)) => {
                presence_from_code(term.presence.load(Ordering::Acquire))
            }
            Some(SessionKind::Chat(_)) => presence_for_session_state(&self.state()),
            None => presence_for_session_state(&self.state()),
        }
    }

    pub fn set_conversation_id(&self, id: String) {
        if let Ok(mut value) = self.conversation_id.write() {
            *value = Some(id);
        }
    }

    pub fn set_agent(&self, agent: AgentKind) {
        if let Ok(mut value) = self.agent.write() {
            *value = Some(agent);
        }
    }

    pub fn disable_persistence(&self) {
        self.persistence_enabled.store(false, Ordering::Release);
    }

    pub fn persistence_enabled(&self) -> bool {
        self.persistence_enabled.load(Ordering::Acquire)
    }

    pub fn agent(&self) -> Option<AgentKind> {
        self.agent.read().ok().and_then(|value| *value)
    }

    pub fn title_text(&self) -> String {
        self.title.read().expect("title lock poisoned").clone()
    }

    pub fn rename_by_user(&self, new_title: String) {
        self.user_renamed.store(true, Ordering::Release);
        *self.title.write().expect("title lock poisoned") = new_title;
    }

    pub fn set_auto_title(&self, new_title: String) -> bool {
        if self.user_renamed.load(Ordering::Acquire) {
            return false;
        }
        *self.title.write().expect("title lock poisoned") = new_title;
        true
    }

    pub fn pid(&self) -> Option<u32> {
        match self.kind.get() {
            Some(SessionKind::Terminal(t)) => t.pid,
            Some(SessionKind::Chat(_)) | None => None,
        }
    }

    pub fn session_kind(&self) -> pas_core::protocol::SessionKind {
        self.session_kind
    }

    pub fn command_name(&self) -> String {
        self.command.first().cloned().unwrap_or_default()
    }

    pub fn place(&self) -> Option<&pas_core::protocol::PlaceRef> {
        self.place.as_ref()
    }

    pub fn quick_ordinal(&self) -> u32 {
        self.quick_ordinal
    }

    pub fn info(&self) -> SessionInfo {
        SessionInfo {
            id: self.id.clone(),
            title: self.title_text(),
            cwd: self.cwd.clone(),
            command: self.command.clone(),
            state: self.state(),
            presence: self.presence(),
            created_at: self.created_at,
            state_changed_at: self.state_tx.changed_at(),
            project_id: self.project_id.clone(),
            account_id: self.account_id.clone(),
            mode: self.mode,
            worktree: self.worktree.clone(),
            branch: self.branch.clone(),
            last_line: self.last_line(),
            waiting_summary: self.waiting_summary(),
            kind: self.session_kind,
            place: self.place.clone(),
            parent_id: self.parent_id.clone(),
            depth: self.depth.load(Ordering::Acquire),
            auto_close: self.auto_close(),
            setup: self.setup(),
            pr: self.pr.lock().ok().and_then(|p| p.clone()),
            quota_out: None,
            next_account: None,
            conversation_id: self.conversation_id.read().ok().and_then(|v| v.clone()),
            restored: self.restored,
            history_truncated: self.history_truncated
                || self.history_for_persistence().len() > SESSION_HISTORY_LIMIT,
            model: self.model.read().ok().and_then(|m| m.clone()),
            chat_options: self.chat_options(),
        }
    }

    pub fn set_pr(&self, pr: serde_json::Value) {
        if let Ok(mut state) = self.pr.lock() {
            *state = Some(pr);
        }
    }

    pub fn set_depth(&self, depth: u8) {
        self.depth.store(depth, Ordering::Release);
    }

    pub fn set_model(&self, model: Option<String>) {
        if let Ok(mut value) = self.model.write() {
            *value = model;
        }
    }

    pub(crate) fn append_system_notice(&self, notice: &str) {
        let msg = format!("\r\n{notice}\r\n");
        let bytes = Bytes::from(msg.into_bytes());
        if let Some(SessionKind::Terminal(term)) = self.kind.get()
            && let Ok(mut parser) = term.parser.lock()
        {
            parser.process(&bytes);
        }
        let _ = self.output_tx.send(bytes);
    }

    pub fn auto_close(&self) -> Option<AutoClose> {
        self.auto_close.lock().ok().and_then(|g| g.clone())
    }

    pub fn set_auto_close_deadline(&self, closes_at: Option<i64>) -> Option<AutoClose> {
        let mut guard = self.auto_close.lock().ok()?;
        let ac = guard.as_mut()?;
        if ac.kept {
            return Some(ac.clone());
        }
        ac.closes_at = closes_at;
        Some(ac.clone())
    }

    pub fn keep(&self) -> Option<AutoClose> {
        let mut guard = self.auto_close.lock().ok()?;
        let ac = guard.as_mut()?;
        ac.kept = true;
        ac.closes_at = None;
        Some(ac.clone())
    }

    pub fn enable_auto_close(&self, closes_at: i64) -> Option<AutoClose> {
        let mut guard = self.auto_close.lock().ok()?;
        let ac = guard.as_mut()?;
        ac.kept = false;
        ac.closes_at = Some(closes_at);
        Some(ac.clone())
    }

    pub fn kill(&self) {
        self.cancel_setup();
        self.kill_requested.store(true, Ordering::Release);
        match self.kind.get() {
            Some(SessionKind::Terminal(t)) => {
                if let Some(pid) = t.pid {
                    let killer = Arc::clone(&t.killer);
                    tokio::spawn(async move {
                        if crate::proctree::kill_tree(pid, crate::proctree::DEFAULT_GRACE).await
                            == crate::proctree::KillOutcome::Unverifiable
                            && let Ok(mut k) = killer.lock()
                        {
                            let _ = k.kill();
                        }
                    });
                } else if let Ok(mut k) = t.killer.lock() {
                    let _ = k.kill();
                }
            }
            Some(SessionKind::Chat(c)) => c.kill(),
            None => {
                self.state_tx.send_exited(None);
            }
        }
    }

    pub fn kill_requested(&self) -> bool {
        self.kill_requested.load(Ordering::Acquire)
    }

    pub async fn kill_async(&self) {
        self.cancel_setup();
        match self.kind.get() {
            Some(SessionKind::Terminal(t)) => {
                if let Some(pid) = t.pid {
                    if crate::proctree::kill_tree(pid, crate::proctree::DEFAULT_GRACE).await
                        == crate::proctree::KillOutcome::Unverifiable
                        && let Ok(mut k) = t.killer.lock()
                    {
                        let _ = k.kill();
                    }
                } else if let Ok(mut k) = t.killer.lock() {
                    let _ = k.kill();
                }
            }
            Some(SessionKind::Chat(c)) => {
                c.kill();
                let _ = self
                    .wait(
                        WaitUntil::Exited,
                        crate::proctree::DEFAULT_GRACE + Duration::from_millis(500),
                    )
                    .await;
            }
            None => {
                self.state_tx.send_exited(None);
            }
        }
    }

    pub async fn wait(
        &self,
        until: WaitUntil,
        timeout: Duration,
    ) -> Result<SessionState, SessionError> {
        let mut rx = self.state_tx.subscribe();
        let target = tokio::time::timeout(timeout, async move {
            loop {
                let st = rx.borrow_and_update().clone();
                if matches_until(&st, until) {
                    return st;
                }
                if rx.changed().await.is_err() {
                    return rx.borrow().clone();
                }
            }
        })
        .await;

        target.map_err(|_| SessionError::Timeout {
            title: self.title_text(),
            state: match until {
                WaitUntil::Idle => "idle",
                WaitUntil::Exited => "exited",
            },
            secs: timeout.as_secs_f64(),
        })
    }
}

/// Dibuja el flujo crudo de una terminal y lo devuelve como líneas con color
/// (SGR) y sin posiciones absolutas ni modos, para mostrarlo en cualquier ancho.
pub fn render_terminal_history(raw: &[u8], cols: u16, rows: u16) -> Vec<u8> {
    let rows_nz = NonZeroU16::new(rows).unwrap_or(vt100::Parser::DEFAULT_ROWS);
    let cols_nz = NonZeroU16::new(cols).unwrap_or(vt100::Parser::DEFAULT_COLS);
    let mut parser = vt100::Parser::new(rows_nz, cols_nz, SCROLLBACK_LINES);
    parser.process(raw);
    render_parser_lines(&mut parser)
}

fn render_parser_lines(parser: &mut vt100::Parser) -> Vec<u8> {
    let (rows_nz, cols_nz) = parser.screen().size();
    let rows = rows_nz.get();
    // (texto, la fila sigue en la próxima porque la terminal la partió por ancho)
    let mut rows_out: Vec<(String, bool)> = Vec::new();
    let row = |s: &vt100::Screen, r: u16| {
        let wrapped = s.row_wrapped(r);
        (row_as_sgr_line(s, r, cols_nz.get(), wrapped), wrapped)
    };
    parser.screen_mut().set_scrollback(usize::MAX);
    let mut offset = parser.screen().scrollback();
    while offset > 0 {
        parser.screen_mut().set_scrollback(offset);
        let take = offset.min(usize::from(rows));
        rows_out.extend((0..take as u16).map(|r| row(parser.screen(), r)));
        offset -= take;
    }
    parser.screen_mut().set_scrollback(0);
    rows_out.extend((0..rows).map(|r| row(parser.screen(), r)));
    let mut lines: Vec<String> = Vec::new();
    let mut joining = false;
    for (text, wrapped) in rows_out {
        match lines.last_mut() {
            Some(last) if joining => last.push_str(&text),
            _ => lines.push(text),
        }
        joining = wrapped;
    }
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    lines.join("\r\n").into_bytes()
}

/// Una fila como texto con espacios reales (no saltos de cursor) y solo SGR.
/// Ancho original de un flujo crudo guardado sin tamaño: la columna absoluta
/// más alta que usó (`ESC[nG` o `ESC[r;cH`). Sin pistas, 220.
pub fn guess_history_cols(raw: &[u8]) -> u16 {
    static RE: OnceLock<regex::bytes::Regex> = OnceLock::new();
    let re = RE.get_or_init(|| regex::bytes::Regex::new(r"\x1b\[(?:\d+;)?(\d+)[GH]").unwrap());
    re.captures_iter(raw)
        .filter_map(|c| std::str::from_utf8(&c[1]).ok()?.parse::<u16>().ok())
        .max()
        .map(|c| c.clamp(40, 400))
        .unwrap_or(220)
}

fn row_as_sgr_line(screen: &vt100::Screen, row: u16, cols: u16, keep_trailing: bool) -> String {
    let mut out = String::new();
    let mut pending_spaces = 0usize;
    let mut current = String::new();
    for col in 0..cols {
        let Some(cell) = screen.cell(row, col) else {
            break;
        };
        if cell.is_wide_continuation() {
            continue;
        }
        let sgr = cell_sgr(cell);
        let text = if cell.has_contents() {
            cell.contents()
        } else {
            " "
        };
        if text == " " && sgr.is_empty() {
            pending_spaces += 1;
            continue;
        }
        if !current.is_empty() && sgr != current && pending_spaces > 0 {
            out.push_str("\x1b[0m");
            current.clear();
        }
        out.push_str(&" ".repeat(pending_spaces));
        pending_spaces = 0;
        if sgr != current {
            out.push_str("\x1b[0");
            out.push_str(&sgr);
            out.push('m');
            current = sgr;
        }
        out.push_str(text);
    }
    if keep_trailing {
        out.push_str(&" ".repeat(pending_spaces));
    }
    if !current.is_empty() {
        out.push_str("\x1b[0m");
    }
    out
}

fn cell_sgr(cell: &vt100::Cell) -> String {
    let mut s = String::new();
    if cell.bold() {
        s.push_str(";1");
    }
    if cell.dim() {
        s.push_str(";2");
    }
    if cell.italic() {
        s.push_str(";3");
    }
    if cell.underline() {
        s.push_str(";4");
    }
    if cell.inverse() {
        s.push_str(";7");
    }
    for (color, base, bright, ext) in [(cell.fgcolor(), 30, 90, 38), (cell.bgcolor(), 40, 100, 48)]
    {
        match color {
            vt100::Color::Default => {}
            vt100::Color::Idx(n) if n < 8 => s.push_str(&format!(";{}", base + u16::from(n))),
            vt100::Color::Idx(n) if n < 16 => {
                s.push_str(&format!(";{}", bright + u16::from(n - 8)))
            }
            vt100::Color::Idx(n) => s.push_str(&format!(";{ext};5;{n}")),
            vt100::Color::Rgb(r, g, b) => s.push_str(&format!(";{ext};2;{r};{g};{b}")),
        }
    }
    s
}

pub fn state_for_hook(agent: AgentKind, event: &str) -> Option<SessionState> {
    match (agent, event) {
        (AgentKind::Claude, "UserPromptSubmit" | "PreToolUse") => Some(SessionState::Running),
        (AgentKind::Claude, "PermissionRequest" | "Notification") => Some(SessionState::Waiting),
        (AgentKind::Claude, "Stop") => Some(SessionState::Idle),
        (AgentKind::Codex, "user_prompt_submit" | "pre_tool_use") => Some(SessionState::Running),
        (AgentKind::Codex, "permission_request") => Some(SessionState::Waiting),
        (AgentKind::Codex, "stop") => Some(SessionState::Idle),
        (AgentKind::Agy, "PreInvocation" | "PreToolUse") => Some(SessionState::Running),
        (AgentKind::Agy, "Stop") => Some(SessionState::Idle),
        _ => None,
    }
}

fn presence_for_hook(agent: AgentKind, event: &str) -> Option<PresenceState> {
    match state_for_hook(agent, event)? {
        SessionState::Running => Some(PresenceState::Working),
        SessionState::Waiting => Some(PresenceState::Waiting),
        SessionState::Idle => Some(PresenceState::Done),
        _ => None,
    }
}

fn presence_for_session_state(state: &SessionState) -> PresenceState {
    match state {
        SessionState::Running => PresenceState::Working,
        SessionState::Waiting => PresenceState::Waiting,
        SessionState::Idle | SessionState::Exited { .. } | SessionState::Interrupted => {
            PresenceState::Done
        }
        SessionState::Starting => PresenceState::Working,
    }
}

fn send_needle(text: &str) -> String {
    let first_line = text
        .lines()
        .map(normalize_whitespace)
        .find(|line| !line.is_empty())
        .unwrap_or_default();
    first_line.chars().take(SEND_NEEDLE_CHARS).collect()
}

fn normalize_whitespace(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn screen_match_count(parser: &Mutex<vt100::Parser>, needle: &str) -> usize {
    if needle.is_empty() {
        return 0;
    }
    let Ok(parser) = parser.lock() else {
        return 0;
    };
    let (_, cols) = parser.screen().size();
    let cols = cols.get();
    let mut joined = String::new();
    for row in parser.screen().rows(0, cols) {
        if !joined.is_empty() {
            joined.push(' ');
        }
        joined.push_str(&row);
    }
    normalize_whitespace(&joined).matches(needle).count()
}

fn screen_contains(parser: &Mutex<vt100::Parser>, needle: &str) -> bool {
    screen_match_count(parser, needle) > 0
}

async fn wait_for_ready(
    parser: &Mutex<vt100::Parser>,
    signal: &str,
    output_rx: &mut broadcast::Receiver<Bytes>,
    state_rx: &mut watch::Receiver<SessionState>,
    timeout: Duration,
) -> bool {
    if screen_contains(parser, signal) {
        return true;
    }
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        tokio::select! { _ = tokio::time::sleep_until(deadline) => return screen_contains(parser, signal), res = output_rx.recv() => { if res.is_err() && !matches!(res, Err(broadcast::error::RecvError::Lagged(_))) { return false; } if screen_contains(parser, signal) { return true; } }, res = state_rx.changed() => { if res.is_err() || matches!(*state_rx.borrow(), SessionState::Exited { .. }) { return false; } } }
    }
}

async fn wait_for_needle(
    parser: &Mutex<vt100::Parser>,
    needle: &str,
    before_count: usize,
    output_rx: &mut broadcast::Receiver<Bytes>,
    state_rx: &mut watch::Receiver<SessionState>,
    timeout: Duration,
) -> bool {
    if screen_match_count(parser, needle) > before_count {
        return true;
    }
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        tokio::select! {
            _ = tokio::time::sleep_until(deadline) => {
                return screen_match_count(parser, needle) > before_count;
            }
            res = output_rx.recv() => {
                match res {
                    Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {
                        if screen_match_count(parser, needle) > before_count {
                            return true;
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => {
                        return screen_match_count(parser, needle) > before_count;
                    }
                }
            }
            res = state_rx.changed() => {
                if res.is_err() || matches!(*state_rx.borrow(), SessionState::Exited { .. }) {
                    return screen_match_count(parser, needle) > before_count;
                }
            }
        }
    }
}

fn screen_matches_any_locked(parser: &vt100::Parser, patterns: &[Regex]) -> bool {
    if patterns.is_empty() {
        return false;
    }
    let (_, cols) = parser.screen().size();
    let cols = cols.get();
    parser.screen().rows(0, cols).any(|row| {
        let trimmed = row.trim_end();
        patterns.iter().any(|re| re.is_match(trimmed))
    })
}

fn last_visible_line_from_parser(parser: &Mutex<vt100::Parser>) -> Option<String> {
    let parser = parser.lock().ok()?;
    let (_, cols) = parser.screen().size();
    let cols = cols.get();
    parser
        .screen()
        .rows(0, cols)
        .map(|row| row.trim_end().to_string())
        .filter(|row| !row.is_empty())
        .last()
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max_chars.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn matches_until(state: &SessionState, until: WaitUntil) -> bool {
    match state {
        SessionState::Exited { .. } | SessionState::Interrupted => true,
        SessionState::Idle => matches!(until, WaitUntil::Idle),
        SessionState::Starting | SessionState::Running | SessionState::Waiting => false,
    }
}

/// Entrada hecha solo de reportes de mouse (SGR `ESC[<b;x;yM/m`, X10 `ESC[M` + 3 bytes) o de foco (`ESC[I`, `ESC[O`).
fn is_pointer_report(mut data: &[u8]) -> bool {
    if data.is_empty() {
        return false;
    }
    while !data.is_empty() {
        if let Some(rest) = data.strip_prefix(b"\x1b[<") {
            let Some(end) = rest.iter().position(|b| *b == b'M' || *b == b'm') else {
                return false;
            };
            if end == 0 || !rest[..end].iter().all(|b| b.is_ascii_digit() || *b == b';') {
                return false;
            }
            data = &rest[end + 1..];
        } else if let Some(rest) = data.strip_prefix(b"\x1b[M") {
            if rest.len() < 3 {
                return false;
            }
            data = &rest[3..];
        } else if let Some(rest) = data
            .strip_prefix(b"\x1b[I")
            .or_else(|| data.strip_prefix(b"\x1b[O"))
        {
            data = rest;
        } else {
            return false;
        }
    }
    true
}
