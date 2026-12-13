import type { AccountInfo, ChatEvent, Quota, SessionInfo, SessionState, SessionStateEvent } from "../api/pas";
import type { AgentLogoKind } from "../components/AgentLogo";
import { es } from "../i18n/es";

export type SidebarViewMode = "state" | "project";

const SIDEBAR_MODE_KEY = "pas.sidebar.viewMode";
const SIDEBAR_COMPACT_KEY = "pas.sidebar.compact";
const SIDEBAR_COLLAPSED_KEY = "pas.sidebar.collapsed";
const SIDEBAR_MUTED_KEY = "pas.sidebar.mutedSessions";

export function loadSidebarViewMode(): SidebarViewMode {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_MODE_KEY);
    return raw === "project" ? "project" : "state";
  } catch {
    return "state";
  }
}

export function saveSidebarViewMode(mode: SidebarViewMode): void {
  try {
    window.localStorage.setItem(SIDEBAR_MODE_KEY, mode);
  } catch {
    // Ignore storage errors (private mode / restricted environments).
  }
}

export function loadSidebarCompact(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COMPACT_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveSidebarCompact(compact: boolean): void {
  try {
    window.localStorage.setItem(SIDEBAR_COMPACT_KEY, compact ? "1" : "0");
  } catch {
    // Ignore storage errors.
  }
}

export function loadSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveSidebarCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? "1" : "0");
  } catch {
    // Ignore storage errors.
  }
}

export function loadMutedSessionIds(): Set<string> {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_MUTED_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string"));
  } catch {
    return new Set();
  }
}

export function saveMutedSessionIds(ids: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(SIDEBAR_MUTED_KEY, JSON.stringify([...ids]));
  } catch {
    // Ignore storage errors.
  }
}

export function toggleMutedSessionId(
  ids: ReadonlySet<string>,
  sessionId: string,
): Set<string> {
  const next = new Set(ids);
  if (next.has(sessionId)) next.delete(sessionId);
  else next.add(sessionId);
  return next;
}

export function sessionChangedAtMs(session: SessionInfo): number {
  if (typeof session.state_changed_at === "number" && session.state_changed_at > 0) {
    return session.state_changed_at;
  }
  return session.created_at * 1000;
}

export function finishedTodaySessions(
  sessions: readonly SessionInfo[],
  nowMs = Date.now(),
): SessionInfo[] {
  const today = new Date(nowMs);
  return groupByState(sessions).done.filter((session) => {
    const changedAt = sessionChangedAtMs(session);
    const changed = new Date(
      changedAt > 0 && changedAt < 1_000_000_000_000 ? changedAt * 1000 : changedAt,
    );
    return (
      changed.getFullYear() === today.getFullYear() &&
      changed.getMonth() === today.getMonth() &&
      changed.getDate() === today.getDate()
    );
  });
}

export function applySessionStateEvent(
  session: SessionInfo,
  ev: SessionStateEvent,
  nowMs = Date.now(),
): SessionInfo {
  const stateChanged =
    session.state.state !== ev.state.state ||
    (session.state.state === "exited" &&
      ev.state.state === "exited" &&
      session.state.code !== ev.state.code);
  return {
    ...session,
    state: ev.state,
    ...(stateChanged ? { state_changed_at: nowMs } : {}),
    ...(ev.last_line !== undefined ? { last_line: ev.last_line } : {}),
    ...(ev.waiting_summary !== undefined
      ? { waiting_summary: ev.waiting_summary }
      : {}),
    ...(ev.auto_close !== undefined ? { auto_close: ev.auto_close } : {}),
    ...(ev.setup !== undefined ? { setup: ev.setup } : {}),
  };
}

export function sessionNeedsAttention(session: SessionInfo): boolean {
  return (
    session.state.state === "waiting" ||
    (session.pr?.state === "open" &&
      (session.pr.unresolved_comments > 0 ||
        session.pr.checks.some((c) => c.state === "failed")))
  );
}

export function groupByState<S extends SessionInfo>(
  sessions: readonly S[],
): { needs: S[]; starting: S[]; working: S[]; interrupted: S[]; done: S[] } {
  const needs: S[] = [];
  const starting: S[] = [];
  const working: S[] = [];
  const interrupted: S[] = [];
  const done: S[] = [];

  for (const session of sessions) {
    if (session.state.state === "interrupted") {
      interrupted.push(session);
    } else if (sessionNeedsAttention(session)) {
      needs.push(session);
    } else if (session.state.state === "starting") {
      starting.push(session);
    } else if (session.state.state === "running") {
      working.push(session);
    } else {
      done.push(session);
    }
  }

  const byRecentDesc = (a: S, b: S) => sessionChangedAtMs(b) - sessionChangedAtMs(a);
  needs.sort(byRecentDesc);
  starting.sort(byRecentDesc);
  working.sort(byRecentDesc);
  interrupted.sort(byRecentDesc);
  done.sort(byRecentDesc);

  return { needs, starting, working, interrupted, done };
}

export function nextWaitingSessionId(
  sessions: readonly SessionInfo[],
  activeSessionId: string | null,
): string | null {
  const { needs } = groupByState(sessions);
  if (needs.length === 0) return null;
  if (!activeSessionId) return needs[0].id;
  const idx = needs.findIndex((s) => s.id === activeSessionId);
  if (idx === -1) return needs[0].id;
  return needs[(idx + 1) % needs.length].id;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatSince(
  ms: number,
  now: number,
  state: SessionState,
): string {
  if (state.state === "starting") return es.sessionState.starting;
  if (state.state === "waiting" || state.state === "running") {
    const elapsedSec = Math.max(0, Math.floor((now - ms) / 1000));
    if (elapsedSec < 60) {
      return `${elapsedSec} s`;
    }
    if (elapsedSec < 3600) {
      const mins = Math.floor(elapsedSec / 60);
      const secs = elapsedSec % 60;
      return `${mins}m ${pad2(secs)}s`;
    }
    const hours = Math.floor(elapsedSec / 3600);
    const mins = Math.floor((elapsedSec % 3600) / 60);
    return `${hours}h ${pad2(mins)}m`;
  }

  const d = new Date(ms);
  const nowDate = new Date(now);
  const isToday =
    d.getFullYear() === nowDate.getFullYear() &&
    d.getMonth() === nowDate.getMonth() &&
    d.getDate() === nowDate.getDate();

  if (isToday) {
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}`;
}

export type QuotaRingLevel = "ok" | "warn" | "err" | "none";

export function quotaRing(
  quota: Quota | null | undefined,
  warnPercent = 80,
): { percent: number | null; level: QuotaRingLevel } {
  if (!quota || (!quota.five_h && !quota.week)) {
    return { percent: null, level: "none" };
  }
  const fiveH = quota.five_h ? quota.five_h.used_percent : 0;
  const week = quota.week ? quota.week.used_percent : 0;
  const raw = Math.max(0, Math.min(100, Math.round(Math.max(fiveH, week))));
  const level: QuotaRingLevel =
    raw >= 100 ? "err" : raw >= warnPercent ? "warn" : "ok";
  return { percent: raw, level };
}

const WEEKDAYS_ES = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"] as const;

export function formatResetTime(resetsAt: number, nowMs = Date.now()): string {
  const resetMs = resetsAt > 10_000_000_000 ? resetsAt : resetsAt * 1000;
  const d = new Date(resetMs);
  const nowDate = new Date(nowMs);
  const isToday =
    d.getFullYear() === nowDate.getFullYear() &&
    d.getMonth() === nowDate.getMonth() &&
    d.getDate() === nowDate.getDate();
  const hhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return isToday ? `vuelve ${hhmm}` : `vuelve ${WEEKDAYS_ES[d.getDay()]} ${hhmm}`;
}

export function formatQuotaTooltipLine(
  label: string,
  window: Quota["five_h"] | undefined,
  nowMs = Date.now(),
): string {
  if (!window) return `${label} · —`;
  const percent = Math.max(0, Math.min(100, Math.round(window.used_percent)));
  const reset =
    window.resets_at > 0 ? ` · ${formatResetTime(window.resets_at, nowMs)}` : "";
  return `${label} · ${percent} % usado${reset}`;
}

export function formatQuotaCardLine(
  quota: Quota | null | undefined,
  noDataLabel: string,
): string {
  if (!quota || !quota.five_h) {
    return noDataLabel;
  }
  const pct = Math.max(0, Math.min(100, Math.round(quota.five_h.used_percent)));
  if (quota.five_h.resets_at > 0) {
    return `${pct} % de 5 h · ${formatResetTime(quota.five_h.resets_at)}`;
  }
  if (quota.week) {
    const weekPct = Math.max(0, Math.min(100, Math.round(quota.week.used_percent)));
    return `${pct} % de 5 h · ${weekPct} % de 7 d`;
  }
  return `${pct} % de 5 h`;
}

export function sessionAgentLogoKind(
  session: SessionInfo,
  accountsById: ReadonlyMap<string, AccountInfo>,
): AgentLogoKind | null {
  const account = session.account_id ? accountsById.get(session.account_id) : undefined;
  const agent = account?.agent;
  if (agent === "claude") return "claude";
  if (agent === "codex") return "codex";
  if (agent === "agy") return "antigravity";

  const bin = (session.command[0] ?? "").split("/").pop()?.toLowerCase() ?? "";
  if (bin.includes("claude")) return "claude";
  if (bin.includes("codex")) return "codex";
  if (bin === "agy" || bin.includes("antigravity")) return "antigravity";
  return null;
}

export function sessionDisplayTitle(title: string): string {
  const isAbs = title.startsWith("/") || /^[A-Za-z]:[/\\]/.test(title);
  if (!isAbs) return title;
  const trimmed = title.replace(/[/\\]+$/, "");
  if (!trimmed) return title;
  const parts = trimmed.split(/[/\\]/);
  return parts[parts.length - 1] || title;
}

export function sessionAgentDisplayName(
  session: SessionInfo,
  accountsById: ReadonlyMap<string, AccountInfo>,
): string | null {
  const kind = sessionAgentLogoKind(session, accountsById);
  if (kind === "claude") return "Claude";
  if (kind === "codex") return "Codex";
  if (kind === "antigravity") return "agy";
  return null;
}

export function formatSessionSubline(input: {
  agentName: string | null;
  projectName: string;
  activity: string | null;
}): string {
  // The state is the most useful part of a narrow interrupted row. Keep it
  // first so an ellipsis never hides the fact that the session can be resumed.
  if (input.activity === es.sessionState.interrupted) {
    return [input.activity, input.agentName, input.projectName]
      .filter((part): part is string => Boolean(part && part.trim().length > 0))
      .join(" · ");
  }
  return [input.agentName, input.projectName, input.activity]
    .filter((part): part is string => Boolean(part && part.trim().length > 0))
    .join(" · ");
}

export function sessionStateLabel(state: SessionState): string {
  if (state.state === "starting") return es.sessionState.starting;
  if (state.state === "running") return es.sessionState.running;
  if (state.state === "waiting") return es.sessionState.waiting;
  if (state.state === "idle") return es.sessionState.idle;
  if (state.state === "interrupted") return es.sessionState.interrupted;
  if (state.code === 0) return es.sessionState.exitedOk;
  return es.sessionState.exitedError(state.code);
}

export function sessionRowActivity(
  session: SessionInfo,
  liveChatActivity: string | null,
): string | null {
  if (session.state.state === "interrupted") {
    return sessionStateLabel(session.state);
  }
  if (session.mode === "terminal") {
    if (session.state.state === "waiting") {
      // Un resumen que es solo el prompt (">", "❯") no dice nada: va el texto genérico.
      const summary = session.waiting_summary?.trim() ?? "";
      return /[\p{L}\p{N}]/u.test(summary) ? summary : "esperando tu respuesta";
    }
    const line = session.last_line?.trim();
    if (line) return line;
    return null;
  }
  return liveChatActivity ?? sessionStateLabel(session.state);
}

export function extractLastChatActivity(event: ChatEvent): string | null {
  switch (event.type) {
    case "plan": {
      const active =
        event.entries.find((e) => e.status === "in_progress") ??
        event.entries.find((e) => e.status === "pending");
      return active?.content ?? null;
    }
    case "tool_call":
    case "permission_request":
      return event.title || null;
    case "user_message":
      return event.text || null;
    case "error":
      return event.message || null;
    default:
      return null;
  }
}

export function formatCountdown(closesAt: number, now: number): string {
  const secs = Math.max(0, Math.ceil((closesAt - now) / 1000));
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}:${String(rem).padStart(2, "0")}`;
}

export interface OrderedSidebarSession<S extends SessionInfo = SessionInfo> {
  session: S;
  indented: boolean;
}

export function orderSessionsWithChildren<S extends SessionInfo>(
  sessions: readonly S[],
): OrderedSidebarSession<S>[] {
  const byId = new Set(sessions.map((s) => s.id));
  const childrenByParent = new Map<string, S[]>();
  const roots: S[] = [];

  for (const s of sessions) {
    if (s.parent_id && byId.has(s.parent_id)) {
      const list = childrenByParent.get(s.parent_id) ?? [];
      list.push(s);
      childrenByParent.set(s.parent_id, list);
    } else {
      roots.push(s);
    }
  }

  const out: OrderedSidebarSession<S>[] = [];
  const pushDescendants = (parentId: string) => {
    const kids = childrenByParent.get(parentId);
    if (!kids) return;
    for (const kid of kids) {
      out.push({ session: kid, indented: true });
      pushDescendants(kid.id);
    }
  };

  for (const root of roots) {
    out.push({ session: root, indented: false });
    pushDescendants(root.id);
  }
  return out;
}
