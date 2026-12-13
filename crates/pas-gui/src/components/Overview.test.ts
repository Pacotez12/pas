import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "../api/pas";
import { Overview } from "./Overview";

function makeSession(overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id: "s1",
    title: "sesión de prueba",
    cwd: "/tmp/repo",
    command: ["claude"],
    state: { state: "idle" },
    created_at: 1_700_000_000,
    state_changed_at: 1_700_000_000_000,
    project_id: null,
    account_id: null,
    mode: "terminal",
    worktree: null,
    ...overrides,
  };
}

function renderOverview(
  sessions: SessionInfo[],
  seenAt: Record<string, number> = {},
  viewMode: "state" | "project" = "state",
): string {
  return renderToStaticMarkup(
    createElement(Overview, {
      sessions,
      projectsById: new Map(),
      accountsById: new Map(),
      chatBySession: new Map(),
      seenAt,
      viewMode,
      onChangeViewMode: vi.fn(),
      onOpenSession: vi.fn(),
      onPermission: vi.fn(),
      onReopenSession: vi.fn(),
      onMarkAllSeen: vi.fn(),
      onNewSession: vi.fn(),
    }),
  );
}

describe("Overview estado vacío y secciones condicionales", () => {
  it("con 0 sesiones muestra un estado vacío único con línea útil y Nueva sesión, sin columnas Nada acá", () => {
    const html = renderOverview([]);

    expect(html).toContain("pas-ov-empty");
    expect(html).toContain("Nada en curso. Abrí una sesión o retomá una conversación.");
    expect(html).toContain("Nueva sesión");
    expect(html).not.toContain("Nada acá");
    expect(html).not.toContain("data-overview-col=");
    expect(html).not.toContain("pas-ov-inactive");
    expect(html).not.toContain("outside-conversations");
    expect(html).not.toContain("Fuera de pas");
  });

  it("no renderiza Inactivas ni Fuera de pas cuando están vacías", () => {
    const running = makeSession({ id: "r1", state: { state: "running" } });
    const html = renderOverview([running]);

    expect(html).toContain("data-overview-col=");
    expect(html).toContain("Nada acá");
    expect(html).not.toContain("pas-ov-inactive");
    expect(html).not.toContain("Inactivas");
    expect(html).not.toContain("outside-conversations");
    expect(html).not.toContain("Fuera de pas");
  });

  it("renderiza Inactivas solo cuando hay sesiones ya vistas", () => {
    const seen = makeSession({ id: "seen-1", state: { state: "idle" }, state_changed_at: 100 });
    const html = renderOverview([seen], { "seen-1": 999_999_999_999 });

    expect(html).toContain("pas-ov-inactive");
    expect(html).toContain("Inactivas");
    expect(html).not.toContain("outside-conversations");
  });

  it("pega el tablero arriba sin margin-top: auto y apila columnas a 760px en overview.css", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../overview.css"), "utf8");
    expect(css).not.toContain("margin-top: auto");

    const colsBlock = css.match(/\.pas-ov-cols\s*\{[^}]*\}/)?.[0] ?? "";
    expect(colsBlock).not.toMatch(/flex:\s*1\b/);

    expect(css).toContain("@container pas-ov (max-width: 760px)");
  });
});
