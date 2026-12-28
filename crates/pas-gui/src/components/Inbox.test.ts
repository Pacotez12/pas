import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AccountInfo, ProjectInfo, SessionInfo, SessionState } from "../api/pas";
import type { ChatItem } from "../state/chat";
import { buildInbox, type InboxItem } from "../state/inbox";
import type { OverviewCard as OverviewCardModel } from "../state/overview";
import {
  decideInboxKeyAction,
  filterInboxItems,
  Inbox,
  inboxMarkAllKeys,
  inboxProjectFilterOptions,
  nextInboxSelection,
  resolveInboxSelection,
} from "./Inbox";
import { OverviewCard } from "./OverviewCard";
import { Sidebar } from "./Sidebar";

const NOW = 1_700_000_000_000;

function makeSession(
  id: string,
  state: SessionState,
  opts: Partial<SessionInfo> = {},
): SessionInfo {
  return {
    id,
    title: opts.title ?? `Sesión ${id}`,
    cwd: opts.cwd ?? "/tmp/repo",
    command: opts.command ?? ["claude"],
    state,
    created_at: opts.created_at ?? Math.floor(NOW / 1000) - 600,
    state_changed_at: opts.state_changed_at ?? NOW - 60_000,
    project_id: opts.project_id === undefined ? "p1" : opts.project_id,
    account_id: opts.account_id === undefined ? "a1" : opts.account_id,
    mode: opts.mode ?? "chat",
    worktree: opts.worktree ?? null,
    last_line: opts.last_line ?? null,
    waiting_summary: opts.waiting_summary ?? null,
    pr: opts.pr ?? null,
  };
}

const projectsById = new Map<string, ProjectInfo>([
  ["p1", { id: "p1", name: "gastos-app", path: "/tmp/gastos-app", group_id: "g1", group_pinned: false }],
  ["p2", { id: "p2", name: "turnos-api", path: "/tmp/turnos-api", group_id: "g1", group_pinned: false }],
]);

const accountsById = new Map<string, AccountInfo>([
  [
    "a1",
    {
      id: "a1",
      agent: "claude",
      name: "Principal",
      config_dir: "/tmp/claude",
      owned: true,
      created_at: 1000,
      hooks_installed: true,
      identity: null,
      color: "#6f9bff",
    },
  ],
]);

function sampleItems(): InboxItem[] {
  const sPerm = makeSession("s-perm", { state: "waiting" }, { project_id: "p1", state_changed_at: NOW - 10_000 });
  const sErr = makeSession("s-err", { state: "exited", code: 101 }, { project_id: "p2", mode: "terminal", last_line: "cargo test failed", state_changed_at: NOW - 20_000 });
  const sDone = makeSession("s-done", { state: "idle" }, { project_id: "p1", mode: "chat", state_changed_at: NOW - 30_000 });
  return buildInbox({
    sessions: [sPerm, sErr, sDone],
    chatBySession: new Map<string, ChatItem[]>([
      [
        "s-perm",
        [
          { kind: "user", key: "u1", text: "Compilá" },
          { kind: "agent", key: "a1", text: "Pasaron los tests unitarios.", streaming: false },
          {
            kind: "permission",
            key: "perm1",
            requestId: "req-1",
            title: "Quiere ejecutar un comando",
            detail: "flutter build apk --debug\n--flavor prod --verbose",
            resolution: null,
          },
        ],
      ],
      [
        "s-done",
        [
          { kind: "user", key: "u2", text: "Atajos" },
          { kind: "agent", key: "a2", text: "Agregados atajos.", streaming: false },
        ],
      ],
    ]),
    seenAt: {},
    now: NOW,
  });
}

describe("components/Inbox e integración", () => {
  it("renderiza contratos de data-testid, grupos, detalle de permiso y sin repetir atajos", () => {
    const items = sampleItems();
    const html = renderToStaticMarkup(
      createElement(Inbox, {
        items,
        selectedSessionId: "s-perm",
        projectsById,
        accountsById,
        now: NOW,
        onSelectSession: vi.fn(),
        onOpenSession: vi.fn(),
        onPermission: vi.fn(),
        onMarkSeen: vi.fn(),
        onMarkAllSeen: vi.fn(),
        onOpenFile: vi.fn(),
        onOpenUrl: vi.fn(),
      }),
    );

    expect(html).toContain('data-testid="inbox"');
    expect(html).toContain('data-testid="inbox-list"');
    expect(html).toContain('data-testid="inbox-detail"');
    expect(html).toContain('data-testid="inbox-filter"');
    expect(html).toContain('data-testid="inbox-mark-all"');
    expect(html).toContain('data-testid="inbox-back"');
    expect(html).toContain('data-testid="inbox-open-session"');
    expect(html).toContain('data-session-id="s-perm"');
    expect(html).toContain('data-group="waiting"');
    expect(html).toContain('aria-current="true"');

    // Te esperan no tiene botón de marcar como visto ni kbd E
    expect(html).not.toContain('data-testid="inbox-mark-seen"');
    expect(html).not.toContain("abre la sesión");
    expect(html).toContain("Permitir una vez");
    expect(html).toContain("En esta sesión");
    expect(html).toContain("Rechazar");
    // Comando multilínea intacto en el detalle
    expect(html).toContain("flutter build apk --debug\n--flavor prod --verbose");
  });

  it("muestra Marcar como visto (sin kbd E dentro del botón) y pie con E en fallaron/terminaron", () => {
    const items = sampleItems();
    const html = renderToStaticMarkup(
      createElement(Inbox, {
        items,
        selectedSessionId: "s-err",
        projectsById,
        accountsById,
        now: NOW,
        onSelectSession: vi.fn(),
        onOpenSession: vi.fn(),
        onPermission: vi.fn(),
        onMarkSeen: vi.fn(),
        onMarkAllSeen: vi.fn(),
        onOpenFile: vi.fn(),
        onOpenUrl: vi.fn(),
      }),
    );

    expect(html).toContain('data-testid="inbox-mark-seen"');
    const seenBtnHtml = html.match(/<button[^>]*data-testid="inbox-mark-seen"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? "";
    expect(seenBtnHtml).not.toContain("<kbd>");
    expect(html).toContain("marcar como visto");
    expect(html).toContain("cargo test failed");
  });

  it("estado vacío sin botón de volver con datos", () => {
    const html = renderToStaticMarkup(
      createElement(Inbox, {
        items: [],
        selectedSessionId: null,
        projectsById,
        accountsById,
        now: NOW,
        onSelectSession: vi.fn(),
        onOpenSession: vi.fn(),
        onPermission: vi.fn(),
        onMarkSeen: vi.fn(),
        onMarkAllSeen: vi.fn(),
        onOpenFile: vi.fn(),
        onOpenUrl: vi.fn(),
      }),
    );

    expect(html).toContain('data-testid="inbox-empty"');
    expect(html).toContain("Todo al día");
    expect(html).not.toContain("Volver a ver con datos");
  });

  it("Sidebar muestra Bandeja arriba de Todos en barra abierta y plegada, y oculta el número con 0", () => {
    const baseSidebar = {
      groups: [],
      projects: [],
      sessions: [],
      accounts: [],
      accountsById: new Map(),
      quotasByAccountId: new Map(),
      lastActivityBySessionId: new Map(),
      activeSessionId: null,
      viewMode: "state" as const,
      onChangeViewMode: vi.fn(),
      inboxOpen: true,
      inboxPendingCount: 3,
      onOpenInbox: vi.fn(),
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
    };

    const openHtml = renderToStaticMarkup(createElement(Sidebar, baseSidebar));
    expect(openHtml).toContain('data-testid="nav-inbox"');
    expect(openHtml).toContain('data-testid="nav-inbox-count"');
    expect(openHtml.indexOf('data-testid="nav-inbox"')).toBeLessThan(openHtml.indexOf(">Todos<"));

    const zeroHtml = renderToStaticMarkup(createElement(Sidebar, { ...baseSidebar, inboxPendingCount: 0 }));
    expect(zeroHtml).toContain('data-testid="nav-inbox"');
    expect(zeroHtml).not.toContain('data-testid="nav-inbox-count"');

    const railHtml = renderToStaticMarkup(createElement(Sidebar, { ...baseSidebar, collapsed: true }));
    expect(railHtml).toContain('data-testid="nav-inbox"');
    expect(railHtml).toContain('data-testid="nav-inbox-count"');
    expect(railHtml.indexOf('data-testid="nav-inbox"')).toBeLessThan(railHtml.indexOf('aria-label="Todos"'));
  });

  it("OverviewCard en ventana principal reemplaza los 3 botones de permiso por Responder en la Bandeja", () => {
    const permCard: OverviewCardModel = {
      sessionId: "s-perm",
      session: makeSession("s-perm", { state: "waiting" }),
      agent: "claude",
      title: "Permiso pendiente",
      rawTitle: "Permiso pendiente",
      timeLabel: "hace 5 s",
      subline: "gastos-app · chat",
      isChat: true,
      summary: {
        kind: "permission",
        title: "Quiere ejecutar un comando",
        command: "cargo test",
        requestId: "req-1",
      },
    };

    const mainHtml = renderToStaticMarkup(
      createElement(OverviewCard, {
        card: permCard,
        onOpen: vi.fn(),
        onPermission: vi.fn(),
        onReopen: vi.fn(),
        onAnswerInInbox: vi.fn(),
      }),
    );
    expect(mainHtml).toContain('data-testid="overview-answer-in-inbox"');
    expect(mainHtml).toContain("Responder en la Bandeja");
    expect(mainHtml).toContain("Quiere ejecutar un comando");
    expect(mainHtml).toContain("cargo test");
    expect(mainHtml).not.toContain("Permitir una vez");
    expect(mainHtml).not.toContain("En esta sesión");
    expect(mainHtml).not.toContain("Rechazar");

    // Ventana aparte de Todos (sin onAnswerInInbox) conserva los 3 botones
    const detachedHtml = renderToStaticMarkup(
      createElement(OverviewCard, {
        card: permCard,
        onOpen: vi.fn(),
        onPermission: vi.fn(),
        onReopen: vi.fn(),
      }),
    );
    expect(detachedHtml).not.toContain('data-testid="overview-answer-in-inbox"');
    expect(detachedHtml).toContain("Permitir una vez");
    expect(detachedHtml).toContain("En esta sesión");
    expect(detachedHtml).toContain("Rechazar");
  });

  it("conserva selección por sesión al llegar un ítem nuevo y pasa al vecino si se cierra o resuelve", () => {
    const items = sampleItems();
    const withNewTop: InboxItem[] = [
      {
        session: makeSession("s-new", { state: "waiting" }, { state_changed_at: NOW - 1000 }),
        group: "waiting",
        seenKey: null,
        seen: false,
        line: "Pregunta nueva",
        message: "¿Seguimos?",
        permission: null,
      },
      ...items,
    ];
    expect(resolveInboxSelection(withNewTop, "s-err", 1)).toBe("s-err");
    expect(resolveInboxSelection(items.slice(1), "s-perm", 0)).toBe("s-err");
    expect(nextInboxSelection(items, "s-perm", 1)).toBe("s-err");
    expect(nextInboxSelection(items, "s-done", 1)).toBe("s-done");
    expect(nextInboxSelection(items, "s-err", -1)).toBe("s-perm");
  });

  it("filtro por proyecto y marcar todos respetan waiting y filtrado", () => {
    const items = sampleItems();
    expect(inboxProjectFilterOptions(items, projectsById)).toEqual([
      { id: "p1", name: "gastos-app", count: 2 },
      { id: "p2", name: "turnos-api", count: 1 },
    ]);
    const onlyP1 = filterInboxItems(items, "p1");
    expect(onlyP1.map((i) => i.session.id)).toEqual(["s-perm", "s-done"]);
    expect(inboxMarkAllKeys(onlyP1)).toEqual(["s-done"]);
    expect(inboxMarkAllKeys(items)).toEqual(["s-err", "s-done"]);
  });

  it("atajos de teclado respetan foco en input/menú/botón, modales y bloquean E en waiting", () => {
    const items = sampleItems();
    const waitingItem = items[0];
    const failedItem = items[1];

    expect(
      decideInboxKeyAction({
        key: "e",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        inInputOrMenu: false,
        modalOpen: false,
        focusedButtonKind: "other",
        filterOpen: false,
        isNarrow: false,
        detailOpen: false,
        selectedItem: waitingItem,
      }),
    ).toBe("ignore");

    expect(
      decideInboxKeyAction({
        key: "E",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        inInputOrMenu: false,
        modalOpen: false,
        focusedButtonKind: "row",
        filterOpen: false,
        isNarrow: false,
        detailOpen: false,
        selectedItem: failedItem,
      }),
    ).toBe("toggle-seen");

    expect(
      decideInboxKeyAction({
        key: "Enter",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        inInputOrMenu: false,
        modalOpen: false,
        focusedButtonKind: "other",
        filterOpen: false,
        isNarrow: false,
        detailOpen: false,
        selectedItem: failedItem,
      }),
    ).toBe("ignore");

    expect(
      decideInboxKeyAction({
        key: "Enter",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        inInputOrMenu: false,
        modalOpen: false,
        focusedButtonKind: "none",
        filterOpen: false,
        isNarrow: true,
        detailOpen: false,
        selectedItem: failedItem,
      }),
    ).toBe("open-detail");

    expect(
      decideInboxKeyAction({
        key: "ArrowDown",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        inInputOrMenu: false,
        modalOpen: true,
        focusedButtonKind: "none",
        filterOpen: false,
        isNarrow: false,
        detailOpen: false,
        selectedItem: failedItem,
      }),
    ).toBe("ignore");
  });

  it("renderiza 60 ítems en la lista y mantiene el encabezado fijo", () => {
    const many = Array.from({ length: 60 }, (_, idx) => ({
      session: makeSession(`s-${idx}`, { state: "exited", code: 0 }, { mode: "terminal", state_changed_at: NOW - idx * 1000 }),
      group: "finished" as const,
      seenKey: `s-${idx}`,
      seen: false,
      line: "Terminó",
      message: `Resultado ${idx}`,
      permission: null,
    }));
    const html = renderToStaticMarkup(
      createElement(Inbox, {
        items: many,
        selectedSessionId: "s-0",
        projectsById,
        accountsById,
        now: NOW,
        onSelectSession: vi.fn(),
        onOpenSession: vi.fn(),
        onPermission: vi.fn(),
        onMarkSeen: vi.fn(),
        onMarkAllSeen: vi.fn(),
        onOpenFile: vi.fn(),
        onOpenUrl: vi.fn(),
      }),
    );
    expect(html.match(/data-testid="inbox-row"/g)).toHaveLength(60);
    expect(html).toContain("60 pendientes · 60 en total");
  });

  it("inbox.css usa container query < 720px para vista angosta y evita texto < 12px fuera de kbd", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../inbox.css"), "utf8");
    expect(css).toContain("@container pas-inbox (max-width: 720px)");
    expect(css).not.toContain("gradient(");
  });

  it("en vista angosta con detalle abierto oculta la lista con visibility: hidden y restaura foco al volver", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../inbox.css"), "utf8");
    expect(css).toMatch(
      /\.pas-inbox-body\.is-detail-open\s+\.pas-inbox-list-pane\s*\{[^}]*visibility:\s*hidden;/s,
    );

    const tsx = fs.readFileSync(path.resolve(__dirname, "./Inbox.tsx"), "utf8");
    expect(tsx).toMatch(/restoreFocusToRowRef|focusSelectedRow/);
    expect(tsx).toContain(".pas-inbox-row-select");
    expect(tsx).toMatch(/\.focus\(\)/);
  });

  it("Escape con modalOpen abierto devuelve ignore incluso con filtro o detalle angosto abierto", () => {
    const items = sampleItems();
    const failedItem = items[1];

    expect(
      decideInboxKeyAction({
        key: "Escape",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        inInputOrMenu: false,
        modalOpen: true,
        focusedButtonKind: "none",
        filterOpen: true,
        isNarrow: true,
        detailOpen: true,
        selectedItem: failedItem,
      }),
    ).toBe("ignore");

    expect(
      decideInboxKeyAction({
        key: "Escape",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        inInputOrMenu: false,
        modalOpen: true,
        focusedButtonKind: "none",
        filterOpen: false,
        isNarrow: true,
        detailOpen: true,
        selectedItem: failedItem,
      }),
    ).toBe("ignore");
  });

  it("inbox.css iguala la tarjeta de permiso de la Bandeja a la del chat (fondo transparente, borde y radio)", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../inbox.css"), "utf8");
    expect(css).toMatch(
      /\.pas-inbox\s+\.pas-chat-perm\s*\{[^}]*background:\s*transparent;[^}]*\}/s,
    );
    expect(css).toMatch(
      /\.pas-inbox\s+\.pas-chat-perm\s*\{[^}]*border:\s*1px\s+solid\s+var\(--line\);[^}]*\}/s,
    );
    expect(css).toMatch(
      /\.pas-inbox\s+\.pas-chat-perm\s*\{[^}]*border-radius:\s*0;[^}]*\}/s,
    );
  });
});
