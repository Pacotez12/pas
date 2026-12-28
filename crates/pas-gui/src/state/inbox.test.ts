import { describe, expect, it, vi } from "vitest";
import * as chatModule from "./chat";
import type { ChatItem } from "./chat";
import type { SessionInfo, SessionState } from "../api/pas";
import { buildInbox, inboxPendingCount, shouldAutoMarkSessionSeen } from "./inbox";

const NOW = 1_700_000_000_000;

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

describe("state/inbox", () => {
  it("regla 1: waiting chat con permiso sin resolver lo pone en permission y waiting sin marcar visto", () => {
    const sPerm = makeSession("s-perm", { state: "waiting" }, { mode: "chat" });
    const permItem: Extract<ChatItem, { kind: "permission" }> = {
      kind: "permission",
      key: "p1",
      requestId: "req-1",
      title: "Quiere ejecutar un comando",
      detail: "flutter\ntest --coverage",
      resolution: null,
    };
    const items = buildInbox({
      sessions: [sPerm],
      chatBySession: new Map([
        [
          "s-perm",
          [
            { kind: "user", key: "u1", text: "Corré los tests" },
            { kind: "agent", key: "a1", text: "Necesito correr flutter test.", streaming: false },
            permItem,
          ],
        ],
      ]),
      seenAt: { "s-perm": NOW + 10_000 },
      now: NOW,
    });

    expect(items).toHaveLength(1);
    expect(items[0].group).toBe("waiting");
    expect(items[0].seenKey).toBeNull();
    expect(items[0].seen).toBe(false);
    expect(items[0].permission).toEqual(permItem);
    expect(items[0].line).toContain("flutter test --coverage");
    expect(items[0].line).not.toContain("\n");
    expect(items[0].message).toBe("Necesito correr flutter test.");
  });

  it("regla 1: waiting pregunta usa último texto del agente o waiting_summary", () => {
    const sChatAsk = makeSession("s-ask-chat", { state: "waiting", }, { mode: "chat", waiting_summary: "fallback" });
    const sTermAsk = makeSession("s-ask-term", { state: "waiting" }, { mode: "terminal", waiting_summary: "¿Sobrescribir archivo?" });

    const items = buildInbox({
      sessions: [sChatAsk, sTermAsk],
      chatBySession: new Map([
        [
          "s-ask-chat",
          [
            { kind: "user", key: "u1", text: "Exportá CSV" },
            { kind: "agent", key: "a1", text: "¿Preferís punto y coma o coma?", streaming: false },
          ],
        ],
      ]),
      seenAt: {},
      now: NOW,
    });

    const chatItem = items.find((i) => i.session.id === "s-ask-chat")!;
    const termItem = items.find((i) => i.session.id === "s-ask-term")!;
    expect(chatItem.permission).toBeNull();
    expect(chatItem.message).toBe("¿Preferís punto y coma o coma?");
    expect(chatItem.line).toBe("¿Preferís punto y coma o coma?");
    expect(termItem.permission).toBeNull();
    expect(termItem.message).toBe("¿Sobrescribir archivo?");
  });

  it("regla 2: exited con código distinto de 0 o null va a failed con su línea", () => {
    const sCode = makeSession("s-code", { state: "exited", code: 101 }, { mode: "terminal", last_line: "cargo test failed" });
    const sNull = makeSession("s-null", { state: "exited", code: null }, { mode: "chat" });

    const items = buildInbox({
      sessions: [sCode, sNull],
      chatBySession: new Map([
        ["s-null", [{ kind: "user", key: "u1", text: "Hacé algo" }, { kind: "error", key: "e1", message: "Se cortó el proceso" }]],
      ]),
      seenAt: {},
      now: NOW,
    });

    expect(items.map((i) => [i.session.id, i.group, i.line])).toEqual([
      ["s-code", "failed", "Terminó con error (código 101)"],
      ["s-null", "failed", "Terminó con error"],
    ]);
    expect(items[0].message).toBe("cargo test failed");
    expect(items[1].message).toBe("Se cortó el proceso");
  });

  it("reglas 3 y 6: PR abierto con checks en rojo va a failed incluso running y vence a finished, con seenKey por checks ordenados", () => {
    const prBase = {
      number: 48,
      url: "https://example.invalid/pr/48",
      draft: false,
      state: "open",
      unresolved_comments: 0,
      checks: [
        { name: "test", state: "failed" as const },
        { name: "lint", state: "failed" as const },
        { name: "build", state: "ok" as const },
      ],
    };
    const sRun = makeSession("s-pr-run", { state: "running" }, { pr: prBase });
    const sDone = makeSession("s-pr-done", { state: "idle" }, { mode: "terminal", pr: prBase });
    const sWait = makeSession("s-pr-wait", { state: "waiting" }, { mode: "terminal", waiting_summary: "¿Continuar?", pr: prBase });

    const expectedKeyRun = "pr:s-pr-run:48:lint,test";
    const items = buildInbox({
      sessions: [sRun, sDone, sWait],
      chatBySession: new Map(),
      seenAt: { [expectedKeyRun]: NOW - 1000 },
      now: NOW,
    });

    const runItem = items.find((i) => i.session.id === "s-pr-run")!;
    const doneItem = items.find((i) => i.session.id === "s-pr-done")!;
    const waitItem = items.find((i) => i.session.id === "s-pr-wait")!;

    expect(runItem.group).toBe("failed");
    expect(runItem.line).toBe("Checks del PR #48 en rojo (2 fallaron)");
    expect(runItem.seenKey).toBe(expectedKeyRun);
    expect(runItem.seen).toBe(true);

    expect(doneItem.group).toBe("failed");
    expect(doneItem.seen).toBe(false);

    expect(waitItem.group).toBe("waiting");

    // Si falla un check nuevo cambia el seenKey y vuelve a aparecer sin ver
    const sRunNewFail = makeSession("s-pr-run", { state: "running" }, {
      pr: { ...prBase, checks: [...prBase.checks, { name: "audit", state: "failed" }] },
    });
    const [updated] = buildInbox({
      sessions: [sRunNewFail],
      chatBySession: new Map(),
      seenAt: { [expectedKeyRun]: NOW - 1000 },
      now: NOW,
    });
    expect(updated.seenKey).toBe("pr:s-pr-run:48:audit,lint,test");
    expect(updated.seen).toBe(false);
  });

  it("regla 4: idle y exited(0) van a finished solo si trabajó; chat sin mensaje user no aparece", () => {
    const sEmptyChat = makeSession("s-empty", { state: "idle" }, { mode: "chat" });
    const sWorkedDiff = makeSession("s-diff", { state: "idle" }, { mode: "chat" });
    const sWorkedNoDiff = makeSession("s-nodiff", { state: "exited", code: 0 }, { mode: "terminal", last_line: "ok" });

    const items = buildInbox({
      sessions: [sEmptyChat, sWorkedDiff, sWorkedNoDiff],
      chatBySession: new Map([
        ["s-empty", [{ kind: "agent", key: "a0", text: "Hola", streaming: false }]],
        [
          "s-diff",
          [
            { kind: "user", key: "u1", text: "Editá" },
            { kind: "diff", key: "d1", path: "a.ts", unified: "+1\n-0", additions: 1, deletions: 0 },
            { kind: "diff", key: "d2", path: "b.ts", unified: "+2\n-1", additions: 2, deletions: 1 },
            { kind: "agent", key: "a1", text: "Listo el cambio.", streaming: false },
          ],
        ],
      ]),
      seenAt: {},
      now: NOW,
    });

    expect(items.map((i) => i.session.id)).toEqual(["s-diff", "s-nodiff"]);
    expect(items[0].group).toBe("finished");
    expect(items[0].line).toBe("Terminó · 2 archivos (+3 −1)");
    expect(items[0].message).toBe("Listo el cambio.");
    expect(items[1].line).toBe("Terminó");
  });

  it("regla 5: starting, running sin PR en rojo e interrupted no aparecen", () => {
    const items = buildInbox({
      sessions: [
        makeSession("s-start", { state: "starting" }),
        makeSession("s-run", { state: "running" }),
        makeSession("s-int", { state: "interrupted" }),
      ],
      chatBySession: new Map(),
      seenAt: {},
      now: NOW,
    });
    expect(items).toEqual([]);
  });

  it("regla 7: ordena waiting, failed, finished y dentro de cada grupo por más reciente", () => {
    const sFinOld = makeSession("fin-old", { state: "exited", code: 0 }, { mode: "terminal", state_changed_at: NOW - 50_000 });
    const sFinNew = makeSession("fin-new", { state: "exited", code: 0 }, { mode: "terminal", state_changed_at: NOW - 10_000 });
    const sFailOld = makeSession("fail-old", { state: "exited", code: 1 }, { mode: "terminal", state_changed_at: NOW - 40_000 });
    const sFailNew = makeSession("fail-new", { state: "exited", code: 1 }, { mode: "terminal", state_changed_at: NOW - 5_000 });
    const sWaitOld = makeSession("wait-old", { state: "waiting" }, { mode: "terminal", state_changed_at: NOW - 30_000 });
    const sWaitNew = makeSession("wait-new", { state: "waiting" }, { mode: "terminal", state_changed_at: NOW - 2_000 });

    const items = buildInbox({
      sessions: [sFinOld, sFailOld, sWaitOld, sFinNew, sFailNew, sWaitNew],
      chatBySession: new Map(),
      seenAt: {},
      now: NOW,
    });

    expect(items.map((i) => i.session.id)).toEqual([
      "wait-new",
      "wait-old",
      "fail-new",
      "fail-old",
      "fin-new",
      "fin-old",
    ]);
  });

  it("regla 8: finished visto se oculta tras 24h; no vistos y failed siempre se muestran", () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const sFinSeenRecent = makeSession("fin-recent", { state: "exited", code: 0 }, { mode: "terminal", state_changed_at: NOW - (dayMs - 60_000) });
    const sFinSeenOld = makeSession("fin-old", { state: "exited", code: 0 }, { mode: "terminal", state_changed_at: NOW - (dayMs + 60_000) });
    const sFinUnseenOld = makeSession("fin-unseen-old", { state: "exited", code: 0 }, { mode: "terminal", state_changed_at: NOW - (dayMs * 3) });
    const sFailSeenOld = makeSession("fail-seen-old", { state: "exited", code: 1 }, { mode: "terminal", state_changed_at: NOW - (dayMs * 3) });

    const items = buildInbox({
      sessions: [sFinSeenRecent, sFinSeenOld, sFinUnseenOld, sFailSeenOld],
      chatBySession: new Map(),
      seenAt: {
        "fin-recent": NOW,
        "fin-old": NOW,
        "fail-seen-old": NOW,
      },
      now: NOW,
    });

    expect(items.map((i) => i.session.id)).toEqual([
      "fail-seen-old",
      "fin-recent",
      "fin-unseen-old",
    ]);
  });

  it("regla 9: inboxPendingCount suma los de waiting más los no vistos", () => {
    const items = buildInbox({
      sessions: [
        makeSession("w1", { state: "waiting" }, { mode: "terminal" }),
        makeSession("w2", { state: "waiting" }, { mode: "terminal" }),
        makeSession("f1", { state: "exited", code: 1 }, { mode: "terminal", state_changed_at: NOW - 1000 }),
        makeSession("f2", { state: "exited", code: 1 }, { mode: "terminal", state_changed_at: NOW - 2000 }),
        makeSession("d1", { state: "exited", code: 0 }, { mode: "terminal", state_changed_at: NOW - 3000 }),
        makeSession("d2", { state: "exited", code: 0 }, { mode: "terminal", state_changed_at: NOW - 4000 }),
      ],
      chatBySession: new Map(),
      seenAt: { f2: NOW, d2: NOW },
      now: NOW,
    });

    expect(items).toHaveLength(6);
    expect(inboxPendingCount(items)).toBe(4);
  });

  it("shouldAutoMarkSessionSeen solo marca si es la sesión activa, el área está visible y la ventana tiene foco", () => {
    expect(
      shouldAutoMarkSessionSeen({
        sessionId: "s1",
        activeSessionId: "s1",
        sessionsAreaVisible: true,
        windowFocused: true,
      }),
    ).toBe(true);
    expect(
      shouldAutoMarkSessionSeen({
        sessionId: "s2",
        activeSessionId: "s1",
        sessionsAreaVisible: true,
        windowFocused: true,
      }),
    ).toBe(false);
    expect(
      shouldAutoMarkSessionSeen({
        sessionId: "s1",
        activeSessionId: "s1",
        sessionsAreaVisible: false,
        windowFocused: true,
      }),
    ).toBe(false);
    expect(
      shouldAutoMarkSessionSeen({
        sessionId: "s1",
        activeSessionId: "s1",
        sessionsAreaVisible: true,
        windowFocused: false,
      }),
    ).toBe(false);
  });

  it("en permiso sin texto del agente message es vacío aunque exista waiting_summary", () => {
    const sPerm = makeSession(
      "s-perm-nosummary",
      { state: "waiting" },
      { mode: "chat", waiting_summary: "Quiere ejecutar un comando" },
    );
    const items = buildInbox({
      sessions: [sPerm],
      chatBySession: new Map([
        [
          "s-perm-nosummary",
          [
            { kind: "user", key: "u1", text: "Corré build" },
            {
              kind: "permission",
              key: "p1",
              requestId: "req-1",
              title: "Quiere ejecutar un comando",
              detail: "cargo build",
              resolution: null,
            },
          ],
        ],
      ]),
      seenAt: {},
      now: NOW,
    });

    expect(items).toHaveLength(1);
    expect(items[0].permission).not.toBeNull();
    expect(items[0].message).toBe("");
  });

  it("usa singular '1 falló' cuando solo falla un check del PR", () => {
    const sPrOne = makeSession(
      "s-pr-one",
      { state: "running" },
      {
        pr: {
          number: 48,
          url: "https://example.invalid/pr/48",
          draft: false,
          state: "open",
          unresolved_comments: 0,
          checks: [
            { name: "lint", state: "failed" as const },
            { name: "build", state: "ok" as const },
          ],
        },
      },
    );
    const items = buildInbox({
      sessions: [sPrOne],
      chatBySession: new Map(),
      seenAt: {},
      now: NOW,
    });

    expect(items).toHaveLength(1);
    expect(items[0].line).toBe("Checks del PR #48 en rojo (1 falló)");
  });

  it("cachea latestChatContext por referencia del array y no recalcula con la misma referencia", () => {
    const spy = vi.spyOn(chatModule, "groupTurns");
    try {
      const sChat = makeSession("s-cache", { state: "idle" }, { mode: "chat" });
      const chatItems: ChatItem[] = [
        { kind: "user", key: "u1", text: "Hola" },
        { kind: "agent", key: "a1", text: "Listo.", streaming: false },
      ];
      const chatBySession = new Map<string, readonly ChatItem[]>([["s-cache", chatItems]]);

      buildInbox({ sessions: [sChat], chatBySession, seenAt: {}, now: NOW });
      buildInbox({ sessions: [sChat], chatBySession, seenAt: {}, now: NOW });
      expect(spy).toHaveBeenCalledTimes(1);

      const nextChatItems: ChatItem[] = [
        ...chatItems,
        { kind: "agent", key: "a2", text: "Actualizado.", streaming: false },
      ];
      const nextMap = new Map<string, readonly ChatItem[]>([["s-cache", nextChatItems]]);
      const updated = buildInbox({ sessions: [sChat], chatBySession: nextMap, seenAt: {}, now: NOW });
      expect(spy).toHaveBeenCalledTimes(2);
      expect(updated[0].message).toBe("Actualizado.");
    } finally {
      spy.mockRestore();
    }
  });
});
