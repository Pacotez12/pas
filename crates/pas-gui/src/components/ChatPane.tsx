import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  Columns,
  Rows,
  ArrowSquareOut,
  CaretDown,
  CaretRight,
  Check,
  Clock,
  FileText,
  Hand,
  MagnifyingGlass,
  PencilSimple,
  Plus,
  Terminal,
  WarningCircle,
  Wrench,
  X,
} from "@phosphor-icons/react";
import { SetupProgress } from "./SetupProgress";
import {
  api,
  type AccountInfo,
  type ChatEvent,
  type ChatOptions,
  type CheckpointInfo,
  type CheckpointRestorePlan,
  type DiffScope,
  type OpenTarget,
  type PermissionChoice,
  type ProjectInfo,
  type SessionInfo,
  type WorktreeInfo,
  type WorktreeStatus,
} from "../api/pas";
import "../chat.css";
import { es } from "../i18n/es";
import type { PlacePortsSnapshot } from "../state/ports";
import { PortsStrip } from "./PortsStrip";
import {
  buildVisualSrcDoc,
  createInitialChatState,
  diffTotals,
  findFinishedTurnToKeepOpen,
  findTurnIndexForItemKey,
  groupTurns,
  hydrateChatHistory,
  isChatConnecting,
  isTurnWorkOpen,
  matchToolDiffStats,
  measureInsertedToggleOffset,
  reduceChatEvent,
  resolveQueuedChatAction,
  resolveSessionBranch,
  shouldOpenTurnForFindArrival,
  splitActivityCommand,
  splitTurnWork,
  finishedTurnClock,
  visiblePermissions,
  formatTurnDuration,
  summarizeTurnActivity,
  type ChatItem,
  type ChatTimelineState,
  type Turn,
} from "../state/chat";
import {
  getComposerDraft,
  isComposerSendBlocked,
  markComposerProgrammaticLoad,
  markComposerUserEdit,
  setComposerDraft,
  subscribeComposer,
} from "../state/composer";
import { prependCheckpointNote } from "../state/checkpoints";
import { ChangesView } from "./ChangesView";
import type { SplitDir } from "../state/layout";
import { extractFirstDiffLine } from "../state/pathDetect";
import { sessionChangedAtMs } from "../state/sidebar";
import { resolveQuotaReset, type ScheduleOption } from "../state/scheduled";
import { AgentLogo, type AgentLogoKind } from "./AgentLogo";
import { ChatModeChip, ChatModelChip } from "./ComposerChips";
import { nextModeForCycle } from "../state/chatOptions";
import {
  formatChatElapsed,
  resolveAgentLogoKind,
  SessionPaneHeader,
} from "./SessionPaneHeader";
import { sessionHasWorked, StateIcon } from "./SessionStateIndicator";
import { UndoDialog } from "./UndoDialog";
import {
  WorktreeExitedStrip,
  type WorktreeStripBusy,
} from "./WorktreeExitedStrip";
import { FindBar } from "./FindBar";
import {
  collectChatMatches,
  findHitIndexForEventId,
  type ChatFindWho,
  type ItemHighlightRange,
} from "../state/chatFind";
import {
  ChatMarkdown,
  HighlightedText,
  LinkedText,
  sliceHighlights,
} from "./ChatMarkdown";
import { QuotaSwitchBand } from "./QuotaSwitchBand";
import { SendMenu } from "./SendMenu";
import { ScheduledPanel } from "./ScheduledPanel";
import { SendToDialog } from "./SendToDialog";
import { HandoffRow } from "./HandoffRow";
import { ReconnectStrip } from "./ReconnectStrip";
import type { SshHostView } from "../state/ssh";
import {
  interleaveTurnsAndHandoffs,
  selectChildHandoffs,
} from "../state/handoffs";

interface ChatPaneProps {
  sessionId: string;
  session: SessionInfo | undefined;
  account: AccountInfo | undefined;
  worktreeStatus: WorktreeStatus | null;
  placePorts?: PlacePortsSnapshot | null;
  isFocused: boolean;
  isVisible: boolean;
  focusTick: number;
  onFocus: () => void;
  onSplit: (dir: SplitDir) => void;
  onNewSessionForProjectId?: (projectId: string | null) => void;
  onMoveToNewTab?: () => void;
  onClose: () => void;
  onOpenInTerminal: (session: SessionInfo, command: string[]) => Promise<void>;
  onOpenPath: (path: string, target: OpenTarget, line?: number | null) => void;
  onOpenUrl: (url: string) => void;
  onCopyPath: (path: string) => void;
  onRemoveExited: () => Promise<void>;
  onReopen: () => Promise<void>;
  onResumeInterrupted?: () => Promise<string | undefined>;
  onRemoveWorktree: (worktree: WorktreeInfo) => Promise<void>;
  onMergeAndRemoveWorktree: (worktree: WorktreeInfo) => Promise<void>;
  onOpenQuickTerminal?: () => void;
  allSessions?: readonly SessionInfo[];
  accountsById?: ReadonlyMap<string, AccountInfo>;
  chatBySession?: ReadonlyMap<string, readonly ChatItem[]>;
  projects?: readonly ProjectInfo[];
  onSwitchToSession?: (targetSessionId: string) => void;
  onSchedule?: (at: number | undefined) => void;
  pendingFind?: {
    sessionId: string;
    query: string;
    itemId: number;
    seq: number;
  } | null;
  onConsumePendingFind?: () => void;
  fromTerminal?: boolean;
  sshHost?: SshHostView;
  onConnectSshHost?: (hostId: string) => void;
  onDisconnectSshHost?: (hostId: string) => void;
  onOpenSshHostSettings?: (hostId: string) => void;
  quotasByAccountId?: ReadonlyMap<string, import("../api/pas").Quota | null>;
  autoSwitchAccount?: boolean;
  accountSwitchPending?: import("../api/pas").AccountSwitchPending | null;
  accountSwitchDone?: import("../api/pas").AccountSwitchDone | null;
  accountSwitchFailed?: import("../api/pas").AccountSwitchFailed | null;
  switchingAccount?: boolean;
  onSwitchAccount?: (accountId: string) => void;
  onCancelAutoSwitch?: () => void;
  onDismissAccountSwitchDone?: () => void;
}

function shortenPath(path: string): string {
  const match = path.match(/^\/home\/[^/]+(.*)$/);
  return match ? `~${match[1]}` : path;
}

function pathBaseName(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

export function formatAgentLabel(
  session: SessionInfo | undefined,
  account: AccountInfo | undefined,
): string {
  if (account) {
    if (session?.model?.trim()) return `${session.model.trim()} · ${account.name}`;
    const label =
      account.agent === "claude"
        ? es.newSessionDialog.agents.claude
        : account.agent === "codex"
          ? es.newSessionDialog.agents.codex
          : es.newSessionDialog.agents.agy;
    return `${label} · ${account.name}`;
  }
  const first = session?.command[0] ?? "";
  const base = first.split("/").pop() ?? "";
  if (base === "claude" || base === "claude-agent-acp") {
    return es.newSessionDialog.agents.claude;
  }
  if (base === "codex" || base === "codex-acp") {
    return es.newSessionDialog.agents.codex;
  }
  if (base === "agy") {
    return es.newSessionDialog.agents.agy;
  }
  return session?.title || "chat";
}

export async function resumeAndSendChatPrompt(params: {
  text: string;
  onResumeInterrupted: () => Promise<string | undefined>;
  sendPrompt: (targetSessionId: string, text: string) => Promise<void>;
  onClearOldDraft: () => void;
}): Promise<boolean> {
  const newSessionId = await params.onResumeInterrupted();
  if (!newSessionId) return false;
  params.onClearOldDraft();
  await params.sendPrompt(newSessionId, params.text);
  return true;
}

export function canUndoTurnCheckpoint(
  checkpoint: CheckpointInfo | undefined,
  isTurnRunning: boolean,
): boolean {
  return Boolean(
    checkpoint && checkpoint.state === "ready" && checkpoint.files > 0 && !isTurnRunning,
  );
}

export function resolveFeedScrollAction(params: {
  wasPinned: boolean;
  timelineChanged: boolean;
  handoffsChanged: boolean;
  becameVisible: boolean;
  newPendingPermissionId: string | null;
}): { shouldScroll: boolean; nextPinned: boolean } {
  if (params.newPendingPermissionId !== null) {
    return { shouldScroll: true, nextPinned: true };
  }
  if (
    params.wasPinned &&
    (params.timelineChanged || params.handoffsChanged || params.becameVisible)
  ) {
    return { shouldScroll: true, nextPinned: true };
  }
  return { shouldScroll: false, nextPinned: params.wasPinned };
}

function toolStatusText(status: string): string {
  switch (status) {
    case "pending":
      return es.chat.toolStatus.pending;
    case "in_progress":
      return es.chat.toolStatus.in_progress;
    case "completed":
      return es.chat.toolStatus.completed;
    case "failed":
      return es.chat.toolStatus.failed;
    default:
      return es.chat.toolStatus.unknown;
  }
}

function renderToolIcon(item: Extract<ChatItem, { kind: "tool" }>) {
  if (item.status === "failed") {
    return <WarningCircle className="pas-chat-tool-error" size={14} weight="fill" aria-hidden="true" />;
  }
  const title = (item.title || "").trim();
  if (/^(Leer|Leyó|Leyeron|Read|Reading)\b/i.test(title)) {
    return <FileText className="pas-chat-tool-icon" size={14} aria-hidden="true" />;
  }
  if (/^(Buscar|Buscó|Buscado|Buscando|Search|Searched|Searching|Grep|Glob|Find)\b/i.test(title)) {
    return <MagnifyingGlass className="pas-chat-tool-icon" size={14} aria-hidden="true" />;
  }
  if (/^(Editó|Editando|Escribió|Escribiendo|Creó|Creando|Modificó|Modificando|Actualizó|Actualizando|Borró|Borrando|Eliminó|Eliminando|Edit|Editing|Write|Writing|Create|Creating|Modify|Modifying|Update|Updating|Patch|Patching|Delete|Deleting)\b/i.test(title)) {
    return <PencilSimple className="pas-chat-tool-icon" size={14} aria-hidden="true" />;
  }
  if (/^(Corrió|Ejecutó|Ejecutar|Corriendo|Ejecutando|Ran|Running|Run|flutter|cargo|npm|bash)\b/i.test(title)) {
    return <Terminal className="pas-chat-tool-icon" size={14} aria-hidden="true" />;
  }
  return <Wrench className="pas-chat-tool-icon" size={14} aria-hidden="true" />;
}

export function ToolRow({
  item,
  diffStats,
  onOpenFile,
  onOpenUrl,
  highlights,
  currentHitIndex,
}: {
  item: Extract<ChatItem, { kind: "tool" }>;
  diffStats?: { additions: number; deletions: number } | null;
  onOpenFile: (rawPath: string, line?: number) => void;
  onOpenUrl: (url: string) => void;
  highlights?: readonly ItemHighlightRange[];
  currentHitIndex?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const isRunningTool = item.status === "in_progress";
  const rawTitle = item.title || item.id;
  const cmdParts = splitActivityCommand(rawTitle);

  return (
    <div
      className={`pas-chat-tool${expanded ? " is-expanded" : ""}${isRunningTool ? " is-running" : ""}`}
      data-tool-id={item.id}
    >
      <div
        role="button"
        tabIndex={0}
        className="pas-chat-tool-head"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setExpanded((v) => !v);
          }
        }}
      >
        {renderToolIcon(item)}
        <span className="pas-chat-tool-title">
          {cmdParts ? (
            <>
              <span>
                <HighlightedText
                  text={cmdParts.prefix}
                  ranges={sliceHighlights(highlights, 0, cmdParts.prefix.length)}
                  currentHitIndex={currentHitIndex}
                />
              </span>
              <code className="pas-act-cmd">
                <HighlightedText
                  text={cmdParts.command}
                  ranges={sliceHighlights(
                    highlights,
                    cmdParts.prefix.length,
                    cmdParts.prefix.length + cmdParts.command.length,
                  )}
                  currentHitIndex={currentHitIndex}
                />
              </code>
              {cmdParts.suffix && (
                <span>
                  <HighlightedText
                    text={cmdParts.suffix}
                    ranges={sliceHighlights(
                      highlights,
                      cmdParts.prefix.length + cmdParts.command.length,
                      rawTitle.length,
                    )}
                    currentHitIndex={currentHitIndex}
                  />
                </span>
              )}
            </>
          ) : (
            <LinkedText
              text={rawTitle}
              onOpenFile={onOpenFile}
              onOpenUrl={onOpenUrl}
              highlights={highlights}
              currentHitIndex={currentHitIndex}
            />
          )}
        </span>
        {item.autoReviewed && (
          <span className="pas-chat-tool-reviewed">{es.chat.toolAutoReviewed}</span>
        )}
        {diffStats && (
          <>
            <span className="pas-plus">+{diffStats.additions}</span>
            <span className="pas-minus">−{diffStats.deletions}</span>
          </>
        )}
        {isRunningTool && <span className="pas-chat-spin" aria-hidden="true" />}
        <span className={`pas-chat-tool-status${item.status === "failed" ? " is-err" : item.status === "completed" ? " is-ok" : ""}`}>
          {toolStatusText(item.status)}
        </span>
        {expanded && <CaretDown className="pas-chat-tool-chev" size={13} aria-hidden="true" />}
      </div>
      {expanded && <div className="pas-chat-tool-body-wrap">
        <div className="pas-chat-tool-body">
          <span>{es.chat.toolIdLabel}: <code>{item.id}</code></span>
          <span>{es.chat.toolStatusLabel}: <code>{item.status}</code></span>
        </div>
      </div>}
    </div>
  );
}

/** Razonamiento del agente: abierto mientras lo escribe, plegado después. */
export function ThoughtRow({
  item,
  live,
  onOpenFile,
  onOpenUrl,
}: {
  item: Extract<ChatItem, { kind: "thought" }>;
  live: boolean;
  onOpenFile: (rawPath: string, line?: number) => void;
  onOpenUrl: (url: string) => void;
}) {
  const [choice, setChoice] = useState<boolean | null>(null);
  const expanded = choice ?? live;
  return (
    <div className="pas-chat-activity-summary pas-chat-thought">
      <button
        type="button"
        aria-expanded={expanded}
        className="pas-chat-activity-toggle"
        onClick={() => setChoice(!expanded)}
      >
        {expanded ? <CaretDown size={11} aria-hidden="true" /> : <CaretRight size={11} aria-hidden="true" />}
        <span>{es.chat.reasoning}</span>
      </button>
      {expanded && (
        <div className="pas-chat-thought-body">
          <ChatMarkdown text={item.text} onOpenFile={onOpenFile} onOpenUrl={onOpenUrl} />
        </div>
      )}
    </div>
  );
}

/** Última línea del turno en curso: dice que el agente sigue y hace cuánto. */
export function TurnActivity({ turn, clock }: { turn: Turn; clock: string }) {
  const last = turn.items[turn.items.length - 1];
  const working =
    turn.tools.some((tool) => tool.status === "in_progress") ||
    (last?.kind === "agent" && last.streaming);
  return (
    <div className="pas-chat-working" data-testid="chat-working">
      <span className="pas-chat-spin" aria-hidden="true" />
      <span role="status">{working ? es.chat.working : es.chat.thinking}</span>
      <span>{clock}</span>
    </div>
  );
}

function ActivitySummary({
  tools,
  diffs,
  onOpenFile,
  onOpenUrl,
  highlightsByKey,
  currentHitIndex,
}: {
  tools: Extract<ChatItem, { kind: "tool" }>[];
  diffs: Extract<ChatItem, { kind: "diff" }>[];
  onOpenFile: (rawPath: string, line?: number) => void;
  onOpenUrl: (url: string) => void;
  highlightsByKey?: ReadonlyMap<string, ItemHighlightRange[]>;
  currentHitIndex?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const summary = summarizeTurnActivity(tools, diffs);
  if (!summary) return null;
  return (
    <div className="pas-chat-activity-summary">
      <button
        type="button"
        aria-expanded={expanded}
        className="pas-chat-activity-toggle"
        onClick={() => setExpanded((value) => !value)}
      >
        <CaretRight size={11} aria-hidden="true" />
        <span>{summary}</span>
      </button>
      {expanded && (
        <div className="pas-chat-activity-details">
          {tools.map((tool) => (
            <ToolRow
              key={tool.key}
              item={tool}
              diffStats={matchToolDiffStats(tool.title || "", diffs)}
              onOpenFile={onOpenFile}
              onOpenUrl={onOpenUrl}
              highlights={highlightsByKey?.get(tool.key)}
              currentHitIndex={currentHitIndex}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function DiffCard({
  item,
  onOpenFile,
}: {
  item: Extract<ChatItem, { kind: "diff" }>;
  onOpenFile: (rawPath: string, line?: number) => void;
}) {
  const firstLine = extractFirstDiffLine(item.unified);
  const lines = item.unified
    .split("\n")
    .filter(
      (line, idx, arr) =>
        !(idx === arr.length - 1 && line === "") &&
        !line.startsWith("--- ") &&
        !line.startsWith("+++ "),
    );

  return (
    <div className="pas-chat-diff" data-diff-path={item.path}>
      <div className="pas-chat-diff-head">
        <button
          type="button"
          className="pas-chat-diff-path pas-lnkp"
          onClick={() => onOpenFile(item.path, firstLine)}
        >
          {item.path}
        </button>
        <span className="pas-chat-diff-stats">
          +{item.additions} −{item.deletions}
        </span>
      </div>
      <div className="pas-chat-diff-body">
        {lines.map((line, i) => {
          const kindClass = line.startsWith("+")
            ? " is-add"
            : line.startsWith("-")
              ? " is-del"
              : line.startsWith("@@")
                ? " is-hunk"
                : "";
          return (
            <div key={i} className={`pas-chat-diff-line${kindClass}`}>
              {line}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function PermissionCard({
  item,
  busy,
  onResolve,
}: {
  item: Extract<ChatItem, { kind: "permission" }>;
  busy: boolean;
  onResolve: (requestId: string, choice: PermissionChoice) => void;
}) {
  const resolved = item.resolution !== null;

  return (
    <div
      className={`pas-chat-perm${resolved ? " is-resolved" : ""}`}
      data-permission-id={item.requestId}
      data-resolution={item.resolution ?? "pending"}
    >
      <div className="pas-chat-perm-head">
        {!resolved && <Hand size={16} className="pas-perm-hand" aria-hidden="true" />}
        <span className="pas-chat-perm-title">{item.title}</span>
      </div>
      {item.detail && <div className="pas-chat-mono pas-perm-command"><code>{item.detail}</code></div>}
      {resolved && item.resolution ? (
        <div className="pas-chat-perm-status">
          <Check size={12} weight="bold" />
          <span>{es.chat.permissionResolved[item.resolution]}</span>
        </div>
      ) : (
        <div className="pas-chat-perm-actions">
          <button
            type="button"
            className="pas-btn pas-btn-sm is-primary"
            disabled={busy}
            onClick={() => onResolve(item.requestId, "allow")}
          >
            {es.chat.permissionAllow}
          </button>
          <button
            type="button"
            className="pas-btn pas-btn-sm"
            disabled={busy}
            onClick={() => onResolve(item.requestId, "allow_session")}
          >
            {es.chat.permissionAllowSession}
          </button>
          <button
            type="button"
            className="pas-btn pas-btn-sm"
            disabled={busy}
            onClick={() => onResolve(item.requestId, "deny")}
          >
            {es.chat.permissionDeny}
          </button>
        </div>
      )}
    </div>
  );
}

export function TaskCard({
  turn,
  isTurnRunning,
  turnClock,
  workOpen = false,
  animateReveal = false,
  onToggleWork,
  checkpoint,
  onUndoCheckpoint,
  onOpenFile,
  onOpenUrl,
  findHighlightsByKey,
  findCurrent,
}: {
  turn: Turn;
  isTurnRunning: boolean;
  turnClock: string | null;
  workOpen?: boolean;
  animateReveal?: boolean;
  onToggleWork?: () => void;
  checkpoint?: CheckpointInfo;
  onUndoCheckpoint?: (checkpoint: CheckpointInfo) => void;
  onOpenFile: (rawPath: string, line?: number) => void;
  onOpenUrl: (url: string) => void;
  findHighlightsByKey?: ReadonlyMap<string, ItemHighlightRange[]>;
  findCurrent?: number;
}) {
  const [showDiff, setShowDiff] = useState(false);

  const { hidden, answerKey } = splitTurnWork(turn);
  const showFoldToggle = !isTurnRunning && hidden.length > 0;
  const effectiveOpen = isTurnRunning || !showFoldToggle || workOpen;
  const showReveal = !isTurnRunning && showFoldToggle && effectiveOpen && animateReveal;

  const plan = turn.plan;
  const doneCount = plan?.filter((entry) => entry.status === "completed").length ?? 0;
  const totalCount = plan?.length ?? 0;
  const hasDiffs = turn.diffs.length > 0;
  const totals = hasDiffs ? diffTotals(turn.diffs) : null;
  const canUndo = Boolean(checkpoint && canUndoTurnCheckpoint(checkpoint, isTurnRunning) && onUndoCheckpoint);
  const showTurnEnd = !isTurnRunning && (hasDiffs || canUndo);
  const hiddenTools = turn.tools.filter((tool) => /^(Leyó|Leyeron|Read|Reading|Buscó|Buscando|Buscado|Searched|Searching)(?:\s|$)/i.test(tool.title.trim()));
  const fileStats = new Map<string, { additions: number; deletions: number; diff: Extract<ChatItem, { kind: "diff" }> }>();
  for (const diff of turn.diffs) {
    const current = fileStats.get(diff.path);
    fileStats.set(diff.path, {
      additions: (current?.additions ?? 0) + diff.additions,
      deletions: (current?.deletions ?? 0) + diff.deletions,
      diff: current?.diff ?? diff,
    });
  }
  let renderedActivitySummary = false;
  const renderedFiles = new Set<string>();
  let renderedPlan = false;

  const renderedBlocks: import("react").ReactNode[] = [];
  let toolBuffer: import("react").ReactNode[] = [];
  let toolGroupKey = "";

  const flushTools = () => {
    if (toolBuffer.length === 0) return;
    renderedBlocks.push(
      <div key={`tools-${toolGroupKey}`} className="pas-chat-tools-group">
        {toolBuffer}
      </div>,
    );
    toolBuffer = [];
    toolGroupKey = "";
  };

  for (const item of turn.items) {
    if (item.kind === "plan") {
      flushTools();
      if (!effectiveOpen || renderedPlan || !plan) continue;
      renderedPlan = true;
      renderedBlocks.push(
        <div key={item.key} className="pas-todo-card">
          <div className="pas-todo-head"><span>{es.chat.todosTitle}</span><span>{es.chat.todosProgress(doneCount, totalCount)}</span></div>
          {plan.map((entry, idx) => <div key={idx} className={`pas-todo-row${entry.status === "completed" ? " is-done" : ""}`}>
            {entry.status === "completed" ? <Check size={14} weight="bold" className="pas-todo-ck" aria-hidden="true" /> : entry.status === "in_progress" ? <span className="pas-chat-spin" aria-hidden="true" /> : <span className="pas-todo-em" aria-hidden="true" />}
            <span className="pas-todo-text">{entry.content}</span>
          </div>)}
        </div>,
      );
      continue;
    }
    if (item.kind === "agent") {
      flushTools();
      const isAnswer = item.key === answerKey;
      if (!effectiveOpen && !isAnswer) continue;
      renderedBlocks.push(
        <div key={item.key} className={`pas-chat-ai${item.streaming ? " is-streaming" : ""}${isAnswer ? " is-turn-answer" : ""}`}>
          <ChatMarkdown text={item.text} onOpenFile={onOpenFile} onOpenUrl={onOpenUrl} highlights={findHighlightsByKey?.get(item.key)} currentHitIndex={findCurrent} />
        </div>,
      );
      continue;
    }
    if (item.kind === "thought") {
      flushTools();
      if (!effectiveOpen) continue;
      renderedBlocks.push(
        <ThoughtRow key={item.key} item={item} live={isTurnRunning && item.streaming} onOpenFile={onOpenFile} onOpenUrl={onOpenUrl} />,
      );
      continue;
    }
    if (item.kind === "tool") {
      if (!effectiveOpen) continue;
      const isHidden = hiddenTools.includes(item);
      if (isHidden) {
        flushTools();
        if (renderedActivitySummary) continue;
        renderedActivitySummary = true;
        renderedBlocks.push(
          <ActivitySummary key={`summary-${item.key}`} tools={hiddenTools} diffs={[]} onOpenFile={onOpenFile} onOpenUrl={onOpenUrl} highlightsByKey={findHighlightsByKey} currentHitIndex={findCurrent} />,
        );
        continue;
      }
      if (matchToolDiffStats(item.title || "", turn.diffs)) continue;
      if (!toolGroupKey) toolGroupKey = item.key;
      toolBuffer.push(
        <ToolRow key={item.key} item={item} onOpenFile={onOpenFile} onOpenUrl={onOpenUrl} highlights={findHighlightsByKey?.get(item.key)} currentHitIndex={findCurrent} />,
      );
      continue;
    }
    if (item.kind === "diff") {
      flushTools();
      if (!effectiveOpen || renderedFiles.has(item.path)) continue;
      renderedFiles.add(item.path);
      const stats = fileStats.get(item.path)!;
      renderedBlocks.push(
        <div key={item.key} className="pas-chat-file-row"><FileText size={14} aria-hidden="true" /><button type="button" className="pas-chat-diff-path pas-lnkp" onClick={() => onOpenFile(item.path, extractFirstDiffLine(stats.diff.unified))}>{item.path}</button><span className="pas-spacer" /><span className="pas-plus">+{stats.additions}</span><span className="pas-minus">−{stats.deletions}</span></div>,
      );
    }
  }
  flushTools();

  return (
    <div
      className={`pas-chat-thread-work${showReveal ? " is-work-revealed" : ""}`}
      data-turn-index={turn.index}
    >
      {showFoldToggle && (
        <button
          type="button"
          className="pas-chat-work-toggle"
          data-testid="turn-work-toggle"
          aria-expanded={effectiveOpen}
          onClick={onToggleWork}
        >
          <span>{es.chat.turnWorked(turnClock)}</span>
          {effectiveOpen ? <CaretDown size={11} aria-hidden="true" /> : <CaretRight size={11} aria-hidden="true" />}
        </button>
      )}
      {renderedBlocks}
      {showTurnEnd && (
        <div className="pas-chat-turn-end">
          {totals && (
            <>
              <FileText size={14} aria-hidden="true" />
              <span>
                {es.chat.turnFilesCount(totals.files)}{" "}
                <b className="pas-plus">+{totals.added}</b>{" "}
                <b className="pas-minus">−{totals.removed}</b>
              </span>
            </>
          )}
          <span className="pas-spacer" />
          {canUndo && checkpoint && onUndoCheckpoint && (
            <button type="button" className="pas-chat-undo-turn" onClick={() => onUndoCheckpoint(checkpoint)}>
              {es.chat.undoTurn}
            </button>
          )}
          {hasDiffs && (
            <button type="button" className="pas-chat-view-changes" aria-expanded={showDiff} onClick={() => setShowDiff((value) => !value)}>
              {showDiff ? es.chat.hideChanges : es.chat.viewChanges}
            </button>
          )}
        </div>
      )}
      {showDiff && <div className="pas-task-diffs">{Array.from(fileStats.values()).map(({ diff }) => <DiffCard key={diff.key} item={diff} onOpenFile={onOpenFile} />)}</div>}
    </div>
  );
}

function VisualCard({
  sessionId,
  file,
  onOpenExternal,
}: {
  sessionId: string;
  file: string;
  onOpenExternal: (file: string) => void;
}) {
  const [srcDoc, setSrcDoc] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    void api
      .chatReadVisual(sessionId, file)
      .then((html) => {
        if (!cancelled) {
          setSrcDoc(buildVisualSrcDoc(html));
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, file]);

  return (
    <div className="pas-chat-vis" data-visual-file={file}>
      <div className="pas-chat-vis-head">
        <span className="pas-chat-vis-name">{file}</span>
        <span className="pas-spacer" />
        <button
          type="button"
          className="pas-chat-link"
          onClick={() => onOpenExternal(file)}
        >
          <ArrowSquareOut size={12} />
          <span>{es.chat.openInBrowser}</span>
        </button>
      </div>
      {loadError ? (
        <div className="pas-chat-vis-placeholder">
          {es.chat.visualError} {loadError}
        </div>
      ) : srcDoc === null ? (
        <div className="pas-chat-vis-placeholder">{es.chat.visualLoading}</div>
      ) : (
        <iframe
          className="pas-chat-vis-frame"
          sandbox="allow-scripts"
          srcDoc={srcDoc}
          title={file}
        />
      )}
    </div>
  );
}

export function ChatPane({
  sessionId,
  session,
  account,
  worktreeStatus,
  placePorts,
  isFocused,
  isVisible,
  focusTick,
  onFocus,
  onSplit,
  onNewSessionForProjectId,
  onMoveToNewTab,
  onClose,
  onOpenInTerminal,
  onOpenPath,
  onOpenUrl,
  onCopyPath,
  onRemoveExited,
  onReopen,
  onResumeInterrupted,
  onRemoveWorktree,
  onMergeAndRemoveWorktree,
  onOpenQuickTerminal,
  allSessions = [],
  accountsById,
  chatBySession,
  projects = [],
  onSwitchToSession,
  onSchedule,
  pendingFind,
  onConsumePendingFind,
  fromTerminal = false,
  sshHost,
  onConnectSshHost,
  onDisconnectSshHost,
  onOpenSshHostSettings,
  quotasByAccountId,
  autoSwitchAccount = false,
  accountSwitchPending = null,
  accountSwitchDone = null,
  accountSwitchFailed = null,
  switchingAccount = false,
  onSwitchAccount,
  onCancelAutoSwitch,
  onDismissAccountSwitchDone,
}: ChatPaneProps) {
  const [timeline, setTimeline] = useState<ChatTimelineState>(() =>
    createInitialChatState(),
  );
  const [draft, setDraft] = useState(() => getComposerDraft(sessionId));
  const [changesOpen, setChangesOpen] = useState(false);
  const [changesScope, setChangesScope] = useState<DiffScope>({
    kind: "uncommitted",
  });
  const [changesTurnLabel, setChangesTurnLabel] = useState<string | undefined>(
    undefined,
  );
  const [scheduledAt, setScheduledAt] = useState<number | undefined>();
  const [scheduledOpen, setScheduledOpen] = useState(false);
  const [scheduledItems, setScheduledItems] = useState<import("../api/pas").ScheduledItem[]>([]);
  const [sendToOpen, setSendToOpen] = useState(false);
  const [handoffTargets, setHandoffTargets] = useState<import("../api/pas").HandoffTarget[]>([]);
  const refreshScheduled = useCallback(() => { void api.scheduledList(sessionId).then(setScheduledItems).catch(() => setScheduledItems([])); }, [sessionId]);
  useEffect(() => { refreshScheduled(); let stop: (() => void) | undefined; void api.onScheduledChanged(() => refreshScheduled()).then((fn) => { stop = fn; }); return () => stop?.(); }, [refreshScheduled]);
  useEffect(() => {
    const handler = (event: globalThis.KeyboardEvent) => {
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "e") {
        event.preventDefault();
        onSchedule?.(undefined);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onSchedule]);
  const [queuedPrompt, setQueuedPrompt] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [terminalCmd, setTerminalCmd] = useState<string[] | null>(null);
  const [openingTerminal, setOpeningTerminal] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<
    "closing" | WorktreeStripBusy
  >(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [projectName, setProjectName] = useState<string | null>(null);
  const [waitingCount, setWaitingCount] = useState(0);
  const [headerMenu, setHeaderMenu] = useState<{ left: number; top: number } | null>(null);
  const [checkpoints, setCheckpoints] = useState<CheckpointInfo[]>([]);
  const [redoSeq, setRedoSeq] = useState<number | null>(null);
  const [pendingNoteSeq, setPendingNoteSeq] = useState<number | null>(null);
  const [undoDialog, setUndoDialog] = useState<{
    seq: number;
    plan: CheckpointRestorePlan;
    isRedo: boolean;
  } | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const [undoError, setUndoError] = useState<string | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findWho, setFindWho] = useState<ChatFindWho>("any");
  const [findCurrent, setFindCurrent] = useState(0);
  const [findFocusTick, setFindFocusTick] = useState(0);
  const [findSearching, setFindSearching] = useState(false);
  const [optimisticChatOptions, setOptimisticChatOptions] = useState<ChatOptions | null>(null);

  useEffect(() => {
    setOptimisticChatOptions(null);
  }, [sessionId, session?.chat_options]);

  const effectiveChatOptions = optimisticChatOptions ?? session?.chat_options ?? null;

  const feedRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const programmaticScrollRef = useRef(false);
  const lastScrolledPermIdRef = useRef<string | null>(null);
  const prevTimelineSeqRef = useRef(0);
  const prevTimelineLenRef = useRef(0);
  const prevHandoffsLenRef = useRef(0);
  const prevVisibleRef = useRef(isVisible && !changesOpen);
  const pendingTargetItemIdRef = useRef<number | null>(null);
  const lastPendingFindSeqRef = useRef<number>(0);
  const [workChoiceByTurn, setWorkChoiceByTurn] = useState<ReadonlyMap<number, boolean>>(() => new Map());
  const [keptOpenTurns, setKeptOpenTurns] = useState<ReadonlySet<number>>(() => new Set());
  const [manuallyExpandedTurns, setManuallyExpandedTurns] = useState<ReadonlySet<number>>(() => new Set());
  const [trackedRunningTurn, setTrackedRunningTurn] = useState<number | null>(null);
  const pendingCompensateTurnsRef = useRef<number[]>([]);
  const lastOpenedFindArrivalRef = useRef<string | null>(null);
  const pendingScrollToFindArrivalRef = useRef<string | null>(null);
  const recalcPinnedAfterToggleRef = useRef(false);

  useEffect(() => {
    if (
      !pendingFind ||
      pendingFind.sessionId !== sessionId ||
      pendingFind.seq === lastPendingFindSeqRef.current
    ) {
      return;
    }
    lastPendingFindSeqRef.current = pendingFind.seq;
    pendingTargetItemIdRef.current = pendingFind.itemId;
    setFindWho("any");
    setFindQuery(pendingFind.query);
    setFindCurrent(0);
    setFindOpen(true);
    setFindFocusTick((n) => n + 1);
    onConsumePendingFind?.();
  }, [pendingFind, sessionId, onConsumePendingFind]);

  useEffect(() => {
    if (!isVisible || !isFocused) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFindOpen(true);
        setFindFocusTick((n) => n + 1);
      } else if (e.key === "Escape" && findOpen) {
        e.preventDefault();
        setFindOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [findOpen, isVisible, isFocused]);

  const findMatches = useMemo(
    () =>
      findOpen
        ? collectChatMatches(timeline.items, findQuery, findWho)
        : { occurrences: [], byItemKey: new Map<string, ItemHighlightRange[]>() },
    [findOpen, timeline.items, findQuery, findWho],
  );
  const findCount = findMatches.occurrences.length;

  useEffect(() => {
    const q = findQuery.trim();
    if (!findOpen || !q) {
      setFindSearching(false);
      setFindCurrent(0);
      return;
    }
    let cancelled = false;
    setFindSearching(true);
    void api
      .chatSearch(sessionId, q, findWho)
      .then(() => {
        if (!cancelled) setFindSearching(false);
      })
      .catch(() => {
        if (!cancelled) setFindSearching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [findOpen, findQuery, findWho, sessionId]);

  useEffect(() => {
    if (!findOpen) return;
    if (pendingTargetItemIdRef.current !== null && findMatches.occurrences.length > 0) {
      const targetIdx = findHitIndexForEventId(
        timeline.items,
        findMatches.occurrences,
        pendingTargetItemIdRef.current,
      );
      pendingTargetItemIdRef.current = null;
      setFindCurrent(targetIdx);
      return;
    }
    setFindCurrent((prev) => {
      if (findCount === 0) return 0;
      return Math.min(prev, findCount - 1);
    });
  }, [findOpen, findCount, findMatches.occurrences, timeline.items]);

  useEffect(() => {
    if (!findOpen || findCount === 0) return;
    const el = feedRef.current?.querySelector<HTMLElement>("mark.pas-find-hit.is-current");
    if (el) {
      pendingScrollToFindArrivalRef.current = null;
      pinnedToBottomRef.current = false;
      el.scrollIntoView({ block: "center" });
    }
  }, [findOpen, findCount, findCurrent, findQuery, findWho]);

  useEffect(() => {
    if (!findOpen || !pendingScrollToFindArrivalRef.current) return;
    const el = feedRef.current?.querySelector<HTMLElement>("mark.pas-find-hit.is-current");
    if (el) {
      pendingScrollToFindArrivalRef.current = null;
      pinnedToBottomRef.current = false;
      el.scrollIntoView({ block: "center" });
    }
  }, [findOpen, workChoiceByTurn]);

  const stateKind = session?.state.state ?? "idle";
  const isWaitingPermission =
    stateKind === "waiting" ||
    timeline.items.some((item) => item.kind === "permission" && item.resolution === null);
  const isRunning = stateKind === "running" || stateKind === "waiting";
  const isConnecting = isChatConnecting(session?.state, timeline.items);
  const isExited = stateKind === "exited";
  const isInterrupted = stateKind === "interrupted";
  const exitedCode =
    session?.state.state === "exited" ? session.state.code : null;
  const activeWorktree =
    session?.worktree && session.worktree.state !== "removed"
      ? session.worktree
      : null;
  const sessionFolder = session?.worktree?.path ?? session?.cwd ?? "";
  const agentLogoKind = resolveAgentLogoKind(session, account);
  const agentShortName =
    agentLogoKind === "claude"
      ? "Claude"
      : agentLogoKind === "codex"
        ? "Codex"
        : agentLogoKind === "antigravity"
          ? "Antigravity"
          : session?.title || es.chat.commandFallback;
  const agentLabel = formatAgentLabel(session, account);
  const resolvedProject =
    projects.find((p) => p.id === session?.project_id)?.name ||
    projectName ||
    (session?.cwd ? pathBaseName(session.cwd) : "");
  const sessionBranch = resolveSessionBranch(session);
  const stateChangedAt = session ? sessionChangedAtMs(session) : nowMs;
  const turns = groupTurns(timeline.items);
  const childHandoffs = useMemo(
    () => selectChildHandoffs(allSessions, sessionId),
    [allSessions, sessionId],
  );
  const hasRunningHandoff = childHandoffs.some((c) => c.state.state === "running");
  const timelineEntries = interleaveTurnsAndHandoffs(turns, childHandoffs);
  const lastTurnIndex = turns.length > 0 ? turns[turns.length - 1].index : null;

  const currentFindOcc = findOpen ? findMatches.occurrences[findCurrent] ?? null : null;
  const currentFindTurnIndex = currentFindOcc
    ? findTurnIndexForItemKey(turns, currentFindOcc.itemKey)
    : null;
  const findArrivalKey =
    findOpen && currentFindOcc
      ? `${findQuery}\0${findWho}\0${currentFindOcc.id}`
      : null;

  // Ajuste de estado durante el render: si el turno terminó (o avanzó a uno en cola)
  // mientras el usuario leía más arriba, queda abierto sin ningún commit plegado ni remontaje.
  const { nextRunningTurn, keepOpenTurn } = findFinishedTurnToKeepOpen({
    prevRunningTurn: trackedRunningTurn,
    running: isRunning,
    lastTurnIndex,
    pinnedToBottom: pinnedToBottomRef.current,
  });
  let effectiveKeptOpenTurns = keptOpenTurns;
  if (keepOpenTurn !== null && !keptOpenTurns.has(keepOpenTurn)) {
    const next = new Set(keptOpenTurns);
    next.add(keepOpenTurn);
    effectiveKeptOpenTurns = next;
    pendingCompensateTurnsRef.current.push(keepOpenTurn);
    setKeptOpenTurns(next);
  }
  if (nextRunningTurn !== trackedRunningTurn) {
    setTrackedRunningTurn(nextRunningTurn);
  }

  useLayoutEffect(() => {
    if (!findArrivalKey) {
      lastOpenedFindArrivalRef.current = null;
      pendingScrollToFindArrivalRef.current = null;
      return;
    }
    if (
      !shouldOpenTurnForFindArrival({
        findArrivalKey,
        lastOpenedKey: lastOpenedFindArrivalRef.current,
      })
    ) {
      return;
    }
    lastOpenedFindArrivalRef.current = findArrivalKey;
    if (!currentFindOcc || currentFindTurnIndex === null) return;
    const targetTurn = turns.find((t) => t.index === currentFindTurnIndex);
    if (!targetTurn) return;
    const { hidden } = splitTurnWork(targetTurn);
    if (!hidden.some((i) => i.key === currentFindOcc.itemKey)) return;
    pendingScrollToFindArrivalRef.current = findArrivalKey;
    setWorkChoiceByTurn((prev) => {
      if (prev.get(currentFindTurnIndex) === true) return prev;
      const next = new Map(prev);
      next.set(currentFindTurnIndex, true);
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findArrivalKey]);

  useLayoutEffect(() => {
    const turnIndices = pendingCompensateTurnsRef.current;
    if (turnIndices.length === 0) return;
    pendingCompensateTurnsRef.current = [];
    const feed = feedRef.current;
    if (!feed || pinnedToBottomRef.current) return;
    let totalOffset = 0;
    for (const turnIdx of turnIndices) {
      const workEl = feed.querySelector<HTMLElement>(
        `.pas-chat-thread-work[data-turn-index="${turnIdx}"]`,
      );
      const toggleEl = workEl?.querySelector<HTMLElement>('[data-testid="turn-work-toggle"]');
      if (!workEl || !toggleEl) continue;
      const toggleRect = toggleEl.getBoundingClientRect();
      const nextSibling = toggleEl.nextElementSibling as HTMLElement | null;
      const nextRect = nextSibling?.getBoundingClientRect() ?? null;
      const styles = window.getComputedStyle(workEl);
      const rowGap = Number.parseFloat(styles.rowGap || styles.gap || "0") || 0;
      totalOffset += measureInsertedToggleOffset(
        toggleRect.top,
        nextRect ? nextRect.top : null,
        toggleRect.height,
        rowGap,
      );
    }
    if (totalOffset > 0) {
      programmaticScrollRef.current = true;
      feed.scrollTop += totalOffset;
      window.requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    }
  });

  useEffect(() => {
    if (!recalcPinnedAfterToggleRef.current) return;
    recalcPinnedAfterToggleRef.current = false;
    const frame = window.requestAnimationFrame(() => {
      const el = feedRef.current;
      if (!el || el.clientHeight === 0) return;
      pinnedToBottomRef.current =
        el.scrollHeight - el.scrollTop - el.clientHeight < 36;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [workChoiceByTurn]);

  const handleToggleTurnWork = useCallback((turnIndex: number, currentlyOpen: boolean) => {
    // Evita que ResizeObserver/MutationObserver baje el hilo durante el layout del toggle;
    // luego se recalcula pinnedToBottomRef con la posición real.
    pinnedToBottomRef.current = false;
    recalcPinnedAfterToggleRef.current = true;
    const nextOpen = !currentlyOpen;
    setWorkChoiceByTurn((prev) => {
      const next = new Map(prev);
      next.set(turnIndex, nextOpen);
      return next;
    });
    setManuallyExpandedTurns((prev) => {
      const next = new Set(prev);
      if (nextOpen) next.add(turnIndex);
      else next.delete(turnIndex);
      return next;
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    const projectId = session?.project_id;
    if (!projectId) {
      setProjectName(null);
      return;
    }
    void api
      .listProjects()
      .then((projects) => {
        if (cancelled) return;
        const found = projects.find((p) => p.id === projectId);
        setProjectName(found?.name ?? null);
      })
      .catch(() => {
        if (!cancelled) setProjectName(null);
      });
    return () => {
      cancelled = true;
    };
  }, [session?.project_id]);

  useEffect(() => {
    let disposed = false;
    const states = new Map<string, string>();
    const recompute = () => {
      let count = 0;
      for (const st of states.values()) {
        if (st === "waiting") count += 1;
      }
      setWaitingCount(count);
    };

    void api
      .listSessions()
      .then((list) => {
        if (disposed) return;
        for (const s of list) states.set(s.id, s.state.state);
        recompute();
      })
      .catch(() => {});

    let unState: (() => void) | null = null;
    let unCreated: (() => void) | null = null;
    let unRemoved: (() => void) | null = null;
    void (async () => {
      unState = await api.onState((ev) => {
        if (disposed) return;
        states.set(ev.id, ev.state.state);
        recompute();
      });
      unCreated = await api.onCreated((ev) => {
        if (disposed) return;
        states.set(ev.info.id, ev.info.state.state);
        recompute();
      });
      unRemoved = await api.onRemoved((ev) => {
        if (disposed) return;
        states.delete(ev.id);
        recompute();
      });
    })();

    return () => {
      disposed = true;
      unState?.();
      unCreated?.();
      unRemoved?.();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadCheckpoints = async () => {
      try {
        const list = await api.checkpointList(sessionId);
        if (!cancelled) setCheckpoints(list);
      } catch {
        // Checkpoints are optional; ignore if session has no repo.
      }
    };
    void loadCheckpoints();
    let unCp: (() => void) | null = null;
    void api
      .onCheckpointChanged((ev) => {
        if (!cancelled && ev.session_id === sessionId) {
          void loadCheckpoints();
        }
      })
      .then((unlisten) => {
        if (cancelled) unlisten();
        else unCp = unlisten;
      });
    return () => {
      cancelled = true;
      unCp?.();
    };
  }, [sessionId]);

  useEffect(() => {
    if (!isRunning && !hasRunningHandoff) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isRunning, hasRunningHandoff]);

  async function handleOpenFile(rawPath: string, line?: number) {
    if (!sessionFolder) return;
    try {
      const check = await api.openExists(sessionFolder, rawPath);
      if (check.exists && check.resolved) {
        onOpenPath(check.resolved, "editor", line ?? null);
      } else {
        onOpenPath(rawPath, "editor", line ?? null);
      }
    } catch {
      onOpenPath(rawPath, "editor", line ?? null);
    }
  }

  useEffect(() => {
    let disposed = false;
    let hydrated = false;
    const buffered: ChatEvent[] = [];

    setTimeline(createInitialChatState());
    setWorkChoiceByTurn(new Map());
    setKeptOpenTurns(new Set());
    setManuallyExpandedTurns(new Set());
    setTrackedRunningTurn(null);
    pendingCompensateTurnsRef.current = [];
    lastOpenedFindArrivalRef.current = null;
    pendingScrollToFindArrivalRef.current = null;
    setLocalError(null);
    pinnedToBottomRef.current = true;
    lastScrolledPermIdRef.current = null;

    let unlistenChat: (() => void) | null = null;
    let unlistenConn: (() => void) | null = null;

    const loadHistory = async (mergeBuffered: boolean) => {
      try {
        const history = await api.chatHistory(sessionId);
        if (disposed) return;
        const extra = mergeBuffered ? buffered.splice(0, buffered.length) : [];
        hydrated = true;
        setTimeline(hydrateChatHistory(history, extra));
      } catch {
        if (!disposed) {
          hydrated = true;
        }
      }
    };

    void (async () => {
      unlistenChat = await api.onChatEvent((ev) => {
        if (disposed || ev.id !== sessionId) return;
        if (!hydrated) {
          buffered.push(ev.event);
          return;
        }
        setTimeline((prev) => reduceChatEvent(prev, ev.event, Date.now()));
      });

      unlistenConn = await api.onConnection((status) => {
        if (disposed || status !== "connected") return;
        void loadHistory(false);
      });

      if (disposed) return;

      try {
        await api.subscribe(sessionId);
      } catch {
        // Bridge re-suscribirá al reconectar.
      }

      if (disposed) return;
      await loadHistory(true);
    })();

    return () => {
      disposed = true;
      unlistenChat?.();
      unlistenConn?.();
      void api.unsubscribe(sessionId).catch(() => {});
    };
  }, [sessionId]);

  useEffect(() => {
    let cancelled = false;
    void api
      .chatTerminalCommand(sessionId)
      .then((cmd) => {
        if (!cancelled) {
          setTerminalCmd(cmd && cmd.length > 0 ? cmd : null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTerminalCmd(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, stateKind]);

  const latestPendingPermissionId = useMemo(() => {
    for (let i = timeline.items.length - 1; i >= 0; i -= 1) {
      const item = timeline.items[i];
      if (item.kind === "permission" && item.resolution === null) {
        return item.requestId;
      }
    }
    return null;
  }, [timeline.items]);

  const scrollFeedToBottom = useCallback((ensurePermissionVisible: boolean) => {
    const el = feedRef.current;
    if (!el) return;
    programmaticScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    if (ensurePermissionVisible) {
      const pendingCards = el.querySelectorAll<HTMLElement>(
        ".pas-chat-perm:not(.is-resolved)",
      );
      const lastPerm = pendingCards[pendingCards.length - 1];
      if (lastPerm) {
        const elRect = el.getBoundingClientRect();
        const permRect = lastPerm.getBoundingClientRect();
        if (permRect.bottom > elRect.bottom) {
          lastPerm.scrollIntoView({ block: "end" });
        }
      }
    }
    window.requestAnimationFrame(() => {
      const cur = feedRef.current;
      if (!cur) {
        programmaticScrollRef.current = false;
        return;
      }
      if (pinnedToBottomRef.current) {
        cur.scrollTop = cur.scrollHeight;
        if (ensurePermissionVisible) {
          const pendingCards = cur.querySelectorAll<HTMLElement>(
            ".pas-chat-perm:not(.is-resolved)",
          );
          const lastPerm = pendingCards[pendingCards.length - 1];
          if (lastPerm) {
            const elRect = cur.getBoundingClientRect();
            const permRect = lastPerm.getBoundingClientRect();
            if (permRect.bottom > elRect.bottom) {
              lastPerm.scrollIntoView({ block: "end" });
            }
          }
        }
      }
      programmaticScrollRef.current = false;
    });
  }, []);

  useLayoutEffect(() => {
    const isCurrentlyVisible = isVisible && !changesOpen;
    const timelineChanged =
      timeline.seq !== prevTimelineSeqRef.current ||
      timeline.items.length !== prevTimelineLenRef.current;
    const handoffsChanged = childHandoffs.length !== prevHandoffsLenRef.current;
    const becameVisible = isCurrentlyVisible && !prevVisibleRef.current;
    const newPendingPermissionId =
      latestPendingPermissionId &&
      latestPendingPermissionId !== lastScrolledPermIdRef.current
        ? latestPendingPermissionId
        : null;

    prevTimelineSeqRef.current = timeline.seq;
    prevTimelineLenRef.current = timeline.items.length;
    prevHandoffsLenRef.current = childHandoffs.length;
    prevVisibleRef.current = isCurrentlyVisible;

    const action = resolveFeedScrollAction({
      wasPinned: pinnedToBottomRef.current,
      timelineChanged,
      handoffsChanged,
      becameVisible,
      newPendingPermissionId,
    });

    if (newPendingPermissionId !== null) {
      lastScrolledPermIdRef.current = newPendingPermissionId;
    } else if (!latestPendingPermissionId) {
      lastScrolledPermIdRef.current = null;
    }
    pinnedToBottomRef.current = action.nextPinned;

    if (action.shouldScroll && isCurrentlyVisible) {
      scrollFeedToBottom(newPendingPermissionId !== null);
    }
  }, [
    timeline,
    childHandoffs.length,
    isVisible,
    changesOpen,
    latestPendingPermissionId,
    stateKind,
    scrollFeedToBottom,
  ]);

  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const feed = feedRef.current;
    if (!feed) return;
    const observer = new ResizeObserver(() => {
      if (!pinnedToBottomRef.current || feed.clientHeight === 0) return;
      programmaticScrollRef.current = true;
      feed.scrollTop = feed.scrollHeight;
      window.requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    });
    observer.observe(feed);
    if (composerRef.current) {
      observer.observe(composerRef.current);
    }
    // El contenido crece después del primer render (markdown, resaltado, tarjetas): el tamaño del feed no cambia,
    // así que también se observa el contenido para seguir pegado abajo.
    const content = new MutationObserver(() => {
      if (!pinnedToBottomRef.current || feed.clientHeight === 0) return;
      programmaticScrollRef.current = true;
      feed.scrollTop = feed.scrollHeight;
      window.requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    });
    content.observe(feed, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      content.disconnect();
    };
  }, [changesOpen, isExited]);

  useEffect(() => {
    if (!isVisible || !isFocused || isExited || findOpen) return;
    const frame = window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isVisible, isFocused, focusTick, isExited, findOpen]);

  useEffect(() => {
    setDraft(getComposerDraft(sessionId));
    return subscribeComposer(sessionId, (next) => {
      markComposerProgrammaticLoad(sessionId);
      setDraft(next);
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    });
  }, [sessionId]);

  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`;
  }, [draft]);

  async function openRestoreDialog(seq: number, isRedo = false) {
    setUndoError(null);
    try {
      const plan = await api.checkpointPlan(sessionId, seq);
      setUndoDialog({ seq, plan, isRedo });
    } catch (err) {
      setLocalError(String(err));
    }
  }

  async function confirmRestore() {
    if (!undoDialog || undoBusy) return;
    setUndoBusy(true);
    setUndoError(null);
    try {
      const res = await api.checkpointRestore(sessionId, undoDialog.seq);
      setRedoSeq(undoDialog.isRedo ? null : res.redo_seq);
      setPendingNoteSeq(undoDialog.isRedo ? null : undoDialog.seq);
      setUndoDialog(null);
      const list = await api.checkpointList(sessionId);
      setCheckpoints(list);
    } catch (err) {
      setUndoError(String(err));
    } finally {
      setUndoBusy(false);
    }
  }

  async function sendPromptText(rawText: string) {
    if (sending) return;
    setSending(true);
    setLocalError(null);
    pinnedToBottomRef.current = true;
    try {
      let promptToSend = rawText;
      if (pendingNoteSeq !== null) {
        try {
          const noteRes = await api.checkpointNote(sessionId, pendingNoteSeq);
          if (noteRes.note) {
            promptToSend = prependCheckpointNote(rawText, noteRes.note);
          }
        } catch {
          // Ignore checkpoint note errors so prompting never blocks.
        }
        setPendingNoteSeq(null);
      }
      await api.chatPrompt(sessionId, promptToSend);
      setRedoSeq(null);
      setComposerDraft(sessionId, "");
      setDraft("");
    } catch (err) {
      const msg = String(err);
      if (timeline.items.length === 0 && /ocupad|conectando|busy/i.test(msg)) {
        setQueuedPrompt(rawText);
        return;
      }
      setLocalError(
        es.errors.actionFailed(es.errors.actions.sendChatPrompt, msg),
      );
    } finally {
      setSending(false);
    }
  }

  async function handleSend() {
    if (isComposerSendBlocked(sessionId)) return;
    const text = draft.trim();
    if (!text || sending || resuming || isExited) return;
    if (isInterrupted) {
      if (!onResumeInterrupted) return;
      const promptToSend = draft;
      setResuming(true);
      setLocalError(null);
      pinnedToBottomRef.current = true;
      try {
        await resumeAndSendChatPrompt({
          text: promptToSend,
          onResumeInterrupted,
          sendPrompt: (targetId, promptText) =>
            api.chatPrompt(targetId, promptText),
          onClearOldDraft: () => {
            setComposerDraft(sessionId, "");
            setDraft("");
          },
        });
      } catch (err) {
        setLocalError(
          es.errors.actionFailed(es.errors.actions.sendChatPrompt, String(err)),
        );
      } finally {
        setResuming(false);
      }
      return;
    }
    if (isConnecting || !session) {
      setLocalError(null);
      setQueuedPrompt(draft);
      return;
    }
    if (isRunning) return;
    await sendPromptText(draft);
  }

  useEffect(() => {
    const decision = resolveQueuedChatAction({
      state: session?.state,
      queuedPrompt,
      items: timeline.items,
    });
    if (decision.action === "send") {
      if (sending) return;
      setQueuedPrompt(null);
      void sendPromptText(decision.text);
    } else if (decision.action === "fail") {
      setQueuedPrompt(null);
      const detail =
        decision.reason === "error"
          ? decision.message
          : decision.code !== null
            ? es.chat.connectFailedCode(decision.code)
            : es.chat.connectFailedEarly;
      setLocalError(es.chat.connectFailed(agentLabel, detail));
    }
  }, [session?.state, queuedPrompt, timeline.items, sending, agentLabel]);

  async function handleCancel() {
    if (cancelling || !isRunning || isWaitingPermission) return;
    setCancelling(true);
    setLocalError(null);
    try {
      await api.chatCancel(sessionId);
    } catch (err) {
      setLocalError(
        es.errors.actionFailed(es.errors.actions.cancelChat, String(err)),
      );
    } finally {
      setCancelling(false);
    }
  }

  async function handlePermission(requestId: string, choice: PermissionChoice) {
    if (resolvingId !== null) return;
    setResolvingId(requestId);
    setLocalError(null);
    try {
      await api.chatPermission(sessionId, requestId, choice);
    } catch (err) {
      setLocalError(
        es.errors.actionFailed(
          es.errors.actions.resolvePermission,
          String(err),
        ),
      );
    } finally {
      setResolvingId(null);
    }
  }

  async function handleOpenExternalVisual(file: string) {
    setLocalError(null);
    try {
      await api.chatOpenVisual(sessionId, file);
    } catch (err) {
      setLocalError(
        es.errors.actionFailed(es.errors.actions.openVisual, String(err)),
      );
    }
  }

  async function handleSelectMode(modeId: string) {
    setLocalError(null);
    try {
      const updated = await api.chatSetMode(sessionId, modeId);
      setOptimisticChatOptions(updated);
    } catch (err) {
      setLocalError(
        es.errors.actionFailed(es.errors.actions.setChatMode, String(err)),
      );
    }
  }

  async function handleSelectModel(value: string, configId?: string) {
    setLocalError(null);
    try {
      const updated = await api.chatSetModel(sessionId, value, configId);
      setOptimisticChatOptions(updated);
    } catch (err) {
      setLocalError(
        es.errors.actionFailed(es.errors.actions.setChatModel, String(err)),
      );
    }
  }

  function handleComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      e.key === "Tab" &&
      e.shiftKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      !e.nativeEvent.isComposing
    ) {
      const modes = effectiveChatOptions?.modes;
      if (
        modes &&
        modes.available.length > 0 &&
        !isConnecting &&
        !resuming &&
        !isExited &&
        !isInterrupted
      ) {
        const nextId = nextModeForCycle(modes.available, modes.current);
        if (nextId && nextId !== modes.current) {
          e.preventDefault();
          void handleSelectMode(nextId);
        }
      }
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSend();
    }
  }

  useEffect(() => {
    if (!headerMenu) return;
    const close = () => setHeaderMenu(null);
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [headerMenu]);

  function openHeaderMenuAt(x: number, y: number) {
    const menuWidth = 230;
    const menuHeight = 200;
    const left = Math.max(8, Math.min(x, window.innerWidth - menuWidth - 8));
    const top = Math.max(8, Math.min(y, window.innerHeight - menuHeight - 8));
    setHeaderMenu({ left, top });
  }

  return (
    <div
      className={`pas-pane pas-chat-pane${isFocused ? " is-focused" : ""}`}
      data-session-id={sessionId}
      data-session-mode="chat"
      onMouseDown={() => onFocus()}
    >
      <SessionPaneHeader
        account={account}
        model={session?.model}
        sessionId={sessionId}
        sessionMode="chat"
        agentLogo={agentLogoKind}
        title={session?.title || agentLabel}
        projectName={resolvedProject || undefined}
        branch={sessionBranch}
        state={session?.state}
        hasWorked={session ? sessionHasWorked(session) : false}
        stateChangedAt={stateChangedAt}
        nowMs={nowMs}
        waitingCount={waitingCount}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          openHeaderMenuAt(e.clientX, e.clientY);
        }}
        onOpenQuickTerminal={onOpenQuickTerminal}
        changesOpen={changesOpen}
        onToggleChanges={() => {
          setChangesScope({ kind: "uncommitted" });
          setChangesTurnLabel(undefined);
          setChangesOpen((v) => !v);
        }}
        compact={allSessions.length < 2}
        onSplit={onSplit}
        onClose={onClose}
        onCommitRename={(nextTitle) => {
          void api.renameSession(sessionId, nextTitle);
        }}
      />
      {sshHost && (
        <ReconnectStrip
          host={sshHost}
          onRetryNow={() => onConnectSshHost?.(sshHost.id)}
          onDisconnect={() => onDisconnectSshHost?.(sshHost.id)}
          onOpenSettings={onOpenSshHostSettings ? () => onOpenSshHostSettings(sshHost.id) : undefined}
        />
      )}
      {fromTerminal && (
        <div className="pas-terminal-origin-note" role="status">
          <span>{es.chat.fromTerminalNotice}</span>
          <button type="button" onClick={() => { void api.chatTerminalCommand(sessionId).then((command) => { if (command) onOpenInTerminal(session!, command); }); }}>{es.chat.backToTerminal}</button>
        </div>
      )}

      {changesOpen ? (
        <ChangesView
          sessionId={sessionId}
          initialScope={changesScope}
          turnLabel={changesTurnLabel}
          sessions={allSessions}
          projects={projects}
          onFocusSession={(targetId) => {
            onSwitchToSession?.(targetId);
          }}
          onAfterDeliverToCurrentChat={(nextDraft) => {
            setDraft(nextDraft);
            markComposerProgrammaticLoad(sessionId);
            setChangesOpen(false);
            window.requestAnimationFrame(() => {
              textareaRef.current?.focus();
            });
          }}
        />
      ) : (
        <>
          <QuotaSwitchBand
            session={session}
            accounts={accountsById ? Array.from(accountsById.values()) : []}
            quotasByAccountId={quotasByAccountId}
            autoSwitchEnabled={autoSwitchAccount}
            pending={accountSwitchPending}
            done={accountSwitchDone}
            failed={accountSwitchFailed}
            switching={switchingAccount}
            onSwitchAccount={(accountId) => onSwitchAccount?.(accountId)}
            onCancelAutoSwitch={() => onCancelAutoSwitch?.()}
            onDismissDone={() => onDismissAccountSwitchDone?.()}
            onSchedule={() => {
              const resolved = resolveQuotaReset(Date.now(), {
                resetsAt: session?.quota_out?.resets_at ?? null,
                accountId: session?.quota_out?.account_id ?? session?.account_id ?? null,
              });
              if (resolved.error) {
                setLocalError(resolved.error);
                onSchedule?.(undefined);
                return;
              }
              if (draft.trim().length > 0 && resolved.at !== undefined) {
                void api
                  .scheduledCreate(sessionId, draft, resolved.trigger ?? resolved.at)
                  .then(() => {
                    setLocalError(null);
                    setScheduledAt(resolved.at);
                    setDraft("");
                    refreshScheduled();
                  })
                  .catch((err) => {
                    setLocalError(err instanceof Error ? err.message : String(err));
                  });
              } else {
                textareaRef.current?.focus();
              }
              onSchedule?.(resolved.at);
            }}
          />
          {scheduledItems.length > 0 && (
            <>
              <button type="button" className="pas-btn pas-btn-sm" onClick={() => setScheduledOpen((value) => !value)}>{es.chat.scheduled}</button>
              {scheduledOpen && <ScheduledPanel items={scheduledItems} onCancel={(id) => { void api.scheduledCancel(id).then(refreshScheduled); }} onSendNow={(id) => { void api.scheduledSendNow(id).then(refreshScheduled); }} />}
            </>
          )}
          <SendToDialog open={sendToOpen} sessions={handoffTargets.filter((target) => target.enabled).map((target) => allSessions.find((item) => item.id === target.session_id)).filter((item): item is SessionInfo => Boolean(item))} onClose={() => setSendToOpen(false)} onSelect={(target) => { void api.handoffSend({ session_id: sessionId, target: { open: { id: target.id } }, context: "message", text: draft, deliver: "send" }).then(() => { setSendToOpen(false); setDraft(""); }); }} />

      {findOpen && (
        <FindBar
          query={findQuery}
          count={findCount}
          current={findCurrent}
          who={findWho}
          agentName={agentShortName}
          searching={findSearching}
          focusTick={findFocusTick}
          onQuery={(q) => {
            setFindQuery(q);
            setFindCurrent(0);
          }}
          onWho={(nextWho) => {
            setFindWho(nextWho);
            setFindCurrent(0);
          }}
          onNext={() => setFindCurrent((v) => (findCount ? (v + 1) % findCount : 0))}
          onPrevious={() => setFindCurrent((v) => (findCount ? (v - 1 + findCount) % findCount : 0))}
          onClose={() => {
            setFindOpen(false);
            setFindQuery("");
            setFindWho("any");
            setFindCurrent(0);
          }}
        />
      )}

      <PortsStrip
        listening={placePorts?.listening ?? []}
        block={placePorts?.block ?? null}
        onOpenUrl={onOpenUrl}
        onFillComposer={(text) => {
          markComposerProgrammaticLoad(sessionId);
          setDraft(text);
        }}
      />

      {headerMenu && (
        <div
          className="pas-menu pas-chat-head-menu"
          role="menu"
          style={{ left: headerMenu.left, top: headerMenu.top }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {terminalCmd && session && (
            <button
              type="button"
              role="menuitem"
              className="pas-menu-item"
              disabled={openingTerminal}
              onClick={() => {
                setHeaderMenu(null);
                setOpeningTerminal(true);
                void onOpenInTerminal(session, terminalCmd).finally(() =>
                  setOpeningTerminal(false),
                );
              }}
            >
              <span>
                {openingTerminal
                  ? es.chat.openingInTerminal
                  : es.chat.openInTerminal}
              </span>
            </button>
          )}
          {sessionFolder && (
            <>
              <button
                type="button"
                role="menuitem"
                className="pas-menu-item"
                onClick={() => {
                  setHeaderMenu(null);
                  onOpenPath(sessionFolder, "editor");
                }}
              >
                <span>{es.contextMenu.openInEditor}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="pas-menu-item"
                onClick={() => {
                  setHeaderMenu(null);
                  onOpenPath(sessionFolder, "files");
                }}
              >
                <span>{es.contextMenu.openInFiles}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="pas-menu-item"
                onClick={() => {
                  setHeaderMenu(null);
                  onCopyPath(sessionFolder);
                }}
              >
                <span>{es.contextMenu.copyPath}</span>
              </button>
            </>
          )}
          <button
            type="button"
            role="menuitem"
            className="pas-menu-item"
            onClick={() => {
              setHeaderMenu(null);
              onMoveToNewTab?.();
            }}
          >
            <span>{es.dock.moveToNewTab}</span>
          </button>
          <div className="pas-menu-sep" />
          <button
            type="button"
            role="menuitem"
            className="pas-menu-item"
            onClick={() => {
              setHeaderMenu(null);
              onSplit("row");
            }}
          >
            <Columns size={16} aria-hidden="true" />
            <span>{es.pane.splitRight}</span>
            <span className="pas-menu-shortcut">{es.pane.splitRightShortcut}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="pas-menu-item"
            onClick={() => {
              setHeaderMenu(null);
              onSplit("col");
            }}
          >
            <Rows size={16} aria-hidden="true" />
            <span>{es.pane.splitDown}</span>
            <span className="pas-menu-shortcut">{es.pane.splitDownShortcut}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="pas-menu-item"
            onClick={() => {
              setHeaderMenu(null);
              onClose();
            }}
          >
            <span>{es.pane.closeSession}</span>
            <span className="pas-menu-shortcut">{es.pane.closeSessionShortcut}</span>
          </button>
        </div>
      )}

      <div className="pas-chat-feed-wrap">
      <div
        ref={feedRef}
        className={`pas-chat-feed${isExited ? " is-exited" : ""}`}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (programmaticScrollRef.current || el.clientHeight === 0) return;
          pinnedToBottomRef.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < 36;
        }}
      >
        {session?.setup &&
        (!session.setup.finished ||
          session.setup.error_message ||
          session.setup.failed_message ||
          session.setup.trust_required) &&
        (session.setup.waiting_for_agent ||
          session.setup.error_message ||
          session.setup.failed_message ||
          session.setup.trust_required) ? (
          <SetupProgress
            sessionId={sessionId}
            projectId={session.project_id}
            setup={session.setup}
          />
        ) : timelineEntries.length === 0 ? (
          <div className="pas-chat-empty">
            <p className="pas-chat-empty-title">{es.chat.emptyTitle}</p>
            <p className="pas-chat-empty-body">{es.chat.emptyBody}</p>
          </div>
        ) : (
          timelineEntries.map((entry) => {
            if (entry.kind === "handoff") {
              const child = entry.session;
              const childAccount = child.account_id
                ? accountsById?.get(child.account_id)
                : undefined;
              return (
                <HandoffRow
                  key={`handoff-${child.id}`}
                  session={child}
                  account={childAccount}
                  childChatItems={chatBySession?.get(child.id)}
                  nowMs={nowMs}
                  onOpen={(targetId) => onSwitchToSession?.(targetId)}
                />
              );
            }
            const { turn, turnIdx: idx } = entry;
            const isLastTurn = idx === turns.length - 1;
            const turnRunning = isLastTurn && isRunning;
            const { hidden: hiddenWorkItems } = splitTurnWork(turn);
            const hasTaskCard = hiddenWorkItems.length > 0;
            const workOpen = isTurnWorkOpen({
              running: turnRunning,
              choice: workChoiceByTurn.get(turn.index) ?? null,
              keptOpen: effectiveKeptOpenTurns.has(turn.index),
            });
            return (
              <div
                key={turn.user?.key ?? `turn-${turn.index}`}
                className="pas-chat-turn"
              >
                {turn.user && (
                  <div className="pas-chat-me">
                    <HighlightedText
                      text={turn.user.text}
                      ranges={findMatches.byItemKey.get(turn.user.key)}
                      currentHitIndex={findCurrent}
                    />
                  </div>
                )}
                {hasTaskCard && (
                  <TaskCard
                    turn={turn}
                    isTurnRunning={turnRunning}
                    turnClock={finishedTurnClock(turn)}
                    workOpen={workOpen}
                    animateReveal={manuallyExpandedTurns.has(turn.index)}
                    onToggleWork={() => handleToggleTurnWork(turn.index, workOpen)}
                    checkpoint={checkpoints.find((cp) => cp.seq === turn.index && !cp.is_redo)}
                    onUndoCheckpoint={(checkpoint) => void openRestoreDialog(checkpoint.seq)}
                    onOpenFile={(rawPath, line) =>
                      void handleOpenFile(rawPath, line)
                    }
                    onOpenUrl={onOpenUrl}
                    findHighlightsByKey={findMatches.byItemKey}
                    findCurrent={findCurrent}
                  />
                )}
                {!hasTaskCard && turn.text.map((item) => (
                  <div key={item.key} className={`pas-chat-ai${item.streaming ? " is-streaming" : ""}`}>
                    <ChatMarkdown text={item.text} onOpenFile={(rawPath, line) => void handleOpenFile(rawPath, line)} onOpenUrl={onOpenUrl} highlights={findMatches.byItemKey.get(item.key)} currentHitIndex={findCurrent} />
                  </div>
                ))}
                {turn.visuals.map((item) => (
                  <VisualCard
                    key={item.key}
                    sessionId={sessionId}
                    file={item.file}
                    onOpenExternal={(file) =>
                      void handleOpenExternalVisual(file)
                    }
                  />
                ))}
                {turn.errors.map((item) => (
                  <div key={item.key} className="pas-chat-error" role="alert">
                    <WarningCircle
                      size={16}
                      style={{ flex: "none", marginTop: 1 }}
                    />
                    <span>
                      <HighlightedText
                        text={item.message}
                        ranges={findMatches.byItemKey.get(item.key)}
                        currentHitIndex={findCurrent}
                      />
                    </span>
                  </div>
                ))}
                {visiblePermissions(turn).map((item) => (
                  <PermissionCard
                    key={item.key}
                    item={item}
                    busy={resolvingId === item.requestId}
                    onResolve={(reqId, choice) =>
                      void handlePermission(reqId, choice)
                    }
                  />
                ))}
                {isLastTurn && stateKind === "running" && (
                  <TurnActivity turn={turn} clock={formatTurnDuration(turn.createdAtMs ?? stateChangedAt, nowMs)} />
                )}
              </div>
            );
          })
        )}
      </div>
      {findOpen && findMatches.occurrences.length > 0 && (
        <div className="pas-find-rail" aria-label={es.chat.findRailLabel}>
          {findMatches.occurrences.map((occ, idx) => (
            <button
              key={occ.id}
              type="button"
              className={`pas-find-rail-mark${idx === findCurrent ? " is-current" : ""}`}
              style={{ top: `${occ.railPct}%` }}
              aria-label={es.chat.findRailHitLabel(idx + 1, findMatches.occurrences.length)}
              onClick={() => setFindCurrent(idx)}
            />
          ))}
        </div>
      )}
      </div>

      {redoSeq !== null && (
        <div className="pas-redo-bar">
          <span>{es.chat.turnUndoneNotice}</span>
          <button
            type="button"
            className="pas-btn pas-btn-sm"
            onClick={() => void openRestoreDialog(redoSeq, true)}
          >
            {es.chat.redo}
          </button>
        </div>
      )}

      {localError && (
        <div className="pas-chat-inline-error" role="alert">
          <WarningCircle size={16} />
          <span>{localError}</span>
          <button
            type="button"
            className="pas-pane-btn"
            aria-label={es.errors.dismiss}
            onClick={() => setLocalError(null)}
          >
            <X size={16} />
          </button>
        </div>
      )}

      {isExited && activeWorktree ? (
        <WorktreeExitedStrip
          worktree={activeWorktree}
          status={worktreeStatus}
          busyAction={busyAction === "closing" ? "leaving" : busyAction}
          onReopen={() => {
            setBusyAction("reopening");
            void onReopen().finally(() => setBusyAction(null));
          }}
          onLeave={() => {
            setBusyAction("leaving");
            void onRemoveExited().finally(() => setBusyAction(null));
          }}
          onRemoveOnly={() => {
            setBusyAction("removing");
            void onRemoveWorktree(activeWorktree).finally(() =>
              setBusyAction(null),
            );
          }}
          onMergeAndRemove={() => {
            setBusyAction("merging");
            void onMergeAndRemoveWorktree(activeWorktree).finally(() =>
              setBusyAction(null),
            );
          }}
        />
      ) : isExited ? (
        <div
          className="pas-pane-exited-bar"
          role="status"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <StateIcon state={session?.state} hasWorked={session ? sessionHasWorked(session) : false} />
          <span className="pas-pane-exited-msg">
            {es.pane.exitedMessage(exitedCode)}
          </span>
          <span className="pas-spacer" />
          <button
            type="button"
            className="pas-btn pas-btn-sm"
            disabled={busyAction !== null}
            onClick={(e) => {
              e.stopPropagation();
              setBusyAction("closing");
              void onRemoveExited().finally(() => setBusyAction(null));
            }}
          >
            {es.pane.closeExited}
          </button>
          <button
            type="button"
            className="pas-btn pas-btn-sm is-primary"
            disabled={busyAction !== null}
            onClick={(e) => {
              e.stopPropagation();
              setBusyAction("reopening");
              void onReopen().finally(() => setBusyAction(null));
            }}
          >
            {busyAction === "reopening" ? es.pane.reopening : es.pane.reopen}
          </button>
        </div>
      ) : (
        <>
          <div
            ref={composerRef}
            className="pas-chat-composer"
            onMouseDown={(e) => {
              e.stopPropagation();
              setHeaderMenu(null);
            }}
          >
            <textarea
              ref={textareaRef}
              className="pas-chat-ta"
              rows={1}
              value={draft}
              title={es.chat.composerHint}
              placeholder={es.chat.composerPlaceholder}
              onChange={(e) => {
                const next = e.target.value;
                markComposerUserEdit(sessionId);
                setComposerDraft(sessionId, next);
                setDraft(next);
                if (queuedPrompt !== null) {
                  setQueuedPrompt(next.trim().length > 0 ? next : null);
                }
              }}
              onKeyDown={handleComposerKeyDown}
            />
            <div className="pas-chat-cbar">
              <button
                type="button"
                className="pas-chat-plus-btn"
                title={es.chat.moreActions}
                aria-label={es.chat.moreActions}
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  openHeaderMenuAt(rect.left, rect.top - 210);
                }}
              >
                <Plus size={16} aria-hidden="true" />
              </button>
              <ChatModelChip
                model={effectiveChatOptions?.model}
                effort={effectiveChatOptions?.effort}
                account={account}
                agentLogoKind={agentLogoKind}
                fallbackLabel={agentLabel}
                disabled={isConnecting || resuming}
                onSelectModel={(value) => void handleSelectModel(value)}
                onSelectEffort={(configId, value) => void handleSelectModel(value, configId)}
                onNewSessionWithOtherAccount={() =>
                  onNewSessionForProjectId?.(session?.project_id ?? null)
                }
              />
              <ChatModeChip
                modes={effectiveChatOptions?.modes}
                disabled={isConnecting || resuming}
                onSelectMode={(modeId) => void handleSelectMode(modeId)}
              />
              {(resuming || isConnecting) && (
                <span
                  className="pas-chat-connecting"
                  style={{ color: "var(--mu)", fontSize: "12px" }}
                >
                  {resuming
                    ? es.chat.resumingConversation
                    : queuedPrompt
                      ? es.chat.queuedConnecting(agentLabel)
                      : es.chat.connecting(agentLabel)}
                </span>
              )}
              {scheduledAt && (
                <span className="pas-chat-chip is-scheduled">
                  <Clock size={12} aria-hidden="true" />
                  <span>
                    {es.chat.scheduledPrefix}{" "}
                    {new Date(scheduledAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </span>
              )}
              <SendMenu
                disabled={resuming || sending || draft.trim().length === 0}
                isRunning={isRunning && !isConnecting}
                cancelling={cancelling}
                cancelDisabled={cancelling || isWaitingPermission}
                quotaOut={Boolean(session?.quota_out)}
                quotaResetsAt={session?.quota_out?.resets_at ?? null}
                quotaAccountId={session?.quota_out?.account_id ?? session?.account_id ?? null}
                onSend={() => void handleSend()}
                onCancel={() => void handleCancel()}
                onSendTo={() => { void api.handoffTargets(sessionId).then((result) => { setHandoffTargets(result.open); setSendToOpen(true); }); }}
                onSchedule={(at, option?: ScheduleOption) => {
                  if (option?.error) {
                    setLocalError(option.error);
                    return;
                  }
                  setScheduledAt(at);
                  if (at !== undefined) {
                    const target = option?.trigger ?? at;
                    void api
                      .scheduledCreate(sessionId, draft, target)
                      .then(() => {
                        setLocalError(null);
                        setScheduledAt(at);
                        setDraft("");
                        refreshScheduled();
                      })
                      .catch((err) => {
                        setScheduledAt(undefined);
                        setLocalError(err instanceof Error ? err.message : String(err));
                      });
                  }
                  onSchedule?.(at);
                }}
              />
            </div>
          </div>
        </>
      )}
      <UndoDialog
        open={undoDialog !== null}
        plan={undoDialog?.plan ?? null}
        isRedo={undoDialog?.isRedo ?? false}
        submitting={undoBusy}
        error={undoError}
        onCancel={() => {
          if (!undoBusy) {
            setUndoDialog(null);
            setUndoError(null);
          }
        }}
        onConfirm={() => void confirmRestore()}
      />
        </>
      )}
    </div>
  );
}
