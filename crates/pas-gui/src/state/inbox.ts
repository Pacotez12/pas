import type { SessionInfo } from "../api/pas";
import { diffTotals, groupTurns, type ChatItem } from "./chat";
import { sessionChangedAtMs } from "./sidebar";

export type InboxGroupId = "waiting" | "failed" | "finished";

export interface InboxItem {
  session: SessionInfo;
  group: InboxGroupId;
  seenKey: string | null;
  seen: boolean;
  line: string;
  message: string;
  permission: Extract<ChatItem, { kind: "permission" }> | null;
}

const FINISHED_SEEN_TTL_MS = 24 * 60 * 60 * 1000;

const GROUP_RANK: Record<InboxGroupId, number> = {
  waiting: 0,
  failed: 1,
  finished: 2,
};

function singleLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

interface ChatContext {
  hasUserMessage: boolean;
  pendingPerm: Extract<ChatItem, { kind: "permission" }> | null;
  lastAgentText: string;
  lastErrorText: string;
  lastTurnDiffs: Extract<ChatItem, { kind: "diff" }>[];
}

const chatContextCache = new WeakMap<readonly ChatItem[], ChatContext>();

function latestChatContext(chatItems: readonly ChatItem[]): ChatContext {
  const cached = chatContextCache.get(chatItems);
  if (cached) return cached;
  const hasUserMessage = chatItems.some((item) => item.kind === "user");
  const turns = groupTurns(chatItems);
  const lastTurn = turns[turns.length - 1];
  const pendingPerm =
    lastTurn?.permissions
      .slice()
      .reverse()
      .find((p) => p.resolution === null || p.resolution === undefined) ?? null;
  const lastAgentText = lastTurn?.text[lastTurn.text.length - 1]?.text ?? "";
  const lastErrorText = lastTurn?.errors[lastTurn.errors.length - 1]?.message ?? "";
  const lastTurnDiffs = lastTurn?.diffs ?? [];
  const ctx: ChatContext = {
    hasUserMessage,
    pendingPerm,
    lastAgentText,
    lastErrorText,
    lastTurnDiffs,
  };
  chatContextCache.set(chatItems, ctx);
  return ctx;
}

function buildInboxItem(
  session: SessionInfo,
  chatBySession: ReadonlyMap<string, readonly ChatItem[]>,
  seenAt: Record<string, number>,
  now: number,
): InboxItem | null {
  const state = session.state;
  const chatItems = session.mode === "chat" ? (chatBySession.get(session.id) ?? []) : [];
  const ctx = session.mode === "chat" ? latestChatContext(chatItems) : null;
  const changedAt = sessionChangedAtMs(session);

  if (state.state === "waiting") {
    if (ctx?.pendingPerm) {
      const detail = ctx.pendingPerm.detail?.trim() ?? "";
      const summary = singleLine(detail || ctx.pendingPerm.title);
      return {
        session,
        group: "waiting",
        seenKey: null,
        seen: false,
        line: `Pide permiso: ${summary}`,
        message: ctx.lastAgentText || "",
        permission: ctx.pendingPerm,
      };
    }

    const askText =
      session.mode === "chat"
        ? ctx?.lastAgentText || session.waiting_summary || "Esperando tu respuesta"
        : session.waiting_summary || session.last_line || "Esperando tu respuesta";
    return {
      session,
      group: "waiting",
      seenKey: null,
      seen: false,
      line: singleLine(askText),
      message: askText,
      permission: null,
    };
  }

  if (state.state === "starting" || state.state === "interrupted") {
    return null;
  }

  if (state.state === "exited" && state.code !== 0) {
    const line =
      state.code === null
        ? "Terminó con error"
        : `Terminó con error (código ${state.code})`;
    const message =
      ctx?.lastAgentText || ctx?.lastErrorText || session.last_line || "";
    const seen = (seenAt[session.id] ?? 0) >= changedAt;
    return {
      session,
      group: "failed",
      seenKey: session.id,
      seen,
      line,
      message,
      permission: null,
    };
  }

  const pr = session.pr;
  if (pr && pr.state === "open") {
    const failedChecks = pr.checks.filter((c) => c.state === "failed");
    if (failedChecks.length > 0) {
      const failedNames = failedChecks
        .map((c) => c.name)
        .sort()
        .join(",");
      const seenKey = `pr:${session.id}:${pr.number}:${failedNames}`;
      const seen = Object.prototype.hasOwnProperty.call(seenAt, seenKey);
      const message =
        ctx?.lastAgentText || ctx?.lastErrorText || session.last_line || "";
      const failVerb = failedChecks.length === 1 ? "falló" : "fallaron";
      return {
        session,
        group: "failed",
        seenKey,
        seen,
        line: `Checks del PR #${pr.number} en rojo (${failedChecks.length} ${failVerb})`,
        message,
        permission: null,
      };
    }
  }

  if (state.state === "running") {
    return null;
  }

  // idle o exited(0)
  if (session.mode === "chat" && !ctx?.hasUserMessage) {
    return null;
  }

  const seen = (seenAt[session.id] ?? 0) >= changedAt;
  if (seen && now - changedAt > FINISHED_SEEN_TTL_MS) {
    return null;
  }

  let line = "Terminó";
  if (ctx && ctx.lastTurnDiffs.length > 0) {
    const totals = diffTotals(ctx.lastTurnDiffs);
    const filesLabel = totals.files === 1 ? "1 archivo" : `${totals.files} archivos`;
    line = `Terminó · ${filesLabel} (+${totals.added} −${totals.removed})`;
  }

  const message = ctx?.lastAgentText || session.last_line || "";
  return {
    session,
    group: "finished",
    seenKey: session.id,
    seen,
    line,
    message,
    permission: null,
  };
}

export function buildInbox(input: {
  sessions: readonly SessionInfo[];
  chatBySession: ReadonlyMap<string, readonly ChatItem[]>;
  seenAt: Record<string, number>;
  now?: number;
}): InboxItem[] {
  const now = input.now ?? Date.now();
  const items: InboxItem[] = [];

  for (const session of input.sessions) {
    const item = buildInboxItem(session, input.chatBySession, input.seenAt, now);
    if (item) items.push(item);
  }

  items.sort((a, b) => {
    const groupDiff = GROUP_RANK[a.group] - GROUP_RANK[b.group];
    if (groupDiff !== 0) return groupDiff;
    return sessionChangedAtMs(b.session) - sessionChangedAtMs(a.session);
  });

  return items;
}

export function inboxPendingCount(items: readonly InboxItem[]): number {
  let count = 0;
  for (const item of items) {
    if (item.group === "waiting" || !item.seen) {
      count += 1;
    }
  }
  return count;
}

export function shouldAutoMarkSessionSeen(input: {
  sessionId: string;
  activeSessionId: string | null;
  sessionsAreaVisible: boolean;
  windowFocused: boolean;
}): boolean {
  return (
    input.sessionsAreaVisible &&
    input.windowFocused &&
    input.activeSessionId !== null &&
    input.sessionId === input.activeSessionId
  );
}
