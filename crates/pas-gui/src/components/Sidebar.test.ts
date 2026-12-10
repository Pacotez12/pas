import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AccountInfo, GroupInfo, ProjectInfo, SessionInfo, SessionState } from "../api/pas";
import {
  formatFlyoutSessionMeta,
  orderRailProjects,
  repoUrgencyDotClass,
  Sidebar,
} from "./Sidebar";

function makeProject(id: string, name: string, groupId = "g1", remoteOwner: string | null = null): ProjectInfo {
  return {
    id,
    name,
    path: `/tmp/${name}`,
    group_id: groupId,
    group_pinned: false,
    remote_owner: remoteOwner,
  };
}

function makeGroup(id: string, name: string): GroupInfo {
  return { id, name, remote_key: null };
}

function makeSession(
  id: string,
  state: SessionState,
  overrides: Partial<SessionInfo> = {},
): SessionInfo {
  return {
    id,
    title: `sesión ${id}`,
    cwd: "/tmp/repo",
    command: ["claude"],
    state,
    created_at: 1_700_000_000,
    state_changed_at: 1_700_000_000_000,
    project_id: "p1",
    account_id: "a1",
    mode: "chat",
    worktree: null,
    ...overrides,
  };
}

function makeAccount(id = "a1"): AccountInfo {
  return {
    id,
    agent: "claude",
    name: "Trabajo",
    config_dir: "/tmp/claude",
    owned: false,
    created_at: 100,
    hooks_installed: true,
    identity: { email: "dev@example.com", plan: "Pro" },
    color: "#6f9bff",
  };
}

function baseProps(overrides: Record<string, unknown> = {}) {
  const acc = makeAccount();
  return {
    groups: [makeGroup("g1", "pas"), makeGroup("g2", "Sistema")],
    projects: [
      makeProject("p1", "pas", "g1", "pacotez12"),
      makeProject("p2", "Sistema", "g2", null),
    ],
    sessions: [
      makeSession("s-need", { state: "waiting" }, { project_id: "p1" }),
      makeSession("s-work", { state: "running" }, { project_id: "p1" }),
      makeSession("s-int", { state: "interrupted" }, { project_id: "p2" }),
    ],
    accounts: [acc],
    accountsById: new Map([[acc.id, acc]]),
    quotasByAccountId: new Map(),
    lastActivityBySessionId: new Map(),
    activeSessionId: "s-work",
    viewMode: "project" as const,
    onChangeViewMode: vi.fn(),
    overviewOpen: false,
    onOpenOverview: vi.fn(),
    paletteOpen: false,
    accountsViewOpen: false,
    settingsViewOpen: false,
    onOpenPalette: vi.fn(),
    onOpenAccounts: vi.fn(),
    onOpenSettings: vi.fn(),
    onNewSession: vi.fn(),
    onNewSessionForProject: vi.fn(),
    onSelectSession: vi.fn(),
    onAddProject: vi.fn(),
    onOpenProjectPath: vi.fn(),
    onCopyPath: vi.fn(),
    onRenameProject: vi.fn(),
    onMoveProject: vi.fn(),
    onCreateGroupAndMove: vi.fn(),
    onUnpinProject: vi.fn(),
    onRemoveProject: vi.fn(),
    onOpenWorktrees: vi.fn(),
    onRenameGroup: vi.fn(),
    ...overrides,
  };
}

describe("Sidebar (avatares, franja de repos y filas)", () => {
  it("mantiene cabecera, cuotas y horas en filas compactas", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../sidebar.css"), "utf8");
    expect(css).toMatch(/\.pas-brand-btn\.pas-new-btn\s*\{[^}]*margin:\s*0/);
    expect(css).toMatch(/\.pas-quota-item\s*\{[^}]*height:\s*24px/);
    expect(css).toMatch(/\.pas-st-right\s*\{[^}]*justify-self:\s*end/);
  });

  it("renderiza la cabecera Linear y filas de sesiones con logo del agente", () => {
    const html = renderToStaticMarkup(createElement(Sidebar, baseProps({
      viewMode: "state",
      sessions: [
        ...baseProps().sessions,
        makeSession("s-done", { state: "exited", code: 0 }, { state_changed_at: Date.now() }),
      ],
    })));

    expect(html).toContain('aria-label="Buscar"');
    expect(html).toContain('aria-label="Nueva sesión"');
    expect(html).toContain('aria-label="Ajustes"');
    expect(html).toContain('aria-label="Agrupar sesiones"');
    expect(html).toContain(">Te necesitan<");
    expect(html).toContain(">Hoy<");
    expect(html).not.toContain(">Te necesita<");
    expect(html).not.toContain(">Terminó<");
    expect(html).toContain("pas-agent-logo");
  });

  it("muestra carpetas grises para los proyectos en la vista por proyecto", () => {
    const html = renderToStaticMarkup(createElement(Sidebar, baseProps()));
    expect(html).toContain("pas-project-folder");
    expect(html).not.toContain("project-avatar");
    expect(html).not.toContain("background-color");
  });

  it("marca las filas interrumpidas con is-interrupted", () => {
    const html = renderToStaticMarkup(createElement(Sidebar, baseProps()));
    expect(html).toContain("pas-ses is-sub0 is-interrupted");
  });

  it("en modo plegado muestra un rail-repo por proyecto sin pas-rail-ses y con contador rosa", () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, baseProps({ collapsed: true })),
    );
    expect(html).toContain('data-testid="rail-repo"');
    expect(html).not.toContain("pas-rail-ses");
    expect(html).toContain('aria-label="pas, 2 sesiones"');
    expect(html).toContain('aria-label="Sistema, 1 sesión"');
    expect(html).toContain('class="pas-rail-cnt"');
    expect(html).toContain(">1<");
  });

  it("ordena los repos de la franja igual que la barra completa", () => {
    const groups = [makeGroup("g2", "Segundo"), makeGroup("g1", "Primero")];
    const projects = [
      makeProject("p1", "Alfa", "g1"),
      makeProject("p2", "Beta", "g2"),
    ];
    expect(orderRailProjects(groups, projects).map((p) => p.id)).toEqual(["p2", "p1"]);
  });

  it("prioriza el punto de estado del repo: te necesita > trabajando > terminó", () => {
    const sDone = makeSession("d", { state: "exited", code: 0 });
    const sWork = makeSession("w", { state: "running" });
    const sNeed = makeSession("n", { state: "waiting" });
    expect(repoUrgencyDotClass([])).toBeNull();
    expect(repoUrgencyDotClass([sDone])).toBe("is-ok");
    expect(repoUrgencyDotClass([sDone, sWork])).toBe("is-work");
    expect(repoUrgencyDotClass([sDone, sWork, sNeed])).toBe("is-need");
  });

  it("formatea la sublínea del flyout con estado y hora", () => {
    const now = new Date(2026, 11, 7, 17, 15, 0).getTime();
    const sWait = makeSession("w", { state: "waiting" }, { state_changed_at: now - 30_000 });
    const sInt = makeSession("i", { state: "interrupted" }, { state_changed_at: now - 30_000 });
    expect(formatFlyoutSessionMeta(sWait, now)).toBe("te necesita · 30 s");
    expect(formatFlyoutSessionMeta(sInt, now)).toBe("interrumpida");
  });
});
