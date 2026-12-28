import type {
  AccountInfo,
  ExtensionAgent,
  ExternalConversation,
  ExternalResumeOptions,
  ExternalResumeResult,
  ProjectInfo,
  SessionInfo,
  WorktreeInfo,
} from "../api/pas";
import type { AgentLogoKind } from "../components/AgentLogo";
import { es } from "../i18n/es";
import { diffTotals, groupTurns, type ChatItem } from "./chat";
import { listTabSessions, type GuiLayout } from "./layout";
import {
  formatSince,
  finishedTodaySessions,
  groupByState,
  sessionAgentLogoKind,
  sessionChangedAtMs,
  sessionDisplayTitle,
  type SidebarViewMode,
} from "./sidebar";

export { finishedTodaySessions } from "./sidebar";

export const OVERVIEW_SEEN_KEY = "pas.overview.seenAt";

export type CardSummary =
  | { kind: "permission"; title: string; command: string; requestId: string }
  | { kind: "ask"; text: string }
  | {
      kind: "activity";
      text: string;
      todos?: { done: number; total: number };
      files?: { files: number; added: number; removed: number };
    }
  | { kind: "line"; text: string }
  | { kind: "message"; text: string };

export interface OverviewCard {
  sessionId: string;
  session: SessionInfo;
  agent: AgentLogoKind | null;
  title: string;
  rawTitle: string;
  timeLabel: string;
  subline: string;
  isChat: boolean;
  summary: CardSummary;
  error?: { code: number | null; line: string };
}

export interface OverviewColumn {
  id: string;
  title: string;
  cards: OverviewCard[];
  inactive?: OverviewCard[];
}

export function loadSeen(): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(OVERVIEW_SEEN_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "number" && Number.isFinite(v)) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveSeen(seen: Record<string, number>): void {
  try {
    window.localStorage.setItem(OVERVIEW_SEEN_KEY, JSON.stringify(seen));
  } catch {
    // Ignore storage errors (private mode / quota exceeded).
  }
}

export function markSeen(
  sessionId: string,
  now: number,
  current?: Record<string, number>,
): Record<string, number> {
  const next = { ...(current ?? loadSeen()), [sessionId]: now };
  saveSeen(next);
  return next;
}

export function unmarkSeen(
  sessionId: string,
  current?: Record<string, number>,
): Record<string, number> {
  const next = { ...(current ?? loadSeen()) };
  delete next[sessionId];
  saveSeen(next);
  return next;
}

export function markAllSeen(
  sessionIds: readonly string[],
  now: number,
  current?: Record<string, number>,
): Record<string, number> {
  const next = { ...(current ?? loadSeen()) };
  for (const id of sessionIds) {
    next[id] = now;
  }
  saveSeen(next);
  return next;
}

export function paletteTabs(
  layout: GuiLayout,
  sessions: readonly SessionInfo[],
): Array<{ n: number; sessionId: string; session: SessionInfo }> {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const result: Array<{ n: number; sessionId: string; session: SessionInfo }> = [];
  const seen = new Set<string>();

  for (const tab of layout.tabs) {
    for (const sessionId of listTabSessions(tab.root)) {
      if (seen.has(sessionId)) continue;
      const session = byId.get(sessionId);
      if (!session) continue;
      seen.add(sessionId);
      result.push({ n: result.length + 1, sessionId, session });
      if (result.length >= 9) return result;
    }
  }
  return result;
}

function folderBasename(path: string): string {
  const clean = path.replace(/\/+$/, "");
  const parts = clean.split("/");
  return parts[parts.length - 1] || clean;
}

function formatCardTime(session: SessionInfo, now: number): string {
  const changedAt = sessionChangedAtMs(session);
  if (session.state.state === "waiting") {
    const secs = Math.max(0, Math.floor((now - changedAt) / 1000));
    if (secs < 60) return `hace ${secs} s`;
    const mins = Math.floor(secs / 60);
    if (mins < 60) return `hace ${mins} min`;
    const hours = Math.floor(mins / 60);
    return `hace ${hours} h`;
  }
  return formatSince(changedAt, now, session.state);
}

function buildCardSummary(
  session: SessionInfo,
  chatItems: readonly ChatItem[],
): CardSummary {
  const isChat = session.mode === "chat";

  if (session.state.state === "waiting") {
    if (isChat) {
      const turns = groupTurns(chatItems);
      const lastTurn = turns[turns.length - 1];
      const pendingPerm = lastTurn?.permissions
        .slice()
        .reverse()
        .find((p) => p.resolution === null || p.resolution === undefined);
      if (pendingPerm) {
        return {
          kind: "permission",
          title: pendingPerm.title,
          command: pendingPerm.detail ?? "",
          requestId: pendingPerm.requestId,
        };
      }
      const lastAgentText = lastTurn?.text[lastTurn.text.length - 1]?.text;
      return {
        kind: "ask",
        text: lastAgentText || session.waiting_summary || "Esperando tu respuesta",
      };
    }
    return {
      kind: "ask",
      text: session.waiting_summary || session.last_line || "Esperando tu respuesta",
    };
  }

  if (session.state.state === "running") {
    if (isChat) {
      const turns = groupTurns(chatItems);
      const lastTurn = turns[turns.length - 1];
      const activeTool =
        lastTurn?.tools.find((t) => t.status === "in_progress" || t.status === "pending") ??
        lastTurn?.tools[lastTurn.tools.length - 1];
      const inProgressPlan = lastTurn?.plan?.find((e) => e.status === "in_progress");
      const text = activeTool?.title ?? inProgressPlan?.content ?? "Trabajando…";

      let todos: { done: number; total: number } | undefined;
      if (lastTurn?.plan && lastTurn.plan.length > 0) {
        const done = lastTurn.plan.filter((e) => e.status === "completed").length;
        todos = { done, total: lastTurn.plan.length };
      }
      let files: { files: number; added: number; removed: number } | undefined;
      if (lastTurn?.diffs && lastTurn.diffs.length > 0) {
        files = diffTotals(lastTurn.diffs);
      }

      return { kind: "activity", text, todos, files };
    }
    return { kind: "line", text: session.last_line ?? "" };
  }

  if (isChat) {
    const turns = groupTurns(chatItems);
    const lastTurn = turns[turns.length - 1];
    const lastAgent = lastTurn?.text[lastTurn.text.length - 1]?.text ?? "";
    return { kind: "message", text: lastAgent };
  }

  return { kind: "message", text: session.last_line ?? "" };
}

function buildCard(
  session: SessionInfo,
  projectsById: ReadonlyMap<string, ProjectInfo>,
  accountsById: ReadonlyMap<string, AccountInfo>,
  chatBySession: ReadonlyMap<string, ChatItem[]>,
  now: number,
): OverviewCard {
  const project = session.project_id ? projectsById.get(session.project_id) : undefined;
  const projectName = project?.name ?? folderBasename(session.cwd);
  const branch = session.worktree?.branch ?? session.branch ?? null;
  const modeLabel = session.mode === "chat" ? "chat" : "terminal";
  const error =
    session.state.state === "exited" && session.state.code !== 0
      ? { code: session.state.code, line: session.last_line ?? "" }
      : undefined;
  const errorLabel = error
    ? error.code === null
      ? "terminó con error"
      : `terminó con error (código ${error.code})`
    : null;
  const subline = errorLabel
    ? `${projectName} · ${errorLabel}`
    : branch
      ? `${projectName} · ${branch}`
      : `${projectName} · ${modeLabel}`;
  const chatItems = chatBySession.get(session.id) ?? [];

  return {
    sessionId: session.id,
    session,
    agent: sessionAgentLogoKind(session, accountsById),
    title: sessionDisplayTitle(session.title),
    rawTitle: session.title,
    timeLabel: formatCardTime(session, now),
    subline,
    isChat: session.mode === "chat",
    summary: buildCardSummary(session, chatItems),
    ...(error ? { error } : {}),
  };
}

export function buildOverview(input: {
  sessions: readonly SessionInfo[];
  projectsById: ReadonlyMap<string, ProjectInfo>;
  accountsById: ReadonlyMap<string, AccountInfo>;
  chatBySession: ReadonlyMap<string, ChatItem[]>;
  seenAt: Record<string, number>;
  mode: SidebarViewMode;
  now: number;
}): OverviewColumn[] {
  const { sessions, projectsById, accountsById, chatBySession, seenAt, mode, now } = input;

  if (mode === "project") {
    const sorted = [...sessions].sort(
      (a, b) => sessionChangedAtMs(b) - sessionChangedAtMs(a),
    );
    const byProject = new Map<string, { title: string; cards: OverviewCard[] }>();
    for (const s of sorted) {
      const key = s.project_id && projectsById.has(s.project_id) ? s.project_id : "__none__";
      const title =
        key === "__none__" ? "Sin proyecto" : (projectsById.get(key)?.name ?? "Sin proyecto");
      let group = byProject.get(key);
      if (!group) {
        group = { title, cards: [] };
        byProject.set(key, group);
      }
      group.cards.push(buildCard(s, projectsById, accountsById, chatBySession, now));
    }
    return Array.from(byProject.entries()).map(([id, g]) => ({
      id,
      title: g.title,
      cards: g.cards,
    }));
  }

  const grouped = groupByState(sessions);
  const doneCards: OverviewCard[] = [];
  const inactiveCards: OverviewCard[] = [];
  for (const s of grouped.done) {
    const card = buildCard(s, projectsById, accountsById, chatBySession, now);
    const lastSeen = seenAt[s.id] ?? 0;
    if (sessionChangedAtMs(s) > lastSeen) {
      doneCards.push(card);
    } else {
      inactiveCards.push(card);
    }
  }

  return [
    {
      id: "needs",
      title: "Te necesita",
      cards: [...grouped.needs, ...grouped.interrupted].map((s) =>
        buildCard(s, projectsById, accountsById, chatBySession, now),
      ),
    },
    {
      id: "working",
      title: "Trabajando",
      cards: grouped.working.map((s) =>
        buildCard(s, projectsById, accountsById, chatBySession, now),
      ),
    },
    {
      id: "done",
      title: "Terminó",
      cards: doneCards,
      inactive: inactiveCards,
    },
  ];
}

/** Cuenta sesiones del grupo `done` cuyo cambio cae en el día calendario local de `nowMs`. */
export function countFinishedToday(
  sessions: readonly SessionInfo[],
  nowMs = Date.now(),
): number {
  return finishedTodaySessions(sessions, nowMs).length;
}

export function doneColumnLabels(
  unseen: number,
  seen: number,
): { count: string; empty: string } {
  return {
    count: `${unseen + seen}${unseen > 0 ? es.overview.done.unseen(unseen) : ""}`,
    empty: unseen === 0 && seen > 0 ? es.overview.done.emptySeen : es.overview.done.empty,
  };
}

export function resolveOverviewVisibility(input: {
  sessionCount: number;
  viewMode: SidebarViewMode;
  inactiveCount: number;
  outsideCount: number;
  hasOutsideError: boolean;
}): {
  showEmptyState: boolean;
  showInactive: boolean;
  showOutside: boolean;
} {
  const hasSessions = input.sessionCount > 0;
  return {
    showEmptyState: !hasSessions,
    showInactive: hasSessions && input.viewMode === "state" && input.inactiveCount > 0,
    showOutside: input.outsideCount > 0 || input.hasOutsideError,
  };
}

export function outsideConversationKey(
  item: Pick<ExternalConversation, "agent" | "account_id" | "id">,
): string {
  return `${item.agent}:${item.account_id ?? ""}:${item.id}`;
}

function defaultOperationId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `op-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizePath(path: string): string {
  return path.replace(/\/+$/, "");
}

function shortenAdoptPath(path: string): string {
  const clean = normalizePath(path.trim());
  if (!clean) return "";
  const homeMatch = clean.match(/^\/home\/[^/]+(.*)$/);
  if (homeMatch) return homeMatch[1] ? `~${homeMatch[1]}` : "~";
  return clean;
}

function sessionExtensionAgent(
  session: SessionInfo,
  accountsById: ReadonlyMap<string, AccountInfo>,
): ExtensionAgent | null {
  const logo = sessionAgentLogoKind(session, accountsById);
  if (logo === "claude" || logo === "codex") return logo;
  if (logo === "antigravity") return "agy";
  return null;
}

export function findOutsideConversationOwner(
  sessions: readonly SessionInfo[],
  item: Pick<ExternalConversation, "agent" | "account_id" | "id">,
  accountsById: ReadonlyMap<string, AccountInfo>,
): SessionInfo | null {
  const convId = item.id.trim();
  if (!convId) return null;
  for (const session of sessions) {
    if (session.state.state === "exited") continue;
    if (sessionExtensionAgent(session, accountsById) !== item.agent) continue;
    if (session.conversation_id?.trim() !== convId) continue;
    if (
      session.account_id &&
      item.account_id &&
      session.account_id !== item.account_id
    ) {
      continue;
    }
    return session;
  }
  return null;
}

export interface AdoptDialogSummary {
  agentLogo: AgentLogoKind;
  agentLabel: string;
  accountName: string;
  projectName: string | null;
  worktreeBranch: string | null;
  folderDisplay: string;
  folderFull: string;
  lastMessage: string | null;
}

export function buildAdoptDialogSummary(params: {
  item: ExternalConversation;
  projectsById: ReadonlyMap<string, ProjectInfo>;
  accountsById: ReadonlyMap<string, AccountInfo>;
  sessions: readonly SessionInfo[];
  worktreesByProject?: ReadonlyMap<string, WorktreeInfo[]>;
}): AdoptDialogSummary {
  const { item, projectsById, accountsById, sessions, worktreesByProject } = params;
  const agentLogo: AgentLogoKind = item.agent === "agy" ? "antigravity" : item.agent;
  const agentLabel = es.newSessionDialog.agentCardLabels[item.agent];
  const account = item.account_id ? accountsById.get(item.account_id) : undefined;
  const accountName = account?.name
    ?? (item.agent === "agy" ? es.adoptDialog.agySystemAccount : es.adoptDialog.noAccount);
  const project = item.project_id ? projectsById.get(item.project_id) : undefined;
  const cleanCwd = normalizePath(item.cwd.trim());

  let worktreeBranch: string | null = null;
  if (cleanCwd) {
    if (worktreesByProject) {
      const candidates = item.project_id
        ? (worktreesByProject.get(item.project_id) ?? [])
        : Array.from(worktreesByProject.values()).flat();
      const matchedWt = candidates.find(
        (wt) => wt.state !== "removed" && normalizePath(wt.path) === cleanCwd,
      );
      if (matchedWt) worktreeBranch = matchedWt.branch;
    }
    if (!worktreeBranch) {
      const matchedSessionWt = sessions.find(
        (s) => s.worktree && normalizePath(s.worktree.path) === cleanCwd,
      );
      if (matchedSessionWt?.worktree) {
        worktreeBranch = matchedSessionWt.worktree.branch;
      }
    }
  }

  const folderDisplay = shortenAdoptPath(item.cwd) || es.adoptDialog.noFolder;
  const normalizedMessage = item.last_message.replace(/\s+/g, " ").trim();

  return {
    agentLogo,
    agentLabel,
    accountName,
    projectName: project?.name ?? null,
    worktreeBranch,
    folderDisplay,
    folderFull: cleanCwd,
    lastMessage: normalizedMessage || null,
  };
}

export async function resumeOutsideConversation(params: {
  item: ExternalConversation;
  inFlight: Set<string>;
  invoke: (
    agent: ExtensionAgent,
    id: string,
    opts: ExternalResumeOptions,
  ) => Promise<ExternalResumeResult>;
  onOpenSession: (sessionId: string) => void;
  onExisting?: (sessionId: string) => void;
  onError: (message: string) => void;
  onStart?: (key: string) => void;
  onDone?: (key: string) => void;
  nextOperationId?: () => string;
}): Promise<void> {
  const key = outsideConversationKey(params.item);
  if (params.inFlight.has(key)) return;
  params.inFlight.add(key);
  params.onStart?.(key);
  const operationId = (params.nextOperationId ?? defaultOperationId)();
  try {
    const session = await params.invoke(params.item.agent, params.item.id, {
      accountId: params.item.account_id,
      operationId,
      callerKey: "overview",
    });
    if (session.existing && params.onExisting) {
      params.onExisting(session.id);
      return;
    }
    params.onOpenSession(session.id);
  } catch (err) {
    params.onError(String(err));
  } finally {
    params.inFlight.delete(key);
    params.onDone?.(key);
  }
}
