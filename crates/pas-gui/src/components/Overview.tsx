import { useEffect, useRef, useState } from "react";
import { ArrowSquareOut, CaretDown, CaretUp, Checks, Plus } from "@phosphor-icons/react";
import pasMarkUrl from "../assets/pas-mark-sin-broche.svg";
import type {
  AccountInfo,
  PermissionChoice,
  ProjectInfo,
  SessionInfo,
  ExternalConversation,
  WorktreeInfo,
} from "../api/pas";
import { api } from "../api/pas";
import { es } from "../i18n/es";
import "../overview.css";
import type { ChatItem } from "../state/chat";
import {
  buildOverview,
  doneColumnLabels,
  findOutsideConversationOwner,
  outsideConversationKey,
  resolveOverviewVisibility,
  resumeOutsideConversation,
} from "../state/overview";
import type { SidebarViewMode } from "../state/sidebar";
import { AdoptConversationDialog } from "./AdoptConversationDialog";
import { OverviewCard } from "./OverviewCard";
import { StateIcon } from "./SessionStateIndicator";
import { AgentLogo } from "./AgentLogo";
import type { AgentLogoKind } from "./AgentLogo";
import { PageHeader } from "./PageChrome";

interface OverviewProps {
  sessions: SessionInfo[];
  projectsById: ReadonlyMap<string, ProjectInfo>;
  accountsById: ReadonlyMap<string, AccountInfo>;
  worktreesByProject?: ReadonlyMap<string, WorktreeInfo[]>;
  chatBySession: ReadonlyMap<string, ChatItem[]>;
  seenAt: Record<string, number>;
  viewMode: SidebarViewMode;
  isDetachedWindow?: boolean;
  onChangeViewMode: (mode: SidebarViewMode) => void;
  onOpenSession: (sessionId: string) => void;
  onPermission: (
    sessionId: string,
    requestId: string,
    choice: PermissionChoice,
  ) => void;
  onReopenSession: (sessionId: string) => void;
  onMarkAllSeen: (sessionIds: string[]) => void;
  onNewSession: () => void;
  onOpenWindow?: (kind: "todos" | "mini") => void;
  onAnswerInInbox?: (sessionId: string) => void;
}

export function Overview({
  sessions,
  projectsById,
  accountsById,
  worktreesByProject,
  chatBySession,
  seenAt,
  viewMode,
  isDetachedWindow = false,
  onChangeViewMode,
  onOpenSession,
  onPermission,
  onReopenSession,
  onMarkAllSeen,
  onNewSession,
  onOpenWindow,
  onAnswerInInbox,
}: OverviewProps) {
  const [now, setNow] = useState<number>(() => Date.now());
  const [inactiveOpen, setInactiveOpen] = useState(false);
  const [winMenuOpen, setWinMenuOpen] = useState(false);
  const [outside, setOutside] = useState<ExternalConversation[]>([]);
  const [selectedOutside, setSelectedOutside] = useState<string | null>(null);
  const [outsideError, setOutsideError] = useState<string | null>(null);
  const [resumingOutsideKey, setResumingOutsideKey] = useState<string | null>(null);
  const [adoptTarget, setAdoptTarget] = useState<ExternalConversation | null>(null);
  const [adoptExistingSessionId, setAdoptExistingSessionId] = useState<string | null>(null);
  const [adoptError, setAdoptError] = useState<string | null>(null);
  const resumingOutsideRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    void api.externalList().then(setOutside).catch((err) => setOutsideError(String(err)));
  }, [sessions.length]);

  useEffect(() => {
    if (!winMenuOpen) return;
    const close = () => setWinMenuOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [winMenuOpen]);

  const hasActiveTimers = sessions.some(
    (s) => s.state.state === "waiting" || s.state.state === "running",
  );

  useEffect(() => {
    if (!hasActiveTimers) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasActiveTimers]);

  const columns = buildOverview({
    sessions,
    projectsById,
    accountsById,
    chatBySession,
    seenAt,
    mode: viewMode,
    now,
  });

  const summaryParts = [
    sessions.length === 1 ? "1 sesión" : `${sessions.length} sesiones`,
  ];
  const needsCount = sessions.filter((s) => s.state.state === "waiting").length;
  const workingCount = sessions.filter((s) => s.state.state === "running").length;
  if (needsCount > 0) summaryParts.push(needsCount === 1 ? "1 te necesita" : `${needsCount} te necesitan`);
  if (workingCount > 0) summaryParts.push(`${workingCount} trabajando`);
  const doneColumn = columns.find((col) => col.id === "done");
  const inactive = doneColumn?.inactive ?? [];
  const { showEmptyState, showInactive, showOutside } = resolveOverviewVisibility({
    sessionCount: sessions.length,
    viewMode,
    inactiveCount: inactive.length,
    outsideCount: outside.length,
    hasOutsideError: outsideError !== null,
  });

  const outsideSection = showOutside ? (
    <section data-testid="outside-conversations" className="pas-ov-outside" aria-label="Fuera de pas">
      <h2>Fuera de pas</h2>
      {outsideError && <p role="alert">{outsideError}</p>}
      {outside.map((item) => {
        const key = outsideConversationKey(item);
        const selected = selectedOutside === key;
        const logo: AgentLogoKind = item.agent === "agy" ? "antigravity" : item.agent;
        return <article key={key} data-testid="outside-row" data-id={item.id} className={selected ? "is-selected" : ""} onClick={() => setSelectedOutside(key)}>
          <AgentLogo agent={logo} />
          <div><strong>{item.title || "Sin título"}</strong><p>{item.last_message}</p><small>{item.cwd}</small></div>
          {selected && (
            <button
              type="button"
              disabled={resumingOutsideKey === key}
              onClick={(e) => {
                e.stopPropagation();
                setAdoptError(null);
                const owner = findOutsideConversationOwner(sessions, item, accountsById);
                setAdoptExistingSessionId(owner?.id ?? null);
                setAdoptTarget(item);
              }}
            >
              Seguir en pas
            </button>
          )}
        </article>;
      })}
    </section>
  ) : null;

  return (
    <section className="pas-ov" aria-label="Todos">
      <PageHeader title="Todos" summary={<span className="pas-ov-sum">{summaryParts.join(" · ")}</span>} actions={<div className="pas-ov-right">
          <div className="pas-ov-seg" role="group" aria-label="Agrupación">
            <button
              type="button"
              className={viewMode === "state" ? "is-active" : ""}
              aria-pressed={viewMode === "state"}
              onClick={() => onChangeViewMode("state")}
            >
              Estado
            </button>
            <button
              type="button"
              className={viewMode === "project" ? "is-active" : ""}
              aria-pressed={viewMode === "project"}
              onClick={() => onChangeViewMode("project")}
            >
              Proyecto
            </button>
          </div>
          {!isDetachedWindow && onOpenWindow && (
            <div className="pas-ov-win-wrap">
              <button
                type="button"
                className="pas-ov-win-btn"
                data-testid="overview-open-todos-win"
                onClick={() => onOpenWindow("todos")}
              >
                <ArrowSquareOut size={16} />
                <span>Ventana aparte</span>
              </button>
              <button
                type="button"
                className="pas-ov-win-caret"
                aria-label="Opciones de ventana aparte"
                aria-haspopup="menu"
                aria-expanded={winMenuOpen}
                data-testid="overview-win-menu-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  setWinMenuOpen((prev) => !prev);
                }}
              >
                <CaretDown size={16} />
              </button>
              {winMenuOpen && (
                <div
                  className="pas-menu pas-ov-win-menu"
                  role="menu"
                  onMouseDown={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="pas-menu-item"
                    onClick={() => {
                      setWinMenuOpen(false);
                      onOpenWindow("todos");
                    }}
                  >
                    <span>Ventana aparte (Todos)</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="pas-menu-item"
                    data-testid="overview-open-mini-win"
                    onClick={() => {
                      setWinMenuOpen(false);
                      onOpenWindow("mini");
                    }}
                  >
                    <span>Mini ventana</span>
                    <kbd style={{ marginLeft: "auto" }}>Ctrl+Shift+M</kbd>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>} />

      {showEmptyState ? (
        <div className={`pas-ov-empty${showOutside ? " has-outside" : ""}`} role="status">
          <img src={pasMarkUrl} alt="" className="pas-ov-empty-mark" />
          <p>{es.overview.emptyBody}</p>
          <button
            type="button"
            className="pas-empty-cta"
            onClick={onNewSession}
          >
            <Plus size={16} aria-hidden="true" />
            <span>{es.overview.emptyAction}</span>
          </button>
        </div>
      ) : (
        <div className={`pas-ov-cols${viewMode === "project" ? " is-project" : ""}`}>
          {columns.map((col) => {
            const isDone = col.id === "done";
            const doneLabels = isDone
              ? doneColumnLabels(col.cards.length, col.inactive?.length ?? 0)
              : null;
            return (
              <div key={col.id} className="pas-ov-col" data-overview-col={col.id}>
                <div className="pas-ov-colh">
                  {col.id === "needs" && <StateIcon state={{ state: "waiting" }} hasWorked />}
                  {col.id === "working" && <StateIcon state={{ state: "running" }} hasWorked />}
                  {col.id === "done" && <StateIcon state={{ state: "idle" }} hasWorked />}
                  {col.id === "interrupted" && <StateIcon state={{ state: "interrupted" }} hasWorked />}
                  <span>{col.title}</span>
                  <small>
                    {doneLabels?.count ?? col.cards.length}
                  </small>
                  {isDone && col.cards.length > 0 && (
                    <button
                      type="button"
                      className="pas-ov-markall"
                      onClick={() =>
                        onMarkAllSeen(col.cards.map((c) => c.sessionId))
                      }
                    >
                      <Checks size={16} />
                      <span>Marcar vistas</span>
                    </button>
                  )}
                </div>

                <div className="pas-ov-col-scroll">
                  {col.cards.length === 0 ? (
                    <div className="pas-ov-empty-col">{doneLabels?.empty ?? "Nada acá"}</div>
                  ) : (
                    col.cards.map((card) => (
                      <OverviewCard
                        key={card.sessionId}
                        card={card}
                        showStateDot={viewMode === "project"}
                        onOpen={onOpenSession}
                        onPermission={onPermission}
                        onReopen={onReopenSession}
                        onAnswerInInbox={!isDetachedWindow ? onAnswerInInbox : undefined}
                      />
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showInactive && (
        <div className="pas-ov-inactive">
          <button
            type="button"
            className="pas-ov-idlebox"
            aria-expanded={inactiveOpen}
            onClick={() => setInactiveOpen((prev) => !prev)}
          >
            <span className="pas-dot-idle" aria-hidden="true" />
            <span>
              <b>Inactivas</b> {inactive.length} · ya vistas
            </span>
            {inactiveOpen ? (
              <CaretUp size={16} style={{ marginLeft: "auto" }} />
            ) : (
              <CaretDown size={16} style={{ marginLeft: "auto" }} />
            )}
          </button>
          {inactiveOpen && (
            <div className="pas-ov-inactive-grid">
              {inactive.map((card) => (
                <OverviewCard
                  key={card.sessionId}
                  card={card}
                  onOpen={onOpenSession}
                  onPermission={onPermission}
                  onReopen={onReopenSession}
                  onAnswerInInbox={!isDetachedWindow ? onAnswerInInbox : undefined}
                />
              ))}
            </div>
          )}
        </div>
      )}
      {outsideSection}
      <AdoptConversationDialog
        item={adoptTarget}
        projectsById={projectsById}
        accountsById={accountsById}
        sessions={sessions}
        worktreesByProject={worktreesByProject}
        existingSessionId={adoptExistingSessionId}
        submitting={adoptTarget ? resumingOutsideKey === outsideConversationKey(adoptTarget) : false}
        error={adoptError}
        onCancel={() => {
          setAdoptTarget(null);
          setAdoptExistingSessionId(null);
          setAdoptError(null);
        }}
        onConfirm={() => {
          if (!adoptTarget) return;
          const target = adoptTarget;
          const key = outsideConversationKey(target);
          void resumeOutsideConversation({
            item: target,
            inFlight: resumingOutsideRef.current,
            invoke: (agent, id, opts) => api.externalResume(agent, id, opts),
            onStart: (k) => {
              setAdoptError(null);
              setResumingOutsideKey(k);
            },
            onDone: () => setResumingOutsideKey(null),
            onExisting: (sessionId) => {
              setAdoptExistingSessionId(sessionId);
            },
            onOpenSession: (sessionId) => {
              setOutside((prev) =>
                prev.filter((x) => outsideConversationKey(x) !== key),
              );
              setAdoptTarget(null);
              setAdoptExistingSessionId(null);
              onOpenSession(sessionId);
            },
            onError: (err) => setAdoptError(es.adoptDialog.resumeError(err)),
          });
        }}
        onGoToSession={(sessionId) => {
          if (adoptTarget) {
            const key = outsideConversationKey(adoptTarget);
            setOutside((prev) =>
              prev.filter((x) => outsideConversationKey(x) !== key),
            );
          }
          setAdoptTarget(null);
          setAdoptExistingSessionId(null);
          setAdoptError(null);
          onOpenSession(sessionId);
        }}
      />
    </section>
  );
}
