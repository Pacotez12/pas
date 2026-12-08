import type { SessionInfo, SessionState } from "../api/pas";
import {
  formatSince,
  groupByState,
  sessionChangedAtMs,
  sessionDisplayTitle,
} from "./sidebar";

export interface MiniRow {
  sessionId: string;
  title: string;
  rawTitle: string;
  timeLabel: string;
  stateKind: SessionState["state"];
  isError: boolean;
}

export interface MiniListModel {
  needsCount: number;
  rows: MiniRow[];
}

function toMiniRow(session: SessionInfo, now: number): MiniRow {
  const isError = session.state.state === "exited" && session.state.code !== 0;
  return {
    sessionId: session.id,
    title: sessionDisplayTitle(session.title),
    rawTitle: session.title,
    timeLabel: formatSince(sessionChangedAtMs(session), now, session.state),
    stateKind: session.state.state,
    isError,
  };
}

export function buildMiniRows(
  sessions: readonly SessionInfo[],
  seenAt: Record<string, number>,
  now: number,
): MiniListModel {
  const grouped = groupByState(sessions);
  const doneUnseen = grouped.done.filter(
    (s) => sessionChangedAtMs(s) > (seenAt[s.id] ?? 0),
  );
  const ordered = [...grouped.starting, ...grouped.needs, ...grouped.working, ...doneUnseen];
  return {
    needsCount: grouped.needs.length,
    rows: ordered.map((s) => toMiniRow(s, now)),
  };
}
