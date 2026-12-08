import { useRef, useState } from "react";
import { ChatCircle, Plus, Terminal, X } from "@phosphor-icons/react";
import type { SessionInfo, SessionState } from "../api/pas";
import { es } from "../i18n/es";
import type { DockSide, TabLayout } from "../state/layout";
import { sessionDisplayTitle } from "../state/sidebar";
import { sessionHasWorked, SessionStateIndicator } from "./SessionStateIndicator";

interface TabsProps {
  tabs: TabLayout[];
  activeTabId: string | null;
  sessionsById: Map<string, SessionInfo>;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onNewSession: () => void;
  onDockTab: (tabId: string, targetSessionId: string, side: DockSide) => void;
  onDockPreview: (preview: { sessionId: string; side: DockSide } | null) => void;
}

interface DragState {
  tabId: string;
  startX: number;
  startY: number;
  x: number;
  y: number;
  started: boolean;
  targetSessionId: string | null;
  side: DockSide | null;
}

function dockTargetAt(x: number, y: number): { sessionId: string; side: DockSide } | null {
  const pane = document.elementFromPoint(x, y)?.closest<HTMLElement>(".pas-pane");
  const sessionId = pane?.dataset.sessionId;
  if (!pane || !sessionId) return null;
  const rect = pane.getBoundingClientRect();
  const distances = [
    { side: "left" as const, distance: x - rect.left },
    { side: "right" as const, distance: rect.right - x },
    { side: "top" as const, distance: y - rect.top },
    { side: "bottom" as const, distance: rect.bottom - y },
  ];
  const side = distances.reduce((nearest, candidate) =>
    candidate.distance < nearest.distance ? candidate : nearest,
  ).side;
  return { sessionId, side };
}

export function statusDotClass(state: SessionState | undefined): string {
  if (!state) return "is-idle";
  if (state.state === "starting") return "is-idle";
  if (state.state === "running") return "is-ok";
  if (state.state === "waiting") return "is-wait";
  if (state.state === "idle") return "is-idle";
  if (state.state === "interrupted") return "is-interrupted";
  return state.code === 0 ? "is-idle" : "is-err";
}

export function Tabs({
  tabs,
  activeTabId,
  sessionsById,
  onSelectTab,
  onCloseTab,
  onNewSession,
  onDockTab,
  onDockPreview,
}: TabsProps) {
  const dragRef = useRef<DragState | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);

  function finishDrag(cancelled: boolean) {
    const current = dragRef.current;
    if (current?.started && !cancelled && current.targetSessionId && current.side) {
      onDockTab(current.tabId, current.targetSessionId, current.side);
    }
    dragRef.current = null;
    setDrag(null);
    onDockPreview(null);
    window.removeEventListener("pointermove", moveDrag);
    window.removeEventListener("pointerup", endDrag);
    window.removeEventListener("keydown", cancelDrag);
  }

  function moveDrag(event: PointerEvent) {
    const current = dragRef.current;
    if (!current) return;
    const next = { ...current, x: event.clientX, y: event.clientY };
    if (!next.started && Math.hypot(next.x - next.startX, next.y - next.startY) < 6) return;
    next.started = true;
    const target = dockTargetAt(next.x, next.y);
    next.targetSessionId = target?.sessionId ?? null;
    next.side = target?.side ?? null;
    dragRef.current = next;
    setDrag(next);
    onDockPreview(target);
  }

  function endDrag() {
    finishDrag(false);
  }

  function cancelDrag(event: KeyboardEvent) {
    if (event.key === "Escape") finishDrag(true);
  }

  function startDrag(event: React.PointerEvent<HTMLDivElement>, tabId: string) {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
    const initial: DragState = {
      tabId,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      started: false,
      targetSessionId: null,
      side: null,
    };
    dragRef.current = initial;
    setDrag(initial);
    event.currentTarget.setPointerCapture(event.pointerId);
    window.addEventListener("pointermove", moveDrag);
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("keydown", cancelDrag);
  }

  if (tabs.length <= 1) {
    return null;
  }

  return (
    <div className="pas-tabs" role="tablist">
      {tabs.map((tab) => {
        const focused = sessionsById.get(tab.focusedSessionId);
        const isActive = tab.id === activeTabId;
        const rawTitle = focused?.title || tab.focusedSessionId;
        const label = sessionDisplayTitle(rawTitle);
        return (
          <div
            key={tab.id}
            role="tab"
            data-session-id={tab.focusedSessionId}
            aria-selected={isActive}
            tabIndex={isActive ? 0 : -1}
            className={`pas-tab pas-dock-tab${isActive ? " is-active" : ""}${drag?.started && drag.tabId === tab.id ? " is-dragging" : ""}`}
            onPointerDown={(e) => startDrag(e, tab.id)}
            onClick={() => onSelectTab(tab.id)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onSelectTab(tab.id);
              }
            }}
          >
            <SessionStateIndicator
              session={focused}
              hasWorked={focused ? sessionHasWorked(focused) : false}
            />
            {focused?.mode === "chat" ? (
              <ChatCircle size={16} weight={isActive ? "fill" : "regular"} className="pas-tab-mode-icon" />
            ) : (
              <Terminal size={16} weight={isActive ? "fill" : "regular"} className="pas-tab-mode-icon" />
            )}
            <span title={rawTitle}>{label}</span>
            <button
              type="button"
              className="pas-tab-close"
              title={es.tabs.closeTabTooltip}
              aria-label={es.tabs.closeTabTooltip}
              onClick={(e) => {
                e.stopPropagation();
                onCloseTab(tab.id);
              }}
            >
              <X size={12} />
            </button>
          </div>
        );
      })}
      <button
        type="button"
        className="pas-tab-plus"
        title={es.tabs.newTabTooltip}
        aria-label={es.tabs.newTabTooltip}
        onClick={onNewSession}
      >
        <Plus size={16} />
      </button>
      {drag?.started && (
        <div
          className="pas-dock-tab-ghost"
          style={{ left: drag.x + 12, top: drag.y + 12 }}
          aria-hidden="true"
        >
          <SessionStateIndicator session={sessionsById.get(tabs.find((tab) => tab.id === drag.tabId)?.focusedSessionId ?? "")} />
          <span>{sessionDisplayTitle(sessionsById.get(tabs.find((tab) => tab.id === drag.tabId)?.focusedSessionId ?? "")?.title || drag.tabId)}</span>
        </div>
      )}
    </div>
  );
}
