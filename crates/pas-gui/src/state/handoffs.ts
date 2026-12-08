import type { AccountInfo, SessionInfo } from "../api/pas";
import type { AgentLogoKind } from "../components/AgentLogo";
import { resolveAgentLogoKind } from "../components/SessionPaneHeader";
import { es } from "../i18n/es";
import type { ChatItem, Turn } from "./chat";

export function toEpochMs(ts: number): number {
  return ts > 10_000_000_000 ? ts : ts * 1000;
}

export function selectChildHandoffs(
  allSessions: readonly SessionInfo[],
  parentSessionId: string,
): SessionInfo[] {
  return allSessions
    .filter((s) => s.parent_id === parentSessionId)
    .sort((a, b) => {
      const diff = toEpochMs(a.created_at) - toEpochMs(b.created_at);
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });
}

export function resolveHandoffAgent(
  session: SessionInfo,
  account: AccountInfo | undefined,
): { logo: AgentLogoKind; label: string } {
  const logo = resolveAgentLogoKind(session, account);
  if (logo === "claude") {
    return { logo, label: es.newSessionDialog.agentCardLabels.claude };
  }
  if (logo === "codex") {
    return { logo, label: es.newSessionDialog.agentCardLabels.codex };
  }
  if (logo === "antigravity") {
    return { logo, label: es.newSessionDialog.agentCardLabels.agy };
  }
  const cmdBase = (session.command[0] ?? "").split("/").pop()?.trim() ?? "";
  return {
    logo,
    label: cmdBase || es.newSessionDialog.agentCardLabels.custom,
  };
}

export function formatHandoffPrompt(raw: string, maxLen = 72): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  if (clean.length <= maxLen) return `«${clean}»`;
  const slice = clean.slice(0, maxLen);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxLen * 0.6) ? slice.slice(0, lastSpace) : slice;
  return `«${cut.trimEnd()}…»`;
}

export function resolveHandoffPrompt(
  session: SessionInfo,
  childChatItems?: readonly ChatItem[],
): { raw: string; formatted: string } | null {
  const title = session.title.trim();
  if (title) {
    return { raw: title, formatted: formatHandoffPrompt(title) };
  }
  const firstUser = childChatItems?.find(
    (item): item is Extract<ChatItem, { kind: "user" }> =>
      item.kind === "user" && item.text.trim().length > 0,
  );
  if (firstUser) {
    const raw = firstUser.text.trim();
    return { raw, formatted: formatHandoffPrompt(raw) };
  }
  const lastLine = session.last_line?.trim();
  if (lastLine) {
    return { raw: lastLine, formatted: formatHandoffPrompt(lastLine) };
  }
  return null;
}

export function formatHandoffDuration(durationMs: number): string {
  const totalSec = Math.max(0, Math.round(durationMs / 1000));
  if (totalSec < 60) {
    return `${totalSec} s`;
  }
  if (totalSec < 3600) {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return secs === 0 ? `${mins} min` : `${mins} min ${secs} s`;
  }
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  return mins === 0 ? `${hours} h` : `${hours} h ${mins} min`;
}

export function formatHandoffTime(createdAt: number): string {
  const d = new Date(toEpochMs(createdAt));
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export type HandoffStateKind = "running" | "waiting" | "done" | "error" | "interrupted";

export function describeHandoffState(
  session: SessionInfo,
  nowMs: number,
): { kind: HandoffStateKind; label: string } {
  const createdMs = toEpochMs(session.created_at);
  const state = session.state;

  if (state.state === "waiting") {
    return { kind: "waiting", label: es.chat.handoff.stateWaiting };
  }
  if (state.state === "running") {
    const elapsed = Math.max(0, nowMs - createdMs);
    return {
      kind: "running",
      label: `${es.chat.handoff.stateRunning} · ${formatHandoffDuration(elapsed)}`,
    };
  }
  if (state.state === "interrupted") {
    return { kind: "interrupted", label: es.chat.handoff.stateInterrupted };
  }

  const endMs =
    typeof session.state_changed_at === "number" && session.state_changed_at > 0
      ? toEpochMs(session.state_changed_at)
      : null;
  const dur = endMs !== null ? formatHandoffDuration(Math.max(0, endMs - createdMs)) : null;

  if (state.state === "exited" && state.code !== 0 && state.code !== null) {
    const base = es.chat.handoff.stateError(state.code);
    return { kind: "error", label: dur ? `${base} · ${dur}` : base };
  }

  return {
    kind: "done",
    label: dur ? `${es.chat.handoff.stateDone} · ${dur}` : es.chat.handoff.stateDone,
  };
}

export type ChatTimelineEntry =
  | { kind: "turn"; turn: Turn; turnIdx: number }
  | { kind: "handoff"; session: SessionInfo };

export function interleaveTurnsAndHandoffs(
  turns: readonly Turn[],
  handoffs: readonly SessionInfo[],
): ChatTimelineEntry[] {
  if (handoffs.length === 0) {
    return turns.map((turn, turnIdx) => ({ kind: "turn", turn, turnIdx }));
  }
  if (turns.length === 0) {
    return handoffs.map((session) => ({ kind: "handoff", session }));
  }

  const entries: ChatTimelineEntry[] = [];
  let hIdx = 0;

  for (let turnIdx = 0; turnIdx < turns.length; turnIdx += 1) {
    const turn = turns[turnIdx];
    if (turn.createdAtMs !== undefined) {
      const turnSecMs = Math.floor(turn.createdAtMs / 1000) * 1000;
      while (hIdx < handoffs.length && toEpochMs(handoffs[hIdx].created_at) < turnSecMs) {
        entries.push({ kind: "handoff", session: handoffs[hIdx] });
        hIdx += 1;
      }
    }
    entries.push({ kind: "turn", turn, turnIdx });
  }

  while (hIdx < handoffs.length) {
    entries.push({ kind: "handoff", session: handoffs[hIdx] });
    hIdx += 1;
  }

  return entries;
}
