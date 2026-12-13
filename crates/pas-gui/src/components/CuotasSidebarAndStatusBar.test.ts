import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AccountInfo, GroupInfo, ProjectInfo, Quota, QuotaStyle, SessionInfo } from "../api/pas";
import { Sidebar } from "./Sidebar";
import { StatusBar } from "./StatusBar";

const accounts: AccountInfo[] = [
  {
    id: "a1",
    agent: "agy",
    name: "Predeterminada",
    config_dir: "/tmp/.gemini",
    owned: false,
    created_at: 100,
    hooks_installed: true,
    identity: null,
    color: "#f2d23c",
  },
  {
    id: "c1",
    agent: "claude",
    name: "Personal",
    config_dir: "/tmp/claude",
    owned: false,
    created_at: 100,
    hooks_installed: true,
    identity: { email: "dev@example.com", plan: "Pro" },
    color: "#e8673a",
  },
  {
    id: "x1",
    agent: "codex",
    name: "Trabajo",
    config_dir: "/tmp/codex",
    owned: false,
    created_at: 100,
    hooks_installed: true,
    identity: null,
    color: "#3ddc84",
  },
];

const future = Math.floor(Date.now() / 1000) + 3600;
const quotas = new Map<string, Quota | null>([
  [
    "a1",
    {
      five_h: { used_percent: 8, resets_at: future },
      week: { used_percent: 3, resets_at: future + 86400 },
      updated_at: future - 3500,
    },
  ],
  [
    "c1",
    {
      five_h: { used_percent: 19, resets_at: future },
      week: { used_percent: 50, resets_at: future + 86400 },
      updated_at: future - 3500,
    },
  ],
  [
    "x1",
    {
      five_h: { used_percent: 4, resets_at: future },
      week: { used_percent: 86, resets_at: future + 86400 },
      updated_at: future - 3500,
    },
  ],
]);

const groups: GroupInfo[] = [{ id: "g1", name: "Demo", remote_key: null }];
const projects: ProjectInfo[] = [
  {
    id: "p1",
    name: "Proyecto Demo",
    path: "/tmp/demo",
    group_id: "g1",
    group_pinned: false,
    remote_owner: null,
  },
];
const sessions: SessionInfo[] = [
  {
    id: "s1",
    title: "sesión 1",
    cwd: "/tmp/demo",
    command: ["claude"],
    state: { state: "idle" },
    created_at: 1_700_000_000,
    project_id: "p1",
    account_id: "c1",
    mode: "chat",
    worktree: null,
  },
];

function sidebarProps(overrides: Record<string, unknown> = {}) {
  return {
    groups,
    projects,
    sessions,
    accounts,
    accountsById: new Map(accounts.map((a) => [a.id, a])),
    quotasByAccountId: quotas,
    lastActivityBySessionId: new Map(),
    activeSessionId: "s1",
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
    onOpenUsage: vi.fn(),
    onOpenRecurring: vi.fn(),
    onOpenExtensions: vi.fn(),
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

describe("Sidebar · estilos de cuotas al pie", () => {
  it("con estilo 'anillos' el pie no muestra cuotas y solo deja Ajustes", () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, sidebarProps({ quotaPrefs: { quota_style: "anillos" as QuotaStyle } })),
    );
    expect(html).not.toContain('data-testid="quota-list"');
    expect(html).not.toContain('data-testid="quota-item"');
    expect(html).toContain('aria-label="Ajustes"');
  });

  it("estilo 'justa': número + etiqueta 5 h / 7 d según la ventana más justa", () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, sidebarProps({ quotaPrefs: { quota_style: "justa" as QuotaStyle } })),
    );
    expect(html).toContain('data-testid="quota-list"');
    expect(html).toContain("8 %");
    expect(html).toContain(">5 h<");
    expect(html).toContain("50 %");
    expect(html).toContain(">7 d<");
    expect(html).toContain("86 %");
    expect(html).toContain('class="is-warn"');
  });

  it("estilo 'restante': muestra N % libre y marca aviso según el uso real", () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, sidebarProps({ quotaPrefs: { quota_style: "restante" as QuotaStyle } })),
    );
    expect(html).toContain("92 %");
    expect(html).toContain("50 %");
    expect(html).toContain("14 %");
    expect(html).toContain(">libre<");
    expect(html).toContain('class="is-warn"');
  });

  it("estilo 'barras': muestra dos barras finas por cuenta (5 h y 7 d)", () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, sidebarProps({ quotaPrefs: { quota_style: "barras" as QuotaStyle } })),
    );
    expect(html).toContain("pas-quota-bars");
    expect(html).toContain("width:8%");
    expect(html).toContain("width:3%");
    expect(html).toContain("width:19%");
    expect(html).toContain("width:50%");
    expect(html).toContain("width:86%");
    expect(html).toContain("Sesión de 5 h: 19 % · 7 días: 50 %");
  });

  it("estilo 'detalle': una fila por cuenta con ambas ventanas (5 h y 7 d)", () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, sidebarProps({ quotaPrefs: { quota_style: "detalle" as QuotaStyle } })),
    );
    expect(html).toContain("is-detalle");
    expect(html).toContain("Personal");
    expect(html).toContain("Trabajo");
    expect(html).toContain(">5 h<");
    expect(html).toContain("19 %");
    expect(html).toContain(">7 d<");
    expect(html).toContain("50 %");
    expect(html).toContain("86 %");
  });

  it("estilo 'avisos': no muestra nada bajo el umbral y muestra solo la cuenta que lo supera", () => {
    const calmQuotas = new Map<string, Quota | null>([
      ["a1", quotas.get("a1")!],
      ["c1", quotas.get("c1")!],
    ]);
    const calmHtml = renderToStaticMarkup(
      createElement(
        Sidebar,
        sidebarProps({
          accounts: accounts.slice(0, 2),
          quotasByAccountId: calmQuotas,
          quotaPrefs: { quota_style: "avisos" as QuotaStyle, quota_warn_percent: 80 },
        }),
      ),
    );
    expect(calmHtml).not.toContain('data-testid="quota-item"');

    const hotHtml = renderToStaticMarkup(
      createElement(
        Sidebar,
        sidebarProps({
          quotaPrefs: { quota_style: "avisos" as QuotaStyle, quota_warn_percent: 80 },
        }),
      ),
    );
    expect(hotHtml).toContain("86 %");
    expect(hotHtml).not.toContain("19 %");
    expect(hotHtml).not.toContain("50 %");
  });
});

describe("Sidebar · barra plegada (panel 4)", () => {
  it("quita el botón azul de Nueva sesión y respeta el orden de íconos con Ajustes abajo", () => {
    const html = renderToStaticMarkup(
      createElement(
        Sidebar,
        sidebarProps({
          collapsed: true,
          quotaPrefs: { quota_style: "justa" as QuotaStyle, quota_show_collapsed: true },
        }),
      ),
    );

    expect(html).not.toContain("pas-rail-btn is-primary");
    expect(html).not.toContain("pas-new-btn");

    const orderLabels = [
      'class="pas-brand-mark is-rail"',
      'data-testid="sidebar-collapse"',
      'aria-label="Buscar"',
      'aria-label="Nueva sesión"',
      'class="pas-rail-sep"',
      'aria-label="Todos"',
      'data-testid="sidebar-usage-nav"',
      'data-testid="sidebar-recurring-nav"',
      'data-testid="sidebar-accounts-nav"',
      'data-testid="sidebar-extensions-nav"',
      'data-testid="rail-repo"',
      'data-testid="rail-quota-list"',
      'aria-label="Ajustes"',
    ];
    let prev = -1;
    for (const marker of orderLabels) {
      const idx = html.indexOf(marker);
      expect(idx, `falta o está fuera de orden: ${marker}`).toBeGreaterThan(prev);
      prev = idx;
    }

    expect(html).toContain(">8<");
    expect(html).toContain(">50<");
    expect(html).toContain(">86<");
  });

  it("oculta cuotas mini en barra plegada si quota_show_collapsed es false o estilo es anillos", () => {
    const hiddenByPref = renderToStaticMarkup(
      createElement(
        Sidebar,
        sidebarProps({
          collapsed: true,
          quotaPrefs: { quota_style: "justa" as QuotaStyle, quota_show_collapsed: false },
        }),
      ),
    );
    expect(hiddenByPref).not.toContain('data-testid="rail-quota-list"');

    const hiddenByAnillos = renderToStaticMarkup(
      createElement(
        Sidebar,
        sidebarProps({
          collapsed: true,
          quotaPrefs: { quota_style: "anillos" as QuotaStyle, quota_show_collapsed: true },
        }),
      ),
    );
    expect(hiddenByAnillos).not.toContain('data-testid="rail-quota-list"');
  });
});

describe("StatusBar · quota_show_status_bar", () => {
  it("oculta cuotas por defecto y las repite en formato 'La más justa' cuando está activo", () => {
    const offHtml = renderToStaticMarkup(
      createElement(StatusBar, {
        needsCount: 0,
        workingCount: 1,
        onJumpNextWaiting: vi.fn(),
        accounts,
        quotasByAccountId: quotas,
        showQuotas: false,
      }),
    );
    expect(offHtml).not.toContain("pas-sb-quotas");

    const onHtml = renderToStaticMarkup(
      createElement(StatusBar, {
        needsCount: 0,
        workingCount: 1,
        onJumpNextWaiting: vi.fn(),
        accounts,
        quotasByAccountId: quotas,
        showQuotas: true,
        quotaWarnPercent: 80,
      }),
    );
    expect(onHtml).toContain("pas-sb-quotas");
    expect(onHtml).toContain("8 %");
    expect(onHtml).toContain(">5 h<");
    expect(onHtml).toContain("50 %");
    expect(onHtml).toContain(">7 d<");
    expect(onHtml).toContain("86 %");
    expect(onHtml).toContain("is-warn");
  });
});

describe("CSS · ancho 760–1920 px sin desbordes", () => {
  it("mantiene min-width: 0 y truncado seguro en barra lateral, estado y margen de anillos", () => {
    const sidebarCss = fs.readFileSync(path.resolve(__dirname, "../sidebar.css"), "utf8");
    const themeCss = fs.readFileSync(path.resolve(__dirname, "../theme.css"), "utf8");
    expect(sidebarCss).toMatch(/\.pas-sidebar-bottom\s*\{[^}]*min-width:\s*0/);
    expect(sidebarCss).toMatch(/\.pas-sb-quotas\s*\{[^}]*min-width:\s*0/);
    // los anillos flotan encima (2026-12-13): el área principal ya no reserva margen
    expect(themeCss).not.toMatch(/\.pas-main\.has-quota-edge\s*\{[^}]*padding-right:/);
  });
});
