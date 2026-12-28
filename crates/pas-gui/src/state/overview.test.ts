import { describe, expect, it, vi } from "vitest";
import type { AccountInfo, ProjectInfo, SessionInfo, SessionState } from "../api/pas";
import type { ChatItem } from "./chat";
import type { GuiLayout } from "./layout";
import {
  buildAdoptDialogSummary,
  buildOverview,
  countFinishedToday,
  doneColumnLabels,
  findOutsideConversationOwner,
  finishedTodaySessions,
  loadSeen,
  markAllSeen,
  markSeen,
  OVERVIEW_SEEN_KEY,
  paletteTabs,
  resumeOutsideConversation,
  unmarkSeen,
} from "./overview";

function makeSession(
  id: string,
  state: SessionState,
  opts: Partial<SessionInfo> = {},
): SessionInfo {
  return {
    id,
    title: opts.title ?? id,
    cwd: opts.cwd ?? "/tmp/repo",
    command: opts.command ?? ["claude"],
    state,
    created_at: opts.created_at ?? 1_700_000_000,
    state_changed_at: opts.state_changed_at ?? 1_700_000_000_000,
    project_id: opts.project_id === undefined ? "p1" : opts.project_id,
    account_id: opts.account_id === undefined ? "a1" : opts.account_id,
    mode: opts.mode ?? "chat",
    worktree: opts.worktree ?? null,
    last_line: opts.last_line ?? null,
    waiting_summary: opts.waiting_summary ?? null,
    ...(opts.conversation_id !== undefined ? { conversation_id: opts.conversation_id } : {}),
  };
}

const projectsById = new Map<string, ProjectInfo>([
  ["p1", { id: "p1", name: "pas", path: "/tmp/pas", group_id: "g1", group_pinned: false }],
  ["p2", { id: "p2", name: "pockt", path: "/tmp/pockt", group_id: "g1", group_pinned: false }],
]);

const accountsById = new Map<string, AccountInfo>([
  [
    "a1",
    {
      id: "a1",
      agent: "claude",
      name: "Trabajo",
      config_dir: "/tmp/claude",
      owned: true,
      created_at: 1000,
      hooks_installed: true,
      identity: null,
      color: "#6f9bff",
    },
  ],
]);

describe("overview state", () => {
  const now = new Date(2026, 11, 5, 14, 30, 0).getTime();

  it("builds 3 state columns, splits done into unseen cards and seen inactive", () => {
    const sNeed = makeSession("s-need", { state: "waiting" }, { state_changed_at: now - 120_000 });
    const sWork = makeSession("s-work", { state: "running" }, { state_changed_at: now - 65_000 });
    const sDoneUnseen = makeSession("s-done-u", { state: "idle" }, { state_changed_at: now - 30_000 });
    const sDoneSeen = makeSession(
      "s-done-s",
      { state: "exited", code: 0 },
      { state_changed_at: now - 600_000 },
    );

    const cols = buildOverview({
      sessions: [sDoneSeen, sWork, sNeed, sDoneUnseen],
      projectsById,
      accountsById,
      chatBySession: new Map(),
      seenAt: { "s-done-s": now - 500_000 },
      mode: "state",
      now,
    });

    expect(cols.map((c) => c.id)).toEqual(["needs", "working", "done"]);
    expect(cols[0].cards.map((c) => c.sessionId)).toEqual(["s-need"]);
    expect(cols[1].cards.map((c) => c.sessionId)).toEqual(["s-work"]);
    expect(cols[2].cards.map((c) => c.sessionId)).toEqual(["s-done-u"]);
    expect(cols[2].inactive?.map((c) => c.sessionId)).toEqual(["s-done-s"]);
  });

  it("keeps interrupted sessions visible in Te necesita", () => {
    const cols = buildOverview({
      sessions: [makeSession("interrupted", { state: "interrupted" })],
      projectsById, accountsById, chatBySession: new Map(), seenAt: {}, mode: "state", now,
    });
    expect(cols.map((c) => c.id)).toEqual(["needs", "working", "done"]);
    expect(cols[0].cards.map((c) => c.sessionId)).toEqual(["interrupted"]);
  });

  it("summarizes permission, terminal ask, chat activity with todos+diffs, terminal line, final message, and error", () => {
    const sPerm = makeSession("s-perm", { state: "waiting" }, { mode: "chat" });
    const sTermWait = makeSession(
      "s-twait",
      { state: "waiting" },
      { mode: "terminal", waiting_summary: "php artisan test --filter=Traspaso" },
    );
    const sChatWork = makeSession("s-cwork", { state: "running" }, { mode: "chat" });
    const sTermWork = makeSession(
      "s-twork",
      { state: "running" },
      { mode: "terminal", last_line: "Running php artisan test (42 passed)" },
    );
    const sChatDone = makeSession("s-cdone", { state: "idle" }, { mode: "chat" });
    const sTermErr = makeSession(
      "s-terr",
      { state: "exited", code: 1 },
      { mode: "terminal", last_line: "SQLSTATE[23505]: Unique violation" },
    );

    const chatBySession = new Map<string, ChatItem[]>([
      [
        "s-perm",
        [
          { kind: "user", key: "u1", text: "Borrá tabla" },
          {
            kind: "permission",
            key: "p1",
            requestId: "req-1",
            title: "Claude quiere correr un comando",
            detail: "DROP TABLE sms_raw;",
            resolution: null,
          },
        ],
      ],
      [
        "s-cwork",
        [
          { kind: "user", key: "u2", text: "Hacé Todos" },
          {
            kind: "plan",
            key: "pl1",
            entries: [
              { content: "Paso 1", status: "completed" },
              { content: "Paso 2", status: "in_progress" },
            ],
          },
          { kind: "tool", key: "t1", id: "t1", title: "Editando src/App.tsx", status: "in_progress" },
          {
            kind: "diff",
            key: "d1",
            path: "src/App.tsx",
            unified: "@@ -1 +1,2 @@\n-a\n+b\n+c\n",
            additions: 2,
            deletions: 1,
          },
        ],
      ],
      [
        "s-cdone",
        [
          { kind: "user", key: "u3", text: "Licencias" },
          { kind: "agent", key: "a1", text: "Agregué LICENSE-MIT y README.", streaming: false },
        ],
      ],
    ]);

    const cols = buildOverview({
      sessions: [sPerm, sTermWait, sChatWork, sTermWork, sChatDone, sTermErr],
      projectsById,
      accountsById,
      chatBySession,
      seenAt: {},
      mode: "state",
      now,
    });

    const permCard = cols[0].cards.find((c) => c.sessionId === "s-perm")!;
    expect(permCard.summary).toEqual({
      kind: "permission",
      title: "Claude quiere correr un comando",
      command: "DROP TABLE sms_raw;",
      requestId: "req-1",
    });

    const termWaitCard = cols[0].cards.find((c) => c.sessionId === "s-twait")!;
    expect(termWaitCard.summary).toEqual({
      kind: "ask",
      text: "php artisan test --filter=Traspaso",
    });

    const chatWorkCard = cols[1].cards.find((c) => c.sessionId === "s-cwork")!;
    expect(chatWorkCard.summary).toEqual({
      kind: "activity",
      text: "Editando src/App.tsx",
      todos: { done: 1, total: 2 },
      files: { files: 1, added: 2, removed: 1 },
    });

    const termWorkCard = cols[1].cards.find((c) => c.sessionId === "s-twork")!;
    expect(termWorkCard.summary).toEqual({
      kind: "line",
      text: "Running php artisan test (42 passed)",
    });

    const chatDoneCard = cols[2].cards.find((c) => c.sessionId === "s-cdone")!;
    expect(chatDoneCard.summary).toEqual({
      kind: "message",
      text: "Agregué LICENSE-MIT y README.",
    });

    const termErrCard = cols[2].cards.find((c) => c.sessionId === "s-terr")!;
    expect(termErrCard.subline).toBe("pas · terminó con error (código 1)");
    expect(termErrCard.error).toEqual({
      code: 1,
      line: "SQLSTATE[23505]: Unique violation",
    });
  });

  it("groups by project in project mode without inactive drawer", () => {
    const s1 = makeSession("s1", { state: "running" }, { project_id: "p1" });
    const s2 = makeSession("s2", { state: "idle" }, { project_id: "p2" });
    const s3 = makeSession("s3", { state: "idle" }, { project_id: null });

    const cols = buildOverview({
      sessions: [s1, s2, s3],
      projectsById,
      accountsById,
      chatBySession: new Map(),
      seenAt: { s2: now + 1000 },
      mode: "project",
      now,
    });

    expect(cols.map((c) => c.title)).toEqual(["pas", "pockt", "Sin proyecto"]);
    expect(cols.every((c) => c.inactive === undefined)).toBe(true);
  });

  it("handles throwing localStorage gracefully in loadSeen/markSeen/markAllSeen", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("quota");
        },
        setItem: () => {
          throw new Error("quota");
        },
      },
    });
    expect(loadSeen()).toEqual({});
    expect(markSeen("s1", 123)).toEqual({ s1: 123 });
    expect(markAllSeen(["s1", "s2"], 456)).toEqual({ s1: 456, s2: 456 });
    vi.unstubAllGlobals();
  });

  it("paletteTabs preserves tab & split order and caps at 9", () => {
    const sessions = Array.from({ length: 11 }, (_, i) =>
      makeSession(`s${i + 1}`, { state: "running" }),
    );
    const layout: GuiLayout = {
      activeTabId: "t1",
      tabs: [
        {
          id: "t1",
          focusedSessionId: "s1",
          root: {
            kind: "split",
            dir: "row",
            sizes: [50, 50],
            children: [
              { kind: "pane", sessionId: "s1" },
              { kind: "pane", sessionId: "s2" },
            ],
          },
        },
        ...Array.from({ length: 9 }, (_, i) => ({
          id: `t${i + 2}`,
          focusedSessionId: `s${i + 3}`,
          root: { kind: "pane" as const, sessionId: `s${i + 3}` },
        })),
      ],
    };

    const numbered = paletteTabs(layout, sessions);
    expect(numbered).toHaveLength(9);
    expect(numbered.map((x) => [x.n, x.sessionId])).toEqual([
      [1, "s1"],
      [2, "s2"],
      [3, "s3"],
      [4, "s4"],
      [5, "s5"],
      [6, "s6"],
      [7, "s7"],
      [8, "s8"],
      [9, "s9"],
    ]);
  });

  it("markAllSeen moves all unseen done sessions to inactive", () => {
    const store: Record<string, string> = {};
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store[k] ?? null,
        setItem: (k: string, v: string) => {
          store[k] = v;
        },
      },
    });
    try {
      const sDone1 = makeSession("d1", { state: "idle" }, { state_changed_at: (now - 60_000) / 1000 });
      const sDone2 = makeSession("d2", { state: "exited", code: 1 }, { state_changed_at: (now - 30_000) / 1000 });

      const before = buildOverview({
        sessions: [sDone1, sDone2],
        projectsById,
        accountsById,
        chatBySession: new Map(),
        seenAt: loadSeen(),
        mode: "state",
        now,
      });
      expect(before[2].cards.map((c) => c.sessionId)).toEqual(["d2", "d1"]);
      expect(before[2].inactive).toEqual([]);

      const nextSeen = markAllSeen(["d1", "d2"], now);
      const after = buildOverview({
        sessions: [sDone1, sDone2],
        projectsById,
        accountsById,
        chatBySession: new Map(),
        seenAt: nextSeen,
        mode: "state",
        now,
      });
      expect(after[2].cards).toEqual([]);
      expect(after[2].inactive?.map((c) => c.sessionId)).toEqual(["d2", "d1"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("countFinishedToday cuenta lo mismo que el grupo Terminó de la barra: idle y exited de hoy", () => {
    const startOfToday = new Date(2026, 11, 7, 0, 0, 0, 0).getTime();
    const midToday = new Date(2026, 11, 7, 15, 0, 0, 0).getTime();
    const sessions: SessionInfo[] = [
      makeSession("exited-today-0", { state: "exited", code: 0 }, { state_changed_at: startOfToday + 60_000 }),
      makeSession("exited-today-1", { state: "exited", code: 1 }, { state_changed_at: midToday - 10_000 }),
      makeSession("exited-yesterday", { state: "exited", code: 0 }, { state_changed_at: startOfToday - 1 }),
      makeSession("idle-today", { state: "idle" }, { state_changed_at: midToday }),
      makeSession("running-today", { state: "running" }, { state_changed_at: midToday }),
      makeSession("waiting-today", { state: "waiting" }, { state_changed_at: midToday }),
      makeSession("interrupted-today", { state: "interrupted" }, { state_changed_at: midToday }),
      makeSession("exited-fallback-created", { state: "exited", code: 0 }, { created_at: Math.floor(startOfToday / 1000) + 120, state_changed_at: 0 }),
    ];

    // idle-today también terminó (el agente cerró su turno); running/waiting/interrupted no.
    expect(countFinishedToday(sessions, midToday)).toBe(4);
  });

  it("finishedTodaySessions unifica la cuenta de hoy para Todos y la barra", () => {
    const startOfToday = new Date(2026, 11, 7, 0, 0, 0, 0).getTime();
    const midToday = new Date(2026, 11, 7, 15, 0, 0, 0).getTime();
    const sessions: SessionInfo[] = [
      makeSession("done-ms", { state: "exited", code: 0 }, { state_changed_at: midToday }),
      makeSession("done-s", { state: "idle" }, {
        state_changed_at: Math.floor((startOfToday + 60_000) / 1000),
      }),
      makeSession("done-old", { state: "exited", code: 0 }, { state_changed_at: startOfToday - 1 }),
      makeSession("working", { state: "running" }, { state_changed_at: midToday }),
    ];

    expect(finishedTodaySessions(sessions, midToday).map((s) => s.id)).toEqual([
      "done-ms",
      "done-s",
    ]);
  });

  it("doneColumnLabels: el total coincide con la barra y, si ya viste todas, no dice 'Nada acá'", () => {
    expect(doneColumnLabels(0, 0)).toEqual({ count: "0", empty: "Nada acá" });
    expect(doneColumnLabels(1, 1)).toEqual({ count: "2 · 1 sin ver", empty: "Nada acá" });
    expect(doneColumnLabels(0, 2)).toEqual({ count: "2", empty: "Ya las viste: están en Inactivas" });
  });

  it("resumeOutsideConversation envía accountId + operationId, enfoca sesión existente y evita doble disparo", async () => {
    const calls: Array<{ agent: string; id: string; accountId: string | null; operationId: string }> = [];
    let resolvePending!: (v: { id: string; existing?: boolean }) => void;
    const invoke = vi.fn(
      (agent: string, id: string, opts: { accountId?: string | null; operationId?: string | null }) => {
        calls.push({
          agent,
          id,
          accountId: opts.accountId ?? null,
          operationId: opts.operationId ?? "",
        });
        return new Promise<{ id: string; existing?: boolean }>((r) => {
          resolvePending = r;
        });
      },
    );
    const opened: string[] = [];
    const errors: string[] = [];
    const inFlight = new Set<string>();
    const item = {
      agent: "claude" as const,
      id: "conv-1",
      title: "Prueba",
      last_message: "ok",
      cwd: "/tmp/repo",
      project_id: null,
      account_id: "acc-1",
      modified_at: 100,
    };

    const p1 = resumeOutsideConversation({
      item,
      inFlight,
      invoke,
      onOpenSession: (id) => opened.push(id),
      onError: (e) => errors.push(e),
      nextOperationId: () => "op-1",
    });
    const p2 = resumeOutsideConversation({
      item,
      inFlight,
      invoke,
      onOpenSession: (id) => opened.push(id),
      onError: (e) => errors.push(e),
      nextOperationId: () => "op-2",
    });

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(calls[0]).toEqual({
      agent: "claude",
      id: "conv-1",
      accountId: "acc-1",
      operationId: "op-1",
    });

    resolvePending({ id: "ses-existente", existing: true });
    await Promise.all([p1, p2]);
    expect(opened).toEqual(["ses-existente"]);
    expect(errors).toEqual([]);
    expect(inFlight.size).toBe(0);
  });

  it("resumeOutsideConversation deriva a onExisting cuando existing es true y el caller lo maneja", async () => {
    const opened: string[] = [];
    const existingCalls: string[] = [];
    const inFlight = new Set<string>();
    const item = {
      agent: "codex" as const,
      id: "conv-dup",
      title: "Duplicada",
      last_message: "hola",
      cwd: "/tmp/repo",
      project_id: null,
      account_id: "a1",
      modified_at: 100,
    };

    await resumeOutsideConversation({
      item,
      inFlight,
      invoke: async () => ({ id: "ses-duena", existing: true }),
      onOpenSession: (id) => opened.push(id),
      onExisting: (id) => existingCalls.push(id),
      onError: () => {},
      nextOperationId: () => "op-dup",
    });

    expect(existingCalls).toEqual(["ses-duena"]);
    expect(opened).toEqual([]);
  });

  it("findOutsideConversationOwner detecta sesiones vivas con la misma conversación y omite terminadas", () => {
    const item = {
      agent: "claude" as const,
      id: "conv-42",
      account_id: "a1",
    };
    const exitedOwner = makeSession("s-old", { state: "exited", code: 0 }, {
      conversation_id: "conv-42",
      account_id: "a1",
      command: ["claude", "--resume", "conv-42"],
    });
    const liveOwner = makeSession("s-live", { state: "idle" }, {
      conversation_id: "conv-42",
      account_id: "a1",
      command: ["claude", "--resume", "conv-42"],
    });

    expect(findOutsideConversationOwner([exitedOwner], item, accountsById)).toBeNull();
    expect(findOutsideConversationOwner([exitedOwner, liveOwner], item, accountsById)?.id).toBe("s-live");
  });

  it("buildAdoptDialogSummary resuelve logo, cuenta, worktree desde sesiones y último mensaje en una línea", () => {
    const wtSession = makeSession("s-wt", { state: "running" }, {
      worktree: {
        id: "wt-1",
        project_id: "p1",
        branch: "feat/cola",
        base: "main",
        path: "/home/dev/worktrees/pas/feat-cola",
        created_at: 100,
        session_id: "s-wt",
        state: "active",
      },
    });
    const summary = buildAdoptDialogSummary({
      item: {
        agent: "agy",
        id: "conv-agy",
        title: "Mi tarea",
        last_message: "Primera línea\nsegunda línea",
        cwd: "/home/dev/worktrees/pas/feat-cola",
        project_id: "p1",
        account_id: null,
        modified_at: 100,
      },
      projectsById,
      accountsById,
      sessions: [wtSession],
    });

    expect(summary.agentLogo).toBe("antigravity");
    expect(summary.agentLabel).toBe("agy");
    expect(summary.accountName).toBe("Predeterminada (sistema)");
    expect(summary.worktreeBranch).toBe("feat/cola");
    expect(summary.folderDisplay).toBe("~/worktrees/pas/feat-cola");
    expect(summary.lastMessage).toBe("Primera línea segunda línea");
  });

  it("unmarkSeen elimina la clave y persiste con OVERVIEW_SEEN_KEY", () => {
    const store: Record<string, string> = {};
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store[k] ?? null,
        setItem: (k: string, v: string) => {
          store[k] = v;
        },
      },
    });
    try {
      const initial = { s1: 100, s2: 200 };
      const next = unmarkSeen("s1", initial);
      expect(next).toEqual({ s2: 200 });
      expect(initial).toEqual({ s1: 100, s2: 200 });
      expect(JSON.parse(store[OVERVIEW_SEEN_KEY])).toEqual({ s2: 200 });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
