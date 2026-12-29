use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const METHOD_DAEMON_PING: &str = "daemon.ping";
pub const METHOD_SESSION_CREATE: &str = "session.create";
pub const METHOD_SESSION_LIST: &str = "session.list";
pub const METHOD_SESSION_SEND: &str = "session.send";
pub const METHOD_SESSION_READ: &str = "session.read";
pub const METHOD_SESSION_WAIT: &str = "session.wait";
pub const METHOD_SESSION_KILL: &str = "session.kill";
pub const METHOD_SESSION_REMOVE: &str = "session.remove";
pub const METHOD_SESSION_KEEP: &str = "session.keep";
pub const METHOD_WORKER_AUTO_CLOSE: &str = "worker.auto_close";
pub const METHOD_WORKER_KEEP_OPEN: &str = "worker.keep_open";
pub const METHOD_SESSION_INPUT: &str = "session.input";
pub const METHOD_SESSION_RESIZE: &str = "session.resize";
pub const METHOD_SESSION_SNAPSHOT: &str = "session.snapshot";
pub const METHOD_SESSION_CLEAR_SCROLLBACK: &str = "session.clear_scrollback";
pub const METHOD_SESSION_SUBSCRIBE: &str = "session.subscribe";
pub const METHOD_SESSION_UNSUBSCRIBE: &str = "session.unsubscribe";
pub const METHOD_SESSION_SUBSCRIBE_ALL: &str = "session.subscribe_all";
pub const METHOD_SESSION_HOOK: &str = "session.hook";
pub const METHOD_SESSION_TO_CHAT: &str = "session.to_chat";
pub const METHOD_SESSION_RESUME: &str = "session.resume";
pub const METHOD_SESSION_SWITCH_ACCOUNT: &str = "session.switch_account";
pub const METHOD_SESSION_CANCEL_ACCOUNT_SWITCH: &str = "session.cancel_account_switch";
pub const METHOD_PROJECT_ADD: &str = "project.add";
pub const METHOD_PROJECT_LIST: &str = "project.list";
pub const METHOD_PROJECT_REMOVE: &str = "project.remove";
pub const METHOD_PROJECT_RENAME: &str = "project.rename";
pub const METHOD_PROJECT_MOVE: &str = "project.move";
pub const METHOD_PROJECT_UNPIN: &str = "project.unpin";
pub const METHOD_GROUP_LIST: &str = "group.list";
pub const METHOD_GROUP_CREATE: &str = "group.create";
pub const METHOD_GROUP_RENAME: &str = "group.rename";
pub const METHOD_ACCOUNT_LIST: &str = "account.list";
pub const METHOD_ACCOUNT_ADD: &str = "account.add";
pub const METHOD_ACCOUNT_RENAME: &str = "account.rename";
pub const METHOD_ACCOUNT_UPDATE: &str = "account.update";
pub const METHOD_ACCOUNT_ORDER: &str = "account.order";
pub const METHOD_ACCOUNT_ORDER_GET: &str = "account.order_get";
pub const METHOD_ACCOUNT_REMOVE: &str = "account.remove";
pub const METHOD_ACCOUNT_INSTALL_HOOKS: &str = "account.install_hooks";
pub const METHOD_ACCOUNT_UNINSTALL_HOOKS: &str = "account.uninstall_hooks";
pub const METHOD_QUOTA_REPORT: &str = "quota.report";
pub const METHOD_QUOTA_LIST: &str = "quota.list";
pub const METHOD_QUOTA_REFRESH: &str = "quota.refresh";
pub const METHOD_QUOTA_REFRESH_NOW: &str = "quota.refresh_now";
pub const METHOD_QUOTA_REFRESH_STATE: &str = "quota.refresh_state";
pub const METHOD_POWER_STATUS: &str = "power.status";
pub const METHOD_GUI_FOCUS: &str = "gui.focus";
pub const METHOD_NOTIFY_STATUS: &str = "notify.status";
pub const METHOD_SETUP_GET: &str = "setup.get";
pub const METHOD_SETUP_SAVE: &str = "setup.save";
pub const METHOD_SETUP_TRUST: &str = "setup.trust";
pub const METHOD_SETUP_CONVERT_ORCA_YAML: &str = "setup.convert_orca_yaml";
pub const METHOD_SETUP_RETRY: &str = "setup.retry";
pub const METHOD_SETUP_SKIP_AND_START: &str = "setup.skip_and_start";
pub const METHOD_SETUP_CANCEL: &str = "setup.cancel";
pub const METHOD_SETUP_TEST: &str = "setup.test";
pub const METHOD_CLAUDE_CONVERSATIONS: &str = "claude.conversations";
pub const METHOD_EXTERNAL_LIST: &str = "external.list";
pub const METHOD_EXTERNAL_RESUME: &str = "external.resume";
pub const METHOD_CONVERSATION_ADOPT: &str = "conversation.adopt";
pub const METHOD_CHAT_PROMPT: &str = "chat.prompt";
pub const METHOD_CHAT_PERMISSION: &str = "chat.permission";
pub const METHOD_CHAT_CANCEL: &str = "chat.cancel";
pub const METHOD_CHAT_HISTORY: &str = "chat.history";
pub const METHOD_CHAT_TERMINAL_COMMAND: &str = "chat.terminal_command";
pub const METHOD_CHAT_SET_MODE: &str = "chat.set_mode";
pub const METHOD_CHAT_SET_MODEL: &str = "chat.set_model";
pub const METHOD_ACP_STATUS: &str = "acp.status";
pub const METHOD_ACP_INSTALL: &str = "acp.install";
pub const METHOD_WORKTREE_CREATE: &str = "worktree.create";
pub const METHOD_WORKTREE_LIST: &str = "worktree.list";
pub const METHOD_WORKTREE_MERGE: &str = "worktree.merge";
pub const METHOD_WORKTREE_REMOVE: &str = "worktree.remove";
pub const METHOD_WORKTREE_SUGGEST_BRANCH: &str = "worktree.suggest_branch";
pub const METHOD_WORKTREE_BRANCHES: &str = "worktree.branches";
pub const METHOD_WORKTREE_FETCH: &str = "worktree.fetch";
pub const METHOD_WORKTREE_START: &str = "worktree.start";
pub const METHOD_WORKTREE_JOB: &str = "worktree.job";
pub const METHOD_WORKTREE_CANCEL: &str = "worktree.cancel";
pub const METHOD_OPEN_PATH: &str = "open.path";
pub const METHOD_OPEN_EXISTS: &str = "open.exists";
pub const METHOD_PROJECT_DISCOVER: &str = "project.discover";
pub const METHOD_PROJECT_CLONE: &str = "project.clone";
pub const METHOD_PROJECT_CREATE: &str = "project.create";
pub const METHOD_GITHUB_LIST: &str = "github.list";
pub const METHOD_WORKTREE_FROM_PR: &str = "worktree.from_pr";
pub const METHOD_WORKTREE_FROM_ISSUE: &str = "worktree.from_issue";
pub const METHOD_ACCOUNT_DISCOVER: &str = "account.discover";
pub const METHOD_QUICK_OPEN: &str = "quick.open";
pub const METHOD_QUICK_NEW: &str = "quick.new";
pub const METHOD_QUICK_LIST: &str = "quick.list";
pub const METHOD_TERMINAL_SETTINGS: &str = "terminal.settings";
pub const METHOD_TERMINAL_IMPORT_PREVIEW: &str = "terminal.import_preview";
pub const METHOD_TERMINAL_IMPORT_APPLY: &str = "terminal.import_apply";
pub const METHOD_AGENTS_VERSIONS: &str = "agents.versions";
pub const METHOD_AGENTS_UPDATE: &str = "agents.update";
pub const METHOD_CONFIG_WRITE_KEYBINDINGS: &str = "config.write_keybindings";
pub const METHOD_CONFIG_READ_KEYBINDINGS: &str = "config.read_keybindings";
pub const METHOD_SESSION_RENAME: &str = "session.rename";
pub const METHOD_PORTS_GET: &str = "ports.get";
pub const METHOD_PORTS_SET: &str = "ports.set";
pub const METHOD_PORTS_WATCH: &str = "ports.watch";
pub const METHOD_PORTS_UNWATCH: &str = "ports.unwatch";
pub const METHOD_CHECKPOINT_LIST: &str = "checkpoint.list";
pub const METHOD_CHECKPOINT_PLAN: &str = "checkpoint.plan";
pub const METHOD_CHECKPOINT_RESTORE: &str = "checkpoint.restore";
pub const METHOD_CHECKPOINT_NOTE: &str = "checkpoint.note";
pub const METHOD_DIFF_GET: &str = "diff.get";
pub const METHOD_REPO_GH_ACCOUNTS: &str = "repo.gh_accounts";
pub const METHOD_REPO_GH_REPOS: &str = "repo.gh_repos";
pub const METHOD_REPO_INSPECT: &str = "repo.inspect";
pub const METHOD_REPO_ASSOCIATE: &str = "repo.associate";
pub const METHOD_NOTES_LIST: &str = "notes.list";
pub const METHOD_NOTES_CREATE: &str = "notes.create";
pub const METHOD_NOTES_UPDATE: &str = "notes.update";
pub const METHOD_NOTES_DELETE: &str = "notes.delete";
pub const METHOD_NOTES_DELETE_SENT: &str = "notes.delete_sent";
pub const METHOD_NOTES_MARK_SENT: &str = "notes.mark_sent";
pub const METHOD_USAGE_QUERY: &str = "usage.query";
pub const METHOD_USAGE_RESCAN: &str = "usage.rescan";
pub const METHOD_RECURRING_LIST: &str = "recurring.list";
pub const METHOD_RECURRING_CREATE: &str = "recurring.create";
pub const METHOD_RECURRING_UPDATE: &str = "recurring.update";
pub const METHOD_RECURRING_DELETE: &str = "recurring.delete";
pub const METHOD_RECURRING_SET_ENABLED: &str = "recurring.set_enabled";
pub const METHOD_RECURRING_RUN_NOW: &str = "recurring.run_now";
pub const METHOD_RECURRING_SKIP_NEXT: &str = "recurring.skip_next";
pub const METHOD_RECURRING_TRY: &str = "recurring.try";
pub const METHOD_RECURRING_PREVIEW: &str = "recurring.preview";
pub const METHOD_RECURRING_WEEK: &str = "recurring.week";
pub const METHOD_SSH_HOSTS: &str = "ssh.hosts";
pub const METHOD_SSH_HOST_ADD: &str = "ssh.host_add";
pub const METHOD_SSH_HOST_UPDATE: &str = "ssh.host_update";
pub const METHOD_SSH_HOST_REMOVE: &str = "ssh.host_remove";
pub const METHOD_SSH_REFRESH: &str = "ssh.refresh";
pub const METHOD_SSH_CONNECT: &str = "ssh.connect";
pub const METHOD_SSH_DISCONNECT: &str = "ssh.disconnect";
pub const METHOD_SSH_ANSWER: &str = "ssh.answer";
pub const METHOD_SSH_ASKPASS: &str = "ssh.askpass";
pub const METHOD_SSH_TERMINAL_OPEN: &str = "ssh.terminal_open";
pub const METHOD_SSH_TUNNEL_ADD: &str = "ssh.tunnel_add";
pub const METHOD_SSH_TUNNEL_REMOVE: &str = "ssh.tunnel_remove";
pub const METHOD_SSH_TUNNEL_START: &str = "ssh.tunnel_start";
pub const METHOD_SSH_TUNNEL_STOP: &str = "ssh.tunnel_stop";
pub const METHOD_SSH_TUNNEL_OPEN: &str = "ssh.tunnel_open";
pub const METHOD_SSH_UPLOAD: &str = "ssh.upload";
pub const METHOD_SSH_OPEN_VSCODE: &str = "ssh.open_vscode";

pub const EVENT_SESSION_OUTPUT: &str = "session.output";
pub const EVENT_SESSION_STATE: &str = "session.state";
pub const EVENT_SESSION_CREATED: &str = "session.created";
pub const EVENT_SESSION_REMOVED: &str = "session.removed";
pub const EVENT_RESYNC: &str = "resync";
pub const EVENT_SESSION_FOCUS_REQUEST: &str = "session.focus_request";
pub const EVENT_QUOTA_CHANGED: &str = "quota.changed";
pub const EVENT_QUOTA_WARNING: &str = "quota.warning";
pub const EVENT_WORKTREE_JOB: &str = "worktree.job_changed";
pub const EVENT_POWER_CHANGED: &str = "power.changed";
pub const EVENT_ACCOUNT_SWITCH_PENDING: &str = "account_switch.pending";
pub const EVENT_ACCOUNT_SWITCH_DONE: &str = "account_switch.done";
pub const EVENT_ACCOUNT_SWITCH_FAILED: &str = "account_switch.failed";
pub const EVENT_CHAT_EVENT: &str = "chat.event";
pub const EVENT_AGENTS_UPDATE_OUTPUT: &str = "agents.update_output";
pub const EVENT_PORTS_CHANGED: &str = "ports.changed";
pub const EVENT_CHECKPOINT_CHANGED: &str = "checkpoint.changed";
pub const EVENT_NOTES_CHANGED: &str = "notes.changed";
pub const EVENT_SCHEDULED_CHANGED: &str = "scheduled.changed";
pub const EVENT_RECURRING_CHANGED: &str = "recurring.changed";
pub const EVENT_SSH_PROMPT: &str = "ssh.prompt";
pub const EVENT_SSH_STATE: &str = "ssh.state";
pub const EVENT_SSH_TUNNELS: &str = "ssh.tunnels";

pub const ERR_METHOD_NOT_FOUND: i32 = -32601;
pub const ERR_INVALID_PARAMS: i32 = -32602;
pub const ERR_SESSION_NOT_FOUND: i32 = 1001;
pub const ERR_SPAWN_FAILED: i32 = 1002;
pub const ERR_WAIT_TIMEOUT: i32 = 1003;
pub const ERR_SESSION_EXITED: i32 = 1004;
pub const ERR_PROJECT_NOT_FOUND: i32 = 1005;
pub const ERR_PROJECT_ALREADY_EXISTS: i32 = 1006;
pub const ERR_NOT_A_GIT_REPO: i32 = 1007;
pub const ERR_GROUP_NOT_FOUND: i32 = 1008;
pub const ERR_GROUP_ALREADY_EXISTS: i32 = 1009;
pub const ERR_SESSION_RUNNING: i32 = 1010;
pub const ERR_ACCOUNT_NOT_FOUND: i32 = 1011;
pub const ERR_ACCOUNT_ALREADY_EXISTS: i32 = 1012;
pub const ERR_ACCOUNT_DIR_INVALID: i32 = 1013;
pub const ERR_HOOKS_CONFIG_INVALID: i32 = 1014;
pub const ERR_WRONG_SESSION_MODE: i32 = 1015;
pub const ERR_PERMISSION_NOT_FOUND: i32 = 1016;
pub const ERR_CHAT_BUSY: i32 = 1017;
pub const ERR_ADAPTER_NOT_FOUND: i32 = 1018;
pub const ERR_ADAPTER_INSTALL_FAILED: i32 = 1019;
pub const ERR_WORKTREE_NOT_FOUND: i32 = 1020;
pub const ERR_WORKTREE_DIRTY_MAIN: i32 = 1021;
pub const ERR_WORKTREE_WRONG_BASE: i32 = 1022;
pub const ERR_WORKTREE_MERGE_CONFLICT: i32 = 1023;
pub const ERR_WORKTREE_CONFIRM_REQUIRED: i32 = 1024;
pub const ERR_WORKTREE_BRANCH_EXISTS: i32 = 1025;
pub const ERR_WORKTREE_GIT_FAILED: i32 = 1026;
pub const ERR_PATH_NOT_FOUND: i32 = 1027;
pub const ERR_PATH_OUTSIDE_PROJECT: i32 = 1028;
pub const ERR_EDITOR_NOT_FOUND: i32 = 1029;
pub const ERR_OPEN_FAILED: i32 = 1030;
pub const ERR_DEPTH_LIMIT: i32 = 1031;
pub const ERR_NO_CHECKPOINTS: i32 = 1032;
pub const ERR_ORIGIN_EXISTS: i32 = 1033;
pub const ERR_SESSION_ACCOUNT_MISSING: i32 = -32010;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeParams {
    #[serde(alias = "base_hue")]
    pub base_hue: f64,
    #[serde(alias = "base_chroma")]
    pub base_chroma: f64,
    #[serde(alias = "accent_hue")]
    pub accent_hue: f64,
    #[serde(alias = "accent_chroma")]
    pub accent_chroma: f64,
    pub contrast: f64,
    pub mode: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Request {
    pub jsonrpc: String,
    pub id: u64,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Notification {
    pub jsonrpc: String,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

impl Notification {
    pub fn new(method: impl Into<String>, params: Value) -> Self {
        Self {
            jsonrpc: "2.0".into(),
            method: method.into(),
            params,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Response {
    pub jsonrpc: String,
    pub id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<RpcError>,
}

impl Response {
    pub fn ok(id: u64, result: Value) -> Self {
        Self {
            jsonrpc: "2.0".into(),
            id,
            result: Some(result),
            error: None,
        }
    }

    pub fn err(id: u64, error: RpcError) -> Self {
        Self {
            jsonrpc: "2.0".into(),
            id,
            result: None,
            error: Some(error),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RpcError {
    pub code: i32,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum SessionState {
    Starting,
    Running,
    Waiting,
    Idle,
    Interrupted,
    Exited { code: Option<i32> },
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PresenceState {
    Working,
    Blocked,
    Waiting,
    #[default]
    Done,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Terminal,
    Chat,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionKind {
    #[default]
    Agent,
    Quick,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlaceRef {
    pub project_id: String,
    #[serde(default)]
    pub worktree_id: Option<String>,
    #[serde(default)]
    pub index: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AutoClose {
    #[serde(default)]
    pub closes_at: Option<i64>,
    #[serde(default)]
    pub kept: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionInfo {
    pub id: String,
    pub title: String,
    pub cwd: PathBuf,
    pub command: Vec<String>,
    pub state: SessionState,
    #[serde(default)]
    pub presence: PresenceState,
    pub created_at: u64,
    #[serde(default)]
    pub state_changed_at: u64,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub mode: Mode,
    #[serde(default)]
    pub worktree: Option<WorktreeInfo>,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub last_line: Option<String>,
    #[serde(default)]
    pub waiting_summary: Option<String>,
    #[serde(default)]
    pub kind: SessionKind,
    #[serde(default)]
    pub place: Option<PlaceRef>,
    #[serde(default)]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub depth: u8,
    #[serde(default)]
    pub auto_close: Option<AutoClose>,
    #[serde(default)]
    pub setup: Option<SetupState>,
    #[serde(default)]
    pub pr: Option<serde_json::Value>,
    #[serde(default)]
    pub quota_out: Option<QuotaOut>,
    #[serde(default)]
    pub next_account: Option<String>,
    #[serde(default)]
    pub conversation_id: Option<String>,
    #[serde(default)]
    pub restored: bool,
    #[serde(default)]
    pub history_truncated: bool,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub chat_options: Option<ChatOptions>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuotaOut {
    pub agent: Option<AgentKind>,
    pub account_id: Option<String>,
    pub window: QuotaWindowKind,
    pub resets_at: Option<i64>,
    pub source: QuotaOutSource,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SwitchAccountParams {
    pub session_id: String,
    pub account: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuotaOutSource {
    Data,
    Message,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ListParams {
    #[serde(default)]
    pub include_quick: bool,
}

fn default_cols() -> u16 {
    120
}

fn default_rows() -> u16 {
    40
}

fn default_enter() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreateParams {
    pub command: Vec<String>,
    pub cwd: PathBuf,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default = "default_cols")]
    pub cols: u16,
    #[serde(default = "default_rows")]
    pub rows: u16,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub mode: Mode,
    #[serde(default)]
    pub worktree: Option<WorktreeRequest>,
    #[serde(default)]
    pub worktree_id: Option<String>,
    #[serde(default)]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub auto_close: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SendParams {
    pub id: String,
    pub text: String,
    #[serde(default = "default_enter")]
    pub enter: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SendResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReadParams {
    pub id: String,
    #[serde(default)]
    pub lines: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReadResult {
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WaitUntil {
    Idle,
    Exited,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WaitParams {
    pub id: String,
    pub until: WaitUntil,
    pub timeout_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IdParams {
    pub id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkerControlParams {
    pub id: String,
    #[serde(default)]
    pub caller_session_id: Option<String>,
    #[serde(default)]
    pub caller_pid: Option<u32>,
    #[serde(default)]
    pub caller_gui: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResumeParams {
    pub id: String,
    #[serde(default)]
    pub account_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PingResult {
    pub version: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreateResult {
    pub id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InputParams {
    pub id: String,
    pub data_b64: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResizeParams {
    pub id: String,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnapshotResult {
    pub data_b64: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectAddParams {
    pub path: PathBuf,
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectInfo {
    pub id: String,
    pub name: String,
    pub path: PathBuf,
    pub group_id: String,
    #[serde(default)]
    pub group_pinned: bool,
    #[serde(default)]
    pub remote_owner: Option<String>,
    #[serde(default)]
    pub has_origin: bool,
    #[serde(default)]
    pub nested_in_repo: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GhAccount {
    pub login: String,
    pub host: String,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GhRepo {
    pub name_with_owner: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub is_private: bool,
    #[serde(default)]
    pub pushed_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepoGhReposParams {
    pub account: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RepoFolderState {
    Empty,
    HasFiles,
    HasOrigin,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepoInspectResult {
    pub project_id: String,
    pub path: PathBuf,
    pub folder_state: RepoFolderState,
    #[serde(default)]
    pub origin_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepoAssociateParams {
    pub project_id: String,
    pub repo: String,
    #[serde(default)]
    pub replace_origin: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RepoAssociateMode {
    Cloned,
    Connected,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepoAssociateResult {
    pub project: ProjectInfo,
    pub mode: RepoAssociateMode,
    pub origin_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectRenameParams {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectMoveParams {
    pub id: String,
    pub group_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupInfo {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub remote_key: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupCreateParams {
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupRenameParams {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionOutputEvent {
    pub id: String,
    pub data_b64: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionStateEvent {
    pub id: String,
    pub state: SessionState,
    #[serde(default)]
    pub last_line: Option<String>,
    #[serde(default)]
    pub waiting_summary: Option<String>,
    #[serde(default)]
    pub auto_close: Option<AutoClose>,
    #[serde(default)]
    pub setup: Option<SetupState>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionCreatedEvent {
    pub info: SessionInfo,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionRemovedEvent {
    pub id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionFocusRequestEvent {
    pub id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClaudeConversationsParams {
    pub cwd: PathBuf,
    #[serde(default)]
    pub account_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClaudeConversation {
    pub id: String,
    pub title: String,
    pub modified_at: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentKind {
    Claude,
    Codex,
    Agy,
}

impl AgentKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Agy => "agy",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "claude" => Some(Self::Claude),
            "codex" => Some(Self::Codex),
            "agy" => Some(Self::Agy),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountIdentity {
    pub email: String,
    #[serde(default)]
    pub plan: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountInfo {
    pub id: String,
    pub agent: AgentKind,
    pub name: String,
    pub config_dir: PathBuf,
    pub owned: bool,
    pub created_at: u64,
    #[serde(default)]
    pub hooks_installed: bool,
    #[serde(default)]
    pub identity: Option<AccountIdentity>,
    #[serde(default)]
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountUpdateParams {
    pub id: String,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub email: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountOrderParams {
    pub agent: AgentKind,
    pub accounts: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountAddParams {
    pub agent: AgentKind,
    pub name: String,
    #[serde(default)]
    pub config_dir: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountRenameParams {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountRemoveParams {
    pub id: String,
    #[serde(default)]
    pub delete_dir: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HookParams {
    pub id: String,
    pub agent: AgentKind,
    pub event: String,
    #[serde(default)]
    pub prompt: Option<String>,
    #[serde(default)]
    pub conversation_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExternalConversation {
    pub agent: AgentKind,
    pub id: String,
    pub title: String,
    pub last_message: String,
    pub cwd: PathBuf,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub account_id: Option<String>,
    pub modified_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct ConversationKey {
    pub agent: AgentKind,
    #[serde(default)]
    pub account_id: Option<String>,
    pub conversation_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExternalResumeParams {
    pub agent: AgentKind,
    pub id: String,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub force: bool,
    #[serde(default)]
    pub operation_id: Option<String>,
    #[serde(default)]
    pub caller_key: Option<String>,
    #[serde(default)]
    pub transcript_path: Option<PathBuf>,
    #[serde(default)]
    pub mode: Option<Mode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExternalResumeResult {
    pub id: String,
    #[serde(default)]
    pub existing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuotaReportParams {
    pub agent: AgentKind,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub config_dir: Option<PathBuf>,
    pub payload: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuotaWindow {
    pub used_percent: f32,
    pub resets_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Quota {
    #[serde(default)]
    pub five_h: Option<QuotaWindow>,
    #[serde(default)]
    pub week: Option<QuotaWindow>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AccountQuota {
    pub account_id: String,
    #[serde(default)]
    pub quota: Option<Quota>,
    #[serde(default)]
    pub updated_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuotaAccountError {
    pub account_id: String,
    pub account_name: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuotaRefreshNowResult {
    pub refreshed: bool,
    pub quotas: Vec<AccountQuota>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub errors: Vec<QuotaAccountError>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuotaRefreshStateParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountQuotaRefreshState {
    pub account_id: String,
    #[serde(default)]
    pub next_refresh_at: Option<i64>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub waiting: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PowerStatus {
    pub mode: String,
    pub active: bool,
    pub working_count: usize,
    pub available: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuotaChangedEvent {
    pub account_id: String,
    pub quota: Quota,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuotaWindowKind {
    FiveH,
    Week,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QuotaWarningEvent {
    pub account_id: String,
    pub window: QuotaWindowKind,
    pub used_percent: f32,
    pub resets_at: i64,
    pub threshold_percent: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionChoice {
    Allow,
    AllowSession,
    Deny,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatPromptParams {
    pub id: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatPermissionParams {
    pub id: String,
    pub request_id: String,
    pub choice: PermissionChoice,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanStatus {
    Pending,
    InProgress,
    Completed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlanEntry {
    pub content: String,
    pub status: PlanStatus,
}

fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ChatEvent {
    UserMessage {
        text: String,
    },
    AgentChunk {
        text: String,
    },
    /// Razonamiento del agente antes de responder o usar una herramienta.
    ThoughtChunk {
        text: String,
    },
    AgentMessageEnd,
    ToolCall {
        id: String,
        title: String,
        status: String,
        #[serde(default, skip_serializing_if = "is_false")]
        auto_reviewed: bool,
    },
    Diff {
        path: String,
        unified: String,
    },
    PermissionRequest {
        request_id: String,
        title: String,
        #[serde(default)]
        detail: Option<String>,
    },
    PermissionResolved {
        request_id: String,
        choice: PermissionChoice,
    },
    Visual {
        file: String,
    },
    Plan {
        entries: Vec<PlanEntry>,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatModeOption {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatModesInfo {
    pub current: String,
    pub available: Vec<ChatModeOption>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatModelOption {
    pub value: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatModelInfo {
    pub config_id: String,
    pub current: String,
    pub options: Vec<ChatModelOption>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatOptions {
    #[serde(default)]
    pub modes: Option<ChatModesInfo>,
    #[serde(default)]
    pub model: Option<ChatModelInfo>,
    /// Intensidad de razonamiento (opción ACP de categoría thought_level), si el agente la ofrece.
    #[serde(default)]
    pub effort: Option<ChatModelInfo>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatSetModeParams {
    pub id: String,
    pub mode_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatSetModelParams {
    pub id: String,
    pub value: String,
    /// Opción a cambiar; sin ella se cambia el modelo.
    #[serde(default)]
    pub config_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatEventNotification {
    pub id: String,
    pub event: ChatEvent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AcpAdapterStatus {
    pub agent: AgentKind,
    pub bin: String,
    pub installed: bool,
    #[serde(default)]
    pub path: Option<PathBuf>,
    #[serde(default)]
    pub package: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AcpInstallParams {
    pub agent: AgentKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorktreeState {
    Active,
    Merged,
    Removed,
}

impl WorktreeState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Merged => "merged",
            Self::Removed => "removed",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "active" => Some(Self::Active),
            "merged" => Some(Self::Merged),
            "removed" => Some(Self::Removed),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeInfo {
    pub id: String,
    pub project_id: String,
    pub branch: String,
    pub base: String,
    pub path: PathBuf,
    #[serde(default)]
    pub session_id: Option<String>,
    pub state: WorktreeState,
    pub created_at: u64,
    #[serde(default)]
    pub place_index: u32,
    #[serde(default)]
    pub branch_owned: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeStatus {
    pub uncommitted: Vec<String>,
    pub ahead: u32,
    pub merged: bool,
    pub missing: bool,
    #[serde(default)]
    pub ignored_files: Vec<String>,
    #[serde(default)]
    pub detached_commits: u32,
    #[serde(default)]
    pub check_error: Option<String>,
    #[serde(default)]
    pub at_risk: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeListItem {
    #[serde(flatten)]
    pub info: WorktreeInfo,
    pub status: WorktreeStatus,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeRequest {
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub base: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeCreateParams {
    pub project_id: String,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub base: Option<String>,
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub remote: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeListParams {
    pub project_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeRemoveParams {
    pub id: String,
    #[serde(default)]
    pub confirm_loss: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeSuggestBranchParams {
    pub project_id: String,
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeSuggestBranchResult {
    pub branch: String,
    pub base: String,
    pub path: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeBranchesParams {
    pub project_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeFetchParams {
    pub project_id: String,
    pub remote: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeBranchesResult {
    #[serde(default)]
    pub current: Option<String>,
    pub branches: Vec<String>,
    #[serde(default)]
    pub remotes: Vec<String>,
    #[serde(default)]
    pub branch_details: Vec<WorktreeBranch>,
    #[serde(default)]
    pub worktrees_root: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeBranch {
    pub name: String,
    #[serde(default)]
    pub remote: Option<String>,
    #[serde(default)]
    pub current: bool,
    #[serde(default)]
    pub worktree_path: Option<PathBuf>,
    #[serde(default)]
    pub last_commit_at: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeStartParams {
    pub project_id: String,
    pub source: WorktreeSource,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeStartResult {
    pub job_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeJobParams {
    pub job_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WorktreeSource {
    Branch {
        #[serde(default)]
        branch: Option<String>,
        #[serde(default)]
        base: Option<String>,
        #[serde(default)]
        agent: Option<String>,
        #[serde(default)]
        title: Option<String>,
        #[serde(default)]
        remote: Option<String>,
    },
    Pr {
        number: u64,
    },
    Issue {
        number: u64,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorktreeJobStepKind {
    ReadPr,
    ReadIssue,
    Fetch,
    Create,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeJobStep {
    pub kind: WorktreeJobStepKind,
    pub state: SetupStepState,
    #[serde(default)]
    pub ms: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeJobProgress {
    pub done: u64,
    pub total: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum WorktreeJobOutcome {
    Running,
    Done {
        worktree: WorktreeInfo,
        #[serde(default)]
        first_message: Option<String>,
    },
    Failed {
        code: i32,
        message: String,
        #[serde(default)]
        existing_worktree: Option<PathBuf>,
    },
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeJob {
    pub id: String,
    pub project_id: String,
    pub steps: Vec<WorktreeJobStep>,
    #[serde(default)]
    pub progress: Option<WorktreeJobProgress>,
    #[serde(default)]
    pub log_tail: Vec<String>,
    pub outcome: WorktreeJobOutcome,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OpenTarget {
    Editor,
    Files,
    Terminal,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OpenPathParams {
    pub path: PathBuf,
    #[serde(default)]
    pub line: Option<u32>,
    pub target: OpenTarget,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OpenExistsParams {
    pub cwd: PathBuf,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OpenExistsResult {
    pub exists: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved: Option<PathBuf>,
    #[serde(default)]
    pub is_dir: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiscoveredProject {
    pub name: String,
    pub path: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_commit_at: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectCloneParams {
    pub url: String,
    pub dest: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectCreateParams {
    pub name: String,
    pub dest: PathBuf,
    #[serde(default)]
    pub git_init: bool,
    #[serde(default)]
    pub github_private: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GithubListParams {
    pub project_id: String,
    pub kind: String,
    #[serde(default)]
    pub query: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GithubItem {
    pub number: u64,
    pub title: String,
    pub author: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    pub url: String,
    pub updated: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeFromParams {
    pub project_id: String,
    pub number: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorktreeFromIssueResult {
    pub worktree: WorktreeInfo,
    pub title: String,
    pub body: String,
    pub first_message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiscoveredAccount {
    pub agent: AgentKind,
    pub suggested_name: String,
    pub config_dir: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub already_added_as: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuickPlaceParams {
    pub project_id: String,
    #[serde(default)]
    pub worktree_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuickOpenResult {
    pub session_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuickListParams {
    pub project_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuickInfo {
    pub session_id: String,
    pub place: PlaceRef,
    pub ordinal: u32,
    pub state: SessionState,
    pub has_child: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub child_cmd: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalImportApplyParams {
    #[serde(default)]
    pub with_colors: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentsUpdateParams {
    pub agent: AgentKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentsUpdateOutputEvent {
    pub agent: AgentKind,
    pub line: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeybindingsWriteParams {
    pub json: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeybindingsReadResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub json: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionRenameParams {
    pub id: String,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PortsGetParams {
    pub project_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PortsSetParams {
    pub project_id: String,
    pub base: u16,
    pub size: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PortsWatchParams {
    pub project_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PortsUnwatchParams {
    pub watcher_id: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GuiFocusParams {
    pub focused: bool,
    #[serde(default)]
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotifyStatusResult {
    pub available: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SetupSource {
    Repo,
    Local,
}

fn default_wait_for_setup() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SetupConfig {
    #[serde(default)]
    pub copy: Vec<String>,
    #[serde(default)]
    pub link: Vec<String>,
    #[serde(default)]
    pub setup: Vec<String>,
    #[serde(default)]
    pub teardown: Vec<String>,
    #[serde(default = "default_wait_for_setup")]
    pub wait_for_setup: bool,
}

impl Default for SetupConfig {
    fn default() -> Self {
        Self {
            copy: Vec::new(),
            link: Vec::new(),
            setup: Vec::new(),
            teardown: Vec::new(),
            wait_for_setup: true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SetupStepState {
    Pending,
    Running,
    Done,
    Failed,
    Skipped,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SetupStepInfo {
    pub label: String,
    pub state: SetupStepState,
    #[serde(default)]
    pub secs: Option<f64>,
    #[serde(default)]
    pub exit_code: Option<i32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SetupTrustRequired {
    pub hash: String,
    pub commands: Vec<String>,
    pub file_name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SetupState {
    #[serde(default)]
    pub steps: Vec<SetupStepInfo>,
    #[serde(default)]
    pub current: usize,
    #[serde(default)]
    pub log_tail: Vec<String>,
    #[serde(default)]
    pub failed_message: Option<String>,
    #[serde(default)]
    pub failed_hint: Option<String>,
    #[serde(default)]
    pub error_message: Option<String>,
    #[serde(default)]
    pub trust_required: Option<SetupTrustRequired>,
    #[serde(default)]
    pub finished: bool,
    #[serde(default)]
    pub waiting_for_agent: bool,
    #[serde(default)]
    pub log_path: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SetupGetParams {
    pub project_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SetupGetResult {
    pub repo_config: Option<SetupConfig>,
    pub repo_source_file: Option<String>,
    pub has_orca_yaml: bool,
    pub has_pas_toml: bool,
    pub local_config: SetupConfig,
    pub trusted: bool,
    pub repo_hash: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SetupSaveParams {
    pub project_id: String,
    pub target: SetupSource,
    pub config: SetupConfig,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SetupTrustParams {
    pub project_id: String,
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SetupRetryParams {
    pub session_id: String,
    #[serde(default)]
    pub from_step: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SetupSessionParams {
    pub session_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckpointStateDto {
    Ready,
    Unavailable,
    Pruned,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckpointInfo {
    pub seq: u32,
    pub label: String,
    pub created_at: u64,
    pub state: CheckpointStateDto,
    #[serde(default)]
    pub reason: Option<String>,
    pub files: u32,
    pub added: u32,
    pub removed: u32,
    #[serde(default)]
    pub is_redo: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckpointChangeEffect {
    Revert,
    DeleteNew,
    Recreate,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckpointFileChange {
    pub path: String,
    pub effect: CheckpointChangeEffect,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckpointRestorePlan {
    pub seq: u32,
    pub label: String,
    pub created_at: u64,
    pub changes: Vec<CheckpointFileChange>,
    pub manual_edits: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckpointListParams {
    pub session_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckpointSeqParams {
    pub session_id: String,
    pub seq: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckpointRestoreResult {
    pub redo_seq: u32,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckpointNoteResult {
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckpointChangedEvent {
    pub session_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DiffScope {
    Uncommitted,
    LastTurn,
    Turn { seq: u32 },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffGetParams {
    pub session_id: String,
    pub scope: DiffScope,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffFileStatus {
    Added,
    Modified,
    Deleted,
    Renamed,
    Binary,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffFile {
    pub path: String,
    #[serde(default)]
    pub old_path: Option<String>,
    pub status: DiffFileStatus,
    pub unified: String,
    pub lines: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffResult {
    pub repo_root: String,
    pub files: Vec<DiffFile>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NoteSide {
    New,
    Old,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffNoteDto {
    pub id: i64,
    pub session_id: String,
    pub repo_root: String,
    pub path: String,
    pub side: NoteSide,
    pub start_line: u32,
    pub end_line: u32,
    pub quoted: String,
    pub body: String,
    pub created_at: u64,
    pub updated_at: u64,
    #[serde(default)]
    pub sent_at: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotesListParams {
    pub session_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotesCreateParams {
    pub session_id: String,
    pub path: String,
    pub side: NoteSide,
    pub start_line: u32,
    pub end_line: u32,
    pub quoted: String,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotesUpdateParams {
    pub id: i64,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotesIdParams {
    pub id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotesDeleteSentParams {
    pub session_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotesMarkSentParams {
    pub ids: Vec<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotesChangedEvent {
    pub session_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsageQueryParams {
    pub from: i64,
    pub to: i64,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub agent: Option<AgentKind>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsageRescanParams {
    #[serde(default)]
    pub full: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsageTotals {
    pub turns: u64,
    pub input: u64,
    pub cached_input: u64,
    pub cache_write: u64,
    pub output: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsageDay {
    pub date: String,
    pub ts: i64,
    pub turns: u64,
    pub input: u64,
    pub cached_input: u64,
    pub cache_write: u64,
    pub output: u64,
    #[serde(default)]
    pub top_project_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsageProjectItem {
    pub project_id: Option<String>,
    pub worktree_path: Option<PathBuf>,
    #[serde(default)]
    pub folder_path: Option<PathBuf>,
    pub turns: u64,
    pub input: u64,
    pub cached_input: u64,
    pub cache_write: u64,
    pub output: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UsageRow {
    pub project_id: Option<String>,
    #[serde(default)]
    pub folder_path: Option<PathBuf>,
    pub agent: AgentKind,
    pub account_id: Option<String>,
    pub turns: u64,
    pub output: u64,
    pub cache_ratio: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UsageQueryResult {
    pub totals: UsageTotals,
    pub previous: UsageTotals,
    pub by_day: Vec<UsageDay>,
    pub by_project: Vec<UsageProjectItem>,
    pub heat: [[u64; 24]; 7],
    pub rows: Vec<UsageRow>,
    pub scanned_at: i64,
    pub unreadable: BTreeMap<String, u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsageRescanResult {
    pub files: usize,
    pub lines: usize,
    pub unreadable: BTreeMap<String, u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SshHostSource {
    Config,
    Manual,
}

impl SshHostSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Config => "config",
            Self::Manual => "manual",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "config" => Some(Self::Config),
            "manual" => Some(Self::Manual),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum SshHostState {
    Disconnected,
    Connecting,
    Connected,
    Reconnecting { attempt: u32, retry_in_secs: u64 },
    AuthFailed { message: String },
    ReconnectFailed { message: String },
    Error { message: String },
}

impl SshHostState {
    pub fn label(&self) -> &'static str {
        match self {
            Self::Disconnected => "sin conectar",
            Self::Connecting => "conectando",
            Self::Connected => "conectado",
            Self::Reconnecting { .. } => "reconectando",
            Self::AuthFailed { .. } => "falló la autenticación",
            Self::ReconnectFailed { .. } => "no se pudo reconectar",
            Self::Error { .. } => "error",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum SshTunnelState {
    Stopped,
    Active,
    Error { message: String },
}

impl SshTunnelState {
    pub fn label(&self) -> &'static str {
        match self {
            Self::Stopped => "detenido",
            Self::Active => "activo",
            Self::Error { .. } => "error",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshTunnelConfig {
    pub id: String,
    pub local_port: u16,
    pub remote_host: String,
    pub remote_port: u16,
    #[serde(default)]
    pub is_web: bool,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshTunnelView {
    pub id: String,
    pub local_port: u16,
    pub remote_host: String,
    pub remote_port: u16,
    pub is_web: bool,
    pub enabled: bool,
    pub state: SshTunnelState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshHostView {
    pub id: String,
    pub name: String,
    pub source: SshHostSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alias: Option<String>,
    pub hostname: String,
    pub user: String,
    pub port: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pre_connect: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config_error: Option<String>,
    pub state: SshHostState,
    #[serde(default)]
    pub tunnels: Vec<SshTunnelView>,
    #[serde(default)]
    pub terminal_session_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshHostAddParams {
    #[serde(default)]
    pub name: Option<String>,
    pub hostname: String,
    #[serde(default)]
    pub user: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    #[serde(default)]
    pub pre_connect: Option<String>,
}

fn default_ssh_port() -> u16 {
    22
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshHostUpdateParams {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub hostname: Option<String>,
    #[serde(default)]
    pub user: Option<String>,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub pre_connect: Option<Option<String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SshPromptKind {
    Password,
    Passphrase,
    HostKeyNew,
    HostKeyChanged,
    Otp,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshPromptEvent {
    pub request_id: String,
    pub host: String,
    pub text: String,
    pub kind: SshPromptKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshStateEvent {
    pub id: String,
    pub state: SshHostState,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshAnswerParams {
    pub request_id: String,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub cancel: bool,
}

impl std::fmt::Debug for SshAnswerParams {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SshAnswerParams")
            .field("request_id", &self.request_id)
            .field("text", &self.text.as_ref().map(|_| "[REDACTED]"))
            .field("cancel", &self.cancel)
            .finish()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshAskpassParams {
    pub token: String,
    pub prompt: String,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshAskpassResult {
    #[serde(default)]
    pub answer: Option<String>,
}

impl std::fmt::Debug for SshAskpassResult {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SshAskpassResult")
            .field("answer", &self.answer.as_ref().map(|_| "[REDACTED]"))
            .finish()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshTerminalOpenParams {
    pub id: String,
    #[serde(default = "default_cols")]
    pub cols: u16,
    #[serde(default = "default_rows")]
    pub rows: u16,
    #[serde(default)]
    pub title: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshTunnelAddParams {
    pub host_id: String,
    pub local_port: u16,
    #[serde(default = "default_loopback")]
    pub remote_host: String,
    pub remote_port: u16,
    #[serde(default)]
    pub is_web: bool,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_loopback() -> String {
    "127.0.0.1".into()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshTunnelIdParams {
    pub host_id: String,
    pub tunnel_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshUploadParams {
    pub host: String,
    pub local: PathBuf,
    #[serde(default = "default_remote_dir")]
    pub remote_dir: String,
}

fn default_remote_dir() -> String {
    "~".into()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshOpenVscodeParams {
    pub host: String,
    #[serde(default = "default_remote_dir")]
    pub path: String,
}
