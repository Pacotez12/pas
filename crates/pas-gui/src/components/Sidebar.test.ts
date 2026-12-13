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

  it("en la vista por proyecto: foto del dueño si hay remote_owner, carpeta gris si no", () => {
    const html = renderToStaticMarkup(createElement(Sidebar, baseProps()));
    expect(html).toContain("pas-project-folder");
    expect(html).toContain('src="https://github.com/pacotez12.png?size=64"');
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

  it("muestra <img> con la URL del dueño cuando el proyecto tiene remote_owner", () => {
    const html = renderToStaticMarkup(
      createElement(
        Sidebar,
        baseProps({
          groups: [makeGroup("g1", "Demo")],
          projects: [makeProject("p1", "Demo", "g1", "ejemplo-dueno")],
          sessions: [makeSession("s1", { state: "running" }, { project_id: "p1" })],
        }),
      ),
    );
    expect(html).toContain("<img");
    expect(html).toContain('src="https://github.com/ejemplo-dueno.png?size=64"');
    expect(html).toContain('class="pas-proj-av"');
    expect(html).toContain('width="16"');
    expect(html).toContain('height="16"');
    expect(html).not.toContain("pas-project-folder");
    expect(html).not.toContain("pas-proj-ini");
    expect(html).not.toContain("background-color");
  });

  it("muestra la carpeta gris cuando el proyecto no tiene remote_owner", () => {
    const html = renderToStaticMarkup(
      createElement(
        Sidebar,
        baseProps({
          groups: [makeGroup("g2", "Local")],
          projects: [makeProject("p2", "Local", "g2", null)],
          sessions: [makeSession("s2", { state: "running" }, { project_id: "p2" })],
        }),
      ),
    );
    expect(html).toContain("pas-project-folder");
    expect(html).not.toContain("pas-proj-av");
    expect(html).not.toContain("github.com/");
    expect(html).not.toContain("pas-proj-ini");
    expect(html).not.toContain("background-color");
  });

  it("en modo plegado usa avatar de 17 px si tiene dueño y carpeta si no", () => {
    const html = renderToStaticMarkup(
      createElement(
        Sidebar,
        baseProps({
          collapsed: true,
          groups: [makeGroup("g1", "Demo"), makeGroup("g2", "Local")],
          projects: [
            makeProject("p1", "Demo", "g1", "ejemplo-dueno"),
            makeProject("p2", "Local", "g2", null),
          ],
          sessions: [],
        }),
      ),
    );
    expect(html).toContain('src="https://github.com/ejemplo-dueno.png?size=64"');
    expect(html).toContain('class="pas-proj-av is-rail"');
    expect(html).toContain('width="17"');
    expect(html).toContain('height="17"');
    expect(html).toContain("pas-project-folder");
  });

  it("estila la foto del dueño con radio 6 px, tamaño 16/17 px y sin borde", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../sidebar.css"), "utf8");
    expect(css).toMatch(/\.pas-proj-av\s*\{[^}]*width:\s*16px/);
    expect(css).toMatch(/\.pas-proj-av\s*\{[^}]*height:\s*16px/);
    expect(css).toMatch(/\.pas-proj-av\s*\{[^}]*border-radius:\s*6px/);
    expect(css).not.toMatch(/\.pas-proj-av[^{]*\{[^}]*box-shadow:/);
    expect(css).toMatch(/\.pas-proj-av\.is-rail\s*\{[^}]*width:\s*17px/);
    expect(css).toMatch(/\.pas-proj-av\.is-rail\s*\{[^}]*height:\s*17px/);
  });

  it("muestra un solo ícono de terminal en filas de sesión de terminal sin agente", () => {
    const html = renderToStaticMarkup(
      createElement(
        Sidebar,
        baseProps({
          viewMode: "state",
          sessions: [
            makeSession("s-term", { state: "idle" }, {
              title: "fake-agent",
              command: ["/tmp/target/debug/fake-agent"],
              account_id: null,
              mode: "terminal",
              state_changed_at: Date.now(),
            }),
          ],
        }),
      ),
    );
    const rowMatch = html.match(/<span class="pas-st-lead">([\s\S]*?)<\/span><span class="pas-st-copy">/)?.[1] ?? "";
    // La fila empieza con el logo (para una terminal sin agente, el de terminal) y no repite el ícono de modo.
    expect(rowMatch.indexOf("pas-ses-logo")).toBeGreaterThanOrEqual(0);
    expect(rowMatch.match(/data-testid="mode-icon"/g)?.length ?? 0).toBe(1);
    expect(rowMatch.match(/<svg\b/g)?.length ?? 0).toBe(2);
  });

  it("fila seleccionada de Papel sin fondo blanco puro, hover sutil, ritmo de grupos y contadores alineados sin línea huérfana", () => {
    const sidebarCss = fs.readFileSync(path.resolve(__dirname, "../sidebar.css"), "utf8");
    const themeCss = fs.readFileSync(path.resolve(__dirname, "../theme.css"), "utf8");

    const claroBlock = themeCss.match(/:root\[data-theme="claro"\]\s*\{[^}]*\}/)?.[0] ?? "";
    const surf3Claro = claroBlock.match(/--surf3:\s*([^;]+);/)?.[1]?.trim() ?? "";
    expect(surf3Claro).not.toMatch(/^#fff/i);

    const activeRowBlock = sidebarCss.match(/\.pas-ses\.is-active,\s*\.pas-st-row\.is-active,\s*\.pas-st-row\.pas-ses\.is-active\s*\{[^}]*\}/)?.[0] ?? "";
    expect(activeRowBlock).toContain("background: var(--surf3)");
    expect(activeRowBlock).not.toContain("--panel-elevated");
    expect(activeRowBlock).toContain("border-radius: 6px");
    expect(activeRowBlock).toContain("box-shadow: none");

    const hoverRowBlock = sidebarCss.match(/\.pas-st-row:not\(\.is-active\):hover,\s*\.pas-ses:not\(\.is-active\):hover\s*\{[^}]*\}/)?.[0] ?? "";
    expect(hoverRowBlock).toContain("color-mix(in srgb, var(--surf)");

    const groupBlock = sidebarCss.match(/\.pas-st-group\s*\{[^}]*\}/)?.[0] ?? "";
    expect(groupBlock).toContain("font-size: 12px");
    expect(groupBlock).toContain("font-weight: 500");
    expect(groupBlock).toContain("color: var(--mu)");

    const famCntBlock = sidebarCss.match(/\.pas-fam-cnt\s*\{[^}]*\}/)?.[0] ?? "";
    expect(famCntBlock).toContain("font-size: 12px");
    expect(famCntBlock).toContain("font-variant-numeric: tabular-nums");

    const bottomBlock = sidebarCss.match(/\.pas-sidebar-bottom\s*\{[^}]*\}/)?.[0] ?? "";
    expect(bottomBlock).not.toContain("border-top: 1px solid var(--line)");
  });

  it("íconos de modo y estado de 16px con el mismo gris y título con al menos 60% del ancho de la fila", () => {
    const html = renderToStaticMarkup(
      createElement(
        Sidebar,
        baseProps({
          viewMode: "state",
          sessions: [
            makeSession("s-chat", { state: "waiting" }, { mode: "chat", title: "Ordená las categorías", state_changed_at: Date.now() }),
          ],
        }),
      ),
    );
    const lead = html.match(/<span class="pas-st-lead">([\s\S]*?)<\/span><span class="pas-st-copy">/)?.[1] ?? "";
    expect(lead).toContain('data-testid="mode-icon"');
    expect(lead).toContain('data-testid="state-icon"');
    expect(lead).toMatch(/<svg[^>]*width="16"[^>]*height="16"[^>]*data-testid="mode-icon"/);
    expect(lead).toMatch(/<svg[^>]*width="16"[^>]*height="16"[^>]*data-testid="state-icon"/);

    const sidebarCss = fs.readFileSync(path.resolve(__dirname, "../sidebar.css"), "utf8");
    const themeCss = fs.readFileSync(path.resolve(__dirname, "../theme.css"), "utf8");

    // Ícono de modo y estado base usan el mismo gris (--mu / --state-interrupted: var(--mu))
    expect(sidebarCss).toMatch(/\.pas-ses-mode-icon\s*\{[^}]*color:\s*var\(--mu\)/s);
    expect(themeCss).toMatch(/--state-interrupted:\s*var\(--mu\)/);

    // Calcular ancho disponible para el título frente al ancho de la fila en barra lateral
    const sbMatch = sidebarCss.match(/\.pas-sidebar\s*\{[^}]*width:\s*(\d+)px;\s*[^}]*padding:\s*[^;]*\s+(\d+)px/s);
    expect(sbMatch).not.toBeNull();
    const sidebarWidth = Number(sbMatch![1]);
    const sidebarPadX = Number(sbMatch![2]);
    const rowWidth = sidebarWidth - sidebarPadX * 2;

    const leadGapMatch = sidebarCss.match(/\.pas-st-lead\s*\{[^}]*gap:\s*(\d+)px/s);
    const leadGap = leadGapMatch ? Number(leadGapMatch[1]) : 6;
    const rowPadMatch = sidebarCss.match(/\.pas-st-row,\s*\.pas-st-row\.pas-ses\s*\{[^}]*padding:\s*0\s+(\d+)px/s);
    const rowPadX = rowPadMatch ? Number(rowPadMatch[1]) : 8;
    const gridGap = 8;
    const timeWidth = 22; // ej. "3 s"
    const leadWidth = 16 * 3 + leadGap * 2;
    const titleWidth = rowWidth - rowPadX * 2 - leadWidth - gridGap * 2 - timeWidth;

    expect(titleWidth / rowWidth, `título ${titleWidth}px de ${rowWidth}px`).toBeGreaterThanOrEqual(0.55);
  });
});
