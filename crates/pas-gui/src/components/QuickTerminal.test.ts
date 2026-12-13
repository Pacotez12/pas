import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { QuickInfo, SessionInfo } from "../api/pas";
import { QuickTerminal } from "./QuickTerminal";

Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: { innerWidth: 1280, innerHeight: 900 },
});

function session(overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id: "session-test",
    title: "Terminal de prueba",
    cwd: "/tmp/pas-test",
    command: ["sh"],
    state: { state: "interrupted" },
    created_at: 0,
    project_id: null,
    account_id: null,
    mode: "terminal",
    kind: "quick",
    ...overrides,
  };
}

function quickInfo(current: SessionInfo): QuickInfo {
  return {
    session_id: current.id,
    place: { project_id: "", worktree_id: null, index: 0 },
    ordinal: 1,
    state: current.state,
    has_child: false,
  };
}

function renderQuick(current: SessionInfo) {
  return renderToStaticMarkup(createElement(QuickTerminal, {
    session: current,
    quickList: [quickInfo(current)],
    title: current.title,
    path: current.cwd,
    onHide: vi.fn(),
    onClose: vi.fn(async () => {}),
    onNew: vi.fn(async () => {}),
    onSelect: vi.fn(),
  }));
}

describe("QuickTerminal · sesión restaurada", () => {
  it("muestra la banda de reinicio y permite abrir otra", () => {
    const html = renderQuick(session({ restored: true }));

    expect(html).toContain("pas se reinició mientras esta sesión estaba abierta.");
    expect(html).toContain("Esto es lo último que mostró.");
    expect(html).toContain("Abrir de nuevo");
  });

  it("indica cuando el historial fue recortado", () => {
    const html = renderQuick(session({ restored: true, history_truncated: true }));

    expect(html).toContain("Historial recortado.");
  });

  it("no muestra la banda para una sesión viva normal", () => {
    const html = renderQuick(session({ state: { state: "running" } }));

    expect(html).not.toContain("pas se reinició mientras esta sesión estaba abierta.");
    expect(html).not.toContain("Historial recortado.");
  });
});
