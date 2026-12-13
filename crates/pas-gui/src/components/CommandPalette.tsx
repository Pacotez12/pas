import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowsClockwise,
  Code,
  Folder,
  FolderPlus,
  Gear,
  HardDrives,
  MagnifyingGlass,
  Plus,
  SquaresFour,
  UserCircle,
} from "@phosphor-icons/react";
import {
  api,
  type AccountInfo,
  type ChatEvent,
  type ProjectInfo,
  type SessionInfo,
  type SessionState,
} from "../api/pas";
import { es } from "../i18n/es";
import type { GuiLayout } from "../state/layout";
import { paletteTabs } from "../state/overview";
import {
  buildPaletteItems,
  filterPaletteItems,
  formatPaletteTabLabel,
  groupConversationHits,
  type PaletteAction,
  type PaletteItem,
  type PaletteSection,
  type PaletteConversationHit,
} from "../state/palette";
import { buildSnippetAroundQuery, findTextRanges } from "../state/chatFind";
import {
  formatSince,
  sessionAgentDisplayName,
  sessionChangedAtMs,
  sessionDisplayTitle,
} from "../state/sidebar";
import { AgentLogo, type AgentLogoKind } from "./AgentLogo";
import { sessionHasWorked, StateIcon } from "./SessionStateIndicator";

interface CommandPaletteProps {
  open: boolean;
  layout: GuiLayout;
  sessions: SessionInfo[];
  projects: ProjectInfo[];
  projectsById: ReadonlyMap<string, ProjectInfo>;
  accountsById: ReadonlyMap<string, AccountInfo>;
  hasActiveSession: boolean;
  overviewShortcut?: string;
  onClose: () => void;
  onSelectSession: (session: SessionInfo) => void;
  onNewSessionForProject: (project: ProjectInfo) => void;
  onOpenPathInEditor: (path: string) => void;
  onRunAction: (actionId: string) => void;
  onOpenConversationHit?: (session: SessionInfo, itemId: number, query: string) => void;
}

function extractChatEventText(ev: ChatEvent | undefined): string | null {
  if (!ev) return null;
  switch (ev.type) {
    case "user_message":
    case "agent_chunk":
      return ev.text;
    case "tool_call":
      return ev.title;
    case "error":
      return ev.message;
    default:
      return null;
  }
}

function resolveSessionLogoKind(
  session: SessionInfo | undefined,
  accountsById: ReadonlyMap<string, AccountInfo>,
): AgentLogoKind {
  const account = session?.account_id ? accountsById.get(session.account_id) : undefined;
  if (account) return account.agent === "agy" ? "antigravity" : account.agent;
  const base = (session?.command[0] ?? "").split("/").pop() ?? "";
  if (base === "codex" || base === "codex-acp") return "codex";
  if (base === "agy") return "antigravity";
  return "claude";
}

function formatConversationWho(
  who: string,
  session: SessionInfo | undefined,
  accountsById: ReadonlyMap<string, AccountInfo>,
): string {
  if (who === "user") return "Vos";
  if (who === "tool") return "Herramienta";
  const kind = resolveSessionLogoKind(session, accountsById);
  if (kind === "codex") return "Codex";
  if (kind === "antigravity") return "Antigravity";
  return "Claude";
}

function SnippetHighlight({ text, query }: { text: string; query: string }) {
  const trimmed = query.trim();
  if (!trimmed) return <>{text}</>;
  let ranges = findTextRanges(text, trimmed);
  if (ranges.length === 0) {
    const terms = trimmed.split(/\s+/).filter(Boolean);
    const merged: [number, number][] = [];
    for (const term of terms) {
      merged.push(...findTextRanges(text, term));
    }
    merged.sort((a, b) => a[0] - b[0]);
    ranges = merged;
  }
  if (ranges.length === 0) return <>{text}</>;

  const parts: Array<{ text: string; hit: boolean }> = [];
  let cursor = 0;
  for (const [s, e] of ranges) {
    if (s < cursor) continue;
    if (s > cursor) parts.push({ text: text.slice(cursor, s), hit: false });
    parts.push({ text: text.slice(s, e), hit: true });
    cursor = e;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), hit: false });
  return (
    <>
      {parts.map((p, i) =>
        p.hit ? (
          <mark key={i} className="pas-find-hit">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

function sessionStateLabel(state: SessionState): string {
  if (state.state === "starting") return es.sessionState.starting;
  if (state.state === "running") return es.sessionState.running;
  if (state.state === "waiting") return es.sessionState.waiting;
  if (state.state === "idle") return es.sessionState.idle;
  if (state.state === "interrupted") return es.sessionState.interrupted;
  if (state.code === 0) return es.sessionState.exitedOk;
  return es.sessionState.exitedError(state.code);
}

function sectionTitle(section: PaletteSection): string {
  switch (section) {
    case "sessions":
      return es.palette.sectionSessions;
    case "conversations":
      return "En conversaciones";
    case "projects":
      return es.palette.sectionProjects;
    case "actions":
      return es.palette.sectionActions;
  }
}

function ActionIcon({ id }: { id: string }) {
  switch (id) {
    case "new-session":
      return <Plus size={16} className="pas-pal-ico" />;
    case "overview":
      return <SquaresFour size={16} className="pas-pal-ico" />;
    case "add-project":
      return <FolderPlus size={16} className="pas-pal-ico" />;
    case "add-ssh-host":
      return <HardDrives size={16} className="pas-pal-ico" />;
    case "refresh-ssh-hosts":
      return <ArrowsClockwise size={16} className="pas-pal-ico" />;
    case "accounts":
      return <UserCircle size={16} className="pas-pal-ico" />;
    case "settings":
      return <Gear size={16} className="pas-pal-ico" />;
    case "open-current-editor":
      return <Code size={16} className="pas-pal-ico" />;
    default:
      return <MagnifyingGlass size={16} className="pas-pal-ico" />;
  }
}

export function CommandPalette({
  open,
  layout,
  sessions,
  projects,
  projectsById,
  accountsById,
  hasActiveSession,
  overviewShortcut = "Ctrl+Shift+A",
  onClose,
  onSelectSession,
  onNewSessionForProject,
  onOpenPathInEditor,
  onRunAction,
  onOpenConversationHit,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [conversationHits, setConversationHits] = useState<PaletteConversationHit[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const actions = useMemo<PaletteAction[]>(() => {
    const list: PaletteAction[] = [
      {
        id: "overview",
        label: "Ir a Todos",
        shortcut: overviewShortcut,
      },
      {
        id: "new-session",
        label: es.palette.actionNewSession,
        shortcut: es.sidebar.newSessionShortcut,
      },
      {
        id: "add-project",
        label: es.palette.actionAddProject,
      },
      {
        id: "add-ssh-host",
        label: "Agregar host SSH…",
      },
      {
        id: "refresh-ssh-hosts",
        label: "Actualizar hosts SSH",
      },
      {
        id: "accounts",
        label: es.palette.actionAccounts,
      },
      {
        id: "settings",
        label: es.palette.actionOpenSettings,
      },
    ];
    if (hasActiveSession) {
      list.push({
        id: "open-current-editor",
        label: es.palette.actionOpenCurrentInEditor,
        shortcut: es.contextMenu.openInEditorShortcut,
      });
    }
    return list;
  }, [hasActiveSession, overviewShortcut]);

  const allItems = useMemo(
    () => buildPaletteItems({ sessions, projects, actions, conversations: conversationHits }),
    [sessions, projects, actions, conversationHits],
  );

  useEffect(() => {
    let cancelled = false;
    const trimmed = query.trim();
    if (!open || !trimmed) {
      setConversationHits([]);
      return () => { cancelled = true; };
    }
    void api
      .searchGlobal(trimmed, 30)
      .then(async (raw) => {
        if (cancelled) return;
        const grouped = groupConversationHits(raw as PaletteConversationHit[]);
        if (grouped.length === 0) {
          setConversationHits([]);
          return;
        }
        const enriched = await Promise.all(
          grouped.map(async (hit) => {
            try {
              const history = await api.chatHistory(hit.session_id);
              const original = extractChatEventText(history[hit.item_id]);
              if (original) {
                return {
                  ...hit,
                  snippet: buildSnippetAroundQuery(original, trimmed),
                };
              }
            } catch {
              // Fallback to backend snippet if history cannot be read.
            }
            return {
              ...hit,
              snippet: buildSnippetAroundQuery(hit.snippet, trimmed),
            };
          }),
        );
        if (!cancelled) setConversationHits(enriched);
      })
      .catch(() => {
        if (!cancelled) setConversationHits([]);
      });
    return () => { cancelled = true; };
  }, [open, query]);

  const filtered = useMemo(
    () => filterPaletteItems(allItems, query),
    [allItems, query],
  );

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedIndex(0);
    // Focus immediately without animation delay.
    inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    setSelectedIndex((prev) => {
      if (filtered.length === 0) return 0;
      return Math.min(prev, filtered.length - 1);
    });
  }, [filtered.length]);

  useEffect(() => {
    if (!open) return;
    const container = listRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>(
      `[data-palette-index="${selectedIndex}"]`,
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [open, selectedIndex]);

  const numberedTabs = useMemo(
    () => (query.trim() === "" ? paletteTabs(layout, sessions) : []),
    [layout, sessions, query],
  );

  if (!open) return null;

  function activateItem(item: PaletteItem, altKey: boolean) {
    onClose();
    if (item.section === "sessions") {
      if (altKey) {
        onOpenPathInEditor(item.session.worktree?.path ?? item.session.cwd);
      } else {
        onSelectSession(item.session);
      }
      return;
    }
    if (item.section === "conversations") {
      const session = sessions.find((candidate) => candidate.id === item.hit.session_id);
      if (session) onOpenConversationHit?.(session, item.hit.item_id, query.trim());
      return;
    }
    if (item.section === "projects") {
      if (altKey) {
        onOpenPathInEditor(item.project.path);
      } else {
        onNewSessionForProject(item.project);
      }
      return;
    }
    onRunAction(item.action.id);
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (
      query === "" &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      /^[1-9]$/.test(e.key)
    ) {
      const idx = Number(e.key);
      const tabTarget = numberedTabs.find((t) => t.n === idx);
      if (tabTarget) {
        e.preventDefault();
        onClose();
        onSelectSession(tabTarget.session);
        return;
      }
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filtered.length > 0) {
        setSelectedIndex((prev) => (prev + 1) % filtered.length);
      }
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filtered.length > 0) {
        setSelectedIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const target = filtered[selectedIndex];
      if (target) {
        activateItem(target, e.altKey);
      }
    }
  }

  // Group filtered items preserving their flat indices for keyboard navigation.
  const sections: Array<{
    section: PaletteSection;
    entries: Array<{ item: PaletteItem; flatIndex: number }>;
  }> = [];
  for (let i = 0; i < filtered.length; i += 1) {
    const item = filtered[i];
    const last = sections[sections.length - 1];
    if (last && last.section === item.section) {
      last.entries.push({ item, flatIndex: i });
    } else {
      sections.push({
        section: item.section,
        entries: [{ item, flatIndex: i }],
      });
    }
  }

  return (
    <div
      className="pas-pal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={es.app.searchTooltip}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={handleKeyDown}
    >
      <div className="pas-pal">
        <div className="pas-pal-q-wrap">
          <MagnifyingGlass size={16} className="pas-pal-search-ico" />
          <input
            ref={inputRef}
            type="text"
            className="pas-pal-q"
            value={query}
            placeholder={es.palette.placeholder}
            aria-label={es.palette.placeholder}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
          />
        </div>

        <div ref={listRef} className="pas-pal-list" role="listbox">
          {numberedTabs.length > 0 && (
            <div>
              <div className="pas-pal-sec">Pestañas abiertas</div>
              {numberedTabs.map((entry) => {
                const agent = sessionAgentDisplayName(entry.session, accountsById);
                const proj = entry.session.project_id
                  ? projectsById.get(entry.session.project_id)?.name
                  : undefined;
                const label = formatPaletteTabLabel(
                  sessionDisplayTitle(entry.session.title),
                  agent,
                  proj,
                );
                const tm =
                  entry.session.state.state === "waiting"
                    ? "te necesita"
                    : formatSince(
                        sessionChangedAtMs(entry.session),
                        Date.now(),
                        entry.session.state,
                      );
                return (
                  <button
                    key={entry.sessionId}
                    type="button"
                    className="pas-pal-it"
                    data-palette-tab-n={entry.n}
                    onClick={() => {
                      onClose();
                      onSelectSession(entry.session);
                    }}
                  >
                    <span className="pas-pal-n">{entry.n}</span>
                    <StateIcon
                      state={entry.session.state}
                      hasWorked={sessionHasWorked(entry.session)}
                    />
                    <span className="pas-pal-label">{label}</span>
                    <small className="pas-pal-meta">{tm}</small>
                  </button>
                );
              })}
            </div>
          )}
          {filtered.length === 0 ? (
            <div className="pas-pal-empty">{es.palette.empty}</div>
          ) : (
            sections.map((group) => (
              <div key={group.section}>
                <div className="pas-pal-sec">{sectionTitle(group.section)}</div>
                {group.entries.map(({ item, flatIndex }) => {
                  const isActive = flatIndex === selectedIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      data-section={item.section}
                      data-palette-index={flatIndex}
                      data-palette-id={item.id}
                      className={`pas-pal-it${item.section === "conversations" ? " is-conv" : ""}${isActive ? " is-active" : ""}`}
                      onMouseEnter={() => setSelectedIndex(flatIndex)}
                      onClick={(e) => activateItem(item, e.altKey)}
                    >
                      {item.section === "sessions" ? (
                        <>
                          <StateIcon
                            state={item.session.state}
                            hasWorked={sessionHasWorked(item.session)}
                          />
                          <span className="pas-pal-label">{item.label}</span>
                          <small className="pas-pal-meta">
                            {item.session.mode === "chat"
                              ? es.palette.sessionModeChat
                              : es.palette.sessionModeTerminal}{" "}
                            · {sessionStateLabel(item.session.state)}
                          </small>
                        </>
                      ) : item.section === "conversations" ? (
                        (() => {
                          const convSession = sessions.find(
                            (candidate) => candidate.id === item.hit.session_id,
                          );
                          const projName = convSession?.project_id
                            ? projectsById.get(convSession.project_id)?.name
                            : undefined;
                          const wtLabel =
                            convSession?.worktree?.place_index !== undefined
                              ? `wt ${convSession.worktree.place_index}`
                              : undefined;
                          const placeSub = [projName, wtLabel].filter(Boolean).join(" · ");
                          const when = convSession
                            ? formatSince(
                                sessionChangedAtMs(convSession),
                                Date.now(),
                                convSession.state,
                              )
                            : "";
                          const metaText = [when, String(item.hit.count)]
                            .filter(Boolean)
                            .join(" · ");
                          const whoLabel = formatConversationWho(
                            item.hit.who,
                            convSession,
                            accountsById,
                          );
                          return (
                            <>
                              <span className="pas-pal-conv-av" aria-hidden="true">
                                <AgentLogo
                                  agent={resolveSessionLogoKind(convSession, accountsById)}
                                  size={16}
                                />
                              </span>
                              <span className="pas-pal-conv-body">
                                <span className="pas-pal-conv-head">
                                  <span className="pas-pal-label">
                                    {convSession
                                      ? sessionDisplayTitle(convSession.title)
                                      : item.hit.session_id}
                                  </span>
                                  {placeSub && (
                                    <small className="pas-pal-conv-sub">{placeSub}</small>
                                  )}
                                  {metaText && (
                                    <small className="pas-pal-meta">{metaText}</small>
                                  )}
                                </span>
                                <span className="pas-pal-conv-sn">
                                  <em className="pas-pal-conv-who">{whoLabel}</em>
                                  <SnippetHighlight text={item.hit.snippet} query={query} />
                                </span>
                              </span>
                            </>
                          );
                        })()
                      ) : item.section === "projects" ? (
                        <>
                          <Folder size={16} className="pas-pal-ico" />
                          <span className="pas-pal-label">{item.label}</span>
                          <small className="pas-pal-meta">
                            {es.palette.projectHint}
                          </small>
                        </>
                      ) : (
                        <>
                          <ActionIcon id={item.action.id} />
                          <span className="pas-pal-label">{item.label}</span>
                          {item.action.shortcut && (
                            <small className="pas-pal-meta pas-pal-kbd">
                              {item.action.shortcut}
                            </small>
                          )}
                        </>
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
        {numberedTabs.length > 0 && (
          <div className="pas-pal-ft">
            <span>
              <b>1-9</b> ir a la pestaña
            </span>
            <span>
              <b>↑↓</b> elegir
            </span>
            <span>
              <b>Enter</b> abrir
            </span>
            <span>
              <b>Esc</b> cerrar
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
