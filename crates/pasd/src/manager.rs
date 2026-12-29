use std::collections::{HashMap, HashSet};
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock, Weak};
use std::time::{Duration, Instant, SystemTime};

use pas_core::protocol::{
    AccountQuota, AccountQuotaRefreshState, AcpAdapterStatus, AgentKind, AgentsUpdateOutputEvent,
    ChatEvent, CheckpointChangeEffect, CheckpointChangedEvent, CheckpointFileChange,
    CheckpointInfo, CheckpointNoteResult, CheckpointRestorePlan, CheckpointRestoreResult,
    CheckpointStateDto, CreateParams, DiffNoteDto, DiffResult, DiffScope,
    ERR_ADAPTER_INSTALL_FAILED, ERR_ADAPTER_NOT_FOUND, ERR_CHAT_BUSY, ERR_DEPTH_LIMIT,
    ERR_INVALID_PARAMS, ERR_NO_CHECKPOINTS, ERR_NOT_A_GIT_REPO, ERR_PERMISSION_NOT_FOUND,
    ERR_SESSION_ACCOUNT_MISSING, ERR_SESSION_EXITED, ERR_SESSION_NOT_FOUND, ERR_SESSION_RUNNING,
    ERR_SPAWN_FAILED, ERR_WAIT_TIMEOUT, ERR_WORKTREE_NOT_FOUND, ERR_WRONG_SESSION_MODE,
    EVENT_AGENTS_UPDATE_OUTPUT, EVENT_CHECKPOINT_CHANGED, EVENT_NOTES_CHANGED, EVENT_POWER_CHANGED,
    EVENT_QUOTA_CHANGED, EVENT_QUOTA_WARNING, EVENT_SESSION_CREATED, EVENT_SESSION_FOCUS_REQUEST,
    EVENT_SESSION_REMOVED, EVENT_SESSION_STATE, GuiFocusParams, KeybindingsReadResult, Mode,
    NotesChangedEvent, NotesCreateParams, NotesUpdateParams, Notification, NotifyStatusResult,
    PlaceRef, QuickInfo, QuickOpenResult, QuotaAccountError, QuotaRefreshNowResult,
    QuotaReportParams, RpcError, SessionCreatedEvent, SessionFocusRequestEvent, SessionInfo,
    SessionKind, SessionRemovedEvent, SessionState, SessionStateEvent, SetupConfig, SetupGetParams,
    SetupGetResult, SetupRetryParams, SetupSaveParams, SetupSessionParams, SetupSource, SetupState,
    SetupTrustParams, SetupTrustRequired, WorkerControlParams, WorktreeCreateParams, WorktreeState,
};
use pas_core::socket::socket_path as default_socket_path;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use tokio::sync::{broadcast, watch};
use tokio::task::JoinHandle;

use crate::accounts;
use crate::acp::{self, AcpEnv, AcpError};
use crate::checkpoint::{self, ChangeEffect, CheckpointError, Phase};
use crate::config::{Config, KeepAwakeMode};
use crate::gitdiff::{self, GitDiffError};
use crate::notes;
use crate::notify::{FocusState, NoopNotifier, Notifier, NotifyGate, WaitingNotice};
use crate::open::{Launcher, OpenEnv, SystemLauncher};
use crate::power::PowerInhibitor;
use crate::quota::{
    self, CODEX_IDLE_POLL_INTERVAL, CODEX_POLL_INTERVAL, QuotaService, QuotaTracker, QuotaUpdate,
};
use crate::recurring::{
    Clock, LIST_RUNS_LIMIT, RecurringCreateParams, RecurringPreviewParams, RecurringTask,
    RecurringTaskView, RecurringTryParams, RecurringUpdateParams, RecurringWeekResult, RunState,
    SystemClock, build_week, local_at, local_midnight, preview_schedule,
    runner::{
        LaunchOutcome, LaunchSessionSpec, RecurringRunner, RunLauncher, RunnerDeps, SendFixedSpec,
        extract_chat_summary, extract_terminal_summary,
    },
};
use crate::rpc::store_error_to_rpc;
use crate::session::{DeferredLaunch, Session, SessionError};
use crate::setup_config::{self, ResolvedSetup, SetupConfigError};
use crate::setup_run::{self, SetupOutcome};
use crate::store::{Store, StoreError};
use crate::worktree;

pub(crate) fn expand_fake_arithmetic(text: &str) -> String {
    let re = regex::Regex::new(r"\$\(\(\s*(\d+)\s*([+-])\s*(\d+)\s*\)\)")
        .expect("valid arithmetic regex");
    re.replace_all(text, |caps: &regex::Captures<'_>| {
        let a: i64 = caps[1].parse().unwrap_or(0);
        let b: i64 = caps[3].parse().unwrap_or(0);
        (if &caps[2] == "+" { a + b } else { a - b }).to_string()
    })
    .into_owned()
}

const EVENTS_BROADCAST_CAPACITY: usize = 1024;
use crate::session::SESSION_HISTORY_LIMIT;
const SNAPSHOT_VERSION: u32 = 1;

const CLAUDE_USAGE_URL: &str = "https://api.anthropic.com/api/oauth/usage";
const CLAUDE_POLL_INTERVAL: Duration = Duration::from_secs(300);
const CLAUDE_IDLE_POLL_INTERVAL: Duration = Duration::from_secs(900);
const CLAUDE_DEFAULT_RETRY_AFTER: Duration = Duration::from_secs(300);
const CLAUDE_BACKOFF_BASE_SECS: u64 = 60;
const CLAUDE_BACKOFF_MAX_SECS: u64 = 1800;

#[derive(Debug, Default)]
struct ClaudeUsageBackoff {
    retry_at: Option<Instant>,
    credentials_mtime: Option<SystemTime>,
    consecutive_failures: u32,
}

fn claude_backoff_duration(failures: u32) -> Duration {
    let shift = failures.saturating_sub(1).min(10);
    let secs = CLAUDE_BACKOFF_BASE_SECS
        .saturating_mul(1u64 << shift)
        .min(CLAUDE_BACKOFF_MAX_SECS);
    Duration::from_secs(secs)
}

fn parse_retry_after(header_value: Option<&str>, now_unix: i64) -> Option<Duration> {
    let raw = header_value?.trim();
    if raw.is_empty() {
        return None;
    }
    if let Ok(seconds) = raw.parse::<i64>() {
        return (seconds > 0).then(|| Duration::from_secs(seconds as u64));
    }
    if let Ok(seconds) = raw.parse::<u64>() {
        return (seconds > 0).then(|| Duration::from_secs(seconds));
    }
    let dt = chrono::DateTime::parse_from_rfc2822(raw).ok()?;
    if dt.timestamp() <= now_unix {
        return None;
    }
    Some(Duration::from_secs((dt.timestamp() - now_unix) as u64))
}

#[derive(Debug, Serialize, Deserialize)]
struct SessionMeta {
    id: String,
    title: String,
    command: Vec<String>,
    cwd: PathBuf,
    mode: Mode,
    project_id: Option<String>,
    account_id: Option<String>,
    conversation_id: Option<String>,
    #[serde(default)]
    agent: Option<AgentKind>,
    created_at: u64,
    ended_at: Option<u64>,
    exit_code: Option<i32>,
    #[serde(default)]
    history_truncated: bool,
    #[serde(default)]
    snapshot_version: Option<u32>,
    #[serde(default)]
    snapshot_sha256: Option<String>,
}

fn snapshot_sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub struct Manager {
    idle_ms: u64,
    sessions: RwLock<HashMap<String, Arc<Session>>>,
    events_tx: broadcast::Sender<Notification>,
    worktree_jobs: Arc<crate::worktree_job::WorktreeJobManager>,
    store: Arc<Store>,
    accounts_dir: Option<PathBuf>,
    socket_path: Option<PathBuf>,
    acp_env: AcpEnv,
    quotas: Arc<QuotaTracker>,
    quota_service: Arc<QuotaService>,
    quota_refresh_now_service: Arc<QuotaService>,
    quota_wake: Arc<tokio::sync::Notify>,
    claude_usage_url: RwLock<String>,
    claude_usage_backoff: Mutex<HashMap<String, ClaudeUsageBackoff>>,
    agy_usage_bin: RwLock<PathBuf>,
    agy_usage_timeout: RwLock<Duration>,
    config: Config,
    notifier: Arc<dyn Notifier>,
    notify_gate: Arc<Mutex<NotifyGate>>,
    focus: Arc<Mutex<FocusState>>,
    dbus_available: Arc<AtomicBool>,
    last_dbus_check: Mutex<Option<Instant>>,
    dbus_checker: RwLock<Arc<dyn Fn() -> bool + Send + Sync>>,
    launcher: Arc<dyn Launcher>,
    open_env: OpenEnv,
    quick_shell_override: RwLock<Option<Vec<String>>>,
    terminal_settings: RwLock<crate::termimport::TermCfg>,
    checkpoint_states: Mutex<HashMap<String, CheckpointSessionState>>,
    quota_out: RwLock<HashMap<String, pas_core::protocol::QuotaOut>>,
    power: Mutex<PowerInhibitor>,
    power_last: Mutex<Option<(bool, usize)>>,
    account_switch_used: Mutex<HashMap<String, HashSet<String>>>,
    account_switch_pending: Mutex<HashSet<String>>,
    auto_switch_account: AtomicBool,
    checkpoint_git_override: RwLock<Option<(PathBuf, Duration)>>,
    ports_watchers: Arc<crate::ports::watch::PortsWatcherRegistry>,
    pr_messages: Arc<Mutex<PrMessageState>>,
    pr_cache: Mutex<HashMap<String, PrSnapshot>>,
    usage_scan_lock: Arc<tokio::sync::Mutex<()>>,
    clock: Arc<dyn Clock>,
    recurring_runner: RecurringRunner,
    ssh: Arc<crate::ssh::SshManager>,
    search_index: Mutex<Option<Arc<crate::search::index::SearchIndex>>>,
    adoption_lock: Mutex<()>,
    self_weak: Weak<Self>,
}

#[derive(Default)]
struct PrMessageState {
    queue: crate::pr::send::Queue,
    active: HashSet<String>,
}

#[derive(Clone)]
pub struct PrSnapshot {
    pub state: crate::pr::watch::PrState,
    pub comments: Vec<crate::pr::watch::ReviewComment>,
    pub sent: HashSet<u64>,
}

#[derive(Default)]
struct CheckpointSessionState {
    active_seq: Option<u32>,
    consecutive_timeouts: u32,
    paused_until: Option<Instant>,
    queue_lock: Option<Arc<tokio::sync::Mutex<()>>>,
}

impl fmt::Debug for Manager {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Manager")
            .field("idle_ms", &self.idle_ms)
            .field("accounts_dir", &self.accounts_dir)
            .field("socket_path", &self.socket_path)
            .finish()
    }
}

const UNREADABLE_HISTORY_NOTICE: &str = "No pude leer el historial guardado de esta sesión.";

fn write_file_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut tmp_name = path
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_default();
    tmp_name.push(".tmp");
    let tmp = path.with_file_name(tmp_name);
    let mut file = fs::File::create(&tmp)?;
    use std::io::Write;
    file.write_all(bytes)?;
    file.sync_all()?;
    fs::rename(&tmp, path)?;
    Ok(())
}

impl Manager {
    pub fn new(idle_ms: u64) -> Arc<Self> {
        let store = Store::open_in_memory().expect("no se pudo abrir SQLite en memoria");
        Self::with_store(idle_ms, store)
    }

    pub fn with_store(idle_ms: u64, store: Store) -> Arc<Self> {
        Self::with_paths(idle_ms, store, None, None)
    }

    pub fn with_paths(
        idle_ms: u64,
        store: Store,
        accounts_dir: Option<PathBuf>,
        socket_path: Option<PathBuf>,
    ) -> Arc<Self> {
        Self::with_config(
            idle_ms,
            store,
            accounts_dir,
            socket_path,
            Config::default(),
            Arc::new(NoopNotifier),
        )
    }

    pub fn with_config(
        idle_ms: u64,
        store: Store,
        accounts_dir: Option<PathBuf>,
        socket_path: Option<PathBuf>,
        config: Config,
        notifier: Arc<dyn Notifier>,
    ) -> Arc<Self> {
        let data_dir = accounts_dir
            .as_deref()
            .and_then(Path::parent)
            .map(Path::to_path_buf);
        let acp_env = AcpEnv {
            data_dir,
            path_env: None,
            npm_bin: None,
        };
        Self::with_acp_env(
            idle_ms,
            store,
            accounts_dir,
            socket_path,
            config,
            notifier,
            acp_env,
        )
    }

    pub fn with_acp_env(
        idle_ms: u64,
        store: Store,
        accounts_dir: Option<PathBuf>,
        socket_path: Option<PathBuf>,
        config: Config,
        notifier: Arc<dyn Notifier>,
        acp_env: AcpEnv,
    ) -> Arc<Self> {
        Self::with_open_env(
            idle_ms,
            store,
            accounts_dir,
            socket_path,
            config,
            notifier,
            acp_env,
            Arc::new(SystemLauncher),
            OpenEnv::default(),
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn with_open_env(
        idle_ms: u64,
        store: Store,
        accounts_dir: Option<PathBuf>,
        socket_path: Option<PathBuf>,
        config: Config,
        notifier: Arc<dyn Notifier>,
        acp_env: AcpEnv,
        launcher: Arc<dyn Launcher>,
        open_env: OpenEnv,
    ) -> Arc<Self> {
        Self::with_open_env_and_clock(
            idle_ms,
            store,
            accounts_dir,
            socket_path,
            config,
            notifier,
            acp_env,
            launcher,
            open_env,
            Arc::new(SystemClock),
        )
    }

    pub fn with_clock(
        idle_ms: u64,
        store: Store,
        accounts_dir: Option<PathBuf>,
        clock: Arc<dyn Clock>,
    ) -> Arc<Self> {
        let data_dir = accounts_dir
            .as_deref()
            .and_then(Path::parent)
            .map(Path::to_path_buf);
        let acp_env = AcpEnv {
            data_dir,
            path_env: None,
            npm_bin: None,
        };
        Self::with_open_env_and_clock(
            idle_ms,
            store,
            accounts_dir,
            None,
            Config::default(),
            Arc::new(NoopNotifier),
            acp_env,
            Arc::new(SystemLauncher),
            OpenEnv::default(),
            clock,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn with_open_env_and_clock(
        idle_ms: u64,
        store: Store,
        accounts_dir: Option<PathBuf>,
        socket_path: Option<PathBuf>,
        config: Config,
        notifier: Arc<dyn Notifier>,
        acp_env: AcpEnv,
        launcher: Arc<dyn Launcher>,
        open_env: OpenEnv,
        clock: Arc<dyn Clock>,
    ) -> Arc<Self> {
        let now = clock.now_unix();
        if let Err(error) = store.scheduled_miss_overdue_on_startup(now) {
            tracing::error!(%error, "No pude revisar los mensajes programados al arrancar");
        }
        if let Err(error) = store.usage_prune_older_than(now - 400 * 86_400) {
            tracing::error!(%error, "No pude limpiar el historial de uso antiguo al arrancar");
        }
        let store = Arc::new(store);
        let (events_tx, _) = broadcast::channel(EVENTS_BROADCAST_CAPACITY);
        let worktree_jobs = Arc::new(crate::worktree_job::WorktreeJobManager::new(
            events_tx.clone(),
        ));
        let ssh = crate::ssh::SshManager::new(Arc::clone(&store), events_tx.clone());
        ssh.set_pas_socket_path(socket_path.clone());
        let quotas = Arc::new(QuotaTracker::default());
        quotas.set_warn_percent(config.quota_warn_percent);
        let keep_awake = config.keep_awake;
        let auto_switch_account = config.auto_switch_account;
        if let Some(path) = accounts_dir
            .as_deref()
            .and_then(Path::parent)
            .map(|p| p.join("quota.json"))
        {
            quotas.load_file(&path);
        }
        let notify_gate = Arc::new(Mutex::new(NotifyGate::default()));
        let focus = Arc::new(Mutex::new(FocusState::default()));
        let dbus_available = Arc::new(AtomicBool::new(true));
        let notifications_enabled = config.notifications;
        let manager = Arc::new_cyclic(|weak| {
            let changed_weak = weak.clone();
            let recurring_runner = RecurringRunner::new(RunnerDeps {
                store: Arc::clone(&store),
                quotas: Arc::clone(&quotas),
                clock: Arc::clone(&clock),
                launcher: Arc::new(ManagerRunLauncher { mgr: weak.clone() }),
                notifier: Arc::clone(&notifier),
                notify_gate: Arc::clone(&notify_gate),
                focus: Arc::clone(&focus),
                dbus_available: Arc::clone(&dbus_available),
                notifications_enabled,
                on_changed: Arc::new(move |id| {
                    if let Some(m) = changed_weak.upgrade() {
                        m.recurring_changed(id);
                    }
                }),
            });
            Self {
                idle_ms,
                sessions: RwLock::new(HashMap::new()),
                events_tx,
                worktree_jobs,
                store,
                accounts_dir,
                socket_path,
                acp_env,
                quotas,
                quota_service: Arc::new(QuotaService::new()),
                quota_refresh_now_service: Arc::new(QuotaService::new()),
                quota_wake: Arc::new(tokio::sync::Notify::new()),
                claude_usage_url: RwLock::new(CLAUDE_USAGE_URL.to_string()),
                claude_usage_backoff: Mutex::new(HashMap::new()),
                agy_usage_bin: RwLock::new(PathBuf::from("agy")),
                agy_usage_timeout: RwLock::new(quota::AGY_USAGE_TIMEOUT),
                config,
                notifier,
                notify_gate,
                focus,
                dbus_available,
                last_dbus_check: Mutex::new(None),
                dbus_checker: RwLock::new(Arc::new(|| true)),
                launcher,
                open_env,
                quick_shell_override: RwLock::new(None),
                terminal_settings: RwLock::new(Self::load_terminal_settings()),
                checkpoint_states: Mutex::new(HashMap::new()),
                quota_out: RwLock::new(HashMap::new()),
                power: Mutex::new(PowerInhibitor::from_environment(keep_awake)),
                power_last: Mutex::new(None),
                account_switch_used: Mutex::new(HashMap::new()),
                account_switch_pending: Mutex::new(HashSet::new()),
                auto_switch_account: AtomicBool::new(auto_switch_account),
                checkpoint_git_override: RwLock::new(None),
                ports_watchers: crate::ports::watch::PortsWatcherRegistry::new(),
                pr_messages: Arc::new(Mutex::new(PrMessageState::default())),
                pr_cache: Mutex::new(HashMap::new()),
                usage_scan_lock: Arc::new(tokio::sync::Mutex::new(())),
                clock,
                recurring_runner,
                ssh,
                search_index: Mutex::new(None),
                adoption_lock: Mutex::new(()),
                self_weak: weak.clone(),
            }
        });
        manager.recurring_runner.startup();
        if tokio::runtime::Handle::try_current().is_ok() {
            manager.restore_sessions();
            manager.spawn_scheduled_loop();
        }
        manager
    }

    fn sessions_dir(&self) -> Option<PathBuf> {
        self.accounts_dir
            .as_deref()
            .and_then(Path::parent)
            .map(|p| p.join("sessions"))
    }

    pub fn data_dir(&self) -> Option<PathBuf> {
        self.acp_env.data_dir.clone().or_else(|| {
            self.accounts_dir
                .as_deref()
                .and_then(Path::parent)
                .map(Path::to_path_buf)
        })
    }

    fn chats_dir(&self) -> Option<PathBuf> {
        self.data_dir().map(|p| p.join("chats"))
    }

    pub fn search_index(&self) -> rusqlite::Result<Option<Arc<crate::search::index::SearchIndex>>> {
        let Some(data_dir) = self.data_dir() else {
            return Ok(None);
        };
        let db_path = data_dir.join("search.db");
        let mut guard = self.search_index.lock().expect("search index cache lock");
        if let Some(ref existing) = *guard
            && db_path.exists()
        {
            return Ok(Some(Arc::clone(existing)));
        }
        let chats_dir = self.chats_dir();
        let index = Arc::new(crate::search::index::SearchIndex::open_for_data_dir(
            &db_path,
            chats_dir.as_deref(),
        )?);
        *guard = Some(Arc::clone(&index));
        Ok(Some(index))
    }

    pub fn trigger_search_rebuild_if_needed(&self, index: &Arc<crate::search::index::SearchIndex>) {
        if !index.try_start_rebuild() {
            return;
        }
        let Some(chats_dir) = self.chats_dir() else {
            index.finish_rebuild();
            return;
        };
        let idx = Arc::clone(index);
        if tokio::runtime::Handle::try_current().is_ok() {
            tokio::task::spawn_blocking(move || {
                let _ = idx.rebuild(&chats_dir);
                idx.finish_rebuild();
            });
        } else {
            std::thread::spawn(move || {
                let _ = idx.rebuild(&chats_dir);
                idx.finish_rebuild();
            });
        }
    }

    pub fn reset_search_index(&self) {
        if let Ok(mut guard) = self.search_index.lock() {
            *guard = None;
        }
        if let Some(data_dir) = self.data_dir() {
            let db = data_dir.join("search.db");
            let _ = fs::remove_file(&db);
            let _ = fs::remove_file(data_dir.join("search.db-wal"));
            let _ = fs::remove_file(data_dir.join("search.db-shm"));
        }
    }

    fn load_chat_history(chats_dir: Option<&Path>, id: &str) -> Vec<ChatEvent> {
        let Some(dir) = chats_dir else {
            return Vec::new();
        };
        let path = dir.join(format!("{id}.jsonl"));
        let Ok(file) = fs::File::open(&path) else {
            return Vec::new();
        };
        let mut events = Vec::new();
        let _ = crate::jsonl::read_lines_bounded(std::io::BufReader::new(file), |line| {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                return;
            }
            if let Ok(ev) = serde_json::from_str::<ChatEvent>(trimmed) {
                events.push(ev);
            }
        });
        events
    }

    fn restore_sessions(&self) {
        let Some(root) = self.sessions_dir() else {
            return;
        };
        let Ok(entries) = fs::read_dir(&root) else {
            return;
        };
        let chats_dir = self.chats_dir();
        let now = crate::quota::now_unix_secs() as u64;
        for entry in entries.flatten() {
            let dir = entry.path();
            let Ok(meta_text) = fs::read_to_string(dir.join("meta.json")) else {
                continue;
            };
            let Ok(mut meta) = serde_json::from_str::<SessionMeta>(&meta_text) else {
                continue;
            };
            if let Some(ended_at) = meta.ended_at
                && now.saturating_sub(ended_at) > 7 * 24 * 60 * 60
            {
                let _ = fs::remove_dir_all(&dir);
                continue;
            }
            let (history, history_truncated, chat_history) = if meta.mode == Mode::Chat {
                (
                    Vec::new(),
                    meta.history_truncated,
                    Self::load_chat_history(chats_dir.as_deref(), &meta.id),
                )
            } else {
                match fs::read(dir.join("pantalla.txt")) {
                    Ok(raw) if !raw.contains(&0) && std::str::from_utf8(&raw).is_ok() => {
                        let checksum = snapshot_sha256(&raw);
                        let valid = match (&meta.snapshot_version, &meta.snapshot_sha256) {
                            (_, None) => {
                                meta.snapshot_version = Some(SNAPSHOT_VERSION);
                                meta.snapshot_sha256 = Some(checksum.clone());
                                if let Ok(bytes) = serde_json::to_vec_pretty(&meta) {
                                    let _ = write_file_atomic(&dir.join("meta.json"), &bytes);
                                }
                                true
                            }
                            (Some(version), Some(expected))
                                if *version == SNAPSHOT_VERSION && expected == &checksum =>
                            {
                                true
                            }
                            _ => false,
                        };
                        if !valid {
                            (
                                UNREADABLE_HISTORY_NOTICE.as_bytes().to_vec(),
                                meta.history_truncated,
                                Vec::new(),
                            )
                        } else {
                            // Copias viejas guardaban el flujo crudo; dibujarlo lo deja legible en cualquier ancho.
                            let history = crate::session::render_terminal_history(
                                &raw,
                                crate::session::guess_history_cols(&raw),
                                50,
                            );
                            let truncated =
                                meta.history_truncated || history.len() > SESSION_HISTORY_LIMIT;
                            (history, truncated, Vec::new())
                        }
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                        (Vec::new(), meta.history_truncated, Vec::new())
                    }
                    Ok(_) | Err(_) => (
                        UNREADABLE_HISTORY_NOTICE.as_bytes().to_vec(),
                        meta.history_truncated,
                        Vec::new(),
                    ),
                }
            };
            let session = Session::restore(
                meta.id.clone(),
                meta.title,
                meta.cwd,
                meta.command,
                meta.created_at,
                meta.ended_at
                    .map(|_| SessionState::Exited {
                        code: meta.exit_code,
                    })
                    .unwrap_or(SessionState::Interrupted),
                meta.project_id,
                meta.account_id,
                meta.mode,
                meta.conversation_id,
                history,
                history_truncated,
                chat_history,
            );
            if let Some(agent) = meta.agent {
                session.set_agent(agent);
            }
            if let Ok(mut sessions) = self.sessions.write() {
                sessions.insert(meta.id, session);
            }
        }
        let _ = self.power_status();
    }

    fn persist_session(&self, session: &Session) {
        let Some(root) = self.sessions_dir() else {
            return;
        };
        let dir = root.join(&session.info().id);
        if fs::create_dir_all(&dir).is_err() {
            return;
        }
        let info = session.info();
        let (ended_at, exit_code) = match info.state {
            SessionState::Exited { code } => (Some(crate::quota::now_unix_secs() as u64), code),
            _ => (None, None),
        };
        let history = session.history_for_persistence();
        let (history, truncated) = if history.len() > SESSION_HISTORY_LIMIT {
            let start = history.len() - SESSION_HISTORY_LIMIT;
            let start = history[start..]
                .iter()
                .position(|b| *b == b'\n')
                .map(|p| start + p + 1)
                .unwrap_or(start);
            (history[start..].to_vec(), true)
        } else {
            (history, session.scrollback_full())
        };
        let meta = SessionMeta {
            id: info.id.clone(),
            title: info.title,
            command: info.command,
            cwd: info.cwd,
            mode: info.mode,
            project_id: info.project_id,
            account_id: info.account_id,
            conversation_id: info.conversation_id,
            agent: session.agent(),
            created_at: info.created_at,
            ended_at,
            exit_code,
            history_truncated: info.history_truncated,
            snapshot_version: Some(SNAPSHOT_VERSION),
            snapshot_sha256: Some(snapshot_sha256(&history)),
        };
        if let Some(opts) = session.chat_options() {
            if let Some(ref modes) = opts.modes {
                let _ = self.store.chat_prefs_set_mode(&info.id, &modes.current);
            }
            if let Some(ref model) = opts.model {
                let _ = self
                    .store
                    .chat_prefs_set_model(&info.id, &model.config_id, &model.current);
            }
            if let Some(ref effort) = opts.effort {
                let _ = self.store.chat_prefs_set_effort(&info.id, &effort.current);
            }
        }
        if let Ok(bytes) = serde_json::to_vec_pretty(&meta) {
            let _ = write_file_atomic(&dir.join("meta.json"), &bytes);
        }
        if truncated {
            if let Ok(bytes) = fs::read(dir.join("meta.json"))
                && let Ok(mut value) = serde_json::from_slice::<serde_json::Value>(&bytes)
            {
                value["history_truncated"] = serde_json::Value::Bool(true);
                if let Ok(updated) = serde_json::to_vec_pretty(&value) {
                    let _ = write_file_atomic(&dir.join("meta.json"), &updated);
                }
            }
        }
        let _ = write_file_atomic(&dir.join("pantalla.txt"), &history);
    }

    fn start_session_persistence(&self, session: &Arc<Session>) {
        let weak = Arc::downgrade(session);
        let manager = self.self_weak.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(5));
            loop {
                tick.tick().await;
                let Some(session) = weak.upgrade() else { break };
                let Some(manager) = manager.upgrade() else {
                    break;
                };
                if !session.persistence_enabled() {
                    break;
                }
                manager.persist_session(&session);
                if matches!(session.state(), SessionState::Exited { .. }) {
                    break;
                }
            }
        });
    }

    fn spawn_scheduled_loop(self: &Arc<Self>) {
        let mgr = Arc::clone(self);
        tokio::spawn(async move {
            mgr.process_scheduled().await;
            mgr.process_recurring().await;
            let mut tick = tokio::time::interval(Duration::from_secs(15));
            tick.tick().await;
            loop {
                tick.tick().await;
                mgr.process_scheduled().await;
                mgr.process_recurring().await;
            }
        });
    }

    pub async fn process_recurring(&self) {
        self.recurring_runner.tick().await;
    }

    async fn process_scheduled(&self) {
        let now = crate::quota::now_unix_secs();
        let rows = match self.store.scheduled_list(None) {
            Ok(v) => v,
            Err(_) => return,
        };
        for row in rows
            .into_iter()
            .filter(|r| r.state == "pending" && r.due_at <= now)
        {
            let Ok(session) = self.get(&row.session_id) else {
                let _ = self
                    .store
                    .scheduled_mark_missed(&row.id, "La sesión estaba cerrada.");
                continue;
            };
            let quota_account = serde_json::from_str::<serde_json::Value>(&row.trigger_json)
                .ok()
                .and_then(|trigger| trigger.get("quota_reset").cloned())
                .and_then(|reset| {
                    reset
                        .get("account_id")
                        .and_then(serde_json::Value::as_str)
                        .map(str::to_owned)
                })
                .or_else(|| session.info().account_id.clone());
            let quota = quota_account.as_deref().and_then(|id| self.quotas.get(id));
            if crate::scheduled::quota_reset_still_exhausted(&row.trigger_json, quota.as_ref(), now)
            {
                let _ = self.store.scheduled_mark_missed(
                    &row.id,
                    "La cuota sigue agotada. Revisá el agente y reprogramá el mensaje.",
                );
                self.scheduled_changed(&row.id);
                continue;
            }
            let status = match session.state() {
                SessionState::Idle => crate::scheduled::SessionStatus::Idle,
                SessionState::Starting | SessionState::Running | SessionState::Waiting => {
                    crate::scheduled::SessionStatus::Running
                }
                SessionState::Exited { .. } | SessionState::Interrupted => {
                    crate::scheduled::SessionStatus::Closed
                }
            };
            match crate::scheduled::decide(row.due_at, now, false, status) {
                crate::scheduled::Decision::Send => {
                    let text = expand_fake_arithmetic(&row.text);
                    let result = if session.info().mode == Mode::Chat {
                        session.chat_prompt(text).map(|_| ())
                    } else {
                        match session.send(&text, true).await {
                            Ok(Some(_)) => {
                                session.input(format!("{}\r", text).as_bytes()).map(|_| ())
                            }
                            Ok(None) => Ok(()),
                            Err(e) => Err(e),
                        }
                    };
                    if result.is_ok() {
                        let _ = self.store.scheduled_mark_sent(&row.id, now);
                    } else {
                        let _ = self
                            .store
                            .scheduled_mark_missed(&row.id, "No pude enviar el mensaje.");
                    }
                    self.scheduled_changed(&row.id);
                }
                crate::scheduled::Decision::Missed(reason) => {
                    let _ = self.store.scheduled_mark_missed(&row.id, reason);
                    self.scheduled_changed(&row.id);
                }
                crate::scheduled::Decision::Wait => {}
            }
        }
    }

    pub async fn scheduled_send_now(&self, id: &str) -> Result<(), RpcError> {
        let row = self
            .store
            .scheduled_get(id)
            .map_err(store_error_to_rpc)?
            .ok_or_else(|| RpcError {
                code: ERR_INVALID_PARAMS,
                message:
                    "No encontré ese mensaje programado. Actualizá la lista y volvé a intentar."
                        .into(),
            })?;
        let session = self.get(&row.session_id)?;
        if matches!(session.state(), SessionState::Exited { .. }) {
            return Err(RpcError {
                code: ERR_SESSION_EXITED,
                message: "La sesión ya terminó. Abrí una nueva y volvé a intentar.".into(),
            });
        }
        let text = expand_fake_arithmetic(&row.text);
        let result = if session.info().mode == Mode::Chat {
            session.chat_prompt(text).map(|_| ())
        } else {
            match session.send(&text, true).await {
                Ok(Some(_)) => session.input(format!("{}\r", text).as_bytes()).map(|_| ()),
                Ok(None) => Ok(()),
                Err(e) => Err(e),
            }
        };
        result.map_err(session_error_to_rpc)?;
        self.store
            .scheduled_mark_sent(id, crate::quota::now_unix_secs())
            .map_err(store_error_to_rpc)?;
        self.scheduled_changed(id);
        Ok(())
    }

    pub fn set_quota_out(&self, id: &str, out: pas_core::protocol::QuotaOut) {
        if let Ok(mut g) = self.quota_out.write() {
            g.insert(id.to_string(), out);
        }
        if self.auto_switch_account.load(Ordering::Acquire) {
            self.schedule_account_switch(id);
        }
    }

    pub fn cancel_account_switch(&self, session_id: &str) {
        if let Ok(mut pending) = self.account_switch_pending.lock() {
            pending.remove(session_id);
        }
    }

    fn schedule_account_switch(&self, session_id: &str) {
        let to = self.next_account_for_session(session_id);
        let Some(to) = to else { return };
        let Ok(mut pending) = self.account_switch_pending.lock() else {
            return;
        };
        if !pending.insert(session_id.to_string()) {
            return;
        }
        let from = self
            .get(session_id)
            .ok()
            .and_then(|s| s.info().account_id)
            .unwrap_or_default();
        let deadline_ms = crate::quota::now_unix_millis().saturating_add(5_000) as u64;
        let _ = self.events_tx.send(Notification::new(
            pas_core::protocol::EVENT_ACCOUNT_SWITCH_PENDING,
            json!({ "session_id": session_id, "from": from, "to": to, "deadline_ms": deadline_ms }),
        ));
        let Some(mgr) = self.self_weak.upgrade() else {
            return;
        };
        let session_id = session_id.to_string();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let should_run = mgr
                .account_switch_pending
                .lock()
                .ok()
                .is_some_and(|p| p.contains(&session_id));
            if !should_run {
                return;
            }
            if let Ok(mut pending) = mgr.account_switch_pending.lock() {
                pending.remove(&session_id);
            }
            match mgr.switch_account(&session_id, &to).await {
                Ok(_) => {}
                Err(error) => {
                    let _ = mgr.events_tx.send(Notification::new(
                        pas_core::protocol::EVENT_ACCOUNT_SWITCH_FAILED,
                        json!({ "session_id": session_id, "reason": error.message }),
                    ));
                }
            }
        });
    }
    pub fn quota_out(&self, id: &str) -> Option<pas_core::protocol::QuotaOut> {
        self.quota_out.read().ok().and_then(|g| g.get(id).cloned())
    }

    pub fn next_account_for_session(&self, session_id: &str) -> Option<String> {
        let session = self.get(session_id).ok()?;
        let info = session.info();
        let agent = session.agent().or_else(|| {
            info.command
                .first()
                .and_then(|command| Path::new(command).file_name())
                .and_then(|name| name.to_str())
                .and_then(AgentKind::parse)
        })?;
        let current = info.account_id.as_deref()?;
        let accounts = self.store.list_accounts().ok()?;
        let persisted = self.store.account_order(agent).ok()?;
        let mut order = persisted;
        for account in accounts.iter().filter(|account| account.agent == agent) {
            if !order.iter().any(|id| id == &account.id) {
                order.push(account.id.clone());
            }
        }
        let used_guard = self.account_switch_used.lock().ok()?;
        let used = used_guard.get(session_id).cloned().unwrap_or_default();
        let used_refs: Vec<&str> = used.iter().map(String::as_str).collect();
        let order_refs: Vec<&str> = order.iter().map(String::as_str).collect();
        let quotas = self.list_quotas().ok()?;
        let quota_values: Vec<(String, pas_core::protocol::Quota)> = quotas
            .into_iter()
            .filter_map(|item| item.quota.map(|quota| (item.account_id, quota)))
            .collect();
        let quota_refs: Vec<(&str, pas_core::protocol::Quota)> = quota_values
            .iter()
            .map(|(id, quota)| (id.as_str(), quota.clone()))
            .collect();
        crate::account_switch::next_account(
            &accounts,
            agent,
            current,
            &order_refs,
            &used_refs,
            &quota_refs,
        )
    }

    pub async fn switch_account(
        &self,
        session_id: &str,
        account_id: &str,
    ) -> Result<Arc<Session>, RpcError> {
        let old = self.get(session_id)?;
        let old_info = old.info();
        if self.quota_out(session_id).is_none() {
            return Err(RpcError { code: ERR_INVALID_PARAMS, message: "La sesión todavía no agotó la cuota. Esperá el aviso de cuota y volvé a intentar.".into() });
        }
        let account = self
            .store
            .get_account(account_id)
            .map_err(store_error_to_rpc)?;
        let agent = old.agent().or_else(|| {
            old_info
                .command
                .first()
                .and_then(|c| Path::new(c).file_name())
                .and_then(|n| n.to_str())
                .and_then(AgentKind::parse)
        });
        if Some(account.agent) != agent {
            return Err(RpcError { code: ERR_INVALID_PARAMS, message: "La cuenta elegida no pertenece al mismo agente. Elegí otra cuenta del agente de esta sesión.".into() });
        }
        // La conversación no puede tener dos agentes vivos a la vez: cerrá y
        // esperá el proceso anterior antes de lanzar el nuevo.
        old.kill_async().await;
        let session = self.resume_session(session_id, Some(account_id))?;
        if let Ok(mut used) = self.account_switch_used.lock() {
            let chain = used.remove(session_id).unwrap_or_default();
            let mut chain = chain;
            if let Some(current) = old_info.account_id {
                chain.insert(current);
            }
            chain.insert(account_id.to_string());
            used.insert(session.info().id.clone(), chain);
        }
        let _ = session
            .wait(pas_core::protocol::WaitUntil::Idle, Duration::from_secs(60))
            .await;
        if session.info().mode == pas_core::protocol::Mode::Chat {
            session
                .chat_prompt("Seguí con lo que estabas haciendo.".to_string())
                .map_err(session_error_to_rpc)?;
        } else {
            session
                .send("Seguí con lo que estabas haciendo.", true)
                .await
                .map_err(session_error_to_rpc)?;
        }
        let _ = self.events_tx.send(Notification::new(
            pas_core::protocol::EVENT_ACCOUNT_SWITCH_DONE,
            json!({ "session_id": session_id, "account": account_id, "new_session_id": session.info().id }),
        ));
        Ok(session)
    }

    fn terminal_settings_path() -> Option<PathBuf> {
        if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty()) {
            return Some(PathBuf::from(xdg).join("pas").join("terminal.json"));
        }
        std::env::var_os("HOME").filter(|v| !v.is_empty()).map(|h| {
            PathBuf::from(h)
                .join(".config")
                .join("pas")
                .join("terminal.json")
        })
    }

    fn load_terminal_settings() -> crate::termimport::TermCfg {
        let Some(path) = Self::terminal_settings_path() else {
            return crate::termimport::TermCfg::default();
        };
        let Ok(raw) = std::fs::read_to_string(path) else {
            return crate::termimport::TermCfg::default();
        };
        serde_json::from_str(&raw).unwrap_or_else(|_| crate::termimport::TermCfg::default())
    }

    fn save_terminal_settings(cfg: &crate::termimport::TermCfg) -> Result<(), RpcError> {
        let Some(path) = Self::terminal_settings_path() else {
            return Ok(());
        };
        let bytes = serde_json::to_vec_pretty(cfg).map_err(|e| RpcError {
            code: ERR_INVALID_PARAMS,
            message: format!("No se pudo serializar la configuración de terminal: {e}"),
        })?;
        crate::jsonl::atomic_write_file(&path, &bytes).map_err(|e| RpcError {
            code: ERR_INVALID_PARAMS,
            message: format!("No se pudo guardar {}: {e}", path.display()),
        })?;
        Ok(())
    }

    pub fn terminal_settings(&self) -> crate::termimport::TermCfg {
        self.terminal_settings
            .read()
            .expect("terminal_settings lock poisoned")
            .clone()
    }

    pub fn terminal_import_preview(&self) -> Option<crate::termimport::TermPreview> {
        let home = std::env::var_os("HOME").map(PathBuf::from)?;
        let xdg = std::env::var_os("XDG_CONFIG_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);
        let current = self.terminal_settings();
        crate::termimport::preview_from_env(
            &home,
            xdg.as_deref(),
            None,
            &current,
            Path::new("fc-list"),
        )
    }

    pub fn terminal_import_apply(
        &self,
        with_colors: bool,
    ) -> Result<crate::termimport::TermCfg, RpcError> {
        let preview = self.terminal_import_preview().ok_or_else(|| RpcError {
            code: ERR_INVALID_PARAMS,
            message: "No se encontró configuración de Ghostty, kitty ni Alacritty.".into(),
        })?;
        let mut guard = self
            .terminal_settings
            .write()
            .expect("terminal_settings lock poisoned");
        let inc = &preview.parsed;
        if let Some(f) = &inc.font_family {
            guard.font_family = Some(f.clone());
        }
        if let Some(s) = inc.font_size {
            guard.font_size = Some(s);
        }
        if let Some(lh) = inc.line_height {
            guard.line_height = Some(lh);
        }
        if let Some(cs) = inc.cursor_style {
            guard.cursor_style = Some(cs);
        }
        if let Some(cb) = inc.cursor_blink {
            guard.cursor_blink = Some(cb);
        }
        if let Some(px) = inc.padding_x {
            guard.padding_x = Some(px);
        }
        if let Some(sb) = inc.scrollback {
            guard.scrollback = Some(sb);
        }
        if with_colors {
            guard.theme_name = preview.palette_label.clone();
            guard.palette = inc.palette.clone();
        }
        Self::save_terminal_settings(&guard)?;
        Ok(guard.clone())
    }

    pub fn agents_versions(&self) -> Vec<crate::agents_version::AgentVersionInfo> {
        let mut counts = [0usize; 3];
        {
            let sessions = self.sessions.read().expect("sessions lock poisoned");
            for s in sessions.values() {
                let info = s.info();
                if info.kind == SessionKind::Quick
                    || matches!(info.state, SessionState::Exited { .. })
                {
                    continue;
                }
                let cmd0 = info
                    .command
                    .first()
                    .and_then(|c| Path::new(c).file_name())
                    .and_then(|n| n.to_str())
                    .unwrap_or("");
                if cmd0.contains("claude") {
                    counts[0] += 1;
                } else if cmd0.contains("codex") {
                    counts[1] += 1;
                } else if cmd0 == "agy" {
                    counts[2] += 1;
                }
            }
        }
        let open_counts = [
            (AgentKind::Claude, counts[0]),
            (AgentKind::Codex, counts[1]),
            (AgentKind::Agy, counts[2]),
        ];
        crate::agents_version::read_versions(
            &crate::agents_version::AgentBins::default(),
            &open_counts,
        )
    }

    pub async fn agents_update(
        &self,
        agent: AgentKind,
    ) -> crate::agents_version::AgentUpdateResult {
        let bins = crate::agents_version::AgentBins::default();
        let events_tx = self.events_tx.clone();
        crate::agents_version::run_agent_update(
            agent,
            bins.for_agent(agent),
            crate::agents_version::UPDATE_TIMEOUT,
            move |line| {
                let _ = events_tx.send(Notification::new(
                    EVENT_AGENTS_UPDATE_OUTPUT,
                    json!(AgentsUpdateOutputEvent { agent, line }),
                ));
            },
        )
        .await
    }

    fn keybindings_path() -> Option<PathBuf> {
        if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty()) {
            return Some(PathBuf::from(xdg).join("pas").join("keybindings.json"));
        }
        std::env::var_os("HOME").filter(|v| !v.is_empty()).map(|h| {
            PathBuf::from(h)
                .join(".config")
                .join("pas")
                .join("keybindings.json")
        })
    }

    pub fn read_keybindings(&self) -> KeybindingsReadResult {
        let json = Self::keybindings_path().and_then(|p| std::fs::read_to_string(p).ok());
        KeybindingsReadResult { json }
    }

    pub fn write_keybindings(&self, json: &str) -> Result<(), RpcError> {
        let Some(path) = Self::keybindings_path() else {
            return Ok(());
        };
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| RpcError {
                code: ERR_INVALID_PARAMS,
                message: format!("No se pudo crear {}: {e}", parent.display()),
            })?;
        }
        let tmp = path.with_extension("json.tmp");
        let mut f = std::fs::File::create(&tmp).map_err(|e| RpcError {
            code: ERR_INVALID_PARAMS,
            message: format!("No se pudo escribir {}: {e}", tmp.display()),
        })?;
        use std::io::Write;
        f.write_all(json.as_bytes())
            .and_then(|_| f.sync_all())
            .map_err(|e| RpcError {
                code: ERR_INVALID_PARAMS,
                message: format!("No se pudo sincronizar {}: {e}", tmp.display()),
            })?;
        std::fs::rename(&tmp, &path).map_err(|e| RpcError {
            code: ERR_INVALID_PARAMS,
            message: format!("No se pudo guardar {}: {e}", path.display()),
        })?;
        Ok(())
    }

    pub fn rename_session(
        &self,
        id_or_title: &str,
        new_title: &str,
    ) -> Result<SessionInfo, RpcError> {
        let trimmed = new_title.trim();
        if trimmed.is_empty() {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: "Escribí un nombre para la sesión.".into(),
            });
        }
        let session = self.get(id_or_title)?;
        session.rename_by_user(trimmed.to_string());
        // A rename is user-authored durable state. Persist it before replying so
        // an immediate pasd restart cannot restore the previous title.
        self.persist_session(&session);
        Ok(session.info())
    }

    fn collect_project_ports(
        &self,
        project_id: &str,
    ) -> Result<
        (
            crate::ports::PortCfg,
            Vec<crate::ports::watch::PlacePortsSnapshot>,
        ),
        RpcError,
    > {
        let project = self
            .store
            .get_project(project_id)
            .map_err(store_error_to_rpc)?;
        let cfg = self
            .store
            .get_port_cfg(project_id)
            .map_err(store_error_to_rpc)?;
        let worktrees = self
            .store
            .list_worktrees(project_id)
            .map_err(store_error_to_rpc)?;

        let mut places = vec![crate::ports::listen::PlaceDef {
            place: crate::ports::listen::PlaceKey {
                project_id: project.id.clone(),
                worktree_id: None,
                index: 0,
            },
            path: project.path.clone(),
        }];
        for wt in &worktrees {
            places.push(crate::ports::listen::PlaceDef {
                place: crate::ports::listen::PlaceKey {
                    project_id: project.id.clone(),
                    worktree_id: Some(wt.id.clone()),
                    index: wt.place_index,
                },
                path: wt.path.clone(),
            });
        }

        let mut session_pids: HashMap<u32, crate::ports::listen::PlaceKey> = HashMap::new();
        {
            let sessions = self.sessions.read().expect("sessions lock poisoned");
            for s in sessions.values() {
                let info = s.info();
                if info.project_id.as_deref() != Some(project_id) {
                    continue;
                }
                if let Some(pid) = s.pid() {
                    let place = if let Some(p) = s.place() {
                        crate::ports::listen::PlaceKey {
                            project_id: p.project_id.clone(),
                            worktree_id: p.worktree_id.clone(),
                            index: p.index,
                        }
                    } else if let Some(ref wt) = info.worktree {
                        crate::ports::listen::PlaceKey {
                            project_id: project.id.clone(),
                            worktree_id: Some(wt.id.clone()),
                            index: wt.place_index,
                        }
                    } else {
                        crate::ports::listen::PlaceKey {
                            project_id: project.id.clone(),
                            worktree_id: None,
                            index: 0,
                        }
                    };
                    session_pids.insert(pid, place);
                }
            }
        }

        let root = crate::ports::listen::ProcRoot::default();
        let uid = unsafe { libc::getuid() };
        let listeners = crate::ports::listen::scan_listening(&root, uid);
        let rows = crate::proctree::snapshot(&root.0).unwrap_or_default();
        let proc_parents: HashMap<u32, u32> = rows.into_iter().map(|r| (r.pid, r.ppid)).collect();
        let mut attributed = crate::ports::listen::attribute(
            &root,
            &listeners,
            &places,
            cfg,
            &session_pids,
            &proc_parents,
        );

        let snapshots = places
            .into_iter()
            .map(|p| {
                let listening = attributed.remove(&p.place).unwrap_or_default();
                let blk = crate::ports::block(cfg, p.place.index);
                crate::ports::watch::PlacePortsSnapshot {
                    place: p.place,
                    block: blk,
                    listening,
                }
            })
            .collect();

        Ok((cfg, snapshots))
    }

    pub fn ports_get(&self, project_id: &str) -> Result<serde_json::Value, RpcError> {
        let (cfg, places) = self.collect_project_ports(project_id)?;
        Ok(json!({
            "base": cfg.base,
            "size": cfg.size,
            "places": places,
        }))
    }

    pub fn ports_set(
        &self,
        project_id: &str,
        base: u16,
        size: u16,
    ) -> Result<serde_json::Value, RpcError> {
        let cfg = crate::ports::PortCfg { base, size };
        crate::ports::validate(cfg).map_err(|e| RpcError {
            code: ERR_INVALID_PARAMS,
            message: e.to_string(),
        })?;
        self.store
            .set_port_cfg(project_id, cfg)
            .map_err(store_error_to_rpc)?;
        self.ports_get(project_id)
    }

    pub fn ports_watch(&self, project_id: &str) -> Result<u64, RpcError> {
        let _ = self
            .store
            .get_project(project_id)
            .map_err(store_error_to_rpc)?;
        let was_empty = self.ports_watchers.watcher_count() == 0;
        let id = self.ports_watchers.add_watcher(project_id.to_string());
        if was_empty
            && let Some(mgr) = self.self_weak.upgrade()
            && let Ok(handle) = tokio::runtime::Handle::try_current()
        {
            handle.spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    if mgr.ports_watchers.watcher_count() == 0 {
                        break;
                    }
                    for proj_id in mgr.ports_watchers.watched_projects() {
                        if let Ok((_, places)) = mgr.collect_project_ports(&proj_id)
                            && let Some(ev) = mgr.ports_watchers.diff_and_update(&proj_id, places)
                        {
                            let _ = mgr.events_tx.send(Notification::new(
                                pas_core::protocol::EVENT_PORTS_CHANGED,
                                json!(ev),
                            ));
                        }
                    }
                }
            });
        }
        Ok(id)
    }

    pub fn ports_unwatch(&self, watcher_id: u64) {
        self.ports_watchers.remove_watcher(watcher_id);
    }

    pub fn apply_auto_title(&self, id_or_title: &str, auto_title: &str) -> bool {
        let trimmed = auto_title.trim();
        if trimmed.is_empty() {
            return false;
        }
        let Ok(session) = self.get(id_or_title) else {
            return false;
        };
        session.set_auto_title(trimmed.to_string())
    }

    pub fn set_quick_shell(&self, cmd: Vec<String>) {
        *self
            .quick_shell_override
            .write()
            .expect("quick_shell_override lock poisoned") = Some(cmd);
    }

    fn resolve_quick_shell(&self) -> Vec<String> {
        if let Some(cmd) = self
            .quick_shell_override
            .read()
            .expect("quick_shell_override lock poisoned")
            .clone()
            && !cmd.is_empty()
        {
            return cmd;
        }
        let shell = std::env::var("SHELL")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "bash".to_string());
        vec![shell, "-l".to_string()]
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    fn separate_worktree_history_enabled(&self) -> bool {
        Config::default_path()
            .and_then(|path| crate::config::read_general(&path).ok())
            .map(|settings| settings.separate_worktree_history)
            .unwrap_or(self.config.separate_worktree_history)
    }

    pub fn launcher(&self) -> &dyn Launcher {
        self.launcher.as_ref()
    }

    pub fn open_env(&self) -> &OpenEnv {
        &self.open_env
    }

    pub fn allowed_open_roots(&self) -> Vec<PathBuf> {
        let mut roots = Vec::new();
        if let Some(path) = Config::default_path() {
            if let Some(parent) = path.parent() {
                roots.push(parent.to_path_buf());
            }
        }
        if let Ok(projects) = self.store.list_projects() {
            for p in projects {
                if let Ok(wts) = self.store.list_worktrees(&p.id) {
                    for wt in wts {
                        roots.push(wt.path);
                    }
                }
                roots.push(p.path);
            }
        }
        for s in self.list() {
            roots.push(s.cwd);
        }
        roots
    }

    pub fn acp_status(&self) -> Vec<AcpAdapterStatus> {
        acp::status(&self.acp_env)
    }

    pub async fn acp_install(&self, agent: AgentKind) -> Result<AcpAdapterStatus, RpcError> {
        acp::install(agent, &self.acp_env)
            .await
            .map_err(acp_error_to_rpc)
    }

    pub fn set_quota_warn_percent(&self, percent: f32) {
        self.quotas.set_warn_percent(percent);
    }

    pub fn set_general_settings(&self, settings: &crate::config::GeneralSettings) {
        self.auto_switch_account
            .store(settings.auto_switch_account, Ordering::Release);
        let mut power = self.power.lock().expect("power lock poisoned");
        power.set_mode(settings.keep_awake, self.working_count());
    }

    fn working_count(&self) -> usize {
        self.sessions
            .read()
            .expect("sessions lock poisoned")
            .values()
            .filter(|session| {
                session.session_kind() != SessionKind::Quick
                    && session.info().presence == pas_core::protocol::PresenceState::Working
            })
            .count()
    }

    pub fn power_status(&self) -> pas_core::protocol::PowerStatus {
        let working_count = self.working_count();
        let mut power = self.power.lock().expect("power lock poisoned");
        let status = power.status(working_count);
        let mut last = self.power_last.lock().expect("power state lock poisoned");
        if last.replace((status.active, status.working_count))
            != Some((status.active, status.working_count))
        {
            let _ = self.events_tx.send(Notification::new(
                EVENT_POWER_CHANGED,
                serde_json::json!({
                    "mode": match status.mode {
                        KeepAwakeMode::Never => "never",
                        KeepAwakeMode::Working => "working",
                        KeepAwakeMode::Always => "always",
                    },
                    "active": status.active,
                    "working_count": status.working_count,
                    "available": status.available,
                }),
            ));
        }
        pas_core::protocol::PowerStatus {
            mode: match status.mode {
                KeepAwakeMode::Never => "never",
                KeepAwakeMode::Working => "working",
                KeepAwakeMode::Always => "always",
            }
            .into(),
            active: status.active,
            working_count: status.working_count,
            available: status.available,
        }
    }

    pub fn remove_account_quota(&self, account_id: &str) {
        self.quotas.remove(account_id);
        self.quota_service.remove(account_id);
        if let Ok(mut backoffs) = self.claude_usage_backoff.lock() {
            backoffs.remove(account_id);
        }
    }

    pub fn quota_refresh_state(
        &self,
        account_id: Option<&str>,
    ) -> Result<Vec<AccountQuotaRefreshState>, StoreError> {
        let accounts = self.store.list_accounts()?;
        let now_instant = tokio::time::Instant::now();
        let now_unix = self.clock.now_unix();
        Ok(accounts
            .into_iter()
            .filter(|acc| account_id.is_none_or(|wanted| acc.id == wanted))
            .map(|acc| {
                self.quota_service
                    .account_state(&acc.id, now_instant, now_unix)
            })
            .collect())
    }

    pub fn list_quotas(&self) -> Result<Vec<AccountQuota>, StoreError> {
        let accounts = self.store.list_accounts()?;
        Ok(accounts
            .into_iter()
            .map(|acc| {
                let quota = self.quotas.get(&acc.id);
                let updated_at = quota.as_ref().map(|q| q.updated_at);
                AccountQuota {
                    account_id: acc.id,
                    quota,
                    updated_at,
                }
            })
            .collect())
    }

    pub fn report_quota(&self, params: QuotaReportParams) {
        if let Some(session_id) = params.session_id.as_deref()
            && let Ok(session) = self.get(session_id)
        {
            let model = params
                .payload
                .get("model")
                .and_then(|m| m.get("display_name"))
                .and_then(|v| v.as_str())
                .map(str::to_owned);
            session.set_model(model);
        }
        let Some(account_id) = self.resolve_quota_account(&params) else {
            return;
        };
        let now = quota::now_unix_secs();
        let Some(parsed) = quota::parse_report(params.agent, &params.payload, now) else {
            return;
        };
        let update = self.quotas.record(&account_id, parsed);
        self.quota_service
            .record_reported(&account_id, "statusline");
        self.persist_quotas();
        self.emit_quota_update(update);
    }

    pub fn poll_codex_quotas(&self) {
        let Ok(accounts) = self.store.list_accounts() else {
            return;
        };
        let now = self.clock.now_unix();
        let refresh_now = Instant::now();
        let next_poll =
            now.saturating_add(self.current_quota_poll_interval(refresh_now).as_secs() as i64);
        for acc in accounts {
            if acc.agent != AgentKind::Codex {
                continue;
            }
            if !self
                .quota_service
                .refresh_account_allowed(&acc.id, refresh_now.into())
            {
                continue;
            }
            let (update, found) =
                self.quotas
                    .poll_codex_account_with_status(&acc.id, &acc.config_dir, now);
            self.persist_quotas();
            self.emit_quota_update(update);
            self.quota_service.record_success_at(
                &acc.id,
                found.then_some("rollout"),
                Some(next_poll),
            );
        }
    }

    pub fn set_claude_usage_url(&self, url: &str) {
        if let Ok(mut current) = self.claude_usage_url.write() {
            *current = url.to_string();
        }
    }

    pub fn set_agy_usage_bin(&self, bin: impl AsRef<Path>) {
        if let Ok(mut current) = self.agy_usage_bin.write() {
            *current = bin.as_ref().to_path_buf();
        }
    }

    pub fn set_agy_usage_timeout(&self, timeout: Duration) {
        if let Ok(mut current) = self.agy_usage_timeout.write() {
            *current = timeout;
        }
    }

    async fn poll_claude_quotas(&self) {
        self.poll_claude_quotas_at(Instant::now()).await;
    }

    async fn poll_claude_quotas_at(&self, now: Instant) {
        let Ok(accounts) = self.store.list_accounts() else {
            return;
        };
        let url = self
            .claude_usage_url
            .read()
            .map(|value| value.clone())
            .unwrap_or_else(|_| CLAUDE_USAGE_URL.to_string());
        let client = match reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
        {
            Ok(client) => client,
            Err(_) => return,
        };
        let claude_interval = if self
            .focus
            .lock()
            .map(|focus| focus.is_active(now))
            .unwrap_or(false)
        {
            CLAUDE_POLL_INTERVAL
        } else {
            CLAUDE_IDLE_POLL_INTERVAL
        };
        let now_unix = self.clock.now_unix();
        let next_poll = now_unix.saturating_add(claude_interval.as_secs() as i64);
        for account in accounts
            .into_iter()
            .filter(|account| account.agent == AgentKind::Claude)
        {
            if !self
                .quota_service
                .refresh_account_allowed(&account.id, now.into())
            {
                continue;
            }
            let credentials = account.config_dir.join(".credentials.json");
            let mtime = fs::metadata(&credentials)
                .and_then(|metadata| metadata.modified())
                .ok();
            let blocked = self
                .claude_usage_backoff
                .lock()
                .ok()
                .and_then(|backoffs| {
                    backoffs.get(&account.id).and_then(|backoff| {
                        backoff
                            .retry_at
                            .filter(|retry_at| *retry_at > now)
                            .map(|_| ())
                            .or_else(|| {
                                backoff
                                    .credentials_mtime
                                    .and_then(|old| (mtime == Some(old)).then_some(()))
                            })
                    })
                })
                .is_some();
            if blocked {
                tracing::info!(account = %account.id, "uso de Claude en espera (backoff, Retry-After o token rechazado)");
                continue;
            }
            let Some(token) = quota::read_claude_oauth_token(&account.config_dir) else {
                continue;
            };
            let response = client
                .get(&url)
                .bearer_auth(&token)
                .header("anthropic-beta", "oauth-2025-04-20")
                .header(reqwest::header::USER_AGENT, "claude-code/2.1.0")
                .send()
                .await;
            // Solo cuenta y código HTTP: el token nunca va al log.
            match &response {
                Ok(r) => {
                    tracing::info!(account = %account.id, status = r.status().as_u16(), "uso de Claude consultado")
                }
                Err(err) => {
                    tracing::warn!(account = %account.id, timeout = err.is_timeout(), connect = err.is_connect(), "uso de Claude sin respuesta")
                }
            }
            match response {
                Ok(response) if response.status().is_success() => {
                    let parsed = response
                        .json::<serde_json::Value>()
                        .await
                        .ok()
                        .and_then(|body| quota::parse_claude_oauth_usage(&body, now_unix));
                    if let Some(parsed) = parsed {
                        let update = self.quotas.record(&account.id, parsed);
                        self.persist_quotas();
                        self.emit_quota_update(update);
                        self.quota_service.record_success_at(
                            &account.id,
                            Some("oauth"),
                            Some(next_poll),
                        );
                        if let Ok(mut backoffs) = self.claude_usage_backoff.lock() {
                            backoffs.remove(&account.id);
                        }
                    } else {
                        self.quota_service.record_failure_at(
                            &account.id,
                            now.into(),
                            now_unix,
                            Some("Anthropic devolvió datos inválidos. Esperá al próximo reintento o revisá tu sesión.".into()),
                        );
                        self.record_claude_failure_backoff(&account.id, now);
                    }
                }
                Ok(response) if response.status().as_u16() == 429 => {
                    let header = response
                        .headers()
                        .get("retry-after")
                        .and_then(|value| value.to_str().ok());
                    let delay =
                        parse_retry_after(header, now_unix).unwrap_or(CLAUDE_DEFAULT_RETRY_AFTER);
                    self.quota_service.record_retry_after_at(
                        &account.id,
                        now.into(),
                        now_unix,
                        delay,
                        "retry-after",
                        Some("Límite de consultas de Claude (429). Esperá hasta la próxima consulta.".into()),
                    );
                    let retry_at = now
                        .checked_add(delay)
                        .or_else(|| now.checked_add(CLAUDE_DEFAULT_RETRY_AFTER));
                    if let Ok(mut backoffs) = self.claude_usage_backoff.lock() {
                        backoffs.insert(
                            account.id.clone(),
                            ClaudeUsageBackoff {
                                retry_at,
                                credentials_mtime: None,
                                consecutive_failures: 0,
                            },
                        );
                    }
                }
                Ok(response) if matches!(response.status().as_u16(), 401 | 403) => {
                    let status = response.status().as_u16();
                    let body = response.text().await.unwrap_or_default();
                    tracing::warn!(account = %account.id, status, motivo = %body.chars().take(300).collect::<String>(), "Anthropic rechazó la consulta de uso");
                    self.quota_service.record_error_without_backoff(
                        &account.id,
                        format!("Anthropic rechazó la sesión ({status}). Volvé a iniciar sesión y tocá Actualizar."),
                    );
                    if let Ok(mut backoffs) = self.claude_usage_backoff.lock() {
                        backoffs.insert(
                            account.id.clone(),
                            ClaudeUsageBackoff {
                                retry_at: None,
                                credentials_mtime: mtime,
                                consecutive_failures: 0,
                            },
                        );
                    }
                }
                Ok(response) => {
                    let status = response.status().as_u16();
                    self.quota_service.record_failure_at(
                        &account.id,
                        now.into(),
                        now_unix,
                        Some(format!(
                            "Anthropic respondió {status}. Se reintentará automáticamente."
                        )),
                    );
                    self.record_claude_failure_backoff(&account.id, now);
                }
                Err(err) => {
                    let msg = if err.is_timeout() {
                        "Se agotó el tiempo al consultar Claude. Revisá tu conexión."
                    } else {
                        "No se pudo conectar con Anthropic. Revisá tu conexión."
                    };
                    self.quota_service.record_failure_at(
                        &account.id,
                        now.into(),
                        now_unix,
                        Some(msg.to_string()),
                    );
                    self.record_claude_failure_backoff(&account.id, now);
                }
            }
        }
    }

    fn record_claude_failure_backoff(&self, account_id: &str, now: Instant) {
        if let Ok(mut backoffs) = self.claude_usage_backoff.lock() {
            let entry = backoffs.entry(account_id.to_string()).or_default();
            entry.consecutive_failures = entry.consecutive_failures.saturating_add(1);
            entry.credentials_mtime = None;
            entry.retry_at = Some(now + claude_backoff_duration(entry.consecutive_failures));
        }
    }

    fn persist_quotas(&self) {
        if let Some(path) = self
            .accounts_dir
            .as_deref()
            .and_then(Path::parent)
            .map(|p| p.join("quota.json"))
        {
            self.quotas.save_file(&path);
        }
    }

    pub fn spawn_quota_poller(self: &Arc<Self>, _interval: Duration) -> JoinHandle<()> {
        let mgr = Arc::clone(self);
        tokio::spawn(async move {
            let mut last_codex = Instant::now();
            let mut last_claude = Instant::now();
            loop {
                let now = Instant::now();
                let codex_due = mgr
                    .current_quota_poll_interval(now)
                    .saturating_sub(now.saturating_duration_since(last_codex));
                let claude_interval = if mgr
                    .focus
                    .lock()
                    .map(|focus| focus.is_active(now))
                    .unwrap_or(false)
                {
                    CLAUDE_POLL_INTERVAL
                } else {
                    CLAUDE_IDLE_POLL_INTERVAL
                };
                let claude_due =
                    claude_interval.saturating_sub(now.saturating_duration_since(last_claude));
                tokio::select! {
                    _ = tokio::time::sleep(codex_due.min(claude_due)) => {
                        let now = Instant::now();
                        if now.saturating_duration_since(last_codex) >= mgr.current_quota_poll_interval(now) {
                            last_codex = now;
                            let mgr_clone = Arc::clone(&mgr);
                            let _ = tokio::task::spawn_blocking(move || mgr_clone.poll_codex_quotas()).await;
                        }
                        if now.saturating_duration_since(last_claude) >= if mgr.focus.lock().map(|focus| focus.is_active(now)).unwrap_or(false) { CLAUDE_POLL_INTERVAL } else { CLAUDE_IDLE_POLL_INTERVAL } {
                            last_claude = now;
                            mgr.poll_claude_quotas().await;
                        }
                    }
                    _ = mgr.quota_wake.notified() => {
                        continue;
                    }
                }
            }
        })
    }

    pub fn current_quota_poll_interval(&self, now: Instant) -> Duration {
        let active = self.focus.lock().map(|f| f.is_active(now)).unwrap_or(false);
        if active {
            CODEX_POLL_INTERVAL
        } else {
            CODEX_IDLE_POLL_INTERVAL
        }
    }

    pub fn init_dbus_check(&self, checker: Arc<dyn Fn() -> bool + Send + Sync>) {
        let available = checker();
        *self
            .dbus_checker
            .write()
            .expect("dbus_checker lock poisoned") = checker;
        self.dbus_available.store(available, Ordering::Release);
        if let Ok(mut last) = self.last_dbus_check.lock() {
            *last = Some(Instant::now());
        }
    }

    pub fn notify_status(&self) -> NotifyStatusResult {
        NotifyStatusResult {
            available: self.dbus_available.load(Ordering::Acquire),
        }
    }

    pub fn set_gui_focus(&self, params: GuiFocusParams) {
        let now = Instant::now();
        if let Ok(mut focus) = self.focus.lock() {
            focus.report(params.focused, params.session_id, now);
        }
        if params.focused {
            self.quota_wake.notify_one();
        }
        if !self.dbus_available.load(Ordering::Acquire) {
            let should_retry = self
                .last_dbus_check
                .lock()
                .ok()
                .map(|mut last| {
                    let due = last.is_none_or(|t| {
                        now.saturating_duration_since(t) >= Duration::from_secs(60)
                    });
                    if due {
                        *last = Some(now);
                    }
                    due
                })
                .unwrap_or(false);
            if should_retry {
                let checker = self
                    .dbus_checker
                    .read()
                    .expect("dbus_checker lock poisoned")
                    .clone();
                self.dbus_available.store(checker(), Ordering::Release);
            }
        }
    }

    pub async fn refresh_quotas(&self) -> bool {
        self.quota_service
            .refresh(tokio::time::Instant::now(), || async {
                self.poll_claude_quotas().await;
                tokio::task::block_in_place(|| self.poll_codex_quotas());
            })
            .await
    }

    async fn poll_agy_quotas(&self) -> Vec<QuotaAccountError> {
        let Ok(accounts) = self.store.list_accounts() else {
            return Vec::new();
        };
        let now_instant = tokio::time::Instant::now();
        let agy_accounts: Vec<_> = accounts
            .into_iter()
            .filter(|account| {
                account.agent == AgentKind::Agy
                    && self
                        .quota_service
                        .refresh_account_allowed(&account.id, now_instant)
            })
            .collect();
        if agy_accounts.is_empty() {
            return Vec::new();
        }
        let bin = self
            .agy_usage_bin
            .read()
            .map(|b| b.clone())
            .unwrap_or_else(|_| PathBuf::from("agy"));
        let timeout = self
            .agy_usage_timeout
            .read()
            .map(|t| *t)
            .unwrap_or(quota::AGY_USAGE_TIMEOUT);

        let mut set = tokio::task::JoinSet::new();
        for account in agy_accounts {
            let bin = bin.clone();
            let now_unix = self.clock.now_unix();
            set.spawn(async move {
                let res =
                    quota::fetch_agy_usage(&bin, &account.config_dir, now_unix, timeout).await;
                (account, res)
            });
        }

        let mut errors = Vec::new();
        while let Some(joined) = set.join_next().await {
            let Ok((account, res)) = joined else {
                continue;
            };
            match res {
                Ok(parsed) => {
                    let update = self.quotas.record(&account.id, parsed);
                    self.persist_quotas();
                    self.emit_quota_update(update);
                    self.quota_service
                        .record_success_at(&account.id, Some("manual"), None);
                }
                Err(message) => {
                    tracing::warn!(account = %account.id, error = %message, "falló consulta de uso de agy");
                    self.quota_service.record_failure_at(
                        &account.id,
                        tokio::time::Instant::now(),
                        self.clock.now_unix(),
                        Some(message.clone()),
                    );
                    errors.push(QuotaAccountError {
                        account_id: account.id,
                        account_name: account.name,
                        message,
                    });
                }
            }
        }
        errors
    }

    pub async fn refresh_quotas_now(&self) -> QuotaRefreshNowResult {
        let errors_slot = Arc::new(Mutex::new(Vec::<QuotaAccountError>::new()));
        let errors_slot_ref = Arc::clone(&errors_slot);
        let refreshed = self
            .quota_refresh_now_service
            .refresh(tokio::time::Instant::now(), || async move {
                let (_, agy_errors) =
                    tokio::join!(self.poll_claude_quotas(), self.poll_agy_quotas());
                if let Ok(mut guard) = errors_slot_ref.lock() {
                    *guard = agy_errors;
                }
            })
            .await;
        let errors = errors_slot
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default();
        let quotas = self.list_quotas().unwrap_or_default();
        QuotaRefreshNowResult {
            refreshed,
            quotas,
            errors,
        }
    }

    fn resolve_quota_account(&self, params: &QuotaReportParams) -> Option<String> {
        if let Some(ref account_id) = params.account_id
            && !account_id.trim().is_empty()
        {
            return Some(account_id.trim().to_string());
        }
        if let Some(ref session_id) = params.session_id
            && let Ok(session) = self.get(session_id)
            && let Some(account_id) = session.info().account_id
        {
            return Some(account_id);
        }
        if let Some(config_dir) = params.config_dir.as_ref() {
            let wanted = fs::canonicalize(config_dir).unwrap_or_else(|_| config_dir.clone());
            let account = self.store.list_accounts().ok()?.into_iter().find(|a| {
                a.agent == params.agent
                    && fs::canonicalize(&a.config_dir).unwrap_or_else(|_| a.config_dir.clone())
                        == wanted
            });
            return account.map(|a| a.id);
        }
        let accounts = self.store.list_accounts().ok()?;
        let mut matching = accounts.into_iter().filter(|a| a.agent == params.agent);
        let first = matching.next()?;
        if matching.next().is_none() {
            Some(first.id)
        } else {
            None
        }
    }

    fn emit_quota_update(&self, update: QuotaUpdate) {
        if let Some(changed) = update.changed {
            let _ = self
                .events_tx
                .send(Notification::new(EVENT_QUOTA_CHANGED, json!(changed)));
        }
        for warning in update.warnings {
            let _ = self
                .events_tx
                .send(Notification::new(EVENT_QUOTA_WARNING, json!(warning)));
        }
    }

    pub fn save_pr_snapshot(
        &self,
        id: &str,
        mut state: crate::pr::watch::PrState,
        comments: Vec<crate::pr::watch::ReviewComment>,
    ) -> PrSnapshot {
        let mut cache = self.pr_cache.lock().expect("estado PR bloqueado");
        let sent = cache
            .get(id)
            .map(|old| old.sent.clone())
            .unwrap_or_default();
        state.unresolved_comments = comments
            .iter()
            .filter(|c| !sent.contains(&c.id))
            .count()
            .min(u32::MAX as usize) as u32;
        let snapshot = PrSnapshot {
            state,
            comments,
            sent,
        };
        cache.insert(id.to_owned(), snapshot.clone());
        if let Ok(session) = self.get(id) {
            let pr = json!(snapshot.state);
            session.set_pr(pr.clone());
            let _ = self.events_tx.send(Notification::new(
                "pr.changed",
                json!({ "id": id, "pr": pr }),
            ));
        }
        snapshot
    }

    pub fn pr_snapshot(&self, id: &str) -> Option<PrSnapshot> {
        self.pr_cache
            .lock()
            .expect("estado PR bloqueado")
            .get(id)
            .cloned()
    }

    pub fn mark_pr_comment_sent(&self, id: &str, comment_id: u64) {
        if let Some(snapshot) = self
            .pr_cache
            .lock()
            .expect("estado PR bloqueado")
            .get_mut(id)
        {
            snapshot.sent.insert(comment_id);
            snapshot.state.unresolved_comments = snapshot
                .comments
                .iter()
                .filter(|c| !snapshot.sent.contains(&c.id))
                .count()
                .min(u32::MAX as usize) as u32;
            if let Ok(session) = self.get(id) {
                let pr = json!(snapshot.state);
                session.set_pr(pr.clone());
                let _ = self.events_tx.send(Notification::new(
                    "pr.changed",
                    json!({ "id": id, "pr": pr }),
                ));
            }
        }
    }

    pub fn queue_pr_message(&self, session_id: &str, message: String) -> Result<(), RpcError> {
        let session = self.get(session_id)?;
        if matches!(session.state(), SessionState::Exited { .. }) {
            return Err(RpcError {
                code: ERR_SESSION_EXITED,
                message: "La sesión terminó. Abrí otra sesión y volvé a intentar.".into(),
            });
        }
        let id = session.info().id;
        let mut state = self.pr_messages.lock().expect("cola PR bloqueada");
        state.queue.enqueue(&id, message).map_err(|e| RpcError {
            code: ERR_INVALID_PARAMS,
            message: e.to_string(),
        })?;
        if !state.active.insert(id.clone()) {
            return Ok(());
        }
        drop(state);
        let messages = Arc::clone(&self.pr_messages);
        let events = self.events_tx.clone();
        tokio::spawn(async move {
            let mut changes = session.subscribe_state();
            loop {
                let current = changes.borrow_and_update().clone();
                if matches!(current, SessionState::Exited { .. }) {
                    let count = {
                        let mut guard = messages.lock().expect("cola PR bloqueada");
                        let count = guard.queue.discard(&id);
                        guard.active.remove(&id);
                        count
                    };
                    if count > 0 {
                        let message = format!(
                            "La sesión terminó y se descartaron {count} mensajes pendientes. Abrí otra sesión y volvé a enviarlos."
                        );
                        tracing::warn!(session_id = %id, "{message}");
                        let _ = events.send(Notification::new(
                            "pr.queue_warning",
                            json!({ "session_id": id, "message": message }),
                        ));
                    }
                    break;
                }
                if !matches!(current, SessionState::Running) {
                    let next = {
                        let mut guard = messages.lock().expect("cola PR bloqueada");
                        let next = guard
                            .queue
                            .take_ready(&id, crate::pr::send::QueueState::Idle);
                        if next.is_none() {
                            guard.active.remove(&id);
                        }
                        next
                    };
                    let Some(text) = next else {
                        break;
                    };
                    let result = if session.info().mode == Mode::Chat {
                        session.chat_prompt(text).map(|_| ())
                    } else {
                        session.send(&text, true).await.map(|_| ())
                    };
                    if let Err(error) = result {
                        let message = format!(
                            "No pude enviar un mensaje del PR: {error}. Revisá la sesión y volvé a intentarlo."
                        );
                        let _ = events.send(Notification::new(
                            "pr.queue_warning",
                            json!({ "session_id": id, "message": message }),
                        ));
                    }
                    continue;
                }
                if changes.changed().await.is_err() {
                    break;
                }
            }
        });
        Ok(())
    }

    pub fn scheduled_changed(&self, id: &str) {
        let _ = self
            .events_tx
            .send(Notification::new("scheduled.changed", json!({"id": id})));
    }

    pub fn recurring_changed(&self, id: &str) {
        let _ = self.events_tx.send(Notification::new(
            pas_core::protocol::EVENT_RECURRING_CHANGED,
            json!({ "id": id }),
        ));
    }

    pub fn clock(&self) -> &dyn Clock {
        &*self.clock
    }

    fn recurring_task_view(&self, task: RecurringTask) -> Result<RecurringTaskView, RpcError> {
        let next_at = if task.enabled {
            let now = self.clock.now_unix();
            Some(task.schedule.next_after(local_at(now)).timestamp())
        } else {
            None
        };
        let runs = self
            .store
            .recurring_list_runs(&task.id, LIST_RUNS_LIMIT)
            .map_err(store_error_to_rpc)?;
        Ok(RecurringTaskView {
            task,
            next_at,
            runs,
        })
    }

    fn validate_recurring_fields(
        &self,
        name: &str,
        prompt: &str,
        schedule: &crate::recurring::schedule::Schedule,
        project_id: &str,
        fresh_session: bool,
        session_id: Option<&str>,
        account_id: Option<&str>,
    ) -> Result<(), RpcError> {
        if name.trim().is_empty() {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: "Escribí un nombre para la tarea recurrente.".into(),
            });
        }
        if prompt.trim().is_empty() {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: "Escribí qué pedido querés enviarle al agente.".into(),
            });
        }
        schedule.validate().map_err(|e| RpcError {
            code: ERR_INVALID_PARAMS,
            message: e.to_string(),
        })?;
        self.store
            .get_project(project_id)
            .map_err(store_error_to_rpc)?;
        if !fresh_session
            && session_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_none()
        {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: "Elegí una sesión existente o activá sesión nueva cada vez.".into(),
            });
        }
        if let Some(aid) = account_id.map(str::trim).filter(|s| !s.is_empty()) {
            self.store.get_account(aid).map_err(store_error_to_rpc)?;
        }
        Ok(())
    }

    pub fn recurring_list(&self) -> Result<Vec<RecurringTaskView>, RpcError> {
        let tasks = self.store.recurring_list().map_err(store_error_to_rpc)?;
        tasks
            .into_iter()
            .map(|t| self.recurring_task_view(t))
            .collect()
    }

    pub fn recurring_create(
        &self,
        mut params: RecurringCreateParams,
    ) -> Result<RecurringTaskView, RpcError> {
        params.account_id = params
            .account_id
            .take()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        params.worktree_path = params
            .worktree_path
            .take()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        params.session_id = params
            .session_id
            .take()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        self.validate_recurring_fields(
            &params.name,
            &params.prompt,
            &params.schedule,
            &params.project_id,
            params.fresh_session,
            params.session_id.as_deref(),
            params.account_id.as_deref(),
        )?;
        let now = self.clock.now_unix();
        let task = self
            .store
            .recurring_create(&params, now)
            .map_err(store_error_to_rpc)?;
        self.recurring_changed(&task.id);
        self.recurring_task_view(task)
    }

    pub fn recurring_update(
        &self,
        params: RecurringUpdateParams,
    ) -> Result<RecurringTaskView, RpcError> {
        let existing = self
            .store
            .recurring_get(&params.id)
            .map_err(store_error_to_rpc)?;
        let name = params.name.as_deref().unwrap_or(&existing.name);
        let prompt = params.prompt.as_deref().unwrap_or(&existing.prompt);
        let schedule = params.schedule.as_ref().unwrap_or(&existing.schedule);
        let project_id = params.project_id.as_deref().unwrap_or(&existing.project_id);
        let fresh_session = params.fresh_session.unwrap_or(existing.fresh_session);
        let session_id = match &params.session_id {
            Some(v) => v.as_deref(),
            None => existing.session_id.as_deref(),
        };
        let account_id = match &params.account_id {
            Some(v) => v.as_deref(),
            None => existing.account_id.as_deref(),
        };
        self.validate_recurring_fields(
            name,
            prompt,
            schedule,
            project_id,
            fresh_session,
            session_id,
            account_id,
        )?;
        let now = self.clock.now_unix();
        let task = self
            .store
            .recurring_update(&params, now)
            .map_err(store_error_to_rpc)?;
        self.recurring_changed(&task.id);
        self.recurring_task_view(task)
    }

    pub fn recurring_delete(&self, id: &str) -> Result<(), RpcError> {
        self.store
            .recurring_delete(id)
            .map_err(store_error_to_rpc)?;
        self.recurring_changed(id);
        Ok(())
    }

    pub fn recurring_set_enabled(
        &self,
        id: &str,
        enabled: bool,
    ) -> Result<RecurringTaskView, RpcError> {
        let now = self.clock.now_unix();
        let task = self
            .store
            .recurring_set_enabled(id, enabled, now)
            .map_err(store_error_to_rpc)?;
        self.recurring_changed(&task.id);
        self.recurring_task_view(task)
    }

    pub fn recurring_skip_next(&self, id: &str) -> Result<RecurringTaskView, RpcError> {
        let existing = self.store.recurring_get(id).map_err(store_error_to_rpc)?;
        let now = self.clock.now_unix();
        let next_at = existing.schedule.next_after(local_at(now)).timestamp();
        let task = self
            .store
            .recurring_set_skip_next(id, Some(next_at), now)
            .map_err(store_error_to_rpc)?;
        self.recurring_changed(&task.id);
        self.recurring_task_view(task)
    }

    pub fn recurring_preview(&self, params: RecurringPreviewParams) -> Result<Vec<i64>, RpcError> {
        preview_schedule(&params.schedule, params.count, params.from, &*self.clock).map_err(|e| {
            RpcError {
                code: ERR_INVALID_PARAMS,
                message: e.to_string(),
            }
        })
    }

    pub fn recurring_week(&self, from: Option<i64>) -> Result<RecurringWeekResult, RpcError> {
        let now = self.clock.now_unix();
        let from_ts = from.unwrap_or_else(|| local_midnight(now));
        let to_ts = from_ts + 7 * 86_400;
        let tasks = self.store.recurring_list().map_err(store_error_to_rpc)?;
        let runs = self
            .store
            .recurring_list_runs_range(from_ts, to_ts)
            .map_err(store_error_to_rpc)?;
        Ok(build_week(&tasks, &runs, from_ts, to_ts, now))
    }

    pub async fn recurring_run_now(&self, id: &str) -> Result<RecurringTaskView, RpcError> {
        self.recurring_runner.run_now(id).await?;
        let task = self.store.recurring_get(id).map_err(store_error_to_rpc)?;
        self.recurring_task_view(task)
    }

    pub async fn recurring_try(
        &self,
        params: RecurringTryParams,
    ) -> Result<serde_json::Value, RpcError> {
        let draft = params.into_draft();
        self.validate_recurring_fields(
            &draft.name,
            &draft.prompt,
            &draft.schedule,
            &draft.project_id,
            draft.fresh_session,
            draft.session_id.as_deref(),
            draft.account_id.as_deref(),
        )?;
        let outcome = self.recurring_runner.try_draft(&draft).await?;
        Ok(json!({ "session_id": outcome.session_id }))
    }

    pub fn lock_adoption(&self) -> std::sync::MutexGuard<'_, ()> {
        self.adoption_lock.lock().expect("adoption lock poisoned")
    }

    pub fn emit_focus_request(&self, id: &str) {
        let _ = self.events_tx.send(Notification::new(
            EVENT_SESSION_FOCUS_REQUEST,
            json!(SessionFocusRequestEvent { id: id.to_string() }),
        ));
    }

    pub fn persist_session_now(&self, session: &Session) {
        self.persist_session(session);
    }

    pub fn find_conversation_owner(
        &self,
        key: &pas_core::protocol::ConversationKey,
    ) -> Option<Arc<Session>> {
        self.find_conversation_owner_excluding(key, None)
    }

    pub fn find_conversation_owner_excluding(
        &self,
        key: &pas_core::protocol::ConversationKey,
        exclude_id: Option<&str>,
    ) -> Option<Arc<Session>> {
        let sessions = self.sessions.read().expect("sessions lock poisoned");
        let mut matches: Vec<Arc<Session>> = sessions
            .values()
            .filter(|s| exclude_id != Some(s.info().id.as_str()))
            .filter(|s| crate::adoption::session_owns_conversation(s, key))
            .cloned()
            .collect();
        matches.sort_by_key(|s| {
            let info = s.info();
            let interrupted = u8::from(matches!(info.state, SessionState::Interrupted));
            (interrupted, info.created_at, info.id)
        });
        matches.into_iter().next()
    }

    pub fn store(&self) -> &Store {
        &self.store
    }

    pub fn store_arc(&self) -> Arc<Store> {
        Arc::clone(&self.store)
    }

    pub fn accounts_dir(&self) -> Option<&Path> {
        self.accounts_dir.as_deref()
    }

    pub fn worktrees_dir(&self) -> Option<PathBuf> {
        if let Some(ref custom) = self.config.worktrees_dir {
            return Some(worktree::expand_tilde(custom));
        }
        self.acp_env
            .data_dir
            .as_deref()
            .map(|p| p.join("worktrees"))
            .or_else(|| {
                self.accounts_dir
                    .as_deref()
                    .and_then(Path::parent)
                    .map(|p| p.join("worktrees"))
            })
    }

    pub fn socket_path(&self) -> Option<&Path> {
        self.socket_path.as_deref()
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<Notification> {
        self.events_tx.subscribe()
    }

    pub fn create(&self, params: CreateParams) -> Result<Arc<Session>, RpcError> {
        self.create_with_chat_history_and_prefs(params, Vec::new(), None)
    }

    fn create_with_chat_history_and_prefs(
        &self,
        mut params: CreateParams,
        initial_chat_history: Vec<ChatEvent>,
        initial_prefs: Option<crate::store::ChatSessionPrefs>,
    ) -> Result<Arc<Session>, RpcError> {
        let has_project_id = params
            .project_id
            .as_deref()
            .is_some_and(|id| !id.trim().is_empty());
        if !has_project_id {
            params.project_id = self
                .store
                .find_project_for_cwd(&params.cwd)
                .ok()
                .flatten()
                .map(|p| p.id);
        }

        let mut agent_kind = params
            .command
            .first()
            .and_then(|cmd| Path::new(cmd).file_name())
            .and_then(|name| name.to_str())
            .and_then(AgentKind::parse);

        params.account_id = params
            .account_id
            .take()
            .map(|id| id.trim().to_string())
            .filter(|id| !id.is_empty());
        let mut account_config_dir: Option<PathBuf> = None;
        if let Some(ref account_id) = params.account_id {
            let account = self
                .store
                .get_account(account_id)
                .map_err(store_error_to_rpc)?;
            agent_kind = Some(account.agent);
            account_config_dir = Some(account.config_dir.clone());
            if let Some((key, val)) = accounts::env_for_account(&account) {
                params.env.insert(key.to_string(), val);
            }
        }

        let waiting_patterns = agent_kind
            .and_then(|kind| self.config.compiled_waiting_patterns(kind).ok())
            .unwrap_or_default();
        let busy_patterns = agent_kind
            .and_then(|kind| self.config.compiled_busy_patterns(kind).ok())
            .unwrap_or_default();

        if let Some(sock) = self
            .socket_path
            .clone()
            .or_else(|| default_socket_path().ok())
        {
            params.env.insert(
                "PAS_SOCKET".to_string(),
                sock.to_string_lossy().into_owned(),
            );
        }

        if params.mode == Mode::Chat {
            let (resolved_cmd, resolved_agent) =
                acp::resolve_adapter_command(&params.command, agent_kind, &self.acp_env)
                    .map_err(acp_error_to_rpc)?;
            params.command = resolved_cmd;
            agent_kind = resolved_agent;
        }

        let base_title = params
            .title
            .take()
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| params.command.first().cloned().unwrap_or_default());

        let mut worktree_owned = false;
        let mut created_worktree = if let Some(wt_id) = params
            .worktree_id
            .take()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            let wt = self.store.get_worktree(&wt_id).map_err(|_| RpcError {
                code: ERR_WORKTREE_NOT_FOUND,
                message: "No encontré ese worktree. Volvé a elegir un lugar y probá de nuevo."
                    .into(),
            })?;
            if wt.state == pas_core::protocol::WorktreeState::Removed {
                return Err(RpcError {
                    code: ERR_WORKTREE_NOT_FOUND,
                    message: "Ese worktree ya fue borrado. Creá uno nuevo y volvé a intentar."
                        .into(),
                });
            }
            {
                let sessions_guard = self.sessions.read().expect("sessions lock poisoned");
                if sessions_guard.values().any(|s| {
                    let info = s.info();
                    info.worktree.as_ref().is_some_and(|w| w.id == wt.id)
                        && !matches!(
                            info.state,
                            SessionState::Exited { .. } | SessionState::Interrupted
                        )
                }) {
                    return Err(RpcError {
                        code: ERR_INVALID_PARAMS,
                        message:
                            "Ese worktree ya tiene una sesión abierta. Cerrala o abrí esa sesión."
                                .into(),
                    });
                }
            }
            if let Some(req_pid) = params
                .project_id
                .as_deref()
                .map(str::trim)
                .filter(|id| !id.is_empty())
                && req_pid != wt.project_id
            {
                return Err(RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "El proyecto indicado no coincide con el de ese worktree. Elegí el proyecto correcto y volvé a intentar.".into(),
                });
            }
            params.project_id = Some(wt.project_id.clone());
            params.cwd = wt.path.clone();
            Some(wt)
        } else if let Some(wt_req) = params.worktree.take() {
            let project_id = match params
                .project_id
                .as_deref()
                .map(str::trim)
                .filter(|id| !id.is_empty())
            {
                Some(id) => id.to_string(),
                None => {
                    let Some(root) = worktree::git_repo_root(&params.cwd) else {
                        return Err(RpcError {
                            code: ERR_NOT_A_GIT_REPO,
                            message: format!(
                                "{} no es un repositorio git. Entrá a un repo git para abrir una sesión en worktree.",
                                params.cwd.display()
                            ),
                        });
                    };
                    let proj = match self.store.find_project_for_cwd(&root) {
                        Ok(Some(existing)) => existing,
                        _ => match self.store.add_project(&root, None) {
                            Ok(added) => added,
                            Err(StoreError::ProjectAlreadyExists { .. }) => self
                                .store
                                .find_project_for_cwd(&root)
                                .map_err(store_error_to_rpc)?
                                .ok_or_else(|| RpcError {
                                    code: ERR_NOT_A_GIT_REPO,
                                    message: format!(
                                        "{} no es un repositorio git. Entrá a un repo git para abrir una sesión en worktree.",
                                        params.cwd.display()
                                    ),
                                })?,
                            Err(err) => return Err(store_error_to_rpc(err)),
                        },
                    };
                    params.project_id = Some(proj.id.clone());
                    proj.id
                }
            };

            let agent_name = agent_kind.map(|a| a.as_str().to_string()).or_else(|| {
                params
                    .command
                    .first()
                    .and_then(|c| Path::new(c).file_name())
                    .and_then(|n| n.to_str())
                    .map(ToOwned::to_owned)
            });
            let wt_dir = self.worktrees_dir();
            let wt = worktree::create(
                &self.store,
                wt_dir.as_deref(),
                WorktreeCreateParams {
                    project_id,
                    branch: wt_req.branch,
                    base: wt_req.base,
                    agent: agent_name,
                    title: Some(base_title.clone()),
                    remote: None,
                },
            )
            .map_err(worktree::worktree_error_to_rpc)?;
            params.cwd = wt.path.clone();
            worktree_owned = true;
            Some(wt)
        } else {
            None
        };

        if let Some(ref proj_id) = params.project_id {
            let place_index = created_worktree
                .as_ref()
                .map(|w| w.place_index)
                .unwrap_or(0);
            let cfg = self.store.get_port_cfg(proj_id).unwrap_or_default();
            let blk = crate::ports::block(cfg, place_index);
            let (port_vars, _warnings) =
                crate::ports::env::port_env(blk, &crate::ports::env::probe_tcp_bind);
            for (k, v) in port_vars {
                params.env.entry(k).or_insert(v);
            }
        }

        let mut sessions = self.sessions.write().expect("sessions lock poisoned");

        params.parent_id = params
            .parent_id
            .take()
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty());
        let depth: u8 = if let Some(ref pid) = params.parent_id {
            if let Some(parent) = sessions.get(pid) {
                let parent_depth = parent.info().depth;
                let child_depth = parent_depth.saturating_add(1);
                if child_depth > self.config.max_worker_depth {
                    drop(sessions);
                    if worktree_owned && let Some(wt) = created_worktree {
                        let _ = worktree::remove(&self.store, &wt.id, true);
                    }
                    return Err(RpcError {
                        code: ERR_DEPTH_LIMIT,
                        message: format!(
                            "No puedo abrir otra sesión: esta ya es una sub-sesión de nivel {parent_depth}. Cambiá max_worker_depth en la configuración de pas si necesitás más niveles."
                        ),
                    });
                }
                child_depth
            } else {
                1
            }
        } else {
            0
        };

        let title = unique_title(&sessions, &base_title);
        let id = unique_id(&sessions);
        params.title = Some(title.clone());
        if let Some(ref mut wt) = created_worktree {
            wt.session_id = Some(id.clone());
        }

        if params.mode == Mode::Terminal
            && let Some(data_dir) = self.data_dir()
        {
            let worktree_id = crate::terminal_history::stable_worktree_id(
                params.project_id.as_deref(),
                &params.cwd,
                created_worktree.as_ref().map(|wt| wt.id.as_str()),
            );
            let inherited = std::env::vars().collect();
            let shell = params
                .command
                .first()
                .map(String::as_str)
                .unwrap_or_default();
            params.env.extend(crate::terminal_history::prepare(
                &params.cwd,
                &worktree_id,
                shell,
                self.separate_worktree_history_enabled(),
                &data_dir,
                &inherited,
            ));
        }

        let chats_dir = self.chats_dir();
        let search_index = if params.mode == Mode::Chat {
            self.search_index().ok().flatten()
        } else {
            None
        };

        let pending_setup = created_worktree
            .as_ref()
            .and_then(|wt| self.prepare_worktree_setup(wt));

        let mut immediate_setup_run: Option<(PathBuf, PathBuf, String, ResolvedSetup)> = None;
        if let (Some(project_id), Some(agent), Some(config_dir)) = (
            params.project_id.as_deref(),
            agent_kind,
            account_config_dir.as_deref(),
        ) {
            if self
                .store
                .trust_get(project_id, agent.as_str())
                .ok()
                .flatten()
                == Some(true)
            {
                let target = created_worktree
                    .as_ref()
                    .map(|w| w.path.as_path())
                    .unwrap_or(params.cwd.as_path());
                let target = std::fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
                let result = crate::agent_trust::mark_trusted(agent, config_dir, &target);
                if let Err(err) = result {
                    tracing::warn!(%err, "no se pudo marcar la carpeta como confiable");
                }
            }
        }
        let session = match pending_setup {
            Some(prep) if prep.trust_required.is_some() || prep.wait_for_setup => {
                let deferred = DeferredLaunch {
                    params: params.clone(),
                    mode: params.mode,
                    agent: agent_kind,
                    chats_dir: chats_dir.clone(),
                    search_index: search_index.clone(),
                    events_tx: if params.mode == Mode::Chat {
                        Some(self.events_tx.clone())
                    } else {
                        None
                    },
                    initial_chat_history: initial_chat_history.clone(),
                    initial_prefs: initial_prefs.clone(),
                    idle_ms: self.idle_ms,
                    waiting_patterns,
                    busy_patterns,
                    inject_pas_env: true,
                };
                let sess = Session::spawn_pending(
                    id.clone(),
                    params,
                    deferred.mode,
                    created_worktree.clone(),
                    deferred,
                    prep.initial_state,
                );
                if prep.trust_required.is_none()
                    && let Some(resolved) = prep.resolved
                {
                    immediate_setup_run =
                        Some((prep.wt_path, prep.main_path, prep.branch, resolved));
                }
                sess
            }
            maybe_prep => {
                let spawn_result = match params.mode {
                    Mode::Terminal => Session::spawn_terminal(
                        id.clone(),
                        params,
                        self.idle_ms,
                        waiting_patterns,
                        busy_patterns,
                        created_worktree.clone(),
                    ),
                    Mode::Chat => Session::spawn_chat_with_history_prefs_and_search(
                        id.clone(),
                        params,
                        agent_kind,
                        chats_dir.as_deref(),
                        search_index,
                        self.events_tx.clone(),
                        created_worktree.clone(),
                        initial_chat_history,
                        initial_prefs,
                    ),
                };
                let sess = match spawn_result {
                    Ok(session) => session,
                    Err(err) => {
                        drop(sessions);
                        if worktree_owned && let Some(wt) = created_worktree {
                            let _ = worktree::remove(&self.store, &wt.id, true);
                        }
                        return Err(session_error_to_rpc(err));
                    }
                };
                if let Some(prep) = maybe_prep {
                    sess.set_setup(Some(prep.initial_state));
                    if let Some(resolved) = prep.resolved {
                        immediate_setup_run =
                            Some((prep.wt_path, prep.main_path, prep.branch, resolved));
                    }
                }
                sess
            }
        };
        if let Some(agent) = agent_kind {
            session.set_agent(agent);
        }
        if session.info().conversation_id.is_none()
            && let Some(conv_id) =
                crate::adoption::extract_resume_conversation_id(&session.info().command, agent_kind)
        {
            session.set_conversation_id(conv_id);
        }
        session.set_depth(depth);
        sessions.insert(id.clone(), Arc::clone(&session));
        drop(sessions);
        self.persist_session(&session);
        self.start_session_persistence(&session);

        if let Some(ref wt) = created_worktree {
            let _ = self.store.set_worktree_session(&wt.id, Some(&id));
        }

        let mut state_rx = session.subscribe_state();
        let mut info = session.info();
        let initial_state = state_rx.borrow_and_update().clone();
        info.state = initial_state.clone();
        let initial_exited = matches!(info.state, SessionState::Exited { .. });
        let session_mode = info.mode;
        if session_mode == pas_core::protocol::Mode::Terminal {
            let mut output = session.subscribe_output();
            let mgr = self.self_weak.upgrade();
            let sid = id.clone();
            let command = session.command_name();
            let agent = command
                .split('/')
                .last()
                .and_then(pas_core::protocol::AgentKind::parse);
            let account = session.info().account_id.clone();
            tokio::spawn(async move {
                while let Ok(bytes) = output.recv().await {
                    let text = String::from_utf8_lossy(&bytes);
                    if let Some(out) = crate::quota_exhausted::detect_message(
                        &text,
                        agent,
                        account.clone(),
                        crate::quota::now_unix_secs(),
                    ) {
                        if let Some(mgr) = &mgr {
                            mgr.set_quota_out(&sid, out);
                        }
                    }
                }
            });
        }
        let session_id_for_line = info.id.clone();
        let _ = self.events_tx.send(Notification::new(
            EVENT_SESSION_CREATED,
            json!(SessionCreatedEvent { info }),
        ));
        let _ = self.power_status(); // después de session.created: los clientes ven la sesión antes del cambio de energía

        if let Some((wt_path, main_path, branch, resolved)) = immediate_setup_run {
            self.spawn_setup_runner(
                Arc::clone(&session),
                wt_path,
                main_path,
                branch,
                resolved,
                0,
            );
        }

        if !initial_exited {
            let events_tx = self.events_tx.clone();
            let notifier = Arc::clone(&self.notifier);
            let notify_gate = Arc::clone(&self.notify_gate);
            let focus = Arc::clone(&self.focus);
            let dbus_available = Arc::clone(&self.dbus_available);
            let notifications_enabled = self.config.notifications;
            let session_ref = Arc::clone(&session);
            let mgr_weak = self.self_weak.clone();
            tokio::spawn(async move {
                let mut prev_state = initial_state.clone();
                let mut seen_active =
                    matches!(initial_state, SessionState::Running | SessionState::Waiting);
                let mut auto_close_task: Option<JoinHandle<()>> = None;
                while state_rx.changed().await.is_ok() {
                    let state = state_rx.borrow_and_update().clone();
                    let is_exited = matches!(state, SessionState::Exited { .. });
                    match &state {
                        SessionState::Running | SessionState::Waiting => {
                            seen_active = true;
                            if let Some(h) = auto_close_task.take() {
                                h.abort();
                            }
                            session_ref.set_auto_close_deadline(None);
                        }
                        SessionState::Idle if seen_active => {
                            if session_mode == Mode::Chat {
                                if let Some(mgr) = mgr_weak.upgrade() {
                                    mgr.spawn_checkpoint_after(&id);
                                }
                            }
                            if session_ref.auto_close().is_some_and(|ac| !ac.kept) {
                                let closes_at =
                                    quota::now_unix_secs().saturating_mul(1000) + 120_000;
                                session_ref.set_auto_close_deadline(Some(closes_at));
                                if let Some(h) = auto_close_task.take() {
                                    h.abort();
                                }
                                let session_for_close = Arc::clone(&session_ref);
                                auto_close_task = Some(tokio::spawn(async move {
                                    tokio::time::sleep(Duration::from_secs(120)).await;
                                    if session_for_close.state() == SessionState::Idle
                                        && session_for_close
                                            .auto_close()
                                            .is_some_and(|ac| !ac.kept && ac.closes_at.is_some())
                                    {
                                        session_for_close.kill();
                                    }
                                }));
                            }
                        }
                        SessionState::Exited { .. } => {
                            if let Some(h) = auto_close_task.take() {
                                h.abort();
                            }
                            if let Some(mgr) = mgr_weak.upgrade() {
                                mgr.mark_checkpoints_closed(&id);
                            }
                        }
                        SessionState::Starting | SessionState::Idle | SessionState::Interrupted => {
                        }
                    }
                    if session_mode == Mode::Chat && !matches!(state, SessionState::Exited { .. }) {
                        if let Some(mgr) = mgr_weak.upgrade() {
                            mgr.persist_session(&session_ref);
                        }
                    }
                    let _ = events_tx.send(Notification::new(
                        EVENT_SESSION_STATE,
                        json!(SessionStateEvent {
                            id: id.clone(),
                            state: state.clone(),
                            last_line: session_ref.last_line(),
                            waiting_summary: session_ref.waiting_summary(),
                            auto_close: session_ref.auto_close(),
                            setup: None,
                        }),
                    ));
                    if let Some(mgr) = mgr_weak.upgrade() {
                        let _ = mgr.power_status();
                    }
                    if prev_state == SessionState::Waiting && state != SessionState::Waiting {
                        notifier.close(&id);
                    }
                    if state == SessionState::Waiting
                        && prev_state != SessionState::Waiting
                        && notifications_enabled
                        && dbus_available.load(Ordering::Acquire)
                    {
                        let last_line = session_ref.last_visible_line();
                        let notice = WaitingNotice::new(&id, &title, last_line.as_deref());
                        let summary_key = session_ref
                            .waiting_summary()
                            .unwrap_or_else(|| notice.summary.clone());
                        let allow = {
                            let focus_guard = focus.lock().expect("focus lock poisoned");
                            let mut gate = notify_gate.lock().expect("notify_gate lock poisoned");
                            gate.should_notify(&id, &summary_key, Instant::now(), &focus_guard)
                        };
                        if allow {
                            let focus_tx = events_tx.clone();
                            let focus_id = id.clone();
                            notifier.notify_waiting(
                                notice,
                                Box::new(move || {
                                    let _ = focus_tx.send(Notification::new(
                                        EVENT_SESSION_FOCUS_REQUEST,
                                        json!(SessionFocusRequestEvent { id: focus_id }),
                                    ));
                                }),
                            );
                        }
                    }
                    prev_state = state;
                    if is_exited {
                        break;
                    }
                }
            });

            if session_mode == pas_core::protocol::Mode::Terminal {
                let events_tx = self.events_tx.clone();
                let session_ref = Arc::clone(&session);
                let mut output_rx = session.subscribe_output();
                let id = session_id_for_line;
                let mgr = self.self_weak.upgrade();
                tokio::spawn(async move {
                    let mut last_sent: Option<String> = None;
                    let mut last_presence = session_ref.presence();
                    loop {
                        match output_rx.recv().await {
                            Ok(_) => {}
                            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                            Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                        }
                        // Drain any burst already queued before reading screen state.
                        while let Ok(_) = output_rx.try_recv() {}
                        let current_line = session_ref.last_line();
                        if current_line != last_sent {
                            last_sent = current_line.clone();
                            let _ = events_tx.send(Notification::new(
                                EVENT_SESSION_STATE,
                                json!(SessionStateEvent {
                                    id: id.clone(),
                                    state: session_ref.state(),
                                    last_line: current_line,
                                    waiting_summary: session_ref.waiting_summary(),
                                    auto_close: session_ref.auto_close(),
                                    setup: None,
                                }),
                            ));
                        }
                        let presence = session_ref.presence();
                        if presence != last_presence {
                            last_presence = presence;
                            if let Some(mgr) = &mgr {
                                let _ = mgr.power_status();
                            }
                        }
                        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                        if matches!(session_ref.state(), SessionState::Exited { .. }) {
                            break;
                        }
                    }
                });
            }
        }

        Ok(session)
    }

    pub fn keep_session(&self, id_or_title: &str) -> Result<(), RpcError> {
        let session = self.get(id_or_title)?;
        let auto_close = session.keep();
        let _ = self.events_tx.send(Notification::new(
            EVENT_SESSION_STATE,
            json!(SessionStateEvent {
                id: session.info().id,
                state: session.state(),
                last_line: session.last_line(),
                waiting_summary: session.waiting_summary(),
                auto_close,
                setup: None,
            }),
        ));
        Ok(())
    }

    fn authorize_worker_control(
        &self,
        params: &WorkerControlParams,
    ) -> Result<Arc<Session>, RpcError> {
        let worker = self.get(&params.id)?;
        let parent_id = worker.info().parent_id.clone().ok_or_else(|| RpcError {
            code: ERR_INVALID_PARAMS,
            message: "No pude controlar el worker: la sesión no tiene una sesión padre. Usá la GUI o indicá el worker correcto.".into(),
        })?;
        if params.caller_gui {
            return Ok(worker);
        }
        let caller_id = params.caller_session_id.as_deref();
        let caller_pid = params.caller_pid;
        let parent = self.get(&parent_id)?;
        let parent_pid = parent.pid();
        let process_ok = match (parent_pid, caller_pid) {
            (Some(parent_pid), Some(caller_pid)) if parent_pid == caller_pid => true,
            (Some(parent_pid), Some(caller_pid)) => crate::proctree::snapshot(Path::new("/proc"))
                .map(|rows| {
                    crate::proctree::descendants(&rows, parent_pid)
                        .iter()
                        .any(|row| row.pid == caller_pid)
                })
                .unwrap_or(false),
            _ => false,
        };
        if caller_id != Some(parent_id.as_str()) || !process_ok {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: "No tenés permiso para controlar este worker: el dueño no coincide con la sesión padre y su proceso. Usá la sesión padre o la GUI.".into(),
            });
        }
        Ok(worker)
    }

    pub fn worker_keep_open(&self, params: &WorkerControlParams) -> Result<(), RpcError> {
        let worker = self.authorize_worker_control(params)?;
        let auto_close = worker.keep();
        self.emit_session_state(&worker, auto_close);
        Ok(())
    }

    pub fn worker_auto_close(&self, params: &WorkerControlParams) -> Result<(), RpcError> {
        let worker = self.authorize_worker_control(params)?;
        let auto_close =
            worker.enable_auto_close(crate::quota::now_unix_secs().saturating_mul(1000) + 120_000);
        let session_for_close = Arc::clone(&worker);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(120)).await;
            if session_for_close.state() == SessionState::Idle
                && session_for_close
                    .auto_close()
                    .is_some_and(|ac| !ac.kept && ac.closes_at.is_some())
            {
                session_for_close.kill();
            }
        });
        self.emit_session_state(&worker, auto_close);
        Ok(())
    }

    fn emit_session_state(
        &self,
        session: &Arc<Session>,
        auto_close: Option<pas_core::protocol::AutoClose>,
    ) {
        let _ = self.events_tx.send(Notification::new(
            EVENT_SESSION_STATE,
            json!(SessionStateEvent {
                id: session.info().id,
                state: session.state(),
                last_line: session.last_line(),
                waiting_summary: session.waiting_summary(),
                auto_close,
                setup: None,
            }),
        ));
    }

    pub fn kill(&self, id_or_title: &str) -> Result<(), RpcError> {
        let session = self.get(id_or_title)?;
        let info = session.info();
        let id = info.id.clone();
        let pid = session.pid();
        session.kill();
        if info.kind == SessionKind::Quick {
            if let Some(pid) = pid
                && let Ok(handle) = tokio::runtime::Handle::try_current()
            {
                handle.spawn(async move {
                    let _ = crate::proctree::kill_tree(pid, Duration::from_millis(250)).await;
                });
            }
            let mut sessions = self.sessions.write().expect("sessions lock poisoned");
            sessions.remove(&id);
            drop(sessions);
            let _ = self.power_status();
            return Ok(());
        }
        let _ = self.events_tx.send(Notification::new(
            EVENT_SESSION_REMOVED,
            json!(SessionRemovedEvent { id }),
        ));
        let _ = self.power_status();
        Ok(())
    }

    pub fn remove(&self, id_or_title: &str) -> Result<(), RpcError> {
        let mut sessions = self.sessions.write().expect("sessions lock poisoned");
        let id = if sessions.contains_key(id_or_title) {
            id_or_title.to_string()
        } else if let Some((k, _)) = sessions.iter().find(|(_, s)| s.info().title == id_or_title) {
            k.clone()
        } else {
            return Err(RpcError {
                code: ERR_SESSION_NOT_FOUND,
                message: format!(
                    "No hay ninguna sesión llamada {id_or_title}. Mirá las disponibles con `pas list`."
                ),
            });
        };

        let session = Arc::clone(sessions.get(&id).expect("sesión recién localizada"));
        if !matches!(
            session.state(),
            SessionState::Exited { .. } | SessionState::Interrupted
        ) && !session.kill_requested()
        {
            return Err(RpcError {
                code: ERR_SESSION_RUNNING,
                message: "La sesión sigue corriendo. Cerrala primero con Ctrl+C o matala.".into(),
            });
        }

        sessions.remove(&id);
        drop(sessions);
        session.disable_persistence();
        if let Some(root) = self.sessions_dir() {
            let _ = fs::remove_dir_all(root.join(&id));
        }
        if let Some(chats) = self.chats_dir() {
            let _ = fs::remove_file(chats.join(format!("{id}.jsonl")));
            let _ = fs::remove_dir_all(chats.join(&id));
        }
        if let Ok(Some(index)) = self.search_index() {
            let _ = index.remove_session(&id);
        }
        let _ = self.store.chat_prefs_delete(&id);

        let _ = self.events_tx.send(Notification::new(
            EVENT_SESSION_REMOVED,
            json!(SessionRemovedEvent { id }),
        ));
        Ok(())
    }

    pub fn to_chat(&self, id_or_title: &str) -> Result<Arc<Session>, RpcError> {
        let terminal = self.get(id_or_title)?;
        let info = terminal.info();
        if info.mode == Mode::Chat {
            return Ok(terminal);
        }
        let conversation_id = info.conversation_id.clone().filter(|id| !id.trim().is_empty()).ok_or_else(|| RpcError {
            code: ERR_INVALID_PARAMS,
            message: "Todavía no sé qué conversación tiene esta terminal; mandale un mensaje al agente y probá de nuevo.".into(),
        })?;
        let agent = terminal.agent().or_else(|| {
            info.command
                .first()
                .and_then(|c| Path::new(c).file_name())
                .and_then(|n| n.to_str())
                .and_then(AgentKind::parse)
        });
        if agent == Some(AgentKind::Agy) {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: "agy no tiene modo chat en pas; seguí en la terminal.".into(),
            });
        }
        let Some(agent) = agent else {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: "No pude identificar el agente de esta terminal; seguí en la terminal."
                    .into(),
            });
        };
        let key = pas_core::protocol::ConversationKey {
            agent,
            account_id: info.account_id.clone(),
            conversation_id: conversation_id.clone(),
        };
        if let Some(existing) = self.find_conversation_owner_excluding(&key, Some(&info.id)) {
            if existing.info().mode == Mode::Chat {
                terminal.kill();
                return Ok(existing);
            }
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: "Ya hay otra sesión abierta en pas para esta conversación. Cerrala antes de pasar esta terminal a chat.".into(),
            });
        }
        let mut env = std::collections::BTreeMap::new();
        env.insert("PAS_LOAD_CONVERSATION_ID".into(), conversation_id.clone());
        let chat = self.create(CreateParams {
            command: vec![agent.as_str().into()],
            cwd: info.cwd.clone(),
            title: Some(info.title.clone()),
            env,
            cols: 120,
            rows: 40,
            project_id: info.project_id.clone(),
            account_id: info.account_id.clone(),
            mode: Mode::Chat,
            worktree: None,
            worktree_id: None,
            parent_id: None,
            auto_close: false,
        })?;
        chat.rename_by_user(info.title.clone());
        chat.set_agent(agent);
        chat.set_conversation_id(conversation_id);
        self.persist_session(&chat);
        terminal.kill();
        Ok(chat)
    }

    pub fn resume_session(
        &self,
        id: &str,
        requested_account_id: Option<&str>,
    ) -> Result<Arc<Session>, RpcError> {
        let old = self.get(id)?;
        let info = old.info();
        if !info.restored && self.quota_out(id).is_none() {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message:
                    "Solo podés reanudar una sesión restaurada o una sesión que agotó la cuota."
                        .into(),
            });
        }
        if !info.cwd.is_dir() {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: format!(
                    "La carpeta {} ya no existe. Movela de vuelta o cerrá esta sesión.",
                    info.cwd.display()
                ),
            });
        }
        let old_agent = old.agent().or_else(|| {
            info.command
                .first()
                .and_then(|c| Path::new(c).file_name())
                .and_then(|n| n.to_str())
                .and_then(AgentKind::parse)
        });
        let account_id = match requested_account_id {
            Some(account_id) => {
                let account = self
                    .store
                    .get_account(account_id)
                    .map_err(store_error_to_rpc)?;
                if Some(account.agent) != old_agent {
                    return Err(RpcError {
                        code: ERR_INVALID_PARAMS,
                        message:
                            "La cuenta elegida es de otro agente y no puede reanudar esta sesión."
                                .into(),
                    });
                }
                Some(account_id.to_string())
            }
            None => match info.account_id.clone() {
                Some(account_id) => {
                    if self.store.get_account(&account_id).is_err() {
                        return Err(RpcError { code: ERR_SESSION_ACCOUNT_MISSING, message: "La cuenta con la que corría esta sesión ya no está. Elegí otra cuenta del mismo agente.".into() });
                    }
                    Some(account_id)
                }
                None => None,
            },
        };
        let prefs = self.store.chat_prefs_get(&info.id).ok().flatten();
        let session = if info.mode == Mode::Chat {
            let old_chat_history = old.chat_history().unwrap_or_default();
            let mut env = std::collections::BTreeMap::new();
            if let Some(conversation_id) = info
                .conversation_id
                .clone()
                .filter(|c| !c.trim().is_empty())
            {
                env.insert("PAS_LOAD_CONVERSATION_ID".into(), conversation_id);
            }
            let command = if info.command.is_empty() {
                old.agent()
                    .map(|a| vec![a.as_str().into()])
                    .unwrap_or_default()
            } else {
                info.command.clone()
            };
            self.create_with_chat_history_and_prefs(
                CreateParams {
                    command,
                    cwd: info.cwd.clone(),
                    title: Some(info.title.clone()),
                    env,
                    cols: 120,
                    rows: 40,
                    project_id: info.project_id.clone(),
                    account_id: account_id.clone(),
                    mode: Mode::Chat,
                    worktree: None,
                    worktree_id: None,
                    parent_id: None,
                    auto_close: false,
                },
                old_chat_history,
                prefs,
            )?
        } else {
            let command = if let Some(conversation_id) = info.conversation_id.clone() {
                match old.agent().or_else(|| {
                    info.command
                        .first()
                        .and_then(|c| Path::new(c).file_name())
                        .and_then(|n| n.to_str())
                        .and_then(AgentKind::parse)
                }) {
                    Some(AgentKind::Claude) => {
                        vec!["claude".into(), "--resume".into(), conversation_id]
                    }
                    Some(AgentKind::Codex) => {
                        vec!["codex".into(), "resume".into(), conversation_id]
                    }
                    Some(AgentKind::Agy) => {
                        vec!["agy".into(), "--conversation".into(), conversation_id]
                    }
                    None => info.command.clone(),
                }
            } else {
                info.command.clone()
            };
            self.create(CreateParams {
                command,
                cwd: info.cwd.clone(),
                title: Some(info.title.clone()),
                env: Default::default(),
                cols: 120,
                rows: 40,
                project_id: info.project_id.clone(),
                account_id: account_id.clone(),
                mode: info.mode,
                worktree: None,
                worktree_id: None,
                parent_id: None,
                auto_close: false,
            })?
        };
        if let Some(conv) = info.conversation_id {
            session.set_conversation_id(conv);
        }
        if let Some(agent) = old.agent() {
            session.set_agent(agent);
        }
        let _ = self.store.chat_prefs_reassign(&info.id, &session.info().id);
        self.store
            .scheduled_reassign_pending(&info.id, &session.info().id)
            .map_err(store_error_to_rpc)?;
        if let Ok(mut sessions) = self.sessions.write() {
            sessions.remove(&info.id);
        }
        if let Some(root) = self.sessions_dir() {
            let _ = fs::remove_dir_all(root.join(&info.id));
        }
        if info.mode == Mode::Chat
            && let Some(chats) = self.chats_dir()
        {
            let _ = fs::remove_file(chats.join(format!("{}.jsonl", info.id)));
        }
        if let Ok(Some(index)) = self.search_index() {
            let _ = index.remove_session(&info.id);
        }
        let _ = self.events_tx.send(Notification::new(
            EVENT_SESSION_REMOVED,
            json!(SessionRemovedEvent { id: info.id }),
        ));
        Ok(session)
    }

    pub fn get(&self, id_or_title: &str) -> Result<Arc<Session>, RpcError> {
        let sessions = self.sessions.read().expect("sessions lock poisoned");
        if let Some(s) = sessions.get(id_or_title) {
            return Ok(Arc::clone(s));
        }
        if let Some(s) = sessions.values().find(|s| s.info().title == id_or_title) {
            return Ok(Arc::clone(s));
        }
        Err(RpcError {
            code: ERR_SESSION_NOT_FOUND,
            message: format!(
                "No hay ninguna sesión llamada {id_or_title}. Mirá las disponibles con `pas list`."
            ),
        })
    }

    pub fn list(&self) -> Vec<SessionInfo> {
        self.list_with_options(false)
    }

    pub fn list_with_options(&self, include_quick: bool) -> Vec<SessionInfo> {
        let sessions = self.sessions.read().expect("sessions lock poisoned");
        let mut list: Vec<SessionInfo> = sessions
            .values()
            .map(|s| {
                let mut info = s.info();
                let detected = info.last_line.as_deref().and_then(|line| {
                    crate::quota_exhausted::detect_message(
                        line,
                        info.command
                            .first()
                            .and_then(|c| Path::new(c).file_name())
                            .and_then(|n| n.to_str())
                            .and_then(pas_core::protocol::AgentKind::parse),
                        info.account_id.clone(),
                        crate::quota::now_unix_secs(),
                    )
                });
                if let Some(out) = detected {
                    self.set_quota_out(&info.id, out);
                }
                info.quota_out = self.quota_out(&info.id);
                info.next_account = info
                    .quota_out
                    .as_ref()
                    .and_then(|_| self.next_account_for_session(&info.id));
                info
            })
            .filter(|info| include_quick || info.kind != SessionKind::Quick)
            .collect();
        list.sort_by(|a, b| a.created_at.cmp(&b.created_at).then(a.id.cmp(&b.id)));
        list
    }

    pub fn live_session_in_worktree(
        &self,
        wt: &pas_core::protocol::WorktreeInfo,
    ) -> Option<SessionInfo> {
        let wt_canon = std::fs::canonicalize(&wt.path).unwrap_or_else(|_| wt.path.clone());
        let guard = self.sessions.read().expect("sessions lock poisoned");
        for session in guard.values() {
            if session.session_kind() == SessionKind::Quick {
                continue;
            }
            let info = session.info();
            if matches!(
                info.state,
                SessionState::Exited { .. } | SessionState::Interrupted
            ) {
                continue;
            }
            let linked = session
                .place()
                .is_some_and(|p| p.worktree_id.as_deref() == Some(wt.id.as_str()));
            if linked {
                return Some(info);
            }
            let cwd_canon = std::fs::canonicalize(&info.cwd).unwrap_or_else(|_| info.cwd.clone());
            if cwd_canon.starts_with(&wt_canon) {
                return Some(info);
            }
        }
        None
    }

    pub async fn close_quick_for_place(&self, project_id: &str, worktree_id: Option<&str>) {
        let sessions: Vec<(String, Arc<Session>)> = {
            let guard = self.sessions.read().expect("sessions lock poisoned");
            guard
                .iter()
                .filter_map(|(id, session)| {
                    let place = session.place()?;
                    if session.session_kind() == SessionKind::Quick
                        && place.project_id == project_id
                        && place.worktree_id.as_deref() == worktree_id
                    {
                        Some((id.clone(), Arc::clone(session)))
                    } else {
                        None
                    }
                })
                .collect()
        };

        for (_, session) in &sessions {
            session.kill_async().await;
        }

        let mut guard = self.sessions.write().expect("sessions lock poisoned");
        for (id, _) in sessions {
            guard.remove(&id);
        }
    }

    pub async fn close_quick_for_project(&self, project_id: &str) {
        let sessions: Vec<(String, Arc<Session>)> = {
            let guard = self.sessions.read().expect("sessions lock poisoned");
            guard
                .iter()
                .filter_map(|(id, session)| {
                    let place = session.place()?;
                    if session.session_kind() == SessionKind::Quick
                        && place.project_id == project_id
                    {
                        Some((id.clone(), Arc::clone(session)))
                    } else {
                        None
                    }
                })
                .collect()
        };

        for (_, session) in &sessions {
            session.kill_async().await;
        }

        let mut guard = self.sessions.write().expect("sessions lock poisoned");
        for (id, _) in sessions {
            guard.remove(&id);
        }
    }

    fn resolve_quick_place(
        &self,
        project_id: &str,
        worktree_id: Option<&str>,
    ) -> Result<(PlaceRef, PathBuf, String), RpcError> {
        let project = self
            .store
            .get_project(project_id)
            .map_err(store_error_to_rpc)?;
        if let Some(wt_id) = worktree_id {
            let wt = self.store.get_worktree(wt_id).map_err(store_error_to_rpc)?;
            if wt.project_id != project_id || wt.state == WorktreeState::Removed {
                return Err(RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "No se encontró ese worktree en el proyecto.".into(),
                });
            }
            if !wt.path.is_dir() {
                return Err(RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: format!(
                        "La carpeta de este worktree ya no existe ({}). Borralo desde pas o recrealo.",
                        wt.path.display()
                    ),
                });
            }
            let place = PlaceRef {
                project_id: project.id,
                worktree_id: Some(wt.id),
                index: wt.place_index,
            };
            return Ok((place, wt.path, wt.branch));
        }
        if !project.path.is_dir() {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: format!(
                    "La carpeta de este proyecto ya no existe ({}).",
                    project.path.display()
                ),
            });
        }
        let place = PlaceRef {
            project_id: project.id,
            worktree_id: None,
            index: 0,
        };
        Ok((place, project.path, project.name))
    }

    fn spawn_quick_for_place(
        &self,
        place: PlaceRef,
        cwd: PathBuf,
        label: String,
    ) -> Result<QuickOpenResult, RpcError> {
        let ordinal = {
            let sessions = self.sessions.read().expect("sessions lock poisoned");
            let mut live_count = 0usize;
            let mut max_ord = 0u32;
            for s in sessions.values() {
                if s.session_kind() == SessionKind::Quick
                    && s.place() == Some(&place)
                    && !matches!(s.state(), SessionState::Exited { .. })
                {
                    live_count += 1;
                    max_ord = max_ord.max(s.quick_ordinal());
                }
            }
            if live_count >= 8 {
                return Err(RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "Ya hay 8 terminales en esta carpeta. Cerrá alguna para abrir otra."
                        .into(),
                });
            }
            max_ord + 1
        };

        let id = format!("q-{}", self.next_id_suffix());
        let command = self.resolve_quick_shell();
        let cfg = self
            .store
            .get_port_cfg(&place.project_id)
            .unwrap_or_default();
        let blk = crate::ports::block(cfg, place.index);
        let (port_vars, _warnings) =
            crate::ports::env::port_env(blk, &crate::ports::env::probe_tcp_bind);
        let mut env = std::collections::BTreeMap::new();
        for (k, v) in port_vars {
            env.insert(k, v);
        }
        let mut params = CreateParams {
            command,
            cwd,
            title: Some(format!("quick · {label} #{ordinal}")),
            env,
            cols: 120,
            rows: 30,
            project_id: Some(place.project_id.clone()),
            account_id: None,
            mode: Mode::Terminal,
            worktree: None,
            worktree_id: None,
            parent_id: None,
            auto_close: false,
        };
        if let Some(data_dir) = self.data_dir() {
            let inherited = std::env::vars().collect();
            let shell = params.command.first().cloned().unwrap_or_default();
            let worktree_id = crate::terminal_history::stable_worktree_id(
                Some(place.project_id.as_str()),
                &params.cwd,
                place.worktree_id.as_deref(),
            );
            params.env.extend(crate::terminal_history::prepare(
                &params.cwd,
                &worktree_id,
                &shell,
                self.separate_worktree_history_enabled(),
                &data_dir,
                &inherited,
            ));
        }
        let session = Session::spawn_quick(id.clone(), params, self.idle_ms, place, ordinal)
            .map_err(|e| RpcError {
                code: ERR_SPAWN_FAILED,
                message: e.to_string(),
            })?;
        self.sessions
            .write()
            .expect("sessions lock poisoned")
            .insert(id.clone(), session);
        Ok(QuickOpenResult { session_id: id })
    }

    pub fn quick_open(
        &self,
        project_id: &str,
        worktree_id: Option<&str>,
    ) -> Result<QuickOpenResult, RpcError> {
        let (place, cwd, label) = self.resolve_quick_place(project_id, worktree_id)?;
        {
            let sessions = self.sessions.read().expect("sessions lock poisoned");
            let mut existing: Vec<&Arc<Session>> = sessions
                .values()
                .filter(|s| {
                    s.session_kind() == SessionKind::Quick
                        && s.place() == Some(&place)
                        && !matches!(s.state(), SessionState::Exited { .. })
                })
                .collect();
            existing.sort_by_key(|s| s.quick_ordinal());
            if let Some(first) = existing.first() {
                return Ok(QuickOpenResult {
                    session_id: first.info().id,
                });
            }
        }
        self.spawn_quick_for_place(place, cwd, label)
    }

    pub fn quick_new(
        &self,
        project_id: &str,
        worktree_id: Option<&str>,
    ) -> Result<QuickOpenResult, RpcError> {
        let (place, cwd, label) = self.resolve_quick_place(project_id, worktree_id)?;
        self.spawn_quick_for_place(place, cwd, label)
    }

    pub fn quick_list(&self, project_id: &str) -> Result<Vec<QuickInfo>, RpcError> {
        let rows = crate::proctree::snapshot(Path::new("/proc")).unwrap_or_default();
        let sessions = self.sessions.read().expect("sessions lock poisoned");
        let mut out: Vec<QuickInfo> = sessions
            .values()
            .filter_map(|s| {
                if s.session_kind() != SessionKind::Quick {
                    return None;
                }
                let place = s.place()?.clone();
                if place.project_id != project_id {
                    return None;
                }
                let is_exited = matches!(s.state(), SessionState::Exited { .. });
                let (has_child, child_cmd) = if !is_exited && let Some(pid) = s.pid() {
                    let desc = crate::proctree::descendants(&rows, pid);
                    let cmd = desc
                        .last()
                        .map(|r| Self::read_proc_cmdline(r.pid).unwrap_or_else(|| r.comm.clone()));
                    (!desc.is_empty(), cmd)
                } else {
                    (false, None)
                };
                Some(QuickInfo {
                    session_id: s.info().id,
                    place,
                    ordinal: s.quick_ordinal(),
                    state: s.state(),
                    has_child,
                    child_cmd,
                })
            })
            .collect();
        out.sort_by_key(|q| (q.place.index, q.ordinal));
        Ok(out)
    }

    fn read_proc_cmdline(pid: u32) -> Option<String> {
        let bytes = std::fs::read(format!("/proc/{pid}/cmdline")).ok()?;
        let parts: Vec<String> = bytes
            .split(|b| *b == 0)
            .filter(|s| !s.is_empty())
            .map(|s| String::from_utf8_lossy(s).into_owned())
            .collect();
        if parts.is_empty() {
            None
        } else {
            Some(parts.join(" "))
        }
    }

    fn next_id_suffix(&self) -> String {
        let mut bytes = [0u8; 6];
        let _ = getrandom::fill(&mut bytes);
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    pub fn kill_all(&self) {
        let sessions = self.sessions.read().expect("sessions lock poisoned");
        for s in sessions.values() {
            s.kill();
        }
    }

    pub fn ssh(&self) -> &Arc<crate::ssh::SshManager> {
        &self.ssh
    }

    pub fn ssh_has_gui(&self) -> bool {
        self.events_tx.receiver_count() > 0
    }

    pub fn ssh_terminal_open(
        &self,
        params: pas_core::protocol::SshTerminalOpenParams,
    ) -> Result<pas_core::protocol::CreateResult, RpcError> {
        let (host, socket_path, env) = self
            .ssh
            .get_connected_target(&params.id)
            .map_err(crate::ssh::ssh_error_to_rpc)?;
        let command = crate::ssh::terminal::build_terminal_command(&host, &socket_path, &env);
        let cwd = std::env::var_os("HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| std::env::current_dir().ok())
            .unwrap_or_else(|| PathBuf::from("/"));
        let title = params
            .title
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| format!("ssh · {}", host.name));

        let session = self.create(CreateParams {
            command,
            cwd,
            title: Some(title),
            env: std::collections::BTreeMap::new(),
            cols: params.cols,
            rows: params.rows,
            project_id: None,
            account_id: None,
            mode: Mode::Terminal,
            worktree: None,
            worktree_id: None,
            parent_id: None,
            auto_close: false,
        })?;

        let sid = session.info().id;
        let host_id = host.id.clone();
        self.ssh.register_terminal_session(&host_id, &sid);

        let ssh = Arc::clone(&self.ssh);
        let sess_watch = Arc::clone(&session);
        let sid_watch = sid.clone();
        tokio::spawn(async move {
            let mut rx = sess_watch.subscribe_state();
            loop {
                let st = rx.borrow_and_update().clone();
                if let SessionState::Exited { code } = st {
                    let dropped = code != Some(0) || ssh.is_host_disconnected(&host_id);
                    if dropped && !sess_watch.kill_requested() {
                        sess_watch
                            .append_system_notice(crate::ssh::terminal::TERMINAL_DROP_MESSAGE);
                    }
                    ssh.unregister_terminal_session(&host_id, &sid_watch);
                    break;
                }
                if rx.changed().await.is_err() {
                    break;
                }
            }
        });

        Ok(pas_core::protocol::CreateResult { id: sid })
    }

    pub fn ssh_tunnel_open(&self, host_id: &str, tunnel_id: &str) -> Result<String, RpcError> {
        let url = self
            .ssh
            .tunnel_open_url(host_id, tunnel_id)
            .map_err(crate::ssh::ssh_error_to_rpc)?;
        let _ = self.launcher.launch(crate::open::LaunchRequest {
            program: PathBuf::from("xdg-open"),
            args: vec![std::ffi::OsString::from(&url)],
            cwd: None,
            initial: None,
        });
        Ok(url)
    }

    pub fn ssh_open_vscode(
        &self,
        host_or_id: &str,
        remote_path: &str,
    ) -> Result<Vec<String>, RpcError> {
        let host = self
            .ssh
            .find_host(host_or_id)
            .map_err(crate::ssh::ssh_error_to_rpc)?;
        crate::ssh::upload::open_vscode(&host, remote_path, self.launcher.as_ref())
            .map_err(crate::ssh::ssh_error_to_rpc)
    }

    pub fn start_worktree_job(
        &self,
        params: pas_core::protocol::WorktreeStartParams,
    ) -> Result<pas_core::protocol::WorktreeStartResult, RpcError> {
        let wt_dir = self.worktrees_dir();
        let job_id = self
            .worktree_jobs
            .start(Arc::clone(&self.store), wt_dir, params)
            .map_err(worktree::worktree_error_to_rpc)?;
        Ok(pas_core::protocol::WorktreeStartResult { job_id })
    }

    pub fn get_worktree_job(
        &self,
        job_id: &str,
    ) -> Result<pas_core::protocol::WorktreeJob, RpcError> {
        self.worktree_jobs.get(job_id).ok_or_else(|| RpcError {
            code: ERR_WORKTREE_NOT_FOUND,
            message: "No encontré ese trabajo de worktree. Volvé a intentar crearlo.".into(),
        })
    }

    pub fn cancel_worktree_job(&self, job_id: &str) {
        self.worktree_jobs.cancel(job_id);
    }

    pub async fn kill_all_async(&self) {
        self.worktree_jobs.cancel_all();
        self.ssh.disconnect_all().await;
        let sessions: Vec<Arc<Session>> = {
            let guard = self.sessions.read().expect("sessions lock poisoned");
            guard.values().cloned().collect()
        };
        let mut set = tokio::task::JoinSet::new();
        for s in sessions {
            set.spawn(async move {
                s.kill_async().await;
            });
        }
        while set.join_next().await.is_some() {}
    }
}

pub(crate) fn session_error_to_rpc(err: SessionError) -> RpcError {
    let code = match err {
        SessionError::Spawn { .. } => ERR_SPAWN_FAILED,
        SessionError::Timeout { .. } => ERR_WAIT_TIMEOUT,
        SessionError::Exited { .. } => ERR_SESSION_EXITED,
        SessionError::InvalidSize => ERR_INVALID_PARAMS,
        SessionError::WrongMode { .. } => ERR_WRONG_SESSION_MODE,
        SessionError::PermissionNotFound { .. } => ERR_PERMISSION_NOT_FOUND,
        SessionError::ChatBusy { .. } => ERR_CHAT_BUSY,
        SessionError::Io(_) => -32603,
        SessionError::Restored => pas_core::protocol::ERR_SESSION_EXITED,
    };
    RpcError {
        code,
        message: err.to_string(),
    }
}

pub(crate) fn acp_error_to_rpc(err: AcpError) -> RpcError {
    let code = match err {
        AcpError::MissingAdapter(_) => ERR_ADAPTER_NOT_FOUND,
        AcpError::BuiltInAdapter | AcpError::NoDataDir => ERR_INVALID_PARAMS,
        AcpError::InstallFailed(_) => ERR_ADAPTER_INSTALL_FAILED,
        AcpError::Io(_) => -32603,
    };
    RpcError {
        code,
        message: err.to_string(),
    }
}

fn unique_title(sessions: &HashMap<String, Arc<Session>>, base: &str) -> String {
    let exists = |candidate: &str| sessions.values().any(|s| s.info().title == candidate);
    if !exists(base) {
        return base.to_string();
    }
    let mut n = 2u32;
    loop {
        let candidate = format!("{base}-{n}");
        if !exists(&candidate) {
            return candidate;
        }
        n += 1;
    }
}

fn unique_id(sessions: &HashMap<String, Arc<Session>>) -> String {
    let mut bytes = [0u8; 4];
    loop {
        getrandom::fill(&mut bytes).expect("falló getrandom");
        let id = format!(
            "{:02x}{:02x}{:02x}{:02x}",
            bytes[0], bytes[1], bytes[2], bytes[3]
        );
        if !sessions.contains_key(&id) {
            return id;
        }
    }
}

fn checkpoint_label(prompt: Option<&str>, seq: u32) -> String {
    let trimmed = prompt.unwrap_or("").trim();
    if trimmed.is_empty() {
        return format!("Turno {seq}");
    }
    let single_line: String = trimmed.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = single_line.chars().take(60).collect();
    if single_line.chars().count() > 60 {
        out.push('…');
    }
    out
}

fn map_change_effect(effect: ChangeEffect) -> CheckpointChangeEffect {
    match effect {
        ChangeEffect::Revert => CheckpointChangeEffect::Revert,
        ChangeEffect::DeleteNew => CheckpointChangeEffect::DeleteNew,
        ChangeEffect::Recreate => CheckpointChangeEffect::Recreate,
    }
}

fn format_checkpoint_note(label: &str, changes: &[CheckpointFileChange]) -> String {
    let n = changes.len();
    let files_word = if n == 1 { "archivo" } else { "archivos" };
    let preview: Vec<&str> = changes.iter().take(6).map(|c| c.path.as_str()).collect();
    let mut list = preview.join(", ");
    if n > 6 {
        list.push_str(&format!(", y {} más", n - 6));
    }
    format!(
        "Nota de pas: el usuario deshizo los cambios del turno '{label}' ({n} {files_word}: {list}). Los archivos volvieron a como estaban antes de ese turno."
    )
}

fn checkpoint_err_to_rpc(err: CheckpointError) -> RpcError {
    let code = match err {
        CheckpointError::NonGit(_) => ERR_NOT_A_GIT_REPO,
        CheckpointError::IndexLock(_)
        | CheckpointError::Timeout(_)
        | CheckpointError::RefMissing(_)
        | CheckpointError::Unavailable(_)
        | CheckpointError::RestoreFailed(_) => ERR_INVALID_PARAMS,
    };
    RpcError {
        code,
        message: err.to_string(),
    }
}

impl Manager {
    pub fn set_checkpoint_git_for_test(&self, git_bin: PathBuf, budget: Duration) {
        *self
            .checkpoint_git_override
            .write()
            .expect("checkpoint_git_override lock poisoned") = Some((git_bin, budget));
    }

    fn checkpoint_queue_lock(&self, session_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut map = self
            .checkpoint_states
            .lock()
            .expect("checkpoint_states lock poisoned");
        let entry = map.entry(session_id.to_string()).or_default();
        if let Some(lock) = &entry.queue_lock {
            Arc::clone(lock)
        } else {
            let lock = Arc::new(tokio::sync::Mutex::new(()));
            entry.queue_lock = Some(Arc::clone(&lock));
            lock
        }
    }

    fn emit_checkpoint_changed(&self, session_id: &str) {
        let _ = self.events_tx.send(Notification::new(
            EVENT_CHECKPOINT_CHANGED,
            json!(CheckpointChangedEvent {
                session_id: session_id.to_string(),
            }),
        ));
    }

    pub fn apply_session_hook(
        &self,
        id: &str,
        agent: AgentKind,
        event: &str,
        prompt: Option<&str>,
    ) -> Result<(), RpcError> {
        self.apply_session_hook_with_conversation(id, agent, event, prompt, None)
    }

    pub fn apply_session_hook_with_conversation(
        &self,
        id: &str,
        agent: AgentKind,
        event: &str,
        prompt: Option<&str>,
        conversation_id: Option<&str>,
    ) -> Result<(), RpcError> {
        let session = self.get(id)?;
        session.set_agent(agent);
        if let Some(conversation_id) = conversation_id.filter(|id| !id.trim().is_empty()) {
            session.set_conversation_id(conversation_id.trim().to_string());
        }
        session.apply_hook(agent, event);
        // Los hooks son una fuente externa de estado. Publicar el estado aquí
        // hace que los clientes conectados lo vean inmediatamente, incluso si
        // el watcher de la sesión todavía está entre dos cambios del PTY.
        let info = session.info();
        let _ = self.events_tx.send(Notification::new(
            EVENT_SESSION_STATE,
            json!(make_state_event(info)),
        ));
        let is_start = matches!(
            (agent, event),
            (AgentKind::Claude, "UserPromptSubmit")
                | (AgentKind::Codex, "user_prompt_submit")
                | (AgentKind::Agy, "PreInvocation")
        );
        let is_stop = matches!(
            (agent, event),
            (AgentKind::Claude, "Stop") | (AgentKind::Codex, "stop") | (AgentKind::Agy, "Stop")
        );
        if is_start {
            self.spawn_checkpoint_before(id, prompt);
        } else if is_stop {
            self.spawn_checkpoint_after(id);
        }
        Ok(())
    }

    pub async fn capture_before_for_prompt(&self, session_id: &str, prompt: Option<&str>) {
        let Ok(session) = self.get(session_id) else {
            return;
        };
        let Some(mgr) = self.self_weak.upgrade() else {
            return;
        };
        let info = session.info();
        let cwd = PathBuf::from(&info.cwd);
        let prompt_owned = prompt.map(str::to_string);
        let sid = info.id.clone();
        let lock = self.checkpoint_queue_lock(&sid);
        let _guard = lock.lock().await;
        let _ = tokio::task::spawn_blocking(move || {
            mgr.capture_before_sync(&sid, &cwd, prompt_owned.as_deref());
        })
        .await;
    }

    pub fn spawn_checkpoint_before(&self, session_id: &str, prompt: Option<&str>) {
        let Ok(session) = self.get(session_id) else {
            return;
        };
        let Some(mgr) = self.self_weak.upgrade() else {
            return;
        };
        let info = session.info();
        let cwd = PathBuf::from(&info.cwd);
        let prompt_owned = prompt.map(str::to_string);
        let sid = info.id.clone();
        let lock = self.checkpoint_queue_lock(&sid);

        tokio::spawn(async move {
            let _guard = lock.lock().await;
            mgr.capture_before_sync(&sid, &cwd, prompt_owned.as_deref());
        });
    }

    pub fn spawn_checkpoint_after(&self, session_id: &str) {
        let Ok(session) = self.get(session_id) else {
            return;
        };
        let Some(mgr) = self.self_weak.upgrade() else {
            return;
        };
        let info = session.info();
        let cwd = PathBuf::from(&info.cwd);
        let sid = info.id.clone();
        let lock = self.checkpoint_queue_lock(&sid);

        tokio::spawn(async move {
            let _guard = lock.lock().await;
            mgr.capture_after_sync(&sid, &cwd);
        });
    }

    pub fn capture_before_sync(&self, session_id: &str, cwd: &Path, prompt: Option<&str>) {
        {
            let mut map = self
                .checkpoint_states
                .lock()
                .expect("checkpoint_states lock poisoned");
            let st = map.entry(session_id.to_string()).or_default();
            if let Some(until) = st.paused_until {
                if Instant::now() < until {
                    return;
                }
                st.paused_until = None;
                st.consecutive_timeouts = 0;
            }
        }

        let seq = match self.store.next_checkpoint_seq(session_id) {
            Ok(s) => s,
            Err(_) => return,
        };
        let label = checkpoint_label(prompt, seq);
        let prev_tree = self
            .store
            .latest_after_checkpoint(session_id)
            .ok()
            .flatten()
            .and_then(|c| c.after.map(|r| r.tree_oid));

        let (git_bin, budget) = self
            .checkpoint_git_override
            .read()
            .expect("checkpoint_git_override lock poisoned")
            .clone()
            .unwrap_or_else(|| (PathBuf::from("git"), Duration::from_secs(5)));

        let res = checkpoint::capture_with_git_and_budget(
            cwd,
            session_id,
            seq,
            Phase::Before,
            &git_bin,
            budget,
            prev_tree.as_deref(),
        );

        match res {
            Ok(cp_ref) => {
                let _ = self.store.insert_checkpoint_before(
                    session_id,
                    seq,
                    &label,
                    &cwd.to_string_lossy(),
                    Some(&cp_ref),
                    CheckpointStateDto::Ready,
                    None,
                    false,
                );
                let mut map = self
                    .checkpoint_states
                    .lock()
                    .expect("checkpoint_states lock poisoned");
                let st = map.entry(session_id.to_string()).or_default();
                st.active_seq = Some(seq);
                st.consecutive_timeouts = 0;
                self.emit_checkpoint_changed(session_id);
            }
            Err(CheckpointError::Timeout(msg)) => {
                let _ = self.store.insert_checkpoint_before(
                    session_id,
                    seq,
                    &label,
                    &cwd.to_string_lossy(),
                    None,
                    CheckpointStateDto::Unavailable,
                    Some(&msg),
                    false,
                );
                let mut map = self
                    .checkpoint_states
                    .lock()
                    .expect("checkpoint_states lock poisoned");
                let st = map.entry(session_id.to_string()).or_default();
                st.active_seq = None;
                st.consecutive_timeouts += 1;
                if st.consecutive_timeouts >= 2 {
                    st.paused_until = Some(Instant::now() + Duration::from_secs(300));
                }
                self.emit_checkpoint_changed(session_id);
            }
            Err(err) => {
                let _ = self.store.insert_checkpoint_before(
                    session_id,
                    seq,
                    &label,
                    &cwd.to_string_lossy(),
                    None,
                    CheckpointStateDto::Unavailable,
                    Some(&err.to_string()),
                    false,
                );
                let mut map = self
                    .checkpoint_states
                    .lock()
                    .expect("checkpoint_states lock poisoned");
                let st = map.entry(session_id.to_string()).or_default();
                st.active_seq = None;
                self.emit_checkpoint_changed(session_id);
            }
        }
    }

    pub fn capture_after_sync(&self, session_id: &str, cwd: &Path) {
        let active_seq = {
            let mut map = self
                .checkpoint_states
                .lock()
                .expect("checkpoint_states lock poisoned");
            map.get_mut(session_id).and_then(|st| st.active_seq.take())
        };
        let Some(seq) = active_seq else {
            return;
        };
        let Ok(Some(stored)) = self.store.get_checkpoint(session_id, seq) else {
            return;
        };
        let Some(before_ref) = stored.before else {
            return;
        };

        let (git_bin, budget) = self
            .checkpoint_git_override
            .read()
            .expect("checkpoint_git_override lock poisoned")
            .clone()
            .unwrap_or_else(|| (PathBuf::from("git"), Duration::from_secs(5)));

        match checkpoint::capture_with_git_and_budget(
            cwd,
            session_id,
            seq,
            Phase::After,
            &git_bin,
            budget,
            Some(&before_ref.tree_oid),
        ) {
            Ok(after_ref) => {
                let (files, added, removed) =
                    checkpoint::diff_stats(cwd, &before_ref.tree_oid, &after_ref.tree_oid)
                        .unwrap_or((0, 0, 0));
                let _ = self
                    .store
                    .update_checkpoint_after(session_id, seq, &after_ref, files, added, removed);
                if let Ok(deleted) = checkpoint::prune(cwd, session_id, 30) {
                    if deleted > 0 {
                        let _ = self
                            .store
                            .mark_checkpoints_pruned_except_newest(session_id, 30);
                    }
                }
                self.emit_checkpoint_changed(session_id);
            }
            Err(err) => {
                let _ = self
                    .store
                    .mark_checkpoint_unavailable(session_id, seq, &err.to_string());
                self.emit_checkpoint_changed(session_id);
            }
        }
    }

    pub fn is_checkpoint_capture_paused(&self, session_id: &str) -> bool {
        let map = self
            .checkpoint_states
            .lock()
            .expect("checkpoint_states lock poisoned");
        map.get(session_id)
            .and_then(|st| st.paused_until)
            .is_some_and(|u| Instant::now() < u)
    }

    pub fn mark_checkpoints_closed(&self, session_id: &str) {
        let now = quota::now_unix_secs() as u64;
        let _ = self.store.mark_session_checkpoints_closed(session_id, now);
        let _ = self.store.mark_notes_closed_at(session_id, now);
    }

    pub fn prune_expired_checkpoints_at(&self, now_ts: u64) -> usize {
        let cutoff = now_ts.saturating_sub(7 * 24 * 60 * 60);
        let _ = self.store.prune_expired_notes(cutoff);
        let Ok(expired) = self.store.expired_closed_sessions(cutoff) else {
            return 0;
        };
        let mut total = 0_usize;
        for (sid, cwd) in expired {
            if let Ok(n) = checkpoint::delete_session_refs(Path::new(&cwd), &sid) {
                total += n;
            }
            let _ = self.store.mark_session_checkpoints_pruned(&sid);
        }
        total
    }

    pub fn checkpoint_list(&self, session_id: &str) -> Result<Vec<CheckpointInfo>, RpcError> {
        let rows = self
            .store
            .list_checkpoints(session_id)
            .map_err(store_error_to_rpc)?;
        Ok(rows.into_iter().map(|r| r.to_info()).collect())
    }

    fn check_restore_locks(&self, session_id: &str, cwd: &Path) -> Result<(), RpcError> {
        let sessions = self.sessions.read().expect("sessions rwlock poisoned");
        if let Some(own) = sessions.get(session_id) {
            if own.state() == SessionState::Running {
                return Err(RpcError {
                    code: ERR_SESSION_RUNNING,
                    message: "Pará o esperá a que el agente termine el turno antes de deshacer."
                        .into(),
                });
            }
        }
        let target_canon = std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
        for (other_id, other) in sessions.iter() {
            if other_id == session_id {
                continue;
            }
            if other.state() != SessionState::Running {
                continue;
            }
            let other_info = other.info();
            let other_path = std::fs::canonicalize(&other_info.cwd)
                .unwrap_or_else(|_| PathBuf::from(&other_info.cwd));
            if other_path == target_canon
                || other_path.starts_with(&target_canon)
                || target_canon.starts_with(&other_path)
            {
                return Err(RpcError {
                    code: ERR_SESSION_RUNNING,
                    message: format!(
                        "No puedo deshacer: la sesión '{}' está trabajando en esta carpeta. Esperá a que termine o parala.",
                        other_info.title
                    ),
                });
            }
        }
        Ok(())
    }

    pub fn checkpoint_plan(
        &self,
        session_id: &str,
        seq: u32,
    ) -> Result<CheckpointRestorePlan, RpcError> {
        let stored = self
            .store
            .get_checkpoint(session_id, seq)
            .map_err(store_error_to_rpc)?
            .ok_or_else(|| RpcError {
                code: ERR_INVALID_PARAMS,
                message: "Ese punto ya no está disponible.".into(),
            })?;
        if stored.state != CheckpointStateDto::Ready {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: stored
                    .reason
                    .unwrap_or_else(|| "Ese punto ya no está disponible.".into()),
            });
        }
        let target_ref = stored.before.ok_or_else(|| RpcError {
            code: ERR_INVALID_PARAMS,
            message: "Ese punto ya no está disponible.".into(),
        })?;
        let last_after = if stored.is_redo {
            None
        } else {
            self.store
                .latest_after_checkpoint(session_id)
                .map_err(store_error_to_rpc)?
                .and_then(|c| c.after)
        };
        let cwd = PathBuf::from(&stored.cwd);
        let plan = checkpoint::plan_restore(&cwd, &target_ref, last_after.as_ref())
            .map_err(checkpoint_err_to_rpc)?;

        Ok(CheckpointRestorePlan {
            seq: stored.seq,
            label: stored.label,
            created_at: stored.created_at,
            changes: plan
                .changes
                .into_iter()
                .map(|c| CheckpointFileChange {
                    path: c.path,
                    effect: map_change_effect(c.effect),
                })
                .collect(),
            manual_edits: plan.manual_edits,
        })
    }

    pub fn checkpoint_restore(
        &self,
        session_id: &str,
        seq: u32,
    ) -> Result<CheckpointRestoreResult, RpcError> {
        let stored = self
            .store
            .get_checkpoint(session_id, seq)
            .map_err(store_error_to_rpc)?
            .ok_or_else(|| RpcError {
                code: ERR_INVALID_PARAMS,
                message: "Ese punto ya no está disponible.".into(),
            })?;
        if stored.state != CheckpointStateDto::Ready {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: stored
                    .reason
                    .unwrap_or_else(|| "Ese punto ya no está disponible.".into()),
            });
        }
        let target_ref = stored.before.clone().ok_or_else(|| RpcError {
            code: ERR_INVALID_PARAMS,
            message: "Ese punto ya no está disponible.".into(),
        })?;
        let cwd = PathBuf::from(&stored.cwd);
        self.check_restore_locks(session_id, &cwd)?;

        let plan_dto = self.checkpoint_plan(session_id, seq)?;
        let raw_plan = checkpoint::RestorePlan {
            changes: plan_dto
                .changes
                .iter()
                .map(|c| checkpoint::FileChange {
                    path: c.path.clone(),
                    effect: match c.effect {
                        CheckpointChangeEffect::Revert => ChangeEffect::Revert,
                        CheckpointChangeEffect::DeleteNew => ChangeEffect::DeleteNew,
                        CheckpointChangeEffect::Recreate => ChangeEffect::Recreate,
                    },
                })
                .collect(),
            manual_edits: plan_dto.manual_edits.clone(),
        };

        let redo_seq = self
            .store
            .next_checkpoint_seq(session_id)
            .map_err(store_error_to_rpc)?;
        let backup_ref = checkpoint::restore(&cwd, session_id, redo_seq, &raw_plan, &target_ref)
            .map_err(checkpoint_err_to_rpc)?;

        let (files, added, removed) = checkpoint::diff_stats(
            &cwd,
            &backup_ref.tree_oid,
            &target_ref.tree_oid,
        )
        .unwrap_or((plan_dto.changes.len() as u32, 0, 0));

        let redo_label = format!("Rehacer: {}", stored.label);
        let _ = self.store.insert_checkpoint_before(
            session_id,
            redo_seq,
            &redo_label,
            &stored.cwd,
            Some(&backup_ref),
            CheckpointStateDto::Ready,
            None,
            true,
        );
        let _ = self.store.update_checkpoint_after(
            session_id,
            redo_seq,
            &target_ref,
            files,
            added,
            removed,
        );

        self.emit_checkpoint_changed(session_id);
        let note = format_checkpoint_note(&stored.label, &plan_dto.changes);
        Ok(CheckpointRestoreResult { redo_seq, note })
    }

    pub fn checkpoint_note(
        &self,
        session_id: &str,
        seq: u32,
    ) -> Result<CheckpointNoteResult, RpcError> {
        let plan = self.checkpoint_plan(session_id, seq)?;
        Ok(CheckpointNoteResult {
            note: format_checkpoint_note(&plan.label, &plan.changes),
        })
    }

    fn emit_notes_changed(&self, session_id: &str) {
        let _ = self.events_tx.send(Notification::new(
            EVENT_NOTES_CHANGED,
            json!(NotesChangedEvent {
                session_id: session_id.to_string(),
            }),
        ));
    }

    fn rpc_err(code: i32, message: impl Into<String>) -> RpcError {
        RpcError {
            code,
            message: message.into(),
        }
    }

    pub fn diff_get(&self, session_id: &str, scope: DiffScope) -> Result<DiffResult, RpcError> {
        let session = self.get(session_id)?;
        let cwd = session.info().cwd;
        let cwd_path = Path::new(&cwd);
        let map_git_err = |err: GitDiffError| match err {
            GitDiffError::NotGit(msg) => Self::rpc_err(ERR_NOT_A_GIT_REPO, msg),
            GitDiffError::GitFailed(msg) => Self::rpc_err(ERR_INVALID_PARAMS, msg),
        };
        match scope {
            DiffScope::Uncommitted => gitdiff::diff_uncommitted(cwd_path).map_err(map_git_err),
            DiffScope::LastTurn => {
                let list = self
                    .store
                    .list_checkpoints(session_id)
                    .map_err(|e| Self::rpc_err(ERR_INVALID_PARAMS, e.to_string()))?;
                let cp = list
                    .into_iter()
                    .find(|c| {
                        !c.is_redo
                            && c.state == CheckpointStateDto::Ready
                            && c.before.is_some()
                            && c.after.is_some()
                    })
                    .ok_or_else(|| {
                        Self::rpc_err(
                            ERR_NO_CHECKPOINTS,
                            "Sin puntos de restauración en esta sesión",
                        )
                    })?;
                let before = cp.before.unwrap();
                let after = cp.after.unwrap();
                gitdiff::diff_trees(cwd_path, &before.tree_oid, &after.tree_oid)
                    .map_err(map_git_err)
            }
            DiffScope::Turn { seq } => {
                let cp = self
                    .store
                    .get_checkpoint(session_id, seq)
                    .map_err(|e| Self::rpc_err(ERR_INVALID_PARAMS, e.to_string()))?
                    .ok_or_else(|| {
                        Self::rpc_err(
                            ERR_NO_CHECKPOINTS,
                            "Sin puntos de restauración en esta sesión",
                        )
                    })?;
                let (Some(before), Some(after)) = (cp.before, cp.after) else {
                    return Err(Self::rpc_err(
                        ERR_NO_CHECKPOINTS,
                        "Sin puntos de restauración en esta sesión",
                    ));
                };
                gitdiff::diff_trees(cwd_path, &before.tree_oid, &after.tree_oid)
                    .map_err(map_git_err)
            }
        }
    }

    pub fn notes_list(&self, session_id: &str) -> Result<Vec<DiffNoteDto>, RpcError> {
        self.store
            .list_notes(session_id)
            .map_err(|e| Self::rpc_err(ERR_INVALID_PARAMS, e.to_string()))
    }

    pub fn notes_create(&self, params: NotesCreateParams) -> Result<DiffNoteDto, RpcError> {
        notes::validate_create_params(&params)
            .map_err(|msg| Self::rpc_err(ERR_INVALID_PARAMS, msg))?;
        let session = self.get(&params.session_id)?;
        let cwd = session.info().cwd;
        let root = gitdiff::repo_root(Path::new(&cwd)).map_err(|err| match err {
            GitDiffError::NotGit(msg) => Self::rpc_err(ERR_NOT_A_GIT_REPO, msg),
            GitDiffError::GitFailed(msg) => Self::rpc_err(ERR_INVALID_PARAMS, msg),
        })?;
        let note = self
            .store
            .create_note(&params, &root)
            .map_err(|e| Self::rpc_err(ERR_INVALID_PARAMS, e.to_string()))?;
        self.emit_notes_changed(&params.session_id);
        Ok(note)
    }

    pub fn notes_update(&self, params: NotesUpdateParams) -> Result<DiffNoteDto, RpcError> {
        if params.body.trim().is_empty() {
            return Err(Self::rpc_err(
                ERR_INVALID_PARAMS,
                "La nota no puede estar vacía.",
            ));
        }
        let note = self
            .store
            .update_note(&params)
            .map_err(|e| Self::rpc_err(ERR_INVALID_PARAMS, e.to_string()))?
            .ok_or_else(|| Self::rpc_err(ERR_INVALID_PARAMS, "Nota no encontrada."))?;
        self.emit_notes_changed(&note.session_id);
        Ok(note)
    }

    pub fn notes_delete(&self, id: i64) -> Result<(), RpcError> {
        if let Some(sid) = self
            .store
            .delete_note(id)
            .map_err(|e| Self::rpc_err(ERR_INVALID_PARAMS, e.to_string()))?
        {
            self.emit_notes_changed(&sid);
        }
        Ok(())
    }

    pub fn notes_delete_sent(&self, session_id: &str) -> Result<(), RpcError> {
        let deleted = self
            .store
            .delete_sent_notes(session_id)
            .map_err(|e| Self::rpc_err(ERR_INVALID_PARAMS, e.to_string()))?;
        if deleted > 0 {
            self.emit_notes_changed(session_id);
        }
        Ok(())
    }

    pub fn notes_mark_sent(&self, ids: &[i64]) -> Result<(), RpcError> {
        let sessions = self
            .store
            .mark_notes_sent(ids)
            .map_err(|e| Self::rpc_err(ERR_INVALID_PARAMS, e.to_string()))?;
        for sid in sessions {
            self.emit_notes_changed(&sid);
        }
        Ok(())
    }

    fn setup_log_dir(&self) -> PathBuf {
        self.acp_env
            .data_dir
            .as_deref()
            .map(|p| p.join("setup-logs"))
            .or_else(|| {
                self.accounts_dir
                    .as_deref()
                    .and_then(Path::parent)
                    .map(|p| p.join("setup-logs"))
            })
            .unwrap_or_else(|| std::env::temp_dir().join("pas-setup-logs"))
    }

    fn prepare_worktree_setup(
        &self,
        wt: &pas_core::protocol::WorktreeInfo,
    ) -> Option<PreparedSetup> {
        let project = self.store.get_project(&wt.project_id).ok()?;
        let local = self.store.get_setup_local(&project.id).ok().flatten();
        let resolved = match setup_config::load_setup(&project.path, local) {
            Ok(r) => r,
            Err(err) => {
                return Some(PreparedSetup {
                    wt_path: wt.path.clone(),
                    main_path: project.path,
                    branch: wt.branch.clone(),
                    resolved: None,
                    trust_required: None,
                    wait_for_setup: true,
                    initial_state: SetupState {
                        steps: Vec::new(),
                        current: 0,
                        log_tail: Vec::new(),
                        failed_message: None,
                        failed_hint: None,
                        error_message: Some(err.to_string()),
                        trust_required: None,
                        finished: false,
                        waiting_for_agent: true,
                        log_path: None,
                    },
                });
            }
        };
        if resolved.copy.is_empty() && resolved.link.is_empty() && resolved.setup.is_empty() {
            return None;
        }
        let trust_required = if let Some(hash) = resolved.repo_hash.clone() {
            let approved = self.store.get_setup_trust(&project.id).ok().flatten();
            if approved.as_deref() == Some(hash.as_str()) {
                None
            } else {
                let raw = setup_config::read_repo_setup_raw(&project.path).ok();
                let file_name = raw
                    .as_ref()
                    .and_then(|r| r.source_file.clone())
                    .or_else(|| resolved.repo_file.clone())
                    .unwrap_or_else(|| ".pas/worktree.toml".to_string());
                let commands = raw
                    .and_then(|r| r.config)
                    .map(|c| {
                        let mut cmds = Vec::new();
                        if !c.copy.is_empty() {
                            cmds.push(format!("Copiar: {}", c.copy.join(", ")));
                        }
                        if !c.link.is_empty() {
                            cmds.push(format!("Enlazar: {}", c.link.join(", ")));
                        }
                        cmds.extend(c.setup);
                        cmds.extend(c.teardown);
                        cmds
                    })
                    .unwrap_or_default();
                Some(SetupTrustRequired {
                    hash,
                    commands,
                    file_name,
                })
            }
        } else {
            None
        };

        let wait_for_setup = resolved.wait_for_setup;
        let initial_state = SetupState {
            steps: Vec::new(),
            current: 0,
            log_tail: Vec::new(),
            failed_message: None,
            failed_hint: None,
            error_message: None,
            trust_required: trust_required.clone(),
            finished: false,
            waiting_for_agent: wait_for_setup,
            log_path: None,
        };

        Some(PreparedSetup {
            wt_path: wt.path.clone(),
            main_path: project.path,
            branch: wt.branch.clone(),
            resolved: Some(resolved),
            trust_required,
            wait_for_setup,
            initial_state,
        })
    }

    fn emit_session_setup(&self, session: &Session) {
        let _ = self.events_tx.send(Notification::new(
            EVENT_SESSION_STATE,
            json!(make_state_event(session.info())),
        ));
    }

    fn lookup_session(&self, id: &str) -> Result<Arc<Session>, RpcError> {
        self.sessions
            .read()
            .expect("sessions lock poisoned")
            .get(id)
            .cloned()
            .ok_or_else(|| RpcError {
                code: ERR_SESSION_NOT_FOUND,
                message: format!("Sesión no encontrada: {id}"),
            })
    }

    fn spawn_setup_runner(
        &self,
        session: Arc<Session>,
        wt_path: PathBuf,
        main_path: PathBuf,
        branch: String,
        resolved: ResolvedSetup,
        from_step: usize,
    ) {
        let events_tx = self.events_tx.clone();
        let log_dir = self.setup_log_dir();
        let wt_name = wt_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&branch)
            .to_string();
        let (cancel_tx, cancel_rx) = watch::channel(false);
        session.set_setup_cancel(cancel_tx);

        tokio::spawn(async move {
            let sid = session.info().id;
            let session_for_cb = Arc::clone(&session);
            let events_for_cb = events_tx.clone();
            let outcome = setup_run::run_setup(
                &sid,
                &wt_path,
                &main_path,
                &branch,
                &wt_name,
                &resolved,
                &log_dir,
                setup_run::DEFAULT_STEP_TIMEOUT,
                from_step,
                cancel_rx,
                move |st| {
                    session_for_cb.set_setup(Some(st));
                    let _ = events_for_cb.send(Notification::new(
                        EVENT_SESSION_STATE,
                        json!(make_state_event(session_for_cb.info())),
                    ));
                },
            )
            .await;

            match outcome {
                SetupOutcome::Done => {
                    let _ = session.start_deferred_agent();
                    if let Some(mut st) = session.setup() {
                        st.finished = true;
                        st.waiting_for_agent = false;
                        session.set_setup(Some(st));
                    }
                    let _ = events_tx.send(Notification::new(
                        EVENT_SESSION_STATE,
                        json!(make_state_event(session.info())),
                    ));
                }
                SetupOutcome::Failed { .. } | SetupOutcome::Cancelled => {
                    let _ = events_tx.send(Notification::new(
                        EVENT_SESSION_STATE,
                        json!(make_state_event(session.info())),
                    ));
                }
            }
        });
    }

    pub fn setup_get(&self, params: SetupGetParams) -> Result<SetupGetResult, RpcError> {
        let project = self
            .store
            .get_project(&params.project_id)
            .map_err(store_error_to_rpc)?;
        let (raw_res, error) = match setup_config::read_repo_setup_raw(&project.path) {
            Ok(raw) => (Some(raw), None),
            Err(err) => (None, Some(err.to_string())),
        };
        let local_config = self
            .store
            .get_setup_local(&project.id)
            .map_err(store_error_to_rpc)?
            .unwrap_or_default();
        let repo_hash = raw_res.as_ref().and_then(|r| r.hash.clone());
        let trusted = match repo_hash.as_deref() {
            Some(h) => {
                self.store
                    .get_setup_trust(&project.id)
                    .map_err(store_error_to_rpc)?
                    .as_deref()
                    == Some(h)
            }
            None => true,
        };
        Ok(SetupGetResult {
            repo_config: raw_res.as_ref().and_then(|r| r.config.clone()),
            repo_source_file: raw_res.as_ref().and_then(|r| r.source_file.clone()),
            has_orca_yaml: raw_res.as_ref().is_some_and(|r| r.has_orca_yaml)
                || project.path.join("orca.yaml").exists(),
            has_pas_toml: raw_res.as_ref().is_some_and(|r| r.has_pas_toml)
                || project.path.join(".pas").join("worktree.toml").exists(),
            local_config,
            trusted,
            repo_hash,
            error,
        })
    }

    pub fn setup_save(&self, params: SetupSaveParams) -> Result<(), RpcError> {
        let project = self
            .store
            .get_project(&params.project_id)
            .map_err(store_error_to_rpc)?;
        match params.target {
            SetupSource::Local => self
                .store
                .set_setup_local(&project.id, &params.config)
                .map_err(store_error_to_rpc),
            SetupSource::Repo => {
                let hash = setup_config::save_repo_setup(&project.path, &params.config)
                    .map_err(setup_config_err)?;
                self.store
                    .set_setup_trust(&project.id, &hash)
                    .map_err(store_error_to_rpc)
            }
        }
    }

    pub fn setup_trust(&self, params: SetupTrustParams) -> Result<(), RpcError> {
        let project = self
            .store
            .get_project(&params.project_id)
            .map_err(store_error_to_rpc)?;
        self.store
            .set_setup_trust(&project.id, &params.hash)
            .map_err(store_error_to_rpc)?;

        let waiting_sessions: Vec<Arc<Session>> = {
            let guard = self.sessions.read().expect("sessions lock poisoned");
            guard
                .values()
                .filter(|s| {
                    let info = s.info();
                    info.project_id.as_deref() == Some(project.id.as_str())
                        && info
                            .setup
                            .as_ref()
                            .and_then(|st| st.trust_required.as_ref())
                            .is_some_and(|t| t.hash == params.hash)
                })
                .cloned()
                .collect()
        };

        for session in waiting_sessions {
            if let Some(wt) = session.info().worktree
                && let Some(prep) = self.prepare_worktree_setup(&wt)
            {
                session.set_setup(Some(prep.initial_state));
                self.emit_session_setup(&session);
                if let Some(resolved) = prep.resolved {
                    self.spawn_setup_runner(
                        session,
                        prep.wt_path,
                        prep.main_path,
                        prep.branch,
                        resolved,
                        0,
                    );
                }
            }
        }
        Ok(())
    }

    pub fn setup_convert_orca_yaml(&self, params: SetupGetParams) -> Result<SetupConfig, RpcError> {
        let project = self
            .store
            .get_project(&params.project_id)
            .map_err(store_error_to_rpc)?;
        let orca_path = project.path.join("orca.yaml");
        let content = std::fs::read(&orca_path).map_err(|_| RpcError {
            code: ERR_INVALID_PARAMS,
            message: "No existe orca.yaml en este proyecto".into(),
        })?;
        let cfg = setup_config::parse_orca_yaml(&content).map_err(|reason| RpcError {
            code: ERR_INVALID_PARAMS,
            message: format!("No pude leer orca.yaml: {reason}"),
        })?;
        let hash = setup_config::save_repo_setup(&project.path, &cfg).map_err(setup_config_err)?;
        self.store
            .set_setup_trust(&project.id, &hash)
            .map_err(store_error_to_rpc)?;
        Ok(cfg)
    }

    pub fn setup_retry(&self, params: SetupRetryParams) -> Result<(), RpcError> {
        let session = self.lookup_session(&params.session_id)?;
        let info = session.info();
        let wt = info.worktree.ok_or_else(|| RpcError {
            code: ERR_INVALID_PARAMS,
            message: "La sesión no tiene worktree".into(),
        })?;
        let prep = self.prepare_worktree_setup(&wt).ok_or_else(|| RpcError {
            code: ERR_INVALID_PARAMS,
            message: "No hay pasos de setup configurados".into(),
        })?;
        let resolved = prep.resolved.ok_or_else(|| RpcError {
            code: ERR_INVALID_PARAMS,
            message: prep
                .initial_state
                .error_message
                .unwrap_or_else(|| "Error de configuración".into()),
        })?;
        self.spawn_setup_runner(
            session,
            prep.wt_path,
            prep.main_path,
            prep.branch,
            resolved,
            params.from_step,
        );
        Ok(())
    }

    pub fn setup_skip_and_start(&self, params: SetupSessionParams) -> Result<(), RpcError> {
        let session = self.lookup_session(&params.session_id)?;
        if let Some(mut st) = session.setup() {
            st.waiting_for_agent = false;
            st.trust_required = None;
            session.set_setup(Some(st));
            self.emit_session_setup(&session);
        }
        session.start_deferred_agent().map_err(session_error_to_rpc)
    }

    pub fn setup_cancel(&self, params: SetupSessionParams) -> Result<(), RpcError> {
        let session = self.lookup_session(&params.session_id)?;
        session.cancel_setup();
        session.kill();
        Ok(())
    }

    pub async fn setup_test(&self, params: SetupGetParams) -> Result<SetupState, RpcError> {
        let project = self
            .store
            .get_project(&params.project_id)
            .map_err(store_error_to_rpc)?;
        let local = self
            .store
            .get_setup_local(&project.id)
            .map_err(store_error_to_rpc)?;
        let resolved = setup_config::load_setup(&project.path, local).map_err(setup_config_err)?;
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        let tmp_wt = std::env::temp_dir().join(format!("pas-setup-test-{stamp}"));
        let add_out = std::process::Command::new("git")
            .arg("-C")
            .arg(&project.path)
            .args(["worktree", "add", "--detach"])
            .arg(&tmp_wt)
            .arg("HEAD")
            .output()
            .map_err(|e| RpcError {
                code: ERR_SPAWN_FAILED,
                message: format!("No se pudo crear worktree temporal: {e}"),
            })?;
        if !add_out.status.success() {
            return Err(RpcError {
                code: ERR_SPAWN_FAILED,
                message: format!(
                    "No se pudo crear worktree temporal: {}",
                    String::from_utf8_lossy(&add_out.stderr).trim()
                ),
            });
        }

        let (_tx, cancel_rx) = watch::channel(false);
        let last_state = Arc::new(Mutex::new(SetupState {
            steps: Vec::new(),
            current: 0,
            log_tail: Vec::new(),
            failed_message: None,
            failed_hint: None,
            error_message: None,
            trust_required: None,
            finished: false,
            waiting_for_agent: false,
            log_path: None,
        }));
        let cb_state = Arc::clone(&last_state);
        let _outcome = setup_run::run_setup(
            &format!("test-{stamp}"),
            &tmp_wt,
            &project.path,
            "setup-test",
            "setup-test",
            &resolved,
            &self.setup_log_dir(),
            setup_run::DEFAULT_STEP_TIMEOUT,
            0,
            cancel_rx,
            move |st| {
                if let Ok(mut g) = cb_state.lock() {
                    *g = st;
                }
            },
        )
        .await;

        let _ = std::process::Command::new("git")
            .arg("-C")
            .arg(&project.path)
            .args(["worktree", "remove", "--force"])
            .arg(&tmp_wt)
            .output();
        let _ = std::fs::remove_dir_all(&tmp_wt);

        let final_state = last_state.lock().map(|g| g.clone()).unwrap();
        Ok(final_state)
    }

    pub async fn usage_rescan(
        &self,
        full: bool,
    ) -> Result<pas_core::protocol::UsageRescanResult, RpcError> {
        let _guard = self.usage_scan_lock.lock().await;
        let mgr = self.self_weak.upgrade().ok_or_else(|| RpcError {
            code: -32603,
            message: "El daemon se está cerrando.".into(),
        })?;
        tokio::task::spawn_blocking(move || {
            let accounts = mgr.store.list_accounts()?;
            let raw_projects = mgr.store.list_projects()?;
            let mut projects = Vec::with_capacity(raw_projects.len());
            for p in raw_projects {
                let wts = mgr
                    .store
                    .list_worktrees(&p.id)?
                    .into_iter()
                    .map(|w| w.path)
                    .collect();
                projects.push((p.id, p.path, wts));
            }
            let report = crate::usage::scan::scan_with_home(
                &mgr.store,
                &accounts,
                &projects,
                mgr.open_env.home_dir.as_deref(),
                full,
            )?;
            Ok::<_, StoreError>(pas_core::protocol::UsageRescanResult {
                files: report.files,
                lines: report.lines,
                unreadable: report.unreadable,
            })
        })
        .await
        .map_err(|e| RpcError {
            code: -32603,
            message: format!("Error ejecutando escaneo de uso: {e}"),
        })?
        .map_err(store_error_to_rpc)
    }

    pub async fn usage_query(
        &self,
        params: pas_core::protocol::UsageQueryParams,
    ) -> Result<pas_core::protocol::UsageQueryResult, RpcError> {
        let mgr = self.self_weak.upgrade().ok_or_else(|| RpcError {
            code: -32603,
            message: "El daemon se está cerrando.".into(),
        })?;
        tokio::task::spawn_blocking(move || crate::usage::query::query_usage(&mgr.store, &params))
            .await
            .map_err(|e| RpcError {
                code: -32603,
                message: format!("Error consultando uso: {e}"),
            })?
            .map_err(store_error_to_rpc)
    }

    pub fn spawn_usage_scanner(self: &Arc<Self>) -> JoinHandle<()> {
        self.spawn_usage_scanner_with_interval(Duration::from_secs(300))
    }

    pub fn spawn_usage_scanner_with_interval(
        self: &Arc<Self>,
        interval: Duration,
    ) -> JoinHandle<()> {
        let mgr = Arc::clone(self);
        tokio::spawn(async move {
            if let Err(err) = mgr.usage_rescan(false).await {
                tracing::warn!(message = %err.message, "falló el escaneo inicial de uso");
            }
            let mut tick = tokio::time::interval(interval);
            tick.tick().await;
            loop {
                tick.tick().await;
                if let Err(err) = mgr.usage_rescan(false).await {
                    tracing::warn!(message = %err.message, "falló el escaneo periódico de uso");
                }
            }
        })
    }
}

struct PreparedSetup {
    wt_path: PathBuf,
    main_path: PathBuf,
    branch: String,
    resolved: Option<ResolvedSetup>,
    trust_required: Option<SetupTrustRequired>,
    wait_for_setup: bool,
    initial_state: SetupState,
}

fn setup_config_err(err: SetupConfigError) -> RpcError {
    RpcError {
        code: ERR_INVALID_PARAMS,
        message: err.to_string(),
    }
}

fn make_state_event(info: SessionInfo) -> SessionStateEvent {
    SessionStateEvent {
        id: info.id,
        state: info.state,
        last_line: info.last_line,
        waiting_summary: info.waiting_summary,
        auto_close: info.auto_close,
        setup: info.setup,
    }
}

struct ManagerRunLauncher {
    mgr: Weak<Manager>,
}

impl RunLauncher for ManagerRunLauncher {
    fn launch_fresh<'a>(
        &'a self,
        spec: LaunchSessionSpec,
    ) -> std::pin::Pin<
        Box<dyn std::future::Future<Output = Result<LaunchOutcome, String>> + Send + 'a>,
    > {
        Box::pin(async move {
            let mgr = self
                .mgr
                .upgrade()
                .ok_or_else(|| "El daemon se está cerrando.".to_string())?;
            let session = mgr
                .create(CreateParams {
                    command: vec![spec.agent.as_str().to_string()],
                    cwd: spec.cwd,
                    title: Some(spec.title),
                    env: std::collections::BTreeMap::new(),
                    cols: 120,
                    rows: 40,
                    project_id: Some(spec.project_id),
                    account_id: spec.account_id,
                    mode: spec.mode,
                    worktree: None,
                    worktree_id: None,
                    parent_id: None,
                    auto_close: spec.auto_close,
                })
                .map_err(|e| e.message)?;

            let state_rx = session.subscribe_state();
            let watcher = spec.run_id.map(|run_id| {
                spawn_recurring_watcher(
                    Arc::downgrade(&mgr),
                    Arc::clone(&session),
                    state_rx,
                    spec.task_id,
                    run_id,
                    spec.prompt.clone(),
                )
            });

            if let Err(err) = send_prompt_to_session(&session, spec.mode, spec.prompt).await {
                if let Some(h) = watcher {
                    h.abort();
                }
                return Err(err);
            }

            Ok(LaunchOutcome {
                session_id: session.info().id,
            })
        })
    }

    fn send_fixed<'a>(
        &'a self,
        spec: SendFixedSpec,
    ) -> std::pin::Pin<
        Box<dyn std::future::Future<Output = Result<LaunchOutcome, String>> + Send + 'a>,
    > {
        Box::pin(async move {
            let mgr = self
                .mgr
                .upgrade()
                .ok_or_else(|| "El daemon se está cerrando.".to_string())?;
            let session = mgr.get(&spec.session_id).map_err(|_| {
                "La sesión de esta tarea está cerrada. Elegí otra o usá sesión nueva.".to_string()
            })?;
            let state_rx = session.subscribe_state();
            let watcher = spec.run_id.map(|run_id| {
                spawn_recurring_watcher(
                    Arc::downgrade(&mgr),
                    Arc::clone(&session),
                    state_rx,
                    spec.task_id,
                    run_id,
                    spec.prompt.clone(),
                )
            });

            if let Err(err) = send_prompt_to_session(&session, spec.mode, spec.prompt).await {
                if let Some(h) = watcher {
                    h.abort();
                }
                return Err(err);
            }

            Ok(LaunchOutcome {
                session_id: session.info().id,
            })
        })
    }

    fn fixed_session_status(&self, session_id: &str) -> crate::scheduled::SessionStatus {
        let Some(mgr) = self.mgr.upgrade() else {
            return crate::scheduled::SessionStatus::Closed;
        };
        let Ok(session) = mgr.get(session_id) else {
            return crate::scheduled::SessionStatus::Closed;
        };
        match session.state() {
            SessionState::Idle => crate::scheduled::SessionStatus::Idle,
            SessionState::Starting | SessionState::Running | SessionState::Waiting => {
                crate::scheduled::SessionStatus::Running
            }
            SessionState::Exited { .. } | SessionState::Interrupted => {
                crate::scheduled::SessionStatus::Closed
            }
        }
    }
}

async fn send_prompt_to_session(
    session: &Session,
    mode: Mode,
    prompt: String,
) -> Result<(), String> {
    if mode == Mode::Chat {
        session.chat_prompt(prompt).map_err(|e| e.to_string())
    } else {
        match session.send(&prompt, true).await {
            Ok(Some(warning)) => Err(warning),
            Ok(None) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

fn spawn_recurring_watcher(
    mgr_weak: Weak<Manager>,
    session: Arc<Session>,
    mut state_rx: watch::Receiver<SessionState>,
    task_id: String,
    run_id: String,
    prompt: String,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut seen_active = matches!(
            state_rx.borrow_and_update().clone(),
            SessionState::Running | SessionState::Waiting
        );
        while state_rx.changed().await.is_ok() {
            let state = state_rx.borrow_and_update().clone();
            match state {
                SessionState::Running | SessionState::Waiting => {
                    seen_active = true;
                }
                SessionState::Idle if seen_active => {
                    let summary = if session.info().mode == Mode::Chat {
                        session
                            .chat_history()
                            .ok()
                            .as_deref()
                            .and_then(extract_chat_summary)
                    } else {
                        extract_terminal_summary(&session.read(None), &prompt)
                    };
                    if let Some(mgr) = mgr_weak.upgrade() {
                        mgr.recurring_runner.finish_run(
                            &task_id,
                            &run_id,
                            RunState::Done,
                            None,
                            summary.as_deref(),
                        );
                    }
                    break;
                }
                SessionState::Exited { code } => {
                    let Some(mgr) = mgr_weak.upgrade() else {
                        break;
                    };
                    if code == Some(0) && !session.kill_requested() {
                        let summary = if session.info().mode == Mode::Chat {
                            session
                                .chat_history()
                                .ok()
                                .as_deref()
                                .and_then(extract_chat_summary)
                        } else {
                            extract_terminal_summary(&session.read(None), &prompt)
                        };
                        mgr.recurring_runner.finish_run(
                            &task_id,
                            &run_id,
                            RunState::Done,
                            None,
                            summary.as_deref(),
                        );
                    } else {
                        let reason = match code {
                            Some(c) => format!("El agente salió con código {c}."),
                            None => "El agente se cerró antes de terminar.".to_string(),
                        };
                        mgr.recurring_runner.finish_run(
                            &task_id,
                            &run_id,
                            RunState::Failed,
                            Some(&reason),
                            None,
                        );
                    }
                    break;
                }
                SessionState::Starting | SessionState::Idle | SessionState::Interrupted => {}
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn write_test_meta(dir: &Path, id: &str, cwd: &Path) {
        fs::create_dir_all(dir).unwrap();
        let meta = SessionMeta {
            id: id.to_string(),
            title: format!("test-{id}"),
            command: vec!["/bin/sh".to_string()],
            cwd: cwd.to_path_buf(),
            mode: Mode::Terminal,
            project_id: None,
            account_id: None,
            conversation_id: None,
            agent: None,
            created_at: 1_700_000_000,
            ended_at: None,
            exit_code: None,
            history_truncated: false,
            snapshot_version: None,
            snapshot_sha256: None,
        };
        fs::write(
            dir.join("meta.json"),
            serde_json::to_vec_pretty(&meta).unwrap(),
        )
        .unwrap();
    }

    #[tokio::test]
    async fn pantalla_txt_written_atomically() {
        let td = tempdir().unwrap();
        let cwd = td.path().join("repo");
        fs::create_dir_all(&cwd).unwrap();
        let dir = td.path().join("sessions").join("ses-atomic");
        write_test_meta(&dir, "ses-atomic", &cwd);
        fs::write(dir.join("pantalla.txt"), b"historial-previo").unwrap();
        // Simula corte previo entre escritura a .tmp y rename.
        fs::write(dir.join("pantalla.txt.tmp"), b"archivo-a-medias").unwrap();

        let mgr = Manager::with_paths(
            200,
            Store::open_in_memory().unwrap(),
            Some(td.path().join("accounts")),
            None,
        );
        let restored = mgr.get("ses-atomic").expect("sesión restaurada");
        assert_eq!(restored.read(None), "historial-previo");

        let updated = Session::restore(
            "ses-atomic".to_string(),
            "test-ses-atomic".to_string(),
            cwd,
            vec!["/bin/sh".to_string()],
            1_700_000_000,
            SessionState::Interrupted,
            None,
            None,
            Mode::Terminal,
            None,
            b"historial-nuevo".to_vec(),
            false,
            Vec::new(),
        );
        mgr.persist_session(&updated);

        assert_eq!(
            fs::read_to_string(dir.join("pantalla.txt")).unwrap(),
            "historial-nuevo"
        );
        assert!(
            !dir.join("pantalla.txt.tmp").exists(),
            "no debe quedar pantalla.txt.tmp después de persistir"
        );
    }

    #[tokio::test]
    async fn snapshot_meta_records_version_and_checksum() {
        let td = tempdir().unwrap();
        let cwd = td.path().join("repo");
        fs::create_dir_all(&cwd).unwrap();
        let dir = td.path().join("sessions").join("ses-checksum");
        write_test_meta(&dir, "ses-checksum", &cwd);

        let mgr = Manager::with_paths(
            200,
            Store::open_in_memory().unwrap(),
            Some(td.path().join("accounts")),
            None,
        );
        let session = Session::restore(
            "ses-checksum".to_string(),
            "test-ses-checksum".to_string(),
            cwd,
            vec!["/bin/sh".to_string()],
            1_700_000_000,
            SessionState::Interrupted,
            None,
            None,
            Mode::Terminal,
            None,
            b"historial-con-checksum".to_vec(),
            false,
            Vec::new(),
        );

        mgr.persist_session(&session);

        let meta: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join("meta.json")).unwrap()).unwrap();
        assert_eq!(meta["snapshot_version"], 1);
        assert_eq!(
            meta["snapshot_sha256"],
            "b9e3ff280105c95e37f0ca057d5a2f2fe38f15485cee31c216e8e1a965467656"
        );
    }

    #[tokio::test]
    async fn legacy_snapshot_without_checksum_is_migrated() {
        let td = tempdir().unwrap();
        let cwd = td.path().join("repo");
        fs::create_dir_all(&cwd).unwrap();
        let dir = td.path().join("sessions").join("ses-legacy");
        write_test_meta(&dir, "ses-legacy", &cwd);
        fs::write(dir.join("pantalla.txt"), b"historial-viejo").unwrap();

        let mgr = Manager::with_paths(
            200,
            Store::open_in_memory().unwrap(),
            Some(td.path().join("accounts")),
            None,
        );

        let restored = mgr.get("ses-legacy").expect("sesión restaurada");
        assert_eq!(restored.read(None), "historial-viejo");
        let meta: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join("meta.json")).unwrap()).unwrap();
        assert_eq!(meta["snapshot_version"], 1);
        assert_eq!(
            meta["snapshot_sha256"],
            "cb98c6e9f25b4a4e55255c427f9910f2dc43362c158749038131adc75deb0a35"
        );
    }

    #[tokio::test]
    async fn changed_snapshot_byte_restores_with_notice() {
        let td = tempdir().unwrap();
        let cwd = td.path().join("repo");
        fs::create_dir_all(&cwd).unwrap();
        let dir = td.path().join("sessions").join("ses-damaged");
        write_test_meta(&dir, "ses-damaged", &cwd);
        fs::write(dir.join("pantalla.txt"), b"historial-original").unwrap();

        let mut meta: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join("meta.json")).unwrap()).unwrap();
        meta["snapshot_version"] = serde_json::json!(1);
        meta["snapshot_sha256"] =
            serde_json::json!("f1c7a6c6f72f1e0f2c1b4cb0a4f7d7ce4f8b4d1e0c4d4e9f6e8a2e2f0d1c3b5a");
        fs::write(
            dir.join("meta.json"),
            serde_json::to_vec_pretty(&meta).unwrap(),
        )
        .unwrap();
        fs::write(dir.join("pantalla.txt"), b"historial-cambiado").unwrap();

        let mgr = Manager::with_paths(
            200,
            Store::open_in_memory().unwrap(),
            Some(td.path().join("accounts")),
            None,
        );
        let restored = mgr.get("ses-damaged").expect("sesión restaurada");
        assert_eq!(restored.read(None), UNREADABLE_HISTORY_NOTICE);
    }

    #[tokio::test]
    async fn corrupt_history_restores_session_with_notice() {
        let td = tempdir().unwrap();
        let cwd = td.path().join("repo");
        fs::create_dir_all(&cwd).unwrap();

        let corrupt_dir = td.path().join("sessions").join("ses-corrupt");
        write_test_meta(&corrupt_dir, "ses-corrupt", &cwd);
        fs::write(corrupt_dir.join("pantalla.txt"), b"\xff\xfe\xfd\x00").unwrap();

        let unreadable_dir = td.path().join("sessions").join("ses-unreadable");
        write_test_meta(&unreadable_dir, "ses-unreadable", &cwd);
        fs::create_dir_all(unreadable_dir.join("pantalla.txt")).unwrap();

        let mgr = Manager::with_paths(
            200,
            Store::open_in_memory().unwrap(),
            Some(td.path().join("accounts")),
            None,
        );
        let expected = "No pude leer el historial guardado de esta sesión.";
        for id in ["ses-corrupt", "ses-unreadable"] {
            let s = mgr
                .get(id)
                .unwrap_or_else(|e| panic!("la sesión {id} debía restaurarse: {e:?}"));
            assert!(s.info().restored);
            assert_eq!(s.read(None), expected, "id={id}");
            assert!(
                String::from_utf8_lossy(&s.snapshot()).contains(expected),
                "snapshot sin aviso para {id}"
            );
        }
    }

    #[tokio::test]
    async fn missing_history_restores_empty() {
        let td = tempdir().unwrap();
        let cwd = td.path().join("repo");
        fs::create_dir_all(&cwd).unwrap();
        let dir = td.path().join("sessions").join("ses-missing");
        write_test_meta(&dir, "ses-missing", &cwd);

        let mgr = Manager::with_paths(
            200,
            Store::open_in_memory().unwrap(),
            Some(td.path().join("accounts")),
            None,
        );
        let s = mgr.get("ses-missing").expect("la sesión debía restaurarse");
        assert!(s.info().restored);
        assert_eq!(s.read(None), "");
        assert_eq!(s.snapshot(), b"\x1b[?7l\x1b[?25l");
    }

    fn write_claude_credentials(dir: &Path, token: &str) {
        fs::create_dir_all(dir).unwrap();
        fs::write(
            dir.join(".credentials.json"),
            serde_json::json!({
                "claudeAiOauth": {
                    "accessToken": token,
                    "refreshToken": "r-falso",
                    "expiresAt": 4102444800000u64
                }
            })
            .to_string(),
        )
        .unwrap();
    }

    async fn mock_claude_server<F>(handler: F) -> (String, Arc<Mutex<Vec<String>>>)
    where
        F: Fn(&str) -> (u16, String, String) + Send + Sync + 'static,
    {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/api/oauth/usage", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let seen_clone = Arc::clone(&seen);
        let handler = Arc::new(handler);
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    return;
                };
                let mut buf = vec![0u8; 16 * 1024];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                seen_clone.lock().unwrap().push(req.clone());
                let (status, extra_headers, body) = handler(&req);
                let reason = match status {
                    200 => "OK",
                    429 => "Too Many Requests",
                    500 => "Internal Server Error",
                    _ => "Error",
                };
                let resp = format!(
                    "HTTP/1.1 {status} {reason}\r\ncontent-type: application/json\r\ncontent-length: {}\r\n{extra_headers}connection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = sock.write_all(resp.as_bytes()).await;
                let _ = sock.shutdown().await;
            }
        });
        (url, seen)
    }

    fn valid_claude_usage_body(used: f64) -> String {
        serde_json::json!({
            "five_hour": { "utilization": used, "resets_at": 1797120000 },
            "seven_day": { "utilization": used, "resets_at": 1797129980 }
        })
        .to_string()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn backoff_grows_on_5xx_and_caps_30_min() {
        let td = tempdir().unwrap();
        let mgr = Manager::with_paths(
            200,
            Store::open_in_memory().unwrap(),
            Some(td.path().join("accounts")),
            None,
        );
        let dir = td.path().join("perfil");
        write_claude_credentials(&dir, "token-5xx");
        accounts::add_account(
            mgr.store(),
            mgr.accounts_dir(),
            pas_core::protocol::AccountAddParams {
                agent: AgentKind::Claude,
                name: "Claude".to_string(),
                config_dir: Some(dir),
            },
        )
        .unwrap();

        let (url, seen) = mock_claude_server(|_| (500, String::new(), "{}".to_string())).await;
        mgr.set_claude_usage_url(&url);

        let mut now = Instant::now();
        let expected_steps = [60u64, 120, 240, 480, 960, 1800, 1800];
        for (idx, step) in expected_steps.iter().enumerate() {
            mgr.poll_claude_quotas_at(now).await;
            assert_eq!(seen.lock().unwrap().len(), idx + 1, "fallo #{}", idx + 1);

            mgr.poll_claude_quotas_at(now + Duration::from_secs(step - 1))
                .await;
            assert_eq!(
                seen.lock().unwrap().len(),
                idx + 1,
                "debe seguir bloqueado antes de {}s",
                step
            );

            now += Duration::from_secs(*step);
        }
        mgr.poll_claude_quotas_at(now).await;
        assert_eq!(seen.lock().unwrap().len(), expected_steps.len() + 1);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn backoff_resets_after_success() {
        let td = tempdir().unwrap();
        let mgr = Manager::with_paths(
            200,
            Store::open_in_memory().unwrap(),
            Some(td.path().join("accounts")),
            None,
        );
        let dir = td.path().join("perfil");
        write_claude_credentials(&dir, "token-reset");
        let acc = accounts::add_account(
            mgr.store(),
            mgr.accounts_dir(),
            pas_core::protocol::AccountAddParams {
                agent: AgentKind::Claude,
                name: "Claude".to_string(),
                config_dir: Some(dir),
            },
        )
        .unwrap();

        let step = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let step_clone = Arc::clone(&step);
        let (url, seen) = mock_claude_server(move |_| {
            let n = step_clone.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            match n {
                0 | 1 => (500, String::new(), "{}".to_string()),
                2 => (200, String::new(), valid_claude_usage_body(18.0)),
                _ => (500, String::new(), "{}".to_string()),
            }
        })
        .await;
        mgr.set_claude_usage_url(&url);

        let t0 = Instant::now();
        mgr.poll_claude_quotas_at(t0).await; // 500 -> 60s
        assert_eq!(seen.lock().unwrap().len(), 1);

        let t1 = t0 + Duration::from_secs(60);
        mgr.poll_claude_quotas_at(t1).await; // 500 -> 120s
        assert_eq!(seen.lock().unwrap().len(), 2);

        let t2 = t1 + Duration::from_secs(120);
        mgr.poll_claude_quotas_at(t2).await; // 200 -> reset
        assert_eq!(seen.lock().unwrap().len(), 3);
        assert!(mgr.quotas.get(&acc.id).is_some());

        let t3 = t2 + Duration::from_secs(1);
        mgr.poll_claude_quotas_at(t3).await; // 500 -> vuelve a empezar en 60s, no 240s
        assert_eq!(seen.lock().unwrap().len(), 4);

        mgr.poll_claude_quotas_at(t3 + Duration::from_secs(59))
            .await;
        assert_eq!(seen.lock().unwrap().len(), 4);

        mgr.poll_claude_quotas_at(t3 + Duration::from_secs(60))
            .await;
        assert_eq!(seen.lock().unwrap().len(), 5);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn retry_after_in_past_ignored() {
        for header in [
            "retry-after: Wed, 21 Oct 2015 07:28:00 GMT\r\n",
            "retry-after: 0\r\n",
            "retry-after: -10\r\n",
            "retry-after: no-es-fecha\r\n",
        ] {
            let td = tempdir().unwrap();
            let mgr = Manager::with_paths(
                200,
                Store::open_in_memory().unwrap(),
                Some(td.path().join("accounts")),
                None,
            );
            let dir = td.path().join("perfil");
            write_claude_credentials(&dir, "token-429");
            accounts::add_account(
                mgr.store(),
                mgr.accounts_dir(),
                pas_core::protocol::AccountAddParams {
                    agent: AgentKind::Claude,
                    name: "Claude".to_string(),
                    config_dir: Some(dir),
                },
            )
            .unwrap();

            let (url, seen) = mock_claude_server(move |_| {
                (
                    429,
                    header.to_string(),
                    "{\"error\":\"rate_limited\"}".to_string(),
                )
            })
            .await;
            mgr.set_claude_usage_url(&url);

            let t0 = Instant::now();
            mgr.poll_claude_quotas_at(t0).await;
            assert_eq!(seen.lock().unwrap().len(), 1, "header={header}");

            // Sin Retry-After válido usa el fallback de 300 s.
            mgr.poll_claude_quotas_at(t0 + Duration::from_secs(299))
                .await;
            assert_eq!(
                seen.lock().unwrap().len(),
                1,
                "debe esperar 300s para {header}"
            );

            mgr.poll_claude_quotas_at(t0 + Duration::from_secs(300))
                .await;
            assert_eq!(
                seen.lock().unwrap().len(),
                2,
                "debe reintentar a los 300s para {header}"
            );
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn one_account_backoff_does_not_block_others() {
        let td = tempdir().unwrap();
        let mgr = Manager::with_paths(
            200,
            Store::open_in_memory().unwrap(),
            Some(td.path().join("accounts")),
            None,
        );
        let dir_a = td.path().join("perfil-a");
        let dir_b = td.path().join("perfil-b");
        write_claude_credentials(&dir_a, "token-cuenta-a");
        write_claude_credentials(&dir_b, "token-cuenta-b");
        let acc_a = accounts::add_account(
            mgr.store(),
            mgr.accounts_dir(),
            pas_core::protocol::AccountAddParams {
                agent: AgentKind::Claude,
                name: "Cuenta A".to_string(),
                config_dir: Some(dir_a),
            },
        )
        .unwrap();
        let acc_b = accounts::add_account(
            mgr.store(),
            mgr.accounts_dir(),
            pas_core::protocol::AccountAddParams {
                agent: AgentKind::Claude,
                name: "Cuenta B".to_string(),
                config_dir: Some(dir_b),
            },
        )
        .unwrap();

        let (url, seen) = mock_claude_server(|req| {
            if req.contains("token-cuenta-a") {
                (500, String::new(), "{}".to_string())
            } else {
                (200, String::new(), valid_claude_usage_body(42.0))
            }
        })
        .await;
        mgr.set_claude_usage_url(&url);

        let t0 = Instant::now();
        mgr.poll_claude_quotas_at(t0).await;
        mgr.poll_claude_quotas_at(t0 + Duration::from_secs(10))
            .await;

        let reqs = seen.lock().unwrap().clone();
        let count_a = reqs.iter().filter(|r| r.contains("token-cuenta-a")).count();
        let count_b = reqs.iter().filter(|r| r.contains("token-cuenta-b")).count();
        assert_eq!(
            count_a, 1,
            "cuenta A en backoff no debe reintentar antes de 60s"
        );
        assert_eq!(
            count_b, 2,
            "cuenta B no debe frenarse por backoff de cuenta A"
        );
        assert!(mgr.quotas.get(&acc_a.id).is_none());
        assert!(mgr.quotas.get(&acc_b.id).is_some());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn backoff_on_invalid_json_and_network_error() {
        let td = tempdir().unwrap();
        let mgr = Manager::with_paths(
            200,
            Store::open_in_memory().unwrap(),
            Some(td.path().join("accounts")),
            None,
        );
        let dir = td.path().join("perfil");
        write_claude_credentials(&dir, "token-json");
        accounts::add_account(
            mgr.store(),
            mgr.accounts_dir(),
            pas_core::protocol::AccountAddParams {
                agent: AgentKind::Claude,
                name: "Claude".to_string(),
                config_dir: Some(dir),
            },
        )
        .unwrap();

        let (url, seen) = mock_claude_server(|_| (200, String::new(), "{roto".to_string())).await;
        mgr.set_claude_usage_url(&url);

        let t0 = Instant::now();
        mgr.poll_claude_quotas_at(t0).await;
        assert_eq!(seen.lock().unwrap().len(), 1);
        mgr.poll_claude_quotas_at(t0 + Duration::from_secs(59))
            .await;
        assert_eq!(
            seen.lock().unwrap().len(),
            1,
            "JSON inválido debe activar backoff de 60s"
        );
        mgr.poll_claude_quotas_at(t0 + Duration::from_secs(60))
            .await;
        assert_eq!(seen.lock().unwrap().len(), 2);

        // Error de red (puerto cerrado): escala a 120s tras el fallo previo.
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let closed_url = format!("http://{}/api/oauth/usage", closed.local_addr().unwrap());
        drop(closed);
        mgr.set_claude_usage_url(&closed_url);

        let t1 = t0 + Duration::from_secs(60);
        mgr.poll_claude_quotas_at(t1 + Duration::from_secs(120))
            .await;
        mgr.set_claude_usage_url(&url);
        mgr.poll_claude_quotas_at(t1 + Duration::from_secs(120 + 239))
            .await;
        assert_eq!(
            seen.lock().unwrap().len(),
            2,
            "error de red debe mantener/escalar backoff"
        );
        mgr.poll_claude_quotas_at(t1 + Duration::from_secs(120 + 240))
            .await;
        assert_eq!(seen.lock().unwrap().len(), 3);
    }

    #[test]
    fn parse_retry_after_handles_seconds_and_http_dates() {
        let now = 1_796_600_000i64;
        assert_eq!(
            parse_retry_after(Some("45"), now),
            Some(Duration::from_secs(45))
        );
        assert_eq!(parse_retry_after(Some("0"), now), None);
        assert_eq!(parse_retry_after(Some("-5"), now), None);
        assert_eq!(
            parse_retry_after(Some("Wed, 21 Oct 2015 07:28:00 GMT"), now),
            None
        );
        let future = chrono::DateTime::from_timestamp(now + 90, 0)
            .unwrap()
            .to_rfc2822();
        assert_eq!(
            parse_retry_after(Some(&future), now),
            Some(Duration::from_secs(90))
        );
    }
}
