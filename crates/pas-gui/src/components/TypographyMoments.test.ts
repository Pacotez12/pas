import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "../api/pas";
import { welcomeSubtitle } from "../state/greeting";
import { AboutSettings } from "./AboutSettings";
import { Overview } from "./Overview";
import { SettingsView } from "./SettingsView";

function makeSession(overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id: "s1",
    title: "sesión",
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

describe("momentos tipográficos y subtítulos", () => {
  it("welcomeSubtitle informa nada pendiente y cuántas siguen trabajando", () => {
    expect(welcomeSubtitle(0, 0)).toBe("Nada te necesita por ahora.");
    expect(welcomeSubtitle(0, 1)).toBe("Nada te necesita por ahora. 1 sesión sigue trabajando.");
    expect(welcomeSubtitle(0, 2)).toBe("Nada te necesita por ahora. 2 sesiones siguen trabajando.");
    expect(welcomeSubtitle(1, 0)).toBe("1 sesión te necesita.");
    expect(welcomeSubtitle(2, 1)).toBe("2 sesiones te necesitan. 1 sesión sigue trabajando.");
  });

  it("Overview usa el encabezado y las columnas como resumen, sin números gigantes", () => {
    const htmlEmpty = renderToStaticMarkup(
      createElement(Overview, {
        sessions: [],
        projectsById: new Map(),
        accountsById: new Map(),
        chatBySession: new Map(),
        seenAt: {},
        viewMode: "state",
        onChangeViewMode: vi.fn(),
        onOpenSession: vi.fn(),
        onPermission: vi.fn(),
        onReopenSession: vi.fn(),
        onMarkAllSeen: vi.fn(),
        onNewSession: vi.fn(),
      }),
    );
    expect(htmlEmpty).toContain("0 sesiones");
    expect(htmlEmpty).not.toContain('data-testid="ov-counts"');
    expect(htmlEmpty).not.toContain("terminaron hoy");

    const now = Date.now();
    const htmlCounts = renderToStaticMarkup(
      createElement(Overview, {
        sessions: [
          makeSession({ id: "w1", state: { state: "waiting" }, state_changed_at: now }),
          makeSession({ id: "r1", state: { state: "running" }, state_changed_at: now }),
          makeSession({ id: "r2", state: { state: "running" }, state_changed_at: now }),
          makeSession({ id: "e1", state: { state: "exited", code: 0 }, state_changed_at: now }),
          makeSession({ id: "e2", state: { state: "exited", code: 1 }, state_changed_at: now }),
          makeSession({ id: "e3", state: { state: "exited", code: 0 }, state_changed_at: now }),
        ],
        projectsById: new Map(),
        accountsById: new Map(),
        chatBySession: new Map(),
        seenAt: {},
        viewMode: "state",
        onChangeViewMode: vi.fn(),
        onOpenSession: vi.fn(),
        onPermission: vi.fn(),
        onReopenSession: vi.fn(),
        onMarkAllSeen: vi.fn(),
        onNewSession: vi.fn(),
      }),
    );
    expect(htmlCounts).not.toContain('data-testid="ov-counts"');
    expect(htmlCounts).not.toContain("class=\"pas-serif");
  });

  it("SettingsView incluye Acerca de pas y AboutSettings renderiza marca, pas-serif y lema", () => {
    const navHtml = renderToStaticMarkup(
      createElement(SettingsView, {
        initialSection: "about",
        bindings: {},
        keybindingsWarning: null,
        onSaveBindings: vi.fn(),
      }),
    );
    expect(navHtml).toContain("<span>Acerca de pas</span>");
    expect(navHtml).toContain('data-testid="settings-about"');

    const aboutHtml = renderToStaticMarkup(createElement(AboutSettings));
    expect(aboutHtml).toContain("<img");
    expect(aboutHtml).toMatch(/class="pas-serif[^"]*"[^>]*>pas</);
    expect(aboutHtml).toContain("Tus agentes, en un solo lugar.");
    // nombre oficial de la sigla (decisión del usuario, 2026-12-13)
    expect(aboutHtml).toMatch(/class="pas-about-full"[^>]*>Parallel Agent Sessions</);
  });
});
