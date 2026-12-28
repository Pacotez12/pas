import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowSquareOut,
  CaretDown,
  Check,
  Checks,
  Eye,
  EyeSlash,
  Funnel,
  GitBranch,
  TerminalWindow,
  Tray,
} from "@phosphor-icons/react";
import type { AccountInfo, PermissionChoice, ProjectInfo } from "../api/pas";
import "../inbox.css";
import { es } from "../i18n/es";
import { diffTotals, groupTurns, resolveSessionBranch, type ChatItem } from "../state/chat";
import {
  type InboxGroupId,
  type InboxItem,
} from "../state/inbox";
import {
  sessionAgentDisplayName,
  sessionAgentLogoKind,
  sessionChangedAtMs,
  sessionDisplayTitle,
} from "../state/sidebar";
import { AgentLogo } from "./AgentLogo";
import { ChatMarkdown } from "./ChatMarkdown";
import { PermissionCard } from "./ChatPane";
import { PageHeader } from "./PageChrome";
import { StateIcon } from "./SessionStateIndicator";

export interface InboxProjectFilterOption {
  id: string;
  name: string;
  count: number;
}

export type InboxKeyAction =
  | "move-down"
  | "move-up"
  | "open-detail"
  | "open-session"
  | "toggle-seen"
  | "close-filter"
  | "close-detail"
  | "ignore";

const GROUP_ORDER: readonly InboxGroupId[] = ["waiting", "failed", "finished"];
const NONE_PROJECT_ID = "__none__";
const NARROW_WIDTH_PX = 720;

function folderBasename(path: string): string {
  const clean = path.replace(/\/+$/, "");
  const parts = clean.split("/");
  return parts[parts.length - 1] || clean;
}

function projectKeyForSession(
  item: InboxItem,
  projectsById: ReadonlyMap<string, ProjectInfo>,
): { id: string; name: string } {
  if (item.session.project_id) {
    const project = projectsById.get(item.session.project_id);
    if (project) return { id: project.id, name: project.name };
  }
  const fallbackName = folderBasename(item.session.cwd);
  return {
    id: item.session.project_id ?? NONE_PROJECT_ID,
    name: fallbackName || es.inbox.ungroupedProject,
  };
}

export function inboxProjectFilterOptions(
  items: readonly InboxItem[],
  projectsById: ReadonlyMap<string, ProjectInfo>,
): InboxProjectFilterOption[] {
  const counts = new Map<string, InboxProjectFilterOption>();
  for (const item of items) {
    const key = projectKeyForSession(item, projectsById);
    const existing = counts.get(key.id);
    if (existing) {
      existing.count += 1;
    } else {
      counts.set(key.id, { id: key.id, name: key.name, count: 1 });
    }
  }
  return Array.from(counts.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export function filterInboxItems(
  items: readonly InboxItem[],
  projectFilter: string | null,
): InboxItem[] {
  if (!projectFilter || projectFilter === "all") {
    return items.slice();
  }
  return items.filter(
    (item) => (item.session.project_id ?? NONE_PROJECT_ID) === projectFilter,
  );
}

export function resolveInboxSelection(
  items: readonly InboxItem[],
  currentSessionId: string | null,
  lastIndex = 0,
): string | null {
  if (items.length === 0) return null;
  if (currentSessionId && items.some((i) => i.session.id === currentSessionId)) {
    return currentSessionId;
  }
  const clamped = Math.max(0, Math.min(items.length - 1, lastIndex));
  return items[clamped].session.id;
}

export function nextInboxSelection(
  items: readonly InboxItem[],
  currentSessionId: string | null,
  delta: -1 | 1,
): string | null {
  if (items.length === 0) return null;
  const idx = currentSessionId
    ? items.findIndex((i) => i.session.id === currentSessionId)
    : -1;
  if (idx < 0) return items[0].session.id;
  const nextIdx = Math.max(0, Math.min(items.length - 1, idx + delta));
  return items[nextIdx].session.id;
}

export function inboxMarkAllKeys(items: readonly InboxItem[]): string[] {
  const keys: string[] = [];
  for (const item of items) {
    if (item.group !== "waiting" && item.seenKey !== null && !item.seen) {
      keys.push(item.seenKey);
    }
  }
  return keys;
}

export function decideInboxKeyAction(input: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  inInputOrMenu: boolean;
  modalOpen: boolean;
  focusedButtonKind: "none" | "row" | "other";
  filterOpen: boolean;
  isNarrow: boolean;
  detailOpen: boolean;
  selectedItem: InboxItem | null;
}): InboxKeyAction {
  if (input.modalOpen) return "ignore";

  if (input.key === "Escape") {
    if (input.filterOpen) return "close-filter";
    if (input.isNarrow && input.detailOpen) return "close-detail";
    return "ignore";
  }

  if (input.inInputOrMenu) return "ignore";
  if (input.ctrlKey || input.metaKey || input.altKey) return "ignore";

  if (input.key === "ArrowDown") return "move-down";
  if (input.key === "ArrowUp") return "move-up";

  if (input.key === "e" || input.key === "E") {
    if (!input.selectedItem || input.selectedItem.group === "waiting" || input.selectedItem.seenKey === null) {
      return "ignore";
    }
    return "toggle-seen";
  }

  if (input.key === "Enter") {
    if (input.focusedButtonKind === "other") return "ignore";
    if (!input.selectedItem) return "ignore";
    if (input.isNarrow && !input.detailOpen) return "open-detail";
    return "open-session";
  }

  return "ignore";
}

function formatAge(changedAtMs: number, now: number): string {
  const diffSec = Math.max(0, Math.floor((now - changedAtMs) / 1000));
  if (diffSec < 60) return `${diffSec} s`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  return `${days} d`;
}

function renderItemStateIcon(item: InboxItem, size = 14) {
  if (item.group === "waiting") {
    return <StateIcon state={{ state: "waiting" }} hasWorked size={size} />;
  }
  if (item.group === "failed") {
    return <StateIcon state={{ state: "exited", code: 1 }} hasWorked size={size} />;
  }
  return <StateIcon state={{ state: "idle" }} hasWorked size={size} />;
}

function detailContextLabel(item: InboxItem): string {
  if (item.group === "waiting") {
    return item.permission
      ? es.inbox.ctxWaitingPermission
      : es.inbox.ctxWaitingAsk;
  }
  if (item.group === "failed") {
    const failedChecks =
      item.session.pr?.state === "open" &&
      item.session.pr.checks.some((c) => c.state === "failed");
    return failedChecks ? es.inbox.ctxFailedPr : es.inbox.ctxFailedError;
  }
  return es.inbox.ctxFinished;
}

export interface InboxProps {
  items: readonly InboxItem[];
  selectedSessionId: string | null;
  projectsById: ReadonlyMap<string, ProjectInfo>;
  accountsById: ReadonlyMap<string, AccountInfo>;
  chatBySession?: ReadonlyMap<string, readonly ChatItem[]>;
  modalOpen?: boolean;
  now?: number;
  onSelectSession: (sessionId: string | null) => void;
  onOpenSession: (sessionId: string, seenKey: string | null) => void;
  onPermission: (
    sessionId: string,
    requestId: string,
    choice: PermissionChoice,
  ) => void | Promise<void>;
  onMarkSeen: (seenKey: string, markAsSeen: boolean) => void;
  onMarkAllSeen: (seenKeys: string[]) => void;
  onOpenFile: (sessionId: string, rawPath: string, line?: number) => void;
  onOpenUrl: (url: string) => void;
}

export function Inbox({
  items,
  selectedSessionId,
  projectsById,
  accountsById,
  chatBySession,
  modalOpen = false,
  now: nowProp,
  onSelectSession,
  onOpenSession,
  onPermission,
  onMarkSeen,
  onMarkAllSeen,
  onOpenFile,
  onOpenUrl,
}: InboxProps) {
  const [liveNow, setLiveNow] = useState(() => nowProp ?? Date.now());
  const now = nowProp ?? liveNow;
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [filterOpen, setFilterOpen] = useState(false);
  const [narrowDetailOpen, setNarrowDetailOpen] = useState(false);
  const [resolvingPermKey, setResolvingPermKey] = useState<string | null>(null);

  const rootRef = useRef<HTMLElement | null>(null);
  const filterWrapRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const lastIndexRef = useRef<number>(0);
  const restoreFocusToRowRef = useRef(false);

  useEffect(() => {
    if (nowProp !== undefined) return;
    const id = window.setInterval(() => setLiveNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [nowProp]);

  const filterOptions = useMemo(
    () => inboxProjectFilterOptions(items, projectsById),
    [items, projectsById],
  );

  // Si el proyecto filtrado ya no existe en ningún pendiente, no quedamos atrapados salvo si tiene sesiones filtrables.
  const activeFilterOption = useMemo(
    () => filterOptions.find((o) => o.id === projectFilter) ?? null,
    [filterOptions, projectFilter],
  );

  const filteredItems = useMemo(
    () => filterInboxItems(items, projectFilter),
    [items, projectFilter],
  );

  const resolvedSelectedId = useMemo(
    () => resolveInboxSelection(filteredItems, selectedSessionId, lastIndexRef.current),
    [filteredItems, selectedSessionId],
  );

  const selectedItem = useMemo(
    () => filteredItems.find((i) => i.session.id === resolvedSelectedId) ?? null,
    [filteredItems, resolvedSelectedId],
  );

  useEffect(() => {
    if (resolvedSelectedId !== selectedSessionId) {
      onSelectSession(resolvedSelectedId);
    }
  }, [resolvedSelectedId, selectedSessionId, onSelectSession]);

  useEffect(() => {
    if (!selectedItem) {
      setNarrowDetailOpen(false);
      return;
    }
    const idx = filteredItems.indexOf(selectedItem);
    if (idx >= 0) lastIndexRef.current = idx;
  }, [filteredItems, selectedItem]);

  useEffect(() => {
    if (!resolvedSelectedId || !listRef.current) return;
    const rowEl = listRef.current.querySelector<HTMLElement>(
      `[data-session-id="${CSS.escape(resolvedSelectedId)}"]`,
    );
    rowEl?.scrollIntoView({ block: "nearest" });
    if (!narrowDetailOpen && restoreFocusToRowRef.current) {
      restoreFocusToRowRef.current = false;
      rowEl?.querySelector<HTMLButtonElement>(".pas-inbox-row-select")?.focus();
    }
  }, [narrowDetailOpen, resolvedSelectedId]);

  useEffect(() => {
    if (!filterOpen) return;
    const onDown = (e: MouseEvent) => {
      if (filterWrapRef.current && !filterWrapRef.current.contains(e.target as Node)) {
        setFilterOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [filterOpen]);

  const markAllKeys = useMemo(
    () => inboxMarkAllKeys(filteredItems),
    [filteredItems],
  );

  const isNarrowLayout = () =>
    (rootRef.current?.getBoundingClientRect().width ?? 1000) <= NARROW_WIDTH_PX;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      const inInputOrMenu = Boolean(
        target?.closest("input, textarea, select, [contenteditable='true'], [role='menu'], .pas-menu, .pas-inbox-flt-menu"),
      );
      const hasOpenDialog = Boolean(
        modalOpen || document.querySelector("[role='dialog'], .pas-palette, .pas-dialog-card"),
      );
      const btn = target?.closest("button");
      const focusedButtonKind: "none" | "row" | "other" = !btn
        ? "none"
        : btn.classList.contains("pas-inbox-row-select")
          ? "row"
          : "other";

      const action = decideInboxKeyAction({
        key: e.key,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        inInputOrMenu,
        modalOpen: hasOpenDialog,
        focusedButtonKind,
        filterOpen,
        isNarrow: isNarrowLayout(),
        detailOpen: narrowDetailOpen,
        selectedItem,
      });

      if (action === "ignore") return;

      e.preventDefault();
      e.stopPropagation();

      if (action === "close-filter") {
        setFilterOpen(false);
      } else if (action === "close-detail") {
        restoreFocusToRowRef.current = true;
        setNarrowDetailOpen(false);
      } else if (action === "move-down") {
        const nextId = nextInboxSelection(filteredItems, resolvedSelectedId, 1);
        if (nextId) onSelectSession(nextId);
      } else if (action === "move-up") {
        const nextId = nextInboxSelection(filteredItems, resolvedSelectedId, -1);
        if (nextId) onSelectSession(nextId);
      } else if (action === "open-detail") {
        setNarrowDetailOpen(true);
      } else if (action === "open-session" && selectedItem) {
        onOpenSession(selectedItem.session.id, selectedItem.seenKey);
      } else if (action === "toggle-seen" && selectedItem && selectedItem.seenKey) {
        onMarkSeen(selectedItem.seenKey, !selectedItem.seen);
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    filterOpen,
    filteredItems,
    modalOpen,
    narrowDetailOpen,
    onMarkSeen,
    onOpenSession,
    onSelectSession,
    resolvedSelectedId,
    selectedItem,
  ]);

  const waitingCount = filteredItems.filter((i) => i.group === "waiting").length;
  const unseenCount = filteredItems.filter((i) => i.group !== "waiting" && !i.seen).length;
  const pendingCount = waitingCount + unseenCount;
  const headerSummary =
    filteredItems.length === 0
      ? es.inbox.summaryEmpty
      : pendingCount === 0
        ? es.inbox.summaryAllSeen(filteredItems.length)
        : es.inbox.summaryPending(pendingCount, filteredItems.length);

  const filterLabel =
    projectFilter === "all"
      ? es.inbox.allProjects
      : (activeFilterOption?.name ?? projectsById.get(projectFilter)?.name ?? es.inbox.allProjects);

  const selectedFailedChecks =
    selectedItem?.session.pr?.state === "open"
      ? selectedItem.session.pr.checks.filter((c) => c.state === "failed")
      : [];

  const selectedLastTurnDiffs = useMemo(() => {
    if (!selectedItem || selectedItem.group !== "finished" || selectedItem.session.mode !== "chat") {
      return null;
    }
    const itemsList = chatBySession?.get(selectedItem.session.id) ?? [];
    const turns = groupTurns(itemsList);
    const lastTurn = turns[turns.length - 1];
    if (!lastTurn || lastTurn.diffs.length === 0) return null;
    return diffTotals(lastTurn.diffs);
  }, [chatBySession, selectedItem]);

  const canMarkSelectedSeen =
    Boolean(selectedItem && selectedItem.group !== "waiting" && selectedItem.seenKey !== null);

  return (
    <section
      ref={rootRef}
      className="pas-inbox"
      data-testid="inbox"
      aria-label={es.inbox.title}
    >
      <PageHeader
        className="pas-inbox-head"
        title={es.inbox.title}
        summary={<span className="pas-inbox-sum">{headerSummary}</span>}
        actions={
          <div className="pas-inbox-actions">
            <div className="pas-inbox-flt-wrap" ref={filterWrapRef}>
              <button
                type="button"
                className="pas-inbox-btn"
                data-testid="inbox-filter"
                aria-label={es.inbox.filterAria}
                aria-haspopup="menu"
                aria-expanded={filterOpen}
                onClick={() => setFilterOpen((prev) => !prev)}
              >
                <Funnel size={13} aria-hidden="true" />
                <span>{filterLabel}</span>
                <CaretDown size={11} aria-hidden="true" />
              </button>
              {filterOpen && (
                <div className="pas-inbox-flt-menu pas-menu" role="menu">
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={projectFilter === "all"}
                    className={`pas-inbox-flt-item${projectFilter === "all" ? " is-active" : ""}`}
                    onClick={() => {
                      setProjectFilter("all");
                      setFilterOpen(false);
                      setNarrowDetailOpen(false);
                    }}
                  >
                    <span className="pas-inbox-flt-chk">
                      {projectFilter === "all" && <Check size={12} aria-hidden="true" />}
                    </span>
                    <span className="pas-inbox-flt-name">{es.inbox.allProjects}</span>
                    <span className="pas-inbox-flt-cnt">{items.length}</span>
                  </button>
                  {filterOptions.length > 0 && <div className="pas-inbox-flt-sep" />}
                  {filterOptions.map((opt) => {
                    const active = projectFilter === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={active}
                        className={`pas-inbox-flt-item${active ? " is-active" : ""}`}
                        onClick={() => {
                          setProjectFilter(opt.id);
                          setFilterOpen(false);
                          setNarrowDetailOpen(false);
                        }}
                      >
                        <span className="pas-inbox-flt-chk">
                          {active && <Check size={12} aria-hidden="true" />}
                        </span>
                        <span className="pas-inbox-flt-name">{opt.name}</span>
                        <span className="pas-inbox-flt-cnt">{opt.count}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <button
              type="button"
              className="pas-inbox-btn"
              data-testid="inbox-mark-all"
              disabled={markAllKeys.length === 0}
              onClick={() => onMarkAllSeen(markAllKeys)}
            >
              <Checks size={14} aria-hidden="true" />
              <span>{es.inbox.markAllSeen}</span>
            </button>
          </div>
        }
      />

      {filteredItems.length === 0 ? (
        <div className="pas-inbox-empty" data-testid="inbox-empty" role="status">
          <div className="pas-inbox-empty-ico" aria-hidden="true">
            <Tray size={28} />
          </div>
          <h2>
            {projectFilter !== "all"
              ? es.inbox.emptyProjectTitle(filterLabel)
              : es.inbox.emptyTitle}
          </h2>
          <p>
            {projectFilter !== "all"
              ? es.inbox.emptyProjectBody
              : es.inbox.emptyBody}
          </p>
          {projectFilter !== "all" && (
            <button
              type="button"
              className="pas-inbox-btn"
              onClick={() => setProjectFilter("all")}
            >
              {es.inbox.showAllProjects}
            </button>
          )}
        </div>
      ) : (
        <div className={`pas-inbox-body${narrowDetailOpen ? " is-detail-open" : ""}`}>
          <div className="pas-inbox-list-pane">
            <ul
              ref={listRef}
              className="pas-inbox-list-scroll"
              data-testid="inbox-list"
              aria-label={es.inbox.listAria}
            >
              {GROUP_ORDER.flatMap((groupId, groupIdx) => {
                const groupItems = filteredItems.filter((i) => i.group === groupId);
                if (groupItems.length === 0) return [];
                return [
                  <li
                    key={`hdr-${groupId}`}
                    className={`pas-inbox-grp-head${groupIdx === 0 ? " is-first" : ""}`}
                    role="presentation"
                  >
                    {es.inbox.groups[groupId]} <span>{groupItems.length}</span>
                  </li>,
                  ...groupItems.map((item) => {
                    const isSelected = item.session.id === resolvedSelectedId;
                    const canMark = item.group !== "waiting" && item.seenKey !== null;
                    const logo = sessionAgentLogoKind(item.session, accountsById);
                    const proj = projectKeyForSession(item, projectsById);
                    const title = sessionDisplayTitle(item.session.title);
                    const age = formatAge(sessionChangedAtMs(item.session), now);
                    const seenTitle = item.seen ? es.inbox.markUnseen : es.inbox.markSeen;

                    return (
                      <li
                        key={item.session.id}
                        className={`pas-inbox-row${isSelected ? " is-selected" : ""}${canMark && item.seen ? " is-seen" : ""}`}
                        data-testid="inbox-row"
                        data-session-id={item.session.id}
                        data-group={item.group}
                        data-seen={String(item.seen)}
                        aria-current={isSelected ? "true" : undefined}
                      >
                        <button
                          type="button"
                          className="pas-inbox-row-select"
                          onClick={() => {
                            onSelectSession(item.session.id);
                            if (isNarrowLayout()) {
                              setNarrowDetailOpen(true);
                            }
                          }}
                        >
                          <span className="pas-inbox-row-logo" aria-hidden="true">
                            {logo ? <AgentLogo agent={logo} size={16} /> : <TerminalWindow size={15} />}
                          </span>
                          <span className="pas-inbox-row-main">
                            <span className="pas-inbox-row-top">
                              <span className="pas-inbox-row-title" title={item.session.title}>
                                {title}
                              </span>
                              <span className="pas-inbox-row-proj" title={proj.name}>
                                · {proj.name}
                              </span>
                              <span className="pas-inbox-row-time">{age}</span>
                            </span>
                            <span className="pas-inbox-row-sub">
                              <span className="pas-inbox-row-state" aria-hidden="true">
                                {renderItemStateIcon(item, 13)}
                              </span>
                              <span className="pas-inbox-row-msg">{item.line}</span>
                            </span>
                          </span>
                        </button>
                        {canMark && item.seenKey && (
                          <button
                            type="button"
                            className="pas-inbox-row-seen-btn"
                            title={seenTitle}
                            aria-label={seenTitle}
                            onClick={(e) => {
                              e.stopPropagation();
                              onMarkSeen(item.seenKey!, !item.seen);
                            }}
                          >
                            {item.seen ? (
                              <EyeSlash size={13} aria-hidden="true" />
                            ) : (
                              <Check size={13} aria-hidden="true" />
                            )}
                          </button>
                        )}
                      </li>
                    );
                  }),
                ];
              })}
            </ul>
          </div>

          <div
            className="pas-inbox-detail"
            data-testid="inbox-detail"
            aria-label={es.inbox.detailAria}
          >
            {selectedItem && (
              <>
                <div className="pas-inbox-detail-head">
                  <button
                    type="button"
                    className="pas-inbox-btn is-ghost pas-inbox-back"
                    data-testid="inbox-back"
                    onClick={() => {
                      restoreFocusToRowRef.current = true;
                      setNarrowDetailOpen(false);
                    }}
                  >
                    <ArrowLeft size={14} aria-hidden="true" />
                    <span>{es.inbox.backToList}</span>
                  </button>
                  <div className="pas-inbox-detail-meta">
                    {(() => {
                      const logo = sessionAgentLogoKind(selectedItem.session, accountsById);
                      return logo ? (
                        <AgentLogo agent={logo} size={16} />
                      ) : (
                        <TerminalWindow size={15} className="t3" aria-hidden="true" />
                      );
                    })()}
                    <div className="pas-inbox-detail-meta-text">
                      <span className="pas-inbox-detail-title" title={selectedItem.session.title}>
                        {sessionDisplayTitle(selectedItem.session.title)}
                      </span>
                      <span className="pas-inbox-detail-sub">
                        <span>{projectKeyForSession(selectedItem, projectsById).name}</span>
                        {(() => {
                          const branch = resolveSessionBranch(selectedItem.session);
                          if (!branch) return null;
                          return (
                            <>
                              <span>·</span>
                              <GitBranch size={12} aria-hidden="true" />
                              <span>{branch}</span>
                            </>
                          );
                        })()}
                      </span>
                    </div>
                  </div>
                  {canMarkSelectedSeen && selectedItem.seenKey && (
                    <div className="pas-inbox-detail-head-acts">
                      <button
                        type="button"
                        className="pas-inbox-btn"
                        data-testid="inbox-mark-seen"
                        onClick={() =>
                          onMarkSeen(selectedItem.seenKey!, !selectedItem.seen)
                        }
                      >
                        {selectedItem.seen ? (
                          <EyeSlash size={13} aria-hidden="true" />
                        ) : (
                          <Eye size={13} aria-hidden="true" />
                        )}
                        <span>
                          {selectedItem.seen ? es.inbox.seenLabel : es.inbox.markSeen}
                        </span>
                      </button>
                    </div>
                  )}
                </div>

                <div className="pas-inbox-detail-scroll">
                  <div className="pas-inbox-detail-inner">
                    <div className="pas-inbox-ctx">
                      {renderItemStateIcon(selectedItem, 13)}
                      <span>{detailContextLabel(selectedItem)}</span>
                      <span className="pas-inbox-ctx-time">
                        {[
                          sessionAgentDisplayName(selectedItem.session, accountsById),
                          `hace ${formatAge(sessionChangedAtMs(selectedItem.session), now)}`,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </div>

                    {selectedItem.message && (
                      <div className="pas-inbox-msg">
                        <ChatMarkdown
                          text={selectedItem.message}
                          onOpenFile={(rawPath, line) =>
                            onOpenFile(selectedItem.session.id, rawPath, line)
                          }
                          onOpenUrl={onOpenUrl}
                        />
                      </div>
                    )}

                    {selectedItem.permission && (
                      <PermissionCard
                        item={selectedItem.permission}
                        busy={
                          resolvingPermKey ===
                          `${selectedItem.session.id}:${selectedItem.permission.requestId}`
                        }
                        onResolve={(requestId, choice) => {
                          const key = `${selectedItem.session.id}:${requestId}`;
                          setResolvingPermKey(key);
                          void Promise.resolve(
                            onPermission(selectedItem.session.id, requestId, choice),
                          ).finally(() => {
                            setResolvingPermKey((prev) => (prev === key ? null : prev));
                          });
                        }}
                      />
                    )}

                    {selectedItem.group === "failed" &&
                      selectedFailedChecks.length > 0 && (
                        <div className="pas-inbox-checks">
                          {selectedFailedChecks.map((check) => (
                            <div key={check.name} className="pas-inbox-check-row">
                              <span className="st-err" aria-hidden="true">
                                <StateIcon state={{ state: "exited", code: 1 }} hasWorked size={14} />
                              </span>
                              <span className="pas-inbox-check-name">{check.name}</span>
                            </div>
                          ))}
                        </div>
                      )}

                    {selectedItem.group === "failed" &&
                      selectedFailedChecks.length === 0 &&
                      selectedItem.session.last_line &&
                      selectedItem.session.last_line !== selectedItem.message && (
                        <pre className="pas-inbox-out">{selectedItem.session.last_line}</pre>
                      )}

                    {selectedLastTurnDiffs && (
                      <div className="pas-inbox-stats">
                        <span>
                          {selectedLastTurnDiffs.files}{" "}
                          {selectedLastTurnDiffs.files === 1 ? "archivo" : "archivos"}
                        </span>
                        <span>·</span>
                        <span>
                          <b className="is-add">+{selectedLastTurnDiffs.added}</b>{" "}
                          <b className="is-del">−{selectedLastTurnDiffs.removed}</b>
                        </span>
                      </div>
                    )}

                    <div className="pas-inbox-primary-row">
                      <button
                        type="button"
                        className={`pas-inbox-btn${selectedItem.permission ? "" : " is-primary"}`}
                        data-testid="inbox-open-session"
                        onClick={() =>
                          onOpenSession(selectedItem.session.id, selectedItem.seenKey)
                        }
                      >
                        <ArrowSquareOut size={13} aria-hidden="true" />
                        <span>{es.inbox.openSession}</span>
                      </button>
                    </div>
                  </div>
                </div>

                <div className="pas-inbox-detail-foot">
                  <span>
                    <kbd>↑</kbd>
                    <kbd>↓</kbd> {es.inbox.shortcuts.move}
                  </span>
                  <span>
                    <kbd>Enter</kbd> {es.inbox.shortcuts.open}
                  </span>
                  {canMarkSelectedSeen && (
                    <span>
                      <kbd>E</kbd> {es.inbox.shortcuts.markSeen}
                    </span>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
