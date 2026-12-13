import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AccountInfo, SessionInfo } from "../api/pas";
import { AccountsView } from "./AccountsView";
import { ExtView } from "./ExtView";
import { GeneralSettings } from "./GeneralSettings";
import { Overview } from "./Overview";
import { SendMenu } from "./SendMenu";
import { SettingsView } from "./SettingsView";
import { Sidebar, sanitizeSessionActivity } from "./Sidebar";
import { terminalEmptyHint } from "./TerminalSettings";

function makeSession(overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id: "s1",
    title: "sesión",
    cwd: "/tmp/repo",
    command: ["bash"],
    state: { state: "idle" },
    created_at: 1_700_000_000,
    project_id: null,
    account_id: null,
    mode: "terminal",
    worktree: null,
    ...overrides,
  };
}

describe("auditoría UI puntos 2 a 9", () => {
  it("SendMenu usa envoltorio inline dentro del composer y no .pas-send-wrap absoluto", () => {
    const html = renderToStaticMarkup(
      createElement(SendMenu, {
        disabled: false,
        onSend: vi.fn(),
        onSchedule: vi.fn(),
        onSendTo: vi.fn(),
      }),
    );
    expect(html).toContain("pas-chat-send-wrap");
    expect(html).not.toContain('class="pas-send-wrap"');
    expect(html).toContain("pas-chat-send");
  });

  it("Overview muestra Nada acá en columnas vacías e Inactivas fuera de .pas-ov-cols", () => {
    const s = makeSession({ id: "seen-1", state: { state: "idle" }, created_at: 100 });
    const html = renderToStaticMarkup(
      createElement(Overview, {
        sessions: [s],
        projectsById: new Map(),
        accountsById: new Map(),
        chatBySession: new Map(),
        seenAt: { "seen-1": 999_999_999_999 },
        viewMode: "state",
        onChangeViewMode: vi.fn(),
        onOpenSession: vi.fn(),
        onPermission: vi.fn(),
        onReopenSession: vi.fn(),
        onMarkAllSeen: vi.fn(),
        onNewSession: vi.fn(),
      }),
    );
    expect(html).toContain("Nada acá");
    expect(html).toContain("pas-ov-inactive");
    const colsClose = html.indexOf("pas-ov-inactive");
    const lastCol = html.lastIndexOf('data-overview-col="done"');
    expect(colsClose).toBeGreaterThan(lastCol);

    const htmlUnseen = renderToStaticMarkup(
      createElement(Overview, {
        sessions: [s],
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
    // Sin inactivas ya vistas, la banda no se muestra (cola-noche tarea 2: nada de secciones vacías).
    expect(htmlUnseen).not.toContain("pas-ov-inactive");
  });

  it("sanitizeSessionActivity descarta flechitas de prompt sueltas y preserva actividad real", () => {
    expect(sanitizeSessionActivity(">")).toBeNull();
    expect(sanitizeSessionActivity("› ")).toBeNull();
    expect(sanitizeSessionActivity("❯")).toBeNull();
    expect(sanitizeSessionActivity("algo ›")).toBe("algo");
    expect(sanitizeSessionActivity("Corriendo tests")).toBe("Corriendo tests");
  });

  it("AccountsView usa selector segmentado para Ordenar por agente sin input checkbox", () => {
    const acc: AccountInfo = {
      id: "a1",
      agent: "claude",
      name: "Principal",
      config_dir: "/tmp/claude",
      owned: false,
      created_at: 100,
      hooks_installed: true,
      identity: null,
      color: "#6f9bff",
    };
    const html = renderToStaticMarkup(
      createElement(AccountsView, {
        accounts: [acc],
        defaultAgyDir: "/tmp/agy",
        onBack: vi.fn(),
        onAddAccount: vi.fn(),
        onRenameAccount: vi.fn(),
        onRemoveAccount: vi.fn(),
        onInstallHooks: vi.fn(),
        onInstallDefaultAgyHooks: vi.fn(),
        onUninstallHooks: vi.fn(),
      }),
    );
    expect(html).toContain("Ordenar por agente");
    expect(html).toContain("pas-ov-seg");
    expect(html).not.toContain('type="checkbox"');
  });

  it("Ajustes en angosto envuelve .pas-set-nav sin scroll horizontal y mantiene los textos visibles", () => {
    const html = renderToStaticMarkup(
      createElement(SettingsView, {
        bindings: {},
        keybindingsWarning: null,
        onSaveBindings: vi.fn(),
      }),
    );
    for (const label of ["General", "Apariencia", "Git", "Terminal", "Agentes", "Atajos"]) {
      expect(html).toContain(`<span>${label}</span>`);
    }
    const css = fs.readFileSync(path.resolve(__dirname, "../theme.css"), "utf8");
    const narrowBlock = css.match(/@container \(max-width: 760px\)\s*\{[^}]*\.pas-set-grid[\s\S]*?\n\}/)?.[0] ?? "";
    expect(narrowBlock).toContain(".pas-set-nav");
    expect(narrowBlock).toContain("flex-wrap: wrap");
    expect(narrowBlock).not.toContain("overflow-x: auto");
  });
});

describe("auditoría UI tanda 1", () => {
  it("ítem 10 y 11: contador Sesiones · N en una sola línea y títulos con ellipsis", () => {
    const sidebarCss = fs.readFileSync(path.resolve(__dirname, "../sidebar.css"), "utf8");
    const segSpan = sidebarCss.match(/\.pas-sb-seg\s*>\s*span\s*\{[^}]*\}/)?.[0] ?? "";
    expect(segSpan).toContain("white-space: nowrap");
    expect(sidebarCss).toMatch(/\.pas-st-title\s*\{[^}]*text-overflow:\s*ellipsis/);
  });

  it("la barra Sesiones · Estado · Proyecto usa clases propias que ninguna otra hoja redefine", () => {
    const dir = path.resolve(__dirname, "..");
    const sidebarTsx = fs.readFileSync(path.resolve(__dirname, "Sidebar.tsx"), "utf8");
    expect(sidebarTsx).toContain('className="pas-sb-seg"');
    expect(sidebarTsx).not.toMatch(/"pas-seg"|`pas-seg-btn/);
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".css") && f !== "sidebar.css")) {
      const css = fs.readFileSync(path.join(dir, file), "utf8");
      expect(css, file).not.toMatch(/\.pas-sb-seg/);
    }
  });

  it("ítem 19: Skills y MCP vacío no muestra grupos vacíos, leyenda suelta ni Buscar repetido", () => {
    const html = renderToStaticMarkup(createElement(ExtView));
    expect(html).not.toContain("Compartidas");
    expect(html).not.toContain("Solo de un agente");
    expect(html).not.toContain("versión distinta");
    expect(html).not.toContain('<span class="sr-only">Buscar</span>');
    expect(html).toContain("Todavía no hay skills configuradas");
  });

  it("ítem 21: textos corregidos en Overview, GeneralSettings y TerminalSettings", () => {
    const waiting = makeSession({ id: "w1", state: { state: "waiting" } });
    const ov1 = renderToStaticMarkup(
      createElement(Overview, {
        sessions: [waiting],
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
    expect(ov1).toContain("1 te necesita");
    expect(ov1).not.toContain("1 te necesitan");

    const genHtml = renderToStaticMarkup(createElement(GeneralSettings));
    expect(genHtml).toContain("Hora de mañana");
    expect(genHtml).not.toContain("Hora de Mañana");

    expect(terminalEmptyHint(false)).toBe(
      "No encontré configuración de Ghostty, kitty ni Alacritty.",
    );
  });

  it("ítem 22: theme.css y sidebar.css sin degradados de fondo", () => {
    const themeCss = fs.readFileSync(path.resolve(__dirname, "../theme.css"), "utf8");
    const sidebarCss = fs.readFileSync(path.resolve(__dirname, "../sidebar.css"), "utf8");
    expect(themeCss).not.toContain("radial-gradient(");
    expect(sidebarCss).not.toContain("var(--glow)");
  });

  it("ítem 25: Sidebar sin sesiones no repite el mensaje vacío del centro", () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, {
        groups: [],
        projects: [],
        sessions: [],
        accounts: [],
        accountsById: new Map(),
        quotasByAccountId: new Map(),
        lastActivityBySessionId: new Map(),
        activeSessionId: null,
        viewMode: "state",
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
      }),
    );
    expect(html).not.toContain("Todavía no tenés sesiones abiertas.");
  });
});
