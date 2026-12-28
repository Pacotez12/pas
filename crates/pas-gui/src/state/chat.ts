import type { ChatEvent, PermissionChoice, PlanEntry, SessionInfo, SessionState } from "../api/pas";

export type ChatItem = { /** Fin del turno, en el último ítem que lo cierra en vivo. */ endedAtMs?: number } & (
  | { kind: "user"; key: string; text: string; eventIds?: number[]; createdAtMs?: number }
  | { kind: "agent"; key: string; text: string; streaming: boolean; eventIds?: number[]; createdAtMs?: number }
  | { kind: "thought"; key: string; text: string; streaming: boolean; eventIds?: number[]; createdAtMs?: number }
  | {
      kind: "tool";
      key: string;
      id: string;
      title: string;
      status: string;
      autoReviewed?: boolean;
      eventIds?: number[];
      createdAtMs?: number;
    }
  | {
      kind: "diff";
      key: string;
      path: string;
      unified: string;
      additions: number;
      deletions: number;
      eventIds?: number[];
      createdAtMs?: number;
    }
  | {
      kind: "permission";
      key: string;
      requestId: string;
      title: string;
      detail: string | null;
      resolution: PermissionChoice | null;
      eventIds?: number[];
      createdAtMs?: number;
    }
  | { kind: "visual"; key: string; file: string; eventIds?: number[]; createdAtMs?: number }
  | { kind: "plan"; key: string; entries: PlanEntry[]; eventIds?: number[]; createdAtMs?: number }
  | { kind: "error"; key: string; message: string; eventIds?: number[]; createdAtMs?: number }
);

export interface ChatTimelineState {
  items: ChatItem[];
  seq: number;
}

export function createInitialChatState(): ChatTimelineState {
  return { items: [], seq: 0 };
}

/** Cierra el texto o razonamiento que todavía se estaba escribiendo. */
function closeOpenAgentMessage(items: ChatItem[]): ChatItem[] {
  if (items.length === 0) return items;
  const last = items[items.length - 1];
  if ((last.kind === "agent" || last.kind === "thought") && last.streaming) {
    return [...items.slice(0, -1), { ...last, streaming: false }];
  }
  return items;
}

function countDiffChanges(unified: string): {
  additions: number;
  deletions: number;
} {
  let additions = 0;
  let deletions = 0;
  const lines = unified.split("\n");
  const hasFileHeaders = lines[0]?.startsWith("--- ") && lines[1]?.startsWith("+++ ");
  for (const [index, line] of lines.entries()) {
    if (hasFileHeaders && index < 2) {
      continue;
    }
    if (line.startsWith("+")) {
      additions += 1;
    } else if (line.startsWith("-")) {
      deletions += 1;
    }
  }
  return { additions, deletions };
}

export function reduceChatEvent(
  state: ChatTimelineState,
  event: ChatEvent,
  nowMs?: number,
): ChatTimelineState {
  const eventIndex = state.seq;
  const nextSeq = state.seq + 1;
  const ts = nowMs !== undefined ? { createdAtMs: nowMs } : {};

  switch (event.type) {
    case "user_message": {
      const items = closeOpenAgentMessage(state.items);
      return {
        seq: nextSeq,
        items: [
          ...items,
          { kind: "user", key: `u-${nextSeq}`, text: event.text, eventIds: [eventIndex], ...ts },
        ],
      };
    }

    case "thought_chunk":
    case "agent_chunk": {
      const kind = event.type === "thought_chunk" ? "thought" : "agent";
      if (event.text.length === 0) {
        return { ...state, seq: nextSeq };
      }
      const last = state.items[state.items.length - 1];
      if (last && last.kind === kind && last.streaming) {
        return {
          seq: nextSeq,
          items: [
            ...state.items.slice(0, -1),
            {
              ...last,
              text: last.text + event.text,
              eventIds: [...(last.eventIds ?? []), eventIndex],
            },
          ],
        };
      }
      return {
        seq: nextSeq,
        items: [
          ...closeOpenAgentMessage(state.items),
          {
            kind,
            key: `${kind === "thought" ? "th" : "a"}-${nextSeq}`,
            text: event.text,
            streaming: true,
            eventIds: [eventIndex],
            ...ts,
          },
        ],
      };
    }

    case "agent_message_end": {
      const items = closeOpenAgentMessage(state.items);
      const last = items[items.length - 1];
      return {
        seq: nextSeq,
        items:
          last && nowMs !== undefined ? [...items.slice(0, -1), { ...last, endedAtMs: nowMs }] : items,
      };
    }

    case "tool_call": {
      const items = closeOpenAgentMessage(state.items);
      const existingIdx = items.findIndex(
        (item) => item.kind === "tool" && item.id === event.id,
      );
      if (existingIdx >= 0) {
        const existing = items[existingIdx];
        if (existing.kind === "tool") {
          const autoReviewed = event.auto_reviewed || existing.autoReviewed;
          const updated: ChatItem = {
            ...existing,
            title: event.title || existing.title,
            status: event.status,
            ...(autoReviewed ? { autoReviewed: true } : {}),
            eventIds: [...(existing.eventIds ?? []), eventIndex],
          };
          return {
            seq: nextSeq,
            items: [
              ...items.slice(0, existingIdx),
              updated,
              ...items.slice(existingIdx + 1),
            ],
          };
        }
      }
      return {
        seq: nextSeq,
        items: [
          ...items,
          {
            kind: "tool",
            key: `t-${event.id || nextSeq}`,
            id: event.id,
            title: event.title,
            status: event.status,
            ...(event.auto_reviewed ? { autoReviewed: true } : {}),
            eventIds: [eventIndex],
            ...ts,
          },
        ],
      };
    }

    case "diff": {
      const items = closeOpenAgentMessage(state.items);
      const { additions, deletions } = countDiffChanges(event.unified);
      return {
        seq: nextSeq,
        items: [
          ...items,
          {
            kind: "diff",
            key: `d-${nextSeq}`,
            path: event.path,
            unified: event.unified,
            additions,
            deletions,
            ...ts,
          },
        ],
      };
    }

    case "permission_request": {
      const items = closeOpenAgentMessage(state.items);
      const already = items.some(
        (item) =>
          item.kind === "permission" && item.requestId === event.request_id,
      );
      if (already) {
        return { seq: nextSeq, items };
      }
      return {
        seq: nextSeq,
        items: [
          ...items,
          {
            kind: "permission",
            key: `p-${event.request_id}`,
            requestId: event.request_id,
            title: event.title,
            detail: event.detail ?? null,
            resolution: null,
            ...ts,
          },
        ],
      };
    }

    case "permission_resolved": {
      const idx = state.items.findIndex(
        (item) =>
          item.kind === "permission" && item.requestId === event.request_id,
      );
      if (idx < 0) {
        return { ...state, seq: nextSeq };
      }
      const target = state.items[idx];
      if (target.kind !== "permission") {
        return { ...state, seq: nextSeq };
      }
      return {
        seq: nextSeq,
        items: [
          ...state.items.slice(0, idx),
          { ...target, resolution: event.choice },
          ...state.items.slice(idx + 1),
        ],
      };
    }

    case "visual": {
      const items = closeOpenAgentMessage(state.items);
      const already = items.some(
        (item) => item.kind === "visual" && item.file === event.file,
      );
      if (already) {
        return { seq: nextSeq, items };
      }
      return {
        seq: nextSeq,
        items: [
          ...items,
          { kind: "visual", key: `v-${event.file}`, file: event.file, ...ts },
        ],
      };
    }

    case "plan": {
      const items = closeOpenAgentMessage(state.items);
      return {
        seq: nextSeq,
        items: [
          ...items,
          { kind: "plan", key: `pl-${nextSeq}`, entries: event.entries, ...ts },
        ],
      };
    }

    case "error": {
      const items = closeOpenAgentMessage(state.items);
      return {
        seq: nextSeq,
        items: [
          ...items,
          { kind: "error", key: `e-${nextSeq}`, message: event.message, eventIds: [eventIndex], ...ts },
        ],
      };
    }
  }
}

export interface Turn {
  index: number;
  createdAtMs?: number;
  items: ChatItem[];
  user?: Extract<ChatItem, { kind: "user" }>;
  plan?: PlanEntry[];
  tools: Extract<ChatItem, { kind: "tool" }>[];
  diffs: Extract<ChatItem, { kind: "diff" }>[];
  text: Extract<ChatItem, { kind: "agent" }>[];
  visuals: Extract<ChatItem, { kind: "visual" }>[];
  errors: Extract<ChatItem, { kind: "error" }>[];
  permissions: Extract<ChatItem, { kind: "permission" }>[];
}

function emptyTurn(index: number, user?: Extract<ChatItem, { kind: "user" }>): Turn {
  return {
    index,
    createdAtMs: user?.createdAtMs,
    items: [],
    user,
    tools: [],
    diffs: [],
    text: [],
    visuals: [],
    errors: [],
    permissions: [],
  };
}

export function groupTurns(items: readonly ChatItem[]): Turn[] {
  const turns: Turn[] = [];
  let current: Turn | null = null;

  const ensureTurn = (createdAtMs?: number): Turn => {
    if (!current) {
      current = emptyTurn(turns.length + 1);
      current.createdAtMs = createdAtMs;
      turns.push(current);
    } else if (current.createdAtMs === undefined && createdAtMs !== undefined) {
      current.createdAtMs = createdAtMs;
    }
    return current;
  };

  for (const item of items) {
    if (item.kind === "user") {
      current = emptyTurn(turns.length + 1, item);
      turns.push(current);
      continue;
    }
    const turn = ensureTurn(item.createdAtMs);
    turn.items.push(item);
    switch (item.kind) {
      case "plan":
        turn.plan = item.entries;
        break;
      case "tool":
        turn.tools.push(item);
        break;
      case "diff":
        turn.diffs.push(item);
        break;
      case "agent":
        turn.text.push(item);
        break;
      case "visual":
        turn.visuals.push(item);
        break;
      case "error":
        turn.errors.push(item);
        break;
      case "permission":
        turn.permissions.push(item);
        break;
    }
  }
  return turns;
}

export function resolveSessionBranch(
  session: SessionInfo | undefined,
): string | null {
  return session?.worktree?.branch || session?.branch || null;
}

const ACTIVITY_CMD_RE = /^(Corrió|Ejecutó|Corriendo|Ejecutando|Ran|Running)\s+(.+)$/;

export function splitActivityCommand(title: string): {
  prefix: string;
  command: string;
  suffix: string;
} | null {
  const m = ACTIVITY_CMD_RE.exec(title);
  if (!m) return null;
  const prefix = `${m[1]} `;
  const rest = m[2];
  const sepIdx = rest.indexOf(" · ");
  if (sepIdx >= 0) {
    return {
      prefix,
      command: rest.slice(0, sepIdx),
      suffix: rest.slice(sepIdx),
    };
  }
  return { prefix, command: rest, suffix: "" };
}

export function diffTotals(
  diffs: readonly Extract<ChatItem, { kind: "diff" }>[],
): { files: number; added: number; removed: number } {
  const uniquePaths = new Set<string>();
  let added = 0;
  let removed = 0;
  for (const diff of diffs) {
    uniquePaths.add(diff.path);
    added += diff.additions;
    removed += diff.deletions;
  }
  return { files: uniquePaths.size, added, removed };
}

const READ_RE = /^(Leyó|Leyeron|Read|Reading)(?:\s|$)/i;
const SEARCH_RE = /^(Buscó|Buscando|Buscado|Searched|Searching)(?:\s|$)/i;
const EDIT_RE = /^(Editó|Editando|Escribió|Escribiendo|Creó|Creando|Modificó|Modificando|Actualizó|Actualizando|Borró|Borrando|Eliminó|Eliminando|Edit|Editing|Write|Writing|Create|Creating|Modify|Modifying|Update|Updating|Patch|Patching|Delete|Deleting)(?:\s|$)/i;

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function summarizeTurnActivity(
  tools: readonly Pick<Extract<ChatItem, { kind: "tool" }>, "title">[],
  diffs: readonly Pick<Extract<ChatItem, { kind: "diff" }>, "path">[] = [],
): string {
  const reads = tools.filter((tool) => READ_RE.test(tool.title.trim())).length;
  const searches = tools.filter((tool) => SEARCH_RE.test(tool.title.trim())).length;
  const parts: string[] = [];
  if (reads > 0) parts.push(`Leyó ${countLabel(reads, "archivo", "archivos")}`);
  if (searches > 0) parts.push(`buscó ${countLabel(searches, "vez", "veces")}`);
  return parts.join(" · ");
}

/** Permisos que siguen como tarjeta: uno ya aprobado se ve en la fila de su herramienta, no se repite. */
export function visiblePermissions(turn: Turn): Turn["permissions"] {
  return turn.permissions.filter(
    (perm) =>
      perm.resolution === null ||
      perm.resolution === "deny" ||
      !turn.tools.some((tool) => tool.id === perm.requestId),
  );
}

/** Duración de un turno cerrado; null si no se vio en vivo (el historial no guarda horas). */
export function finishedTurnClock(turn: Turn): string | null {
  const endedAtMs = turn.items[turn.items.length - 1]?.endedAtMs;
  return turn.createdAtMs !== undefined && endedAtMs !== undefined
    ? formatTurnDuration(turn.createdAtMs, endedAtMs)
    : null;
}

/** Separa el proceso plegable de un turno y la clave de su respuesta final (último texto del agente). */
export function splitTurnWork(turn: Turn): {
  hidden: ChatItem[];
  answerKey: string | null;
} {
  let answerKey: string | null = null;
  for (let i = turn.items.length - 1; i >= 0; i -= 1) {
    const item = turn.items[i];
    if (item.kind === "agent") {
      answerKey = item.key;
      break;
    }
  }
  const hidden: ChatItem[] = [];
  for (const item of turn.items) {
    if (
      item.kind === "thought" ||
      item.kind === "plan" ||
      item.kind === "tool" ||
      item.kind === "diff" ||
      (item.kind === "agent" && item.key !== answerKey)
    ) {
      hidden.push(item);
    }
  }
  return { hidden, answerKey };
}

/** Decide si el trabajo plegable de un turno se muestra abierto. */
export function isTurnWorkOpen(params: {
  running: boolean;
  choice: boolean | null;
  keptOpen: boolean;
}): boolean {
  if (params.running) return true;
  if (params.choice !== null) return params.choice;
  return params.keptOpen;
}

/** Detecta si un turno terminó (por pausa o porque arrancó el siguiente en cola) y si debe quedar abierto. */
export function findFinishedTurnToKeepOpen(params: {
  prevRunningTurn: number | null;
  running: boolean;
  lastTurnIndex: number | null;
  pinnedToBottom: boolean;
}): { nextRunningTurn: number | null; keepOpenTurn: number | null } {
  const { prevRunningTurn, running, lastTurnIndex, pinnedToBottom } = params;
  const finished =
    prevRunningTurn !== null &&
    (!running || (lastTurnIndex !== null && lastTurnIndex !== prevRunningTurn));
  const keepOpenTurn = finished && !pinnedToBottom ? prevRunningTurn : null;
  const nextRunningTurn = running ? lastTurnIndex : null;
  return { nextRunningTurn, keepOpenTurn };
}

/** Devuelve el índice del turno que contiene la clave dada (usuario o ítem del turno). */
export function findTurnIndexForItemKey(
  turns: readonly Turn[],
  itemKey: string,
): number | null {
  for (const turn of turns) {
    if (turn.user?.key === itemKey) return turn.index;
    if (turn.items.some((item) => item.key === itemKey)) return turn.index;
  }
  return null;
}

/** Decide si hay que desplegar el turno al llegar a una coincidencia de búsqueda (solo una vez por llegada). */
export function shouldOpenTurnForFindArrival(params: {
  findArrivalKey: string | null;
  lastOpenedKey: string | null;
}): boolean {
  return params.findArrivalKey !== null && params.findArrivalKey !== params.lastOpenedKey;
}

/** Calcula cuánto empuja hacia abajo el renglón insertado al terminar un turno que queda abierto. */
export function measureInsertedToggleOffset(
  toggleTop: number,
  nextSiblingTop: number | null,
  toggleHeight: number,
  rowGap: number,
): number {
  if (nextSiblingTop !== null) {
    const delta = nextSiblingTop - toggleTop;
    if (Number.isFinite(delta) && delta > 0) return delta;
  }
  return Math.max(0, toggleHeight + Math.max(0, rowGap));
}

export function formatTurnDuration(startMs: number, endMs: number): string {
  const seconds = Math.max(0, Math.round((endMs - startMs) / 1000));
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;
  if (minutes > 0) return `${minutes} min ${remaining} s`;
  return `${remaining} s`;
}

const EDIT_TOOL_RE =
  /^(Editó|Editando|Escribió|Escribiendo|Creó|Creando|Modificó|Modificando|Actualizó|Actualizando|Borró|Borrando|Eliminó|Eliminando|Edit|Editing|Write|Writing|Create|Creating|Modify|Modifying|Update|Updating|Patch|Patching|Delete|Deleting)(?:\s|$)/i;

export function matchToolDiffStats(
  toolTitle: string,
  diffs: readonly Extract<ChatItem, { kind: "diff" }>[],
): { additions: number; deletions: number } | null {
  const trimmed = toolTitle.trim();
  if (!trimmed || !EDIT_TOOL_RE.test(trimmed)) return null;
  const matched = diffs.find((d) => toolTitle.includes(d.path));
  return matched
    ? { additions: matched.additions, deletions: matched.deletions }
    : null;
}

function chatEventEquals(a: ChatEvent, b: ChatEvent): boolean {
  if (a.type !== b.type) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Reconstruye el timeline desde `chat.history` y fusiona los eventos en vivo
 * recibidos mientras `chat.history` estaba en vuelo, eliminando cualquier
 * solapamiento por sufijo/prefijo para no duplicar ni perder eventos.
 */
export function hydrateChatHistory(
  history: ChatEvent[],
  buffered: ChatEvent[] = [],
): ChatTimelineState {
  let overlap = 0;
  const maxOverlap = Math.min(history.length, buffered.length);
  for (let k = maxOverlap; k >= 1; k -= 1) {
    let matches = true;
    for (let i = 0; i < k; i += 1) {
      if (!chatEventEquals(history[history.length - k + i], buffered[i])) {
        matches = false;
        break;
      }
    }
    if (matches) {
      overlap = k;
      break;
    }
  }

  let state = createInitialChatState();
  for (const ev of history) {
    state = reduceChatEvent(state, ev);
  }
  for (let i = overlap; i < buffered.length; i += 1) {
    state = reduceChatEvent(state, buffered[i]);
  }
  return state;
}

const VISUAL_CSP_META =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; img-src data:;">';

export function buildVisualSrcDoc(html: string): string {
  const headMatch = /<head(\s[^>]*)?>/i.exec(html);
  if (headMatch) {
    const insertAt = headMatch.index + headMatch[0].length;
    return `${html.slice(0, insertAt)}${VISUAL_CSP_META}${html.slice(insertAt)}`;
  }
  return `<!doctype html><html><head><meta charset="utf-8">${VISUAL_CSP_META}</head><body>${html}</body></html>`;
}

export function isChatConnecting(
  state: SessionState | undefined,
  items: readonly ChatItem[],
): boolean {
  return state?.state === "starting" || (state?.state === "running" && items.length === 0);
}

export type QueuedChatAction =
  | { action: "none" }
  | { action: "wait" }
  | { action: "send"; text: string }
  | { action: "fail"; reason: "exited"; code: number | null }
  | { action: "fail"; reason: "error"; message: string };

export function resolveQueuedChatAction(input: {
  state: SessionState | undefined;
  queuedPrompt: string | null;
  items: readonly ChatItem[];
}): QueuedChatAction {
  const { state, queuedPrompt, items } = input;
  if (queuedPrompt === null) return { action: "none" };
  const errItem = items.find(
    (item): item is Extract<ChatItem, { kind: "error" }> => item.kind === "error",
  );
  if (errItem) {
    return { action: "fail", reason: "error", message: errItem.message };
  }
  if (state?.state === "exited") {
    return { action: "fail", reason: "exited", code: state.code };
  }
  if (state?.state === "idle") {
    return { action: "send", text: queuedPrompt };
  }
  return { action: "wait" };
}

export function mergeCreatedSessions(
  prev: readonly SessionInfo[],
  refreshed: readonly SessionInfo[],
): SessionInfo[] {
  const byId = new Map(prev.map((s) => [s.id, s]));
  return refreshed.map((r) => byId.get(r.id) ?? r);
}
