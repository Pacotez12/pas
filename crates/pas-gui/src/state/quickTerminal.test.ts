import { describe, expect, it } from "vitest";
import type { SessionInfo } from "../api/pas";
import {
  DEFAULT_QUICK_TERMINAL_BOUNDS,
  clampBounds,
  loadQuickTerminalSettings,
  nextPlaceOnFocus,
  placeLabel,
  quickTerminalMode,
  shortcutTogglesQuickTerminal,
} from "./quickTerminal";

const session = (id: string, index: number): SessionInfo => ({
  id,
  title: id,
  cwd: "/tmp/repo",
  command: ["bash"],
  state: { state: "running" },
  created_at: 1,
  project_id: "p1",
  account_id: null,
  mode: "chat",
  worktree: index === 0 ? null : {
    id: `wt-${index}`,
    project_id: "p1",
    branch: `wt-${index}`,
    base: "main",
    path: `/tmp/wt-${index}`,
    session_id: id,
    state: "active",
    created_at: 1,
    place_index: index,
  },
});

describe("quick terminal state", () => {
  it("clamps the panel inside the viewport and respects 420x220", () => {
    expect(clampBounds({ x: 900, y: 700, width: 100, height: 100 }, { width: 1000, height: 800 })).toEqual({
      x: 580,
      y: 580,
      width: 420,
      height: 220,
    });
  });

  it("uses docked mode below 480px", () => {
    expect(quickTerminalMode(479)).toBe("docked");
    expect(quickTerminalMode(480)).toBe("floating");
  });

  it("labels the principal place, worktree and additional ordinal", () => {
    expect(placeLabel({ project_id: "p1", worktree_id: null, index: 0 })).toBe("P");
    expect(placeLabel({ project_id: "p1", worktree_id: "wt-1", index: 1 })).toBe("1");
    expect(placeLabel({ project_id: "p1", worktree_id: "wt-1", index: 1 }, 2)).toBe("1·2");
  });

  it("moves to the place of the focused session", () => {
    const sessions = [session("s-main", 0), session("s-wt", 2)];
    expect(nextPlaceOnFocus("s-wt", sessions, [])).toEqual({
      project_id: "p1",
      worktree_id: "wt-2",
      index: 2,
    });
  });

  it("uses defaults when localStorage throws", () => {
    const original = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: { getItem: () => { throw new Error("blocked"); } },
    });
    expect(loadQuickTerminalSettings()).toEqual({ mode: "floating", bounds: DEFAULT_QUICK_TERMINAL_BOUNDS });
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: original });
  });

  it("recognizes Ctrl+Backquote by code, not translated key", () => {
    expect(shortcutTogglesQuickTerminal({ type: "keydown", ctrlKey: true, code: "Backquote", key: "²" } as KeyboardEvent)).toBe(true);
    expect(shortcutTogglesQuickTerminal({ type: "keydown", ctrlKey: true, code: "Quote", key: "`" } as KeyboardEvent)).toBe(false);
  });
});
