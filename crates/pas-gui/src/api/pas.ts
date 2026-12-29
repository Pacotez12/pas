import type {
  PortsChangedEvent,
  PortsGetResult,
} from "../state/ports";
import type {
  RemoteProbeResult,
  SshHostAddParams,
  SshHostUpdateParams,
  SshHostView,
  SshPromptEvent,
  SshStateEvent,
  SshTunnelAddParams,
  SshTunnelsEvent,
  SshTunnelView,
  SshUploadResult,
} from "../state/ssh";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type SessionMode = "terminal" | "chat";

export type ExtensionAgent = "claude" | "codex" | "agy";
export interface ExternalResumeResult {
  id: string;
  existing?: boolean;
}

export interface ExternalResumeOptions {
  force?: boolean;
  accountId?: string | null;
  operationId?: string | null;
  callerKey?: string | null;
}

export interface ExternalConversation { agent: ExtensionAgent; id: string; title: string; last_message: string; cwd: string; project_id: string | null; account_id: string | null; modified_at: number; }
export type SkillState = "Has" | "Missing" | "Differs" | "BrokenLink" | "Builtin" | "Plugin";
export interface SkillRow { name: string; desc: string; shared: boolean; per_agent: Record<string, SkillState>; }
export interface McpDef { kind: "local" | "remoto"; command?: string; args: string[]; url?: string; env: Record<string, string | null>; secrets: string[]; }
export interface McpRow { name: string; kind: "local" | "remoto"; defs: Record<string, McpDef | null>; }
export interface ExtListResult { skills: SkillRow[]; mcp: McpRow[]; }

export interface GeneralSettings {
  notifications: boolean;
  quota_warn_percent: number;
  editor: string | null;
  worktrees_dir: string | null;
  discover_dirs: string[] | null;
  scheduled_morning: string;
  max_worker_depth: number;
  separate_worktree_history: boolean;
  keep_awake: "never" | "working" | "always";
  auto_switch_account: boolean;
}

export interface GeneralSettingsResult { settings: GeneralSettings; path: string; }

export type AppearanceTheme = "noche" | "grafito" | "claro" | "alto-contraste" | "personalizado";
export interface ThemeParams {
  baseHue: number;
  baseChroma: number;
  accentHue: number;
  accentChroma: number;
  contrast: number;
  mode: "dark" | "light";
}
export type AppearanceFontSize = "chica" | "normal" | "grande";
export type AppearanceDensity = "compacta" | "comoda";
export type AppIconVariant = "dorado" | "medianoche" | "azul" | "papel" | "oro" | "custom";
export type TerminalScheme = "app" | "claro" | "oscuro";
export type QuotaStyle = "justa" | "restante" | "barras" | "detalle" | "avisos" | "anillos";
export type QuotaWindowPref = "justa" | "5h" | "7d";
export type QuotaWarnThreshold = 70 | 80 | 90;

export interface AppearanceSettings {
  theme: AppearanceTheme;
  follow_system: boolean;
  accent: string;
  font_size: AppearanceFontSize;
  density: AppearanceDensity;
  app_icon: AppIconVariant;
  terminal_scheme?: TerminalScheme;
  custom_theme?: ThemeParams;
  quota_style?: QuotaStyle;
  quota_window?: QuotaWindowPref;
  quota_warn_percent?: QuotaWarnThreshold;
  quota_show_collapsed?: boolean;
  quota_show_status_bar?: boolean;
}

export interface AppearanceSettingsResult { settings: AppearanceSettings; path: string; }

export type SessionState =
  | { state: "starting" }
  | { state: "running" }
  | { state: "waiting" }
  | { state: "idle" }
  | { state: "interrupted" }
  | { state: "exited"; code: number | null };

export type PresenceState = "working" | "blocked" | "waiting" | "done";

export type WorktreeState = "active" | "merged" | "removed";

export type WorktreeSource =
  | {
      kind: "branch";
      branch?: string | null;
      base?: string | null;
      agent?: string | null;
      title?: string | null;
      remote?: string | null;
    }
  | { kind: "pr"; number: number }
  | { kind: "issue"; number: number };

export type WorktreeJobStepKind = "read_pr" | "read_issue" | "fetch" | "create";
export type WorktreeJobStepState = "pending" | "running" | "done" | "failed" | "skipped";

export interface WorktreeJobStep {
  kind: WorktreeJobStepKind;
  state: WorktreeJobStepState;
  ms?: number | null;
}

export interface WorktreeJobProgress {
  done: number;
  total: number;
}

export type WorktreeJobOutcome =
  | { state: "running" }
  | { state: "done"; worktree: WorktreeInfo; first_message?: string | null }
  | { state: "failed"; code: number; message: string; existing_worktree?: string | null }
  | { state: "cancelled" };

export interface WorktreeJob {
  id: string;
  project_id: string;
  steps: WorktreeJobStep[];
  progress?: WorktreeJobProgress | null;
  log_tail: string[];
  outcome: WorktreeJobOutcome;
}

export interface WorktreeInfo {
  id: string;
  project_id: string;
  branch: string;
  base: string;
  path: string;
  session_id: string | null;
  state: WorktreeState;
  created_at: number;
  place_index?: number;
  branch_owned?: boolean;
}

export type SessionKind = "agent" | "quick";

export interface PlaceRef {
  project_id: string;
  worktree_id: string | null;
  index: number;
}

export interface QuickInfo {
  session_id: string;
  place: PlaceRef;
  ordinal: number;
  state: SessionState;
  has_child: boolean;
  child_cmd?: string | null;
}

export interface WorktreeStatus {
  uncommitted: string[];
  ahead: number;
  merged: boolean;
  missing: boolean;
  ignored_files?: string[];
  detached_commits?: number;
  check_error?: string | null;
  at_risk?: boolean;
}

export interface WorktreeListItem extends WorktreeInfo {
  status: WorktreeStatus;
}

export interface WorktreeRequest {
  branch?: string | null;
  base?: string | null;
}

export interface WorktreeSuggestBranchResult {
  branch: string;
  base: string;
  path: string;
}

export interface WorktreeBranchesResult {
  current: string | null;
  branches: string[];
  remotes?: string[];
  branch_details?: WorktreeBranch[];
  worktrees_root?: string | null;
}

export interface WorktreeBranch {
  name: string;
  remote: string | null;
  current: boolean;
  worktree_path: string | null;
  last_commit_at: number | null;
}

export interface AutoClose {
  closes_at: number | null;
  kept: boolean;
}

export interface SessionInfo {
  id: string;
  title: string;
  cwd: string;
  command: string[];
  state: SessionState;
  presence?: PresenceState;
  created_at: number;
  state_changed_at?: number;
  project_id: string | null;
  account_id: string | null;
  mode: SessionMode;
  worktree?: WorktreeInfo | null;
  branch?: string | null;
  last_line?: string | null;
  waiting_summary?: string | null;
  kind?: SessionKind;
  place?: PlaceRef | null;
  parent_id?: string | null;
  depth?: number;
  auto_close?: AutoClose | null;
  setup?: SetupState | null;
  pr?: import("../components/PrPill").PrState | null;
  quota_out?: { account_id?: string | null; resets_at?: number | null; next_account?: string | null } | null;
  next_account?: string | null;
  scheduled_at?: number | null;
  restored?: boolean;
  history_truncated?: boolean;
  model?: string | null;
  conversation_id?: string | null;
  chat_options?: ChatOptions | null;
}

export interface ChatModeOption {
  id: string;
  name: string;
  description?: string | null;
}

export interface ChatModesInfo {
  current: string;
  available: ChatModeOption[];
}

export interface ChatModelOption {
  value: string;
  name: string;
  description?: string | null;
}

export interface ChatModelInfo {
  config_id: string;
  current: string;
  options: ChatModelOption[];
}

export interface ChatOptions {
  modes?: ChatModesInfo | null;
  model?: ChatModelInfo | null;
  effort?: ChatModelInfo | null;
}

export interface GitIdentity {
  host: string;
  provider: "github" | "gitlab" | "bitbucket" | "none";
  account: string | null;
  repo: string | null;
  commit_name: string | null;
  commit_email: string | null;
  source: string | null;
  mismatch: boolean;
  email_check: "not_checked" | "match" | "mismatch";
}

export interface ScheduledItem { id: string; session_id: string; text: string; due_at: number; state: string; reason?: string | null }
export interface HandoffTarget { session_id: string; title: string; agent?: string | null; project?: string; state: SessionState; enabled: boolean; reason?: string | null }

export type SetupSource = "repo" | "local";

export interface SetupConfig {
  copy: string[];
  link: string[];
  setup: string[];
  teardown: string[];
  wait_for_setup: boolean;
}

export type SetupStepState = "pending" | "running" | "done" | "failed" | "skipped";

export interface SetupStepInfo {
  label: string;
  state: SetupStepState;
  secs?: number | null;
  exit_code?: number | null;
}

export interface SetupTrustRequired {
  hash: string;
  commands: string[];
  file_name: string;
}

export interface SetupState {
  steps: SetupStepInfo[];
  current: number;
  log_tail: string[];
  failed_message?: string | null;
  failed_hint?: string | null;
  error_message?: string | null;
  trust_required?: SetupTrustRequired | null;
  finished: boolean;
  waiting_for_agent: boolean;
  log_path?: string | null;
}

export interface SetupGetResult {
  repo_config?: SetupConfig | null;
  repo_source_file?: string | null;
  has_orca_yaml: boolean;
  has_pas_toml: boolean;
  local_config: SetupConfig;
  trusted: boolean;
  repo_hash?: string | null;
  error?: string | null;
}

export type PermissionChoice = "allow" | "allow_session" | "deny";

export type PlanStatus = "pending" | "in_progress" | "completed";

export interface PlanEntry {
  content: string;
  status: PlanStatus;
}

export type ChatEvent =
  | { type: "user_message"; text: string }
  | { type: "agent_chunk"; text: string }
  | { type: "thought_chunk"; text: string }
  | { type: "agent_message_end" }
  | {
      type: "tool_call";
      id: string;
      title: string;
      status: string;
      auto_reviewed?: boolean;
    }
  | { type: "diff"; path: string; unified: string }
  | {
      type: "permission_request";
      request_id: string;
      title: string;
      detail?: string | null;
    }
  | {
      type: "permission_resolved";
      request_id: string;
      choice: PermissionChoice;
    }
  | { type: "visual"; file: string }
  | { type: "plan"; entries: PlanEntry[] }
  | { type: "error"; message: string };

export interface ChatSearchHit {
  item_id: number;
  ranges: [number, number][];
}

export type CheckpointState = "ready" | "unavailable" | "pruned";

export interface CheckpointInfo {
  seq: number;
  label: string;
  created_at: number;
  state: CheckpointState;
  reason?: string | null;
  files: number;
  added: number;
  removed: number;
  is_redo?: boolean;
}

export type CheckpointChangeEffect = "revert" | "delete_new" | "recreate";

export interface CheckpointFileChange {
  path: string;
  effect: CheckpointChangeEffect;
}

export interface CheckpointRestorePlan {
  seq: number;
  label: string;
  created_at: number;
  changes: CheckpointFileChange[];
  manual_edits: string[];
}

export interface CheckpointRestoreResult {
  redo_seq: number;
  note: string;
}

export interface CheckpointChangedEvent {
  session_id: string;
}

export type DiffScope =
  | { kind: "uncommitted" }
  | { kind: "last_turn" }
  | { kind: "turn"; seq: number };

export type DiffFileStatus =
  | "added"
  | "modified"
  | "deleted"
  | "renamed"
  | "binary";

export interface DiffFile {
  path: string;
  old_path?: string | null;
  status: DiffFileStatus;
  unified: string;
  lines: number;
}

export interface DiffResult {
  repo_root: string;
  files: DiffFile[];
}

export type NoteSide = "new" | "old";

export interface DiffNoteDto {
  id: number;
  session_id: string;
  repo_root: string;
  path: string;
  side: NoteSide;
  start_line: number;
  end_line: number;
  quoted: string;
  body: string;
  created_at: number;
  updated_at: number;
  sent_at?: number | null;
}

export interface NotesChangedEvent {
  session_id: string;
}

export interface ChatEventNotification {
  id: string;
  event: ChatEvent;
  host?: string;
}

export interface AcpAdapterStatus {
  agent: AgentKind;
  bin: string;
  installed: boolean;
  path: string | null;
  package: string | null;
}

export type AgentKind = "claude" | "codex" | "agy";

export interface AccountIdentity {
  email: string;
  plan: string | null;
}

export interface AccountInfo {
  id: string;
  agent: AgentKind;
  name: string;
  config_dir: string;
  owned: boolean;
  created_at: number;
  hooks_installed: boolean;
  identity: AccountIdentity | null;
  color: string;
}

export interface QuotaWindow {
  used_percent: number;
  resets_at: number;
}

export interface Quota {
  five_h: QuotaWindow | null;
  week: QuotaWindow | null;
  updated_at: number;
}

export interface AccountQuota {
  account_id: string;
  quota: Quota | null;
  updated_at?: number | null;
}

export interface PowerStatus { mode: "never" | "working" | "always"; active: boolean; working_count: number; available: boolean; }
export interface AccountSwitchPending { session_id: string; from: string; to: string; deadline_ms: number; }
export interface AccountSwitchDone { session_id: string; account: string; new_session_id?: string | null; }
export interface AccountSwitchFailed { session_id: string; reason: string; }

export interface QuotaAccountError {
  account_id: string;
  account_name: string;
  message: string;
}

export interface QuotaRefreshNowResult {
  refreshed: boolean;
  quotas: AccountQuota[];
  errors?: QuotaAccountError[];
}

export interface AccountQuotaRefreshState {
  account_id: string;
  next_refresh_at?: number | null;
  source?: string | null;
  last_error?: string | null;
  waiting: boolean;
}

export interface QuotaChangedEvent {
  account_id: string;
  quota: Quota;
  host?: string;
}

export interface QuotaWarningEvent {
  account_id: string;
  window: "five_h" | "week";
  used_percent: number;
  resets_at: number;
  threshold_percent: number;
  host?: string;
}

export interface SessionFocusRequestEvent {
  id: string;
}

export interface ProjectInfo {
  id: string;
  name: string;
  path: string;
  group_id: string;
  group_pinned: boolean;
  remote_owner?: string | null;
  has_origin?: boolean;
  nested_in_repo?: boolean;
}

export interface GhAccount {
  login: string;
  host: string;
  active: boolean;
}

export interface GhRepo {
  name_with_owner: string;
  description: string;
  is_private: boolean;
  pushed_at: string;
}

export type RepoFolderState = "empty" | "has_files" | "has_origin";

export interface RepoInspectResult {
  project_id: string;
  path: string;
  folder_state: RepoFolderState;
  origin_url: string | null;
}

export interface RepoAssociateResult {
  project: ProjectInfo;
  mode: "cloned" | "connected";
  origin_url: string;
}

export interface GroupInfo {
  id: string;
  name: string;
  remote_key: string | null;
}

export interface ClaudeConversation {
  id: string;
  title: string;
  modified_at: number;
}

export interface SessionOutputEvent {
  id: string;
  data_b64: string;
  host?: string;
}

export interface SessionStateEvent {
  id: string;
  state: SessionState;
  last_line?: string | null;
  waiting_summary?: string | null;
  auto_close?: AutoClose | null;
  setup?: SetupState | null;
  host?: string;
}

export interface SessionCreatedEvent {
  info: SessionInfo;
  host?: string;
}

export interface SessionRemovedEvent {
  id: string;
  host?: string;
}

export type ConnectionStatus = "connected" | "disconnected";

export type OpenTarget = "editor" | "files" | "terminal";

export interface OpenExistsResult {
  exists: boolean;
  resolved?: string | null;
  is_dir: boolean;
}

export interface DiscoveredProject {
  name: string;
  path: string;
  remote_key?: string | null;
  last_commit_at?: number | null;
}

export interface GithubItem {
  number: number;
  title: string;
  author: string;
  branch?: string | null;
  url: string;
  updated: string;
}

export interface WorktreeFromIssueResult {
  worktree: WorktreeInfo;
  title: string;
  body: string;
  first_message: string;
}

export interface DiscoveredAccount {
  agent: AgentKind;
  suggested_name: string;
  config_dir: string;
  already_added_as?: string | null;
}

export interface UsageTotals {
  turns: number;
  input: number;
  cached_input: number;
  cache_write: number;
  output: number;
}

export interface UsageDay {
  date: string;
  ts: number;
  turns: number;
  input: number;
  cached_input: number;
  cache_write: number;
  output: number;
  top_project_id?: string | null;
}

export interface UsageProjectItem {
  project_id: string | null;
  worktree_path: string | null;
  folder_path?: string | null;
  turns: number;
  input: number;
  cached_input: number;
  cache_write: number;
  output: number;
}

export interface UsageRow {
  project_id: string | null;
  folder_path?: string | null;
  agent: AgentKind;
  account_id: string | null;
  turns: number;
  output: number;
  cache_ratio: number;
}

export interface UsageQueryResult {
  totals: UsageTotals;
  previous: UsageTotals;
  by_day: UsageDay[];
  by_project: UsageProjectItem[];
  heat: number[][];
  rows: UsageRow[];
  scanned_at: number;
  unreadable: Record<string, number>;
}

export type RecurringSchedule =
  | { kind: "days_at"; days: number; time: string }
  | { kind: "every_hours"; n: number; from: string; to: string }
  | { kind: "weekly"; day: number; time: string };

export type RecurringRunState = "running" | "done" | "skipped" | "failed";

export interface RecurringRun {
  id: string;
  task_id: string;
  due_at: number;
  state: RecurringRunState;
  reason?: string | null;
  session_id?: string | null;
  summary?: string | null;
  started_at?: number | null;
  finished_at?: number | null;
}

export interface RecurringTask {
  id: string;
  name: string;
  prompt: string;
  schedule: RecurringSchedule;
  project_id: string;
  worktree_path?: string | null;
  agent: AgentKind;
  account_id?: string | null;
  mode: SessionMode;
  fresh_session: boolean;
  session_id?: string | null;
  notify: boolean;
  enabled: boolean;
  skip_next_at?: number | null;
  created_at: number;
  updated_at: number;
  next_at?: number | null;
  runs: RecurringRun[];
}

export interface RecurringDraft {
  name: string;
  prompt: string;
  schedule: RecurringSchedule;
  project_id: string;
  worktree_path?: string | null;
  agent: AgentKind;
  account_id?: string | null;
  mode: SessionMode;
  fresh_session?: boolean;
  session_id?: string | null;
  notify?: boolean;
  enabled?: boolean;
}

export interface RecurringWeekItem {
  task_id: string;
  task_name: string;
  agent: AgentKind;
  account_id?: string | null;
  mode: SessionMode;
  enabled: boolean;
  due_at: number;
  status: string;
  run?: RecurringRun | null;
}

export interface RecurringWeekResult {
  from: number;
  to: number;
  items: RecurringWeekItem[];
}

export const api = {
  gitIdentity: (sessionId: string) => invoke<GitIdentity>("pas_rpc", { method: "git.identity", params: { session_id: sessionId } }),
  scheduledList: (sessionId?: string) => invoke<ScheduledItem[]>("pas_rpc", { method: "scheduled.list", params: { session_id: sessionId ?? null } }),
  scheduledCreate: (
    sessionId: string,
    text: string,
    atOrTrigger: number | import("../state/scheduled").ScheduleTrigger,
  ) => {
    const trigger =
      typeof atOrTrigger === "number"
        ? { at: { ts: Math.floor(atOrTrigger / 1000) } }
        : atOrTrigger;
    return invoke<{ id: string }>("pas_rpc", {
      method: "scheduled.create",
      params: { session_id: sessionId, text, trigger },
    });
  },
  scheduledCancel: (id: string) => invoke<void>("pas_rpc", { method: "scheduled.cancel", params: { id } }),
  scheduledSendNow: (id: string) => invoke<void>("pas_rpc", { method: "scheduled.send_now", params: { id } }),
  recurringList: () => invoke<RecurringTask[]>("pas_rpc", { method: "recurring.list", params: {} }),
  recurringCreate: (draft: RecurringDraft) => invoke<RecurringTask>("pas_rpc", { method: "recurring.create", params: draft }),
  recurringUpdate: (params: { id: string } & Partial<RecurringDraft>) => invoke<RecurringTask>("pas_rpc", { method: "recurring.update", params }),
  recurringDelete: (id: string) => invoke<Record<string, never>>("pas_rpc", { method: "recurring.delete", params: { id } }),
  recurringSetEnabled: (id: string, enabled: boolean) => invoke<RecurringTask>("pas_rpc", { method: "recurring.set_enabled", params: { id, enabled } }),
  recurringRunNow: (id: string) => invoke<RecurringTask>("pas_rpc", { method: "recurring.run_now", params: { id } }),
  recurringSkipNext: (id: string) => invoke<RecurringTask>("pas_rpc", { method: "recurring.skip_next", params: { id } }),
  recurringTry: (draft: RecurringDraft) => invoke<{ session_id: string | null }>("pas_rpc", { method: "recurring.try", params: { draft } }),
  recurringPreview: (schedule: RecurringSchedule, count = 5, from?: number) => invoke<number[]>("pas_rpc", { method: "recurring.preview", params: { schedule, count, ...(from !== undefined ? { from } : {}) } }),
  recurringWeek: (from?: number) => invoke<RecurringWeekResult>("pas_rpc", { method: "recurring.week", params: from !== undefined ? { from } : {} }),
  handoffTargets: (sessionId: string) => invoke<{ open: HandoffTarget[]; new: unknown[] }>("pas_rpc", { method: "handoff.targets", params: { session_id: sessionId } }),
  handoffSend: (params: { session_id: string; target: { open: { id: string } }; context: string; text: string; deliver: string }) => invoke<{ session_id: string }>("pas_rpc", { method: "handoff.send", params }),
  listProjects: () => invoke<ProjectInfo[]>("list_projects"),
  addProject: (path: string, name?: string) =>
    invoke<ProjectInfo>("add_project", { path, name: name || null }),
  projectClone: (url: string, dest: string) =>
    invoke<ProjectInfo>("pas_rpc", {
      method: "project.clone",
      params: { url, dest },
    }),
  projectCreate: (params: {
    name: string;
    dest: string;
    git_init: boolean;
    github_private: boolean;
  }) => invoke<ProjectInfo>("pas_rpc", { method: "project.create", params }),
  githubList: (params: {
    project_id: string;
    kind: "pr" | "issue";
    query?: string | null;
  }) =>
    invoke<GithubItem[]>("pas_rpc", {
      method: "github.list",
      params: {
        project_id: params.project_id,
        kind: params.kind,
        ...(params.query?.trim() ? { query: params.query.trim() } : {}),
      },
    }),
  removeProject: (id: string) => invoke<void>("remove_project", { id }),
  renameProject: (id: string, name: string) =>
    invoke<ProjectInfo>("rename_project", { id, name }),
  moveProject: (id: string, groupId: string) =>
    invoke<ProjectInfo>("move_project", { id, groupId }),
  unpinProject: (id: string) => invoke<ProjectInfo>("unpin_project", { id }),
  repoGhAccounts: () => invoke<GhAccount[]>("repo_gh_accounts"),
  repoGhRepos: (account: string) =>
    invoke<GhRepo[]>("repo_gh_repos", { account }),
  repoInspect: (id: string) =>
    invoke<RepoInspectResult>("repo_inspect", { id }),
  repoAssociate: (params: {
    projectId: string;
    repo: string;
    replaceOrigin?: boolean;
  }) =>
    invoke<RepoAssociateResult>("repo_associate", {
      projectId: params.projectId,
      repo: params.repo,
      replaceOrigin: params.replaceOrigin ?? false,
    }),

  listGroups: () => invoke<GroupInfo[]>("list_groups"),
  createGroup: (name: string) => invoke<GroupInfo>("create_group", { name }),
  renameGroup: (id: string, name: string) =>
    invoke<GroupInfo>("rename_group", { id, name }),

  listSessions: () => invoke<SessionInfo[]>("list_sessions"),
  sessionToChat: (id: string) => invoke<SessionInfo>("pas_rpc", { method: "session.to_chat", params: { id } }),
  quickOpen: (projectId: string, worktreeId?: string | null) =>
    invoke<{ session_id: string }>("quick_open", { projectId, worktreeId: worktreeId ?? null }),
  quickNew: (projectId: string, worktreeId?: string | null) =>
    invoke<{ session_id: string }>("quick_new", { projectId, worktreeId: worktreeId ?? null }),
  quickList: (projectId: string) => invoke<QuickInfo[]>("quick_list", { projectId }),
  createSession: (params: {
    projectId: string | null;
    accountId?: string | null;
    command: string[];
    title: string | null;
    cwd: string;
    cols?: number;
    rows?: number;
    mode?: SessionMode;
    worktree?: WorktreeRequest | null;
    worktreeId?: string | null;
  }) =>
    invoke<{ id: string }>("create_session", {
      projectId: params.projectId,
      accountId: params.accountId ?? null,
      command: params.command,
      title: params.title,
      cwd: params.cwd,
      cols: params.cols ?? null,
      rows: params.rows ?? null,
      mode: params.mode ?? "terminal",
      worktree: params.worktree ?? null,
      worktreeId: params.worktreeId ?? null,
    }),
  killSession: (id: string) => invoke<void>("kill_session", { id }),
  removeSession: (id: string) => invoke<void>("remove_session", { id }),
  resumeSession: (id: string, accountId?: string) => invoke<{ id: string }>("pas_rpc", { method: "session.resume", params: { id, ...(accountId ? { account_id: accountId } : {}) } }),
  switchAccount: (sessionId: string, account: string) => invoke<{ id: string }>("pas_rpc", { method: "session.switch_account", params: { session_id: sessionId, account } }),
  cancelAccountSwitch: (id: string) => invoke<Record<string, never>>("pas_rpc", { method: "session.cancel_account_switch", params: { id } }),
  claudeConversations: (cwd: string, accountId?: string | null) =>
    invoke<ClaudeConversation[]>("claude_conversations", {
      cwd,
      accountId: accountId ?? null,
    }),
  externalList: (days = 30, limit = 50) => invoke<ExternalConversation[]>("pas_rpc", { method: "external.list", params: { days, limit } }),
  externalResume: (
    agent: ExtensionAgent,
    id: string,
    options?: boolean | ExternalResumeOptions,
  ) => {
    const opts = typeof options === "boolean" ? { force: options } : (options ?? {});
    return invoke<ExternalResumeResult>("pas_rpc", {
      method: "external.resume",
      params: {
        agent,
        id,
        force: opts.force ?? false,
        ...(opts.accountId ? { account_id: opts.accountId } : {}),
        ...(opts.operationId ? { operation_id: opts.operationId } : {}),
        ...(opts.callerKey ? { caller_key: opts.callerKey } : {}),
      },
    });
  },

  listAccounts: () => invoke<AccountInfo[]>("list_accounts"),
  accountOrderGet: (agent: AgentKind) => invoke<{ agent: AgentKind; accounts: string[] }>("pas_rpc", { method: "account.order_get", params: { agent } }),
  accountOrderSet: (agent: AgentKind, accounts: string[]) => invoke<{ agent: AgentKind; accounts: string[] }>("pas_rpc", { method: "account.order", params: { agent, accounts } }),
  addAccount: (params: {
    agent: AgentKind;
    name: string;
    configDir?: string | null;
  }) =>
    invoke<AccountInfo>("add_account", {
      agent: params.agent,
      name: params.name,
      configDir: params.configDir ?? null,
    }),
  renameAccount: (id: string, name: string) =>
    invoke<AccountInfo>("rename_account", { id, name }),
  updateAccount: (id: string, changes: { color?: string; email?: string | null }) =>
    invoke<AccountInfo>("pas_rpc", {
      method: "account.update",
      params: { id, ...changes },
    }),
  removeAccount: (id: string, deleteDir: boolean) =>
    invoke<void>("remove_account", { id, deleteDir }),
  installAccountHooks: (id: string) =>
    invoke<AccountInfo>("install_account_hooks", { id }),
  uninstallAccountHooks: (id: string) =>
    invoke<AccountInfo>("uninstall_account_hooks", { id }),
  listQuotas: () => invoke<AccountQuota[]>("list_quotas"),
  quotaRefresh: () => invoke<void>("quota_refresh"),
  quotaRefreshNow: () =>
    invoke<QuotaRefreshNowResult>("pas_rpc", { method: "quota.refresh_now", params: {} }),
  quotaRefreshState: (accountId?: string) =>
    invoke<AccountQuotaRefreshState[]>("pas_rpc", {
      method: "quota.refresh_state",
      params: accountId ? { account_id: accountId } : {},
    }),
  guiFocus: (focused: boolean, sessionId: string | null) =>
    invoke<void>("gui_focus", { focused, sessionId }),
  notifyStatus: () => invoke<boolean>("notify_status"),
  keepSession: (id: string) => invoke<void>("keep_session", { id }),
  defaultAgyDir: () => invoke<string>("default_agy_dir"),
  pasDataDir: () => invoke<string>("pas_data_dir"),

  acpStatus: () => invoke<AcpAdapterStatus[]>("acp_status"),
  acpInstall: (agent: AgentKind) =>
    invoke<AcpAdapterStatus>("acp_install", { agent }),

  chatPrompt: (id: string, text: string) =>
    invoke<void>("chat_prompt", { id, text }),
  chatSetMode: (id: string, modeId: string) =>
    invoke<ChatOptions>("pas_rpc", {
      method: "chat.set_mode",
      params: { id, mode_id: modeId },
    }),
  chatSetModel: (id: string, value: string, configId?: string) =>
    invoke<ChatOptions>("pas_rpc", {
      method: "chat.set_model",
      params: configId ? { id, value, config_id: configId } : { id, value },
    }),
  trustGet: (projectId: string, agent: AgentKind) =>
    invoke<{ granted: boolean | null }>("trust_get", { projectId, agent }),
  trustSet: (projectId: string, agent: AgentKind, granted: boolean) =>
    invoke<void>("trust_set", { projectId, agent, granted }),
  chatPermission: (id: string, requestId: string, choice: PermissionChoice) =>
    invoke<void>("chat_permission", { id, requestId, choice }),
  chatCancel: (id: string) => invoke<void>("chat_cancel", { id }),
  chatHistory: (id: string) => invoke<ChatEvent[]>("chat_history", { id }),
  chatSearch: (id: string, q: string, who?: "any" | "user" | "agent" | "tool") =>
    invoke<ChatSearchHit[]>("chat_search", { id, q, who: who ?? "any" }),
  searchGlobal: (q: string, limit = 50) => invoke<unknown[]>("search_global", { q, limit }),
  resetSearchIndex: () => invoke<void>("search_reset_index"),
  chatTerminalCommand: (id: string) =>
    invoke<string[] | null>("chat_terminal_command", { id }),
  chatReadVisual: (sessionId: string, file: string) =>
    invoke<string>("chat_read_visual", { sessionId, file }),
  chatOpenVisual: (sessionId: string, file: string) =>
    invoke<void>("chat_open_visual", { sessionId, file }),

  worktreeSuggestBranch: (params: {
    projectId: string;
    agent?: string | null;
    title?: string | null;
  }) =>
    invoke<WorktreeSuggestBranchResult>("worktree_suggest_branch", {
      projectId: params.projectId,
      agent: params.agent ?? null,
      title: params.title ?? null,
    }),
  worktreeBranches: (projectId: string) =>
    invoke<WorktreeBranchesResult>("worktree_branches", { projectId }),
  worktreeFetch: (projectId: string, remote: string) =>
    invoke<{ ok: boolean }>("pas_rpc", { method: "worktree.fetch", params: { project_id: projectId, remote } }),
  worktreeStart: (
    params: { project_id: string; source: WorktreeSource },
    hostId?: string | null,
  ) =>
    hostId
      ? invoke<{ job_id: string }>("pas_remote_rpc", {
          host: hostId,
          method: "worktree.start",
          params,
        })
      : invoke<{ job_id: string }>("pas_rpc", {
          method: "worktree.start",
          params,
        }),
  worktreeJob: (jobId: string, hostId?: string | null) =>
    hostId
      ? invoke<WorktreeJob>("pas_remote_rpc", {
          host: hostId,
          method: "worktree.job",
          params: { job_id: jobId },
        })
      : invoke<WorktreeJob>("pas_rpc", {
          method: "worktree.job",
          params: { job_id: jobId },
        }),
  worktreeCancel: (jobId: string, hostId?: string | null) =>
    hostId
      ? invoke<Record<string, never>>("pas_remote_rpc", {
          host: hostId,
          method: "worktree.cancel",
          params: { job_id: jobId },
        })
      : invoke<Record<string, never>>("pas_rpc", {
          method: "worktree.cancel",
          params: { job_id: jobId },
        }),
  onWorktreeJob: (cb: (ev: WorktreeJob & { host?: string }) => void): Promise<UnlistenFn> =>
    listen<WorktreeJob & { host?: string }>("pas://worktree_job", (e) => cb(e.payload)),
  worktreeList: (projectId: string) =>
    invoke<WorktreeListItem[]>("worktree_list", { projectId }),
  worktreeMerge: (id: string) => invoke<WorktreeInfo>("worktree_merge", { id }),
  worktreeRemove: (id: string, confirmLoss: boolean) =>
    invoke<void>("worktree_remove", { id, confirmLoss }),

  openPath: (path: string, target: OpenTarget, line?: number | null) =>
    invoke<void>("open_path", { path, target, line: line ?? null }),
  openExists: (cwd: string, path: string) =>
    invoke<OpenExistsResult>("open_exists", { cwd, path }),
  discoverProjects: () => invoke<DiscoveredProject[]>("discover_projects"),
  fsListDirs: (path?: string) =>
    invoke<import("../state/ssh").RemoteDirListResult>("pas_rpc", {
      method: "fs.list_dirs",
      params: path ? { path } : {},
    }),
  discoverAccounts: () => invoke<DiscoveredAccount[]>("discover_accounts"),
  usageQuery: (params: { from: number; to: number; account_id?: string | null; agent?: AgentKind | null }) =>
    invoke<UsageQueryResult>("pas_rpc", { method: "usage.query", params }),
  usageRescan: (full = false) =>
    invoke<{ files: number; lines: number; unreadable: Record<string, number> }>("pas_rpc", { method: "usage.rescan", params: { full } }),

  sessionInput: (id: string, dataB64: string) =>
    invoke<void>("session_input", { id, dataB64 }),
  sessionSend: (id: string, text: string, enter = false) =>
    invoke<void>("session_send", { id, text, enter }),
  sessionWait: (id: string, until: "idle" | "exited", timeoutMs = 60_000) =>
    invoke<SessionState>("pas_rpc", {
      method: "session.wait",
      params: { id, until, timeout_ms: timeoutMs },
    }),
  sessionResize: (id: string, cols: number, rows: number) =>
    invoke<void>("session_resize", { id, cols, rows }),
  sessionSnapshot: (id: string) =>
    invoke<{ data_b64: string }>("session_snapshot", { id }),
  sessionClearScrollback: (id: string) =>
    invoke<void>("pas_rpc", { method: "session.clear_scrollback", params: { id } }),
  subscribe: (id: string) => invoke<void>("subscribe", { id }),
  unsubscribe: (id: string) => invoke<void>("unsubscribe", { id }),
  reconnect: () => invoke<void>("reconnect"),
  loadLayout: () => invoke<string | null>("load_layout"),
  saveLayout: (json: string) => invoke<void>("save_layout", { json }),
  openWindow: (kind: "todos" | "mini") => invoke<string>("open_window", { kind }),
  focusSession: (sessionId: string) =>
    invoke<void>("focus_session", { sessionId }),
  setMiniAlwaysOnTop: (enabled: boolean) =>
    invoke<boolean>("set_mini_always_on_top", { enabled }),
  getMiniAlwaysOnTop: () => invoke<boolean>("get_mini_always_on_top"),
  extList: () => invoke<ExtListResult>("pas_rpc", { method: "ext.list", params: {} }),
  generalGet: () => invoke<GeneralSettingsResult>("pas_rpc", { method: "config.general_get", params: {} }),
  generalSet: (settings: GeneralSettings) => invoke<GeneralSettingsResult>("pas_rpc", { method: "config.general_set", params: settings }),
  powerStatus: () => invoke<PowerStatus>("pas_rpc", { method: "power.status", params: {} }),
  appearanceGet: () => invoke<AppearanceSettingsResult>("pas_rpc", { method: "config.appearance_get", params: {} }),
  appearanceSet: (settings: AppearanceSettings) => invoke<AppearanceSettingsResult>("pas_rpc", { method: "config.appearance_set", params: settings }),
  appIconSet: (variant: AppIconVariant, customPath?: string) =>
    invoke<void>("app_icon_set", { variant, customPath: customPath ?? null }),
  extSkillLink: (name: string, agent: ExtensionAgent) => invoke<void>("pas_rpc", { method: "ext.skill_link", params: { name, agent } }),
  extSkillPromote: (name: string, agent: ExtensionAgent) => invoke<void>("pas_rpc", { method: "ext.skill_promote", params: { name, agent } }),
  extMcpPreview: (name: string, from: ExtensionAgent, to: ExtensionAgent) => invoke<{ argv: string[]; skipped_secrets: string[] }>("pas_rpc", { method: "ext.mcp_preview", params: { name, from, to } }),
  extMcpCopy: (name: string, from: ExtensionAgent, to: ExtensionAgent) => invoke<void>("pas_rpc", { method: "ext.mcp_copy", params: { name, from, to } }),
  onFocusSession: (cb: (sessionId: string) => void): Promise<UnlistenFn> =>
    listen<{ session_id: string }>("pas://focus-session", (e) =>
      cb(e.payload.session_id),
    ),

  onOutput: (cb: (ev: SessionOutputEvent) => void): Promise<UnlistenFn> =>
    listen<SessionOutputEvent>("pas://output", (e) => cb(e.payload)),
  onSnapshot: (cb: (ev: SessionOutputEvent) => void): Promise<UnlistenFn> =>
    listen<SessionOutputEvent>("pas://snapshot", (e) => cb(e.payload)),
  onState: (cb: (ev: SessionStateEvent) => void): Promise<UnlistenFn> =>
    listen<SessionStateEvent>("pas://state", (e) => cb(e.payload)),
  onPrChanged: (cb: (ev: { id: string; pr: import("../components/PrPill").PrState }) => void): Promise<UnlistenFn> =>
    listen<{ id: string; pr: import("../components/PrPill").PrState }>("pas://pr_changed", e => cb(e.payload)),
  onPrQueueWarning: (cb: (ev: { session_id: string; message: string }) => void): Promise<UnlistenFn> =>
    listen<{ session_id: string; message: string }>("pas://pr_queue_warning", e => cb(e.payload)),
  onCreated: (cb: (ev: SessionCreatedEvent) => void): Promise<UnlistenFn> =>
    listen<SessionCreatedEvent>("pas://created", (e) => cb(e.payload)),
  onRemoved: (cb: (ev: SessionRemovedEvent) => void): Promise<UnlistenFn> =>
    listen<SessionRemovedEvent>("pas://removed", (e) => cb(e.payload)),
  onFocusRequest: (
    cb: (ev: SessionFocusRequestEvent) => void,
  ): Promise<UnlistenFn> =>
    listen<SessionFocusRequestEvent>("pas://focus_request", (e) => cb(e.payload)),
  onQuotaChanged: (cb: (ev: QuotaChangedEvent) => void): Promise<UnlistenFn> =>
    listen<QuotaChangedEvent>("pas://quota_changed", (e) => cb(e.payload)),
  onQuotaWarning: (cb: (ev: QuotaWarningEvent) => void): Promise<UnlistenFn> =>
    listen<QuotaWarningEvent>("pas://quota_warning", (e) => cb(e.payload)),
  onPowerChanged: (cb: (ev: PowerStatus) => void): Promise<UnlistenFn> =>
    listen<PowerStatus>("pas://power_changed", (e) => cb(e.payload)),
  onAccountSwitchPending: (cb: (ev: AccountSwitchPending) => void): Promise<UnlistenFn> =>
    listen<AccountSwitchPending>("pas://account_switch_pending", (e) => cb(e.payload)),
  onAccountSwitchDone: (cb: (ev: AccountSwitchDone) => void): Promise<UnlistenFn> =>
    listen<AccountSwitchDone>("pas://account_switch_done", (e) => cb(e.payload)),
  onAccountSwitchFailed: (cb: (ev: AccountSwitchFailed) => void): Promise<UnlistenFn> =>
    listen<AccountSwitchFailed>("pas://account_switch_failed", (e) => cb(e.payload)),
  onChatEvent: (cb: (ev: ChatEventNotification) => void): Promise<UnlistenFn> =>
    listen<ChatEventNotification>("pas://chat_event", (e) => cb(e.payload)),
  onResync: (cb: (ev?: { host?: string }) => void): Promise<UnlistenFn> =>
    listen<{ host?: string } | undefined>("pas://resync", (e) => cb(e.payload)),
  onAgentsUpdateOutput: (
    cb: (ev: AgentsUpdateOutputEvent) => void,
  ): Promise<UnlistenFn> =>
    listen<AgentsUpdateOutputEvent>("pas://agents_update_output", (e) => cb(e.payload)),
  onPortsChanged: (cb: (ev: PortsChangedEvent) => void): Promise<UnlistenFn> =>
    listen<PortsChangedEvent>("pas://ports_changed", (e) => cb(e.payload)),
  onConnection: (cb: (status: ConnectionStatus) => void): Promise<UnlistenFn> =>
    listen<ConnectionStatus>("pas://connection", (e) => cb(e.payload)),

  terminalSettings: () => invoke<TerminalCfg>("terminal_settings"),
  terminalImportPreview: () =>
    invoke<TermPreview | null>("terminal_import_preview"),
  terminalImportApply: (withColors: boolean) =>
    invoke<TerminalCfg>("terminal_import_apply", { withColors }),
  agentsVersions: () => invoke<AgentVersionInfo[]>("agents_versions"),
  agentsUpdate: (agent: AgentKind) =>
    invoke<AgentUpdateResult>("agents_update", { agent }),
  readKeybindings: () => invoke<{ json: string | null }>("read_keybindings"),
  writeKeybindings: (json: string) =>
    invoke<void>("write_keybindings", { json }),
  renameSession: (id: string, title: string) =>
    invoke<SessionInfo>("rename_session", { id, title }),
  portsGet: (projectId: string) =>
    invoke<PortsGetResult>("ports_get", { projectId }),
  portsSet: (projectId: string, base: number, size: number) =>
    invoke<PortsGetResult>("ports_set", { projectId, base, size }),
  portsWatch: (projectId: string) =>
    invoke<{ watcher_id: number }>("ports_watch", { projectId }),
  portsUnwatch: (watcherId: number) =>
    invoke<void>("ports_unwatch", { watcherId }),
  checkpointList: (sessionId: string) =>
    invoke<CheckpointInfo[]>("checkpoint_list", { sessionId }),
  checkpointPlan: (sessionId: string, seq: number) =>
    invoke<CheckpointRestorePlan>("checkpoint_plan", { sessionId, seq }),
  checkpointRestore: (sessionId: string, seq: number) =>
    invoke<CheckpointRestoreResult>("checkpoint_restore", { sessionId, seq }),
  checkpointNote: (sessionId: string, seq: number) =>
    invoke<{ note: string }>("checkpoint_note", { sessionId, seq }),
  onCheckpointChanged: (
    cb: (ev: CheckpointChangedEvent) => void,
  ): Promise<UnlistenFn> =>
    listen<CheckpointChangedEvent>("pas://checkpoint_changed", (e) => cb(e.payload)),
  diffGet: (sessionId: string, scope: DiffScope) =>
    invoke<DiffResult>("diff_get", { sessionId, scope }),
  notesList: (sessionId: string) =>
    invoke<DiffNoteDto[]>("notes_list", { sessionId }),
  notesCreate: (params: {
    session_id: string;
    path: string;
    side: NoteSide;
    start_line: number;
    end_line: number;
    quoted: string;
    body: string;
  }) => invoke<DiffNoteDto>("notes_create", { params }),
  notesUpdate: (id: number, body: string) =>
    invoke<DiffNoteDto>("notes_update", { id, body }),
  notesDelete: (id: number) => invoke<void>("notes_delete", { id }),
  notesDeleteSent: (sessionId: string) =>
    invoke<void>("notes_delete_sent", { sessionId }),
  notesMarkSent: (ids: number[]) => invoke<void>("notes_mark_sent", { ids }),
  onNotesChanged: (
    cb: (ev: NotesChangedEvent) => void,
  ): Promise<UnlistenFn> =>
    listen<NotesChangedEvent>("pas://notes_changed", (e) => cb(e.payload)),
  onScheduledChanged: (cb: (ev: { id: string }) => void): Promise<UnlistenFn> => listen<{ id: string }>("pas://scheduled_changed", e => cb(e.payload)),
  onRecurringChanged: (cb: (ev: { id: string }) => void): Promise<UnlistenFn> => listen<{ id: string }>("pas://recurring_changed", e => cb(e.payload)),
  setupGet: (projectId: string) =>
    invoke<SetupGetResult>("setup_get", { projectId }),
  setupSave: (projectId: string, target: SetupSource, config: SetupConfig) =>
    invoke<void>("setup_save", { projectId, target, config }),
  setupTrust: (projectId: string, hash: string) =>
    invoke<void>("setup_trust", { projectId, hash }),
  setupConvertOrcaYaml: (projectId: string) =>
    invoke<SetupConfig>("setup_convert_orca_yaml", { projectId }),
  setupRetry: (sessionId: string, fromStep = 0) =>
    invoke<void>("setup_retry", { sessionId, fromStep }),
  setupSkipAndStart: (sessionId: string) =>
    invoke<void>("setup_skip_and_start", { sessionId }),
  setupCancel: (sessionId: string) =>
    invoke<void>("setup_cancel", { sessionId }),
  setupTest: (projectId: string) =>
    invoke<SetupState>("setup_test", { projectId }),

  sshHosts: () => invoke<SshHostView[]>("pas_rpc", { method: "ssh.hosts", params: {} }),
  sshHostAdd: (params: SshHostAddParams) =>
    invoke<SshHostView>("pas_rpc", { method: "ssh.host_add", params }),
  sshHostUpdate: (params: SshHostUpdateParams) =>
    invoke<SshHostView>("pas_rpc", { method: "ssh.host_update", params }),
  sshHostRemove: (id: string) =>
    invoke<void>("pas_rpc", { method: "ssh.host_remove", params: { id } }),
  sshRefresh: () => invoke<SshHostView[]>("pas_rpc", { method: "ssh.refresh", params: {} }),
  sshConnect: (id: string) =>
    invoke<SshHostView>("pas_rpc", { method: "ssh.connect", params: { id } }),
  sshDisconnect: (id: string) =>
    invoke<SshHostView>("pas_rpc", { method: "ssh.disconnect", params: { id } }),
  sshAnswer: (requestId: string, text: string | null, cancel = false) =>
    invoke<void>("pas_rpc", {
      method: "ssh.answer",
      params: { request_id: requestId, text, cancel },
    }),
  sshTerminalOpen: (id: string, cols = 120, rows = 40, title?: string | null) =>
    invoke<{ id: string }>("pas_rpc", {
      method: "ssh.terminal_open",
      params: { id, cols, rows, ...(title ? { title } : {}) },
    }),
  sshTunnelAdd: (params: SshTunnelAddParams) =>
    invoke<SshTunnelView>("pas_rpc", { method: "ssh.tunnel_add", params }),
  sshTunnelRemove: (hostId: string, tunnelId: string) =>
    invoke<void>("pas_rpc", {
      method: "ssh.tunnel_remove",
      params: { host_id: hostId, tunnel_id: tunnelId },
    }),
  sshTunnelStart: (hostId: string, tunnelId: string) =>
    invoke<SshTunnelView>("pas_rpc", {
      method: "ssh.tunnel_start",
      params: { host_id: hostId, tunnel_id: tunnelId },
    }),
  sshTunnelStop: (hostId: string, tunnelId: string) =>
    invoke<SshTunnelView>("pas_rpc", {
      method: "ssh.tunnel_stop",
      params: { host_id: hostId, tunnel_id: tunnelId },
    }),
  sshTunnelOpen: (hostId: string, tunnelId: string) =>
    invoke<{ url: string }>("pas_rpc", {
      method: "ssh.tunnel_open",
      params: { host_id: hostId, tunnel_id: tunnelId },
    }),
  sshUpload: (host: string, local: string, remoteDir = "~") =>
    invoke<SshUploadResult>("pas_rpc", {
      method: "ssh.upload",
      params: { host, local, remote_dir: remoteDir },
    }),
  sshOpenVscode: (host: string, path = "~") =>
    invoke<{ command: string[] }>("pas_rpc", {
      method: "ssh.open_vscode",
      params: { host, path },
    }),
  sshRemoteProbe: (id: string) =>
    invoke<RemoteProbeResult>("pas_rpc", { method: "ssh.remote_probe", params: { id } }),
  sshRemoteInstall: (id: string) =>
    invoke<{ version: string }>("pas_rpc", { method: "ssh.remote_install", params: { id } }),
  sshRemoteConnect: (hostId: string) =>
    invoke<Record<string, unknown>>("ssh_remote_connect", { hostId }),
  remoteRpc: <T = unknown>(host: string, method: string, params: Record<string, unknown> = {}) =>
    invoke<T>("pas_remote_rpc", { host, method, params }),
  onSshPrompt: (cb: (ev: SshPromptEvent) => void): Promise<UnlistenFn> =>
    listen<SshPromptEvent>("pas://ssh_prompt", (e) => cb(e.payload)),
  onSshState: (cb: (ev: SshStateEvent) => void): Promise<UnlistenFn> =>
    listen<SshStateEvent>("pas://ssh_state", (e) => cb(e.payload)),
  onSshTunnels: (cb: (ev: SshTunnelsEvent) => void): Promise<UnlistenFn> =>
    listen<SshTunnelsEvent>("pas://ssh_tunnels", (e) => cb(e.payload)),
};

export interface TermPalette {
  background?: string;
  foreground?: string;
  cursor?: string;
  selection_background?: string;
  ansi?: Record<number, string>;
}

export interface TerminalCfg {
  font_family?: string | null;
  font_size?: number | null;
  line_height?: number | null;
  cursor_style?: "block" | "bar" | "underline" | null;
  cursor_blink?: boolean | null;
  padding_x?: number | null;
  scrollback?: number | null;
  theme_name?: string | null;
  palette?: TermPalette | null;
}

export interface TermChange {
  field: string;
  label: string;
  incoming: string;
  current: string;
}

export interface TermPreview {
  source: "ghostty" | "kitty" | "alacritty";
  source_name: string;
  path: string;
  parsed: TerminalCfg;
  changes: TermChange[];
  warnings: string[];
  colors_enabled_by_default: boolean;
  palette_label: string | null;
}

export interface AgentVersionInfo {
  agent: AgentKind;
  version?: string | null;
  error?: string | null;
  open_sessions: number;
  open_warning?: string | null;
}

export interface AgentUpdateResult {
  agent: AgentKind;
  version?: string | null;
  exit_code?: number | null;
  error?: string | null;
}

export interface AgentsUpdateOutputEvent {
  agent: AgentKind;
  line: string;
}

export function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function decodeBase64Bytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
