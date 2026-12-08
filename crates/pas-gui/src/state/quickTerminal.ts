import type { SessionInfo } from "../api/pas";

export type QuickTerminalMode = "floating" | "docked";

export interface QuickPlaceRef {
  project_id: string;
  worktree_id: string | null;
  index: number;
}

export interface QuickInfo {
  session_id: string;
  place: QuickPlaceRef;
  ordinal: number;
  state?: "running" | "waiting" | "idle" | "exited";
  has_child: boolean;
  child_cmd?: string | null;
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface QuickTerminalSettings {
  mode: QuickTerminalMode;
  bounds: Bounds;
}

export const DEFAULT_QUICK_TERMINAL_BOUNDS: Bounds = {
  x: 0,
  y: 0,
  width: 720,
  height: 360,
};

const MIN_BOUNDS = { width: 420, height: 220 };
const SETTINGS_KEY = "pas.quick-terminal";

export function clampBounds(
  bounds: Bounds,
  viewport: { width: number; height: number },
  min = MIN_BOUNDS,
): Bounds {
  const width = Math.min(Math.max(bounds.width, min.width), Math.max(min.width, viewport.width));
  const height = Math.min(Math.max(bounds.height, min.height), Math.max(min.height, viewport.height));
  return {
    width,
    height,
    x: Math.max(0, Math.min(bounds.x, viewport.width - width)),
    y: Math.max(0, Math.min(bounds.y, viewport.height - height)),
  };
}

export function quickTerminalMode(viewportWidth: number): QuickTerminalMode {
  return viewportWidth < 480 ? "docked" : "floating";
}

export function placeLabel(place: QuickPlaceRef, ordinal = 1): string {
  const base = place.index === 0 ? "P" : String(place.index);
  return ordinal > 1 ? `${base}·${ordinal}` : base;
}

function placeForSession(session: SessionInfo): QuickPlaceRef | null {
  if (!session.project_id) return null;
  return {
    project_id: session.project_id,
    worktree_id: session.worktree?.id ?? null,
    index: session.worktree?.place_index ?? 0,
  };
}

export function nextPlaceOnFocus(
  sessionId: string,
  sessions: SessionInfo[],
  quickList: QuickInfo[],
): QuickPlaceRef | null {
  const session = sessions.find((item) => item.id === sessionId);
  if (!session) return null;
  const place = placeForSession(session);
  if (!place) return null;
  return quickList.some(
    (item) =>
      item.place.project_id === place.project_id &&
      item.place.worktree_id === place.worktree_id,
  )
    ? place
    : place;
}

export function loadQuickTerminalSettings(): QuickTerminalSettings {
  const fallback: QuickTerminalSettings = {
    mode: "floating",
    bounds: { ...DEFAULT_QUICK_TERMINAL_BOUNDS },
  };
  try {
    const raw = globalThis.localStorage?.getItem(SETTINGS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<QuickTerminalSettings>;
    return {
      mode: parsed.mode === "docked" ? "docked" : "floating",
      bounds: { ...DEFAULT_QUICK_TERMINAL_BOUNDS, ...(parsed.bounds ?? {}) },
    };
  } catch {
    return fallback;
  }
}

export function saveQuickTerminalSettings(settings: QuickTerminalSettings): void {
  try {
    globalThis.localStorage?.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // localStorage may be blocked by the host window or private mode.
  }
}

export function shortcutTogglesQuickTerminal(event: KeyboardEvent): boolean {
  return event.type === "keydown" && event.ctrlKey && !event.altKey && !event.metaKey && event.code === "Backquote";
}
