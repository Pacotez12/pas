import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AccountInfo, Quota, SessionInfo, SessionState } from "../api/pas";
import {
  loadMutedSessionIds,
  loadSidebarCollapsed,
  loadSidebarCompact,
  nextWaitingSessionId,
  saveMutedSessionIds,
  saveSidebarCollapsed,
  saveSidebarCompact,
  toggleMutedSessionId,
} from "../state/sidebar";
import { Sidebar } from "./Sidebar";
import { StatusBar } from "./StatusBar";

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

function makeQuota(): Quota {
  return {
    five_h: { used_percent: 42, resets_at: 0 },
    week: { used_percent: 15, resets_at: 0 },
    updated_at: 100,
  };
}

function withStorage(
  storage: Partial<Storage> | null,
  fn: () => void,
) {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = storage ? { localStorage: storage } : {};
  try {
    fn();
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  }
}

describe("ideas de Orca 1 y 2: estado y persistencia", () => {
  it("nextWaitingSessionId cicla por las sesiones que necesitan atención", () => {
    const s1 = makeSession("w1", { state: "waiting" }, { state_changed_at: 3000 });
    const s2 = makeSession("w2", { state: "waiting" }, { state_changed_at: 2000 });
    const s3 = makeSession("r1", { state: "running" }, { state_changed_at: 4000 });

    expect(nextWaitingSessionId([s3], "r1")).toBeNull();
    expect(nextWaitingSessionId([s1, s2, s3], "r1")).toBe("w1");
    expect(nextWaitingSessionId([s1, s2, s3], "w1")).toBe("w2");
    expect(nextWaitingSessionId([s1, s2, s3], "w2")).toBe("w1");
    expect(nextWaitingSessionId([s1, s3], "w1")).toBe("w1");
  });

  it("persiste compacto, plegado y silenciadas en localStorage y tolera errores", () => {
    const map = new Map<string, string>();
    const memStorage: Partial<Storage> = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    };

    withStorage(memStorage, () => {
      expect(loadSidebarCompact()).toBe(false);
      saveSidebarCompact(true);
      expect(loadSidebarCompact()).toBe(true);

      expect(loadSidebarCollapsed()).toBe(false);
      saveSidebarCollapsed(true);
      expect(loadSidebarCollapsed()).toBe(true);

      expect(loadMutedSessionIds().size).toBe(0);
      const next = toggleMutedSessionId(new Set(), "s1");
      saveMutedSessionIds(next);
      expect(loadMutedSessionIds().has("s1")).toBe(true);
      expect(toggleMutedSessionId(next, "s1").has("s1")).toBe(false);
    });

    const brokenStorage: Partial<Storage> = {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
    };
    withStorage(brokenStorage, () => {
      expect(loadSidebarCompact()).toBe(false);
      expect(() => saveSidebarCompact(true)).not.toThrow();
      expect(loadSidebarCollapsed()).toBe(false);
      expect(() => saveSidebarCollapsed(true)).not.toThrow();
      expect(loadMutedSessionIds().size).toBe(0);
      expect(() => saveMutedSessionIds(new Set(["s1"]))).not.toThrow();
    });
  });
});

describe("ideas de Orca 1: StatusBar", () => {
  it("muestra singular/plural, sesiones trabajando y ninguna cuota", () => {
    const html1 = renderToStaticMarkup(
      createElement(StatusBar, {
        needsCount: 1,
        workingCount: 2,
        shortcutLabel: "Ctrl+J",
        onJumpNextWaiting: vi.fn(),
      }),
    );
    expect(html1).toContain('data-testid="status-bar"');
    expect(html1).toContain("1");
    expect(html1).toContain("te necesita");
    expect(html1).not.toContain("te necesitan");
    expect(html1).toContain("2");
    expect(html1).toContain("trabajando");
    expect(html1).toContain("Ctrl+J");
    expect(html1).not.toContain("%");

    const html2 = renderToStaticMarkup(
      createElement(StatusBar, {
        needsCount: 3,
        workingCount: 0,
        shortcutLabel: "Ctrl+J",
        onJumpNextWaiting: vi.fn(),
      }),
    );
    expect(html2).toContain("3");
    expect(html2).toContain("te necesitan");
    expect(html2).not.toContain("%");
  });

  // "muestra los anillos de cuota con punto de color a la derecha de la barra de estado": retirado 2026-12-08 (spec rumbo Linear §2/§4: sin anillos ni subtítulos); lo cubren e2e/aceptacion-linear-cuotas y -barra.

  // "ordena los anillos por agente (claude, codex, agy) en la barra de estado": retirado 2026-12-08 (spec rumbo Linear §2/§4: sin anillos ni subtítulos); lo cubren e2e/aceptacion-linear-cuotas y -barra.
});

describe("ideas de Orca 2: Sidebar compacto, acciones hover y modo plegado", () => {
  function baseSidebarProps(overrides: Record<string, unknown> = {}) {
    const acc = makeAccount();
    const sNeed = makeSession("s-need", { state: "waiting" }, { waiting_summary: "Pide permiso" });
    const sWork = makeSession("s-work", { state: "running" }, { last_line: "Corriendo tests" });
    return {
      groups: [],
      projects: [],
      sessions: [sNeed, sWork],
      accounts: [acc],
      accountsById: new Map([[acc.id, acc]]),
      quotasByAccountId: new Map([[acc.id, makeQuota()]]),
      lastActivityBySessionId: new Map(),
      activeSessionId: "s-work",
      viewMode: "state" as const,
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
      compactRows: false,
      onToggleCompactRows: vi.fn(),
      collapsed: false,
      onToggleCollapsed: vi.fn(),
      mutedSessionIds: new Set<string>(),
      onRenameSession: vi.fn(),
      onToggleMuteSession: vi.fn(),
      onCloseSession: vi.fn(),
      ...overrides,
    };
  }

  it("muestra acciones Renombrar, Silenciar y Cerrar dentro de cada fila de sesión sin atributo title", () => {
    const html = renderToStaticMarkup(createElement(Sidebar, baseSidebarProps()));
    expect(html).toContain('data-testid="sidebar-compact"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('data-testid="sidebar-collapse"');
    expect(html).toContain('aria-label="Renombrar"');
    expect(html).toContain('aria-label="Silenciar"');
    expect(html).toContain('aria-label="Cerrar"');
    expect(html).not.toContain('title="Renombrar"');
    expect(html).not.toContain('title="Silenciar"');
    expect(html).not.toContain('title="Cerrar"');
  });

  // "en modo compacto oculta el subtítulo en filas que no te necesitan y lo mantiene en las que sí": retirado 2026-12-08 (spec rumbo Linear §2/§4: sin anillos ni subtítulos); lo cubren e2e/aceptacion-linear-cuotas y -barra.

  // 2026-12-07: el usuario pidió que la franja plegada muestre repos, no sesiones (e2e aceptacion-barra-lateral cubre los repos).
  it("en modo plegado muestra la franja de repos con punto de te necesitan y sin anillos en la barra lateral", () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, baseSidebarProps({ collapsed: true })),
    );
    expect(html).toContain("pas-sidebar is-collapsed");
    expect(html).toContain('data-testid="sidebar-collapse"');
    expect(html).not.toContain("pas-rail-ses");
    expect(html).not.toContain('data-session-id="s-need"');
    expect(html).toContain("pas-rail-dot");
    expect(html).not.toContain('data-testid="quota-ring"');
    expect(html).not.toContain("pas-qring-pct");
  });
});
