import { describe, expect, it } from "vitest";
import type { ChatEvent, SessionInfo } from "../api/pas";
import {
  buildVisualSrcDoc,
  createInitialChatState,
  diffTotals,
  groupTurns,
  hydrateChatHistory,
  isChatConnecting,
  matchToolDiffStats,
  mergeCreatedSessions,
  reduceChatEvent,
  resolveQueuedChatAction,
  resolveSessionBranch,
  formatTurnDuration,
  summarizeTurnActivity,
  splitActivityCommand,
} from "./chat";

describe("state/chat", () => {
  it("resume las lecturas, búsquedas y ediciones del turno", () => {
    const tools = [
      { title: "Leyó lib/uno.dart" },
      { title: "Leyó lib/dos.dart" },
      { title: "Buscó categoría" },
      { title: "Editó lib/resumen.dart" },
    ] as never;

    expect(summarizeTurnActivity(tools, [
      { path: "lib/resumen.dart" },
    ] as never)).toBe("Leyó 2 archivos · buscó 1 vez");
  });

  it("formatea la duración terminada del turno", () => {
    expect(formatTurnDuration(0, 72_000)).toBe("1 min 12 s");
    expect(formatTurnDuration(0, 8_000)).toBe("8 s");
  });

  it("une chunks de agente consecutivos en un solo mensaje hasta agent_message_end", () => {
    let state = createInitialChatState();
    state = reduceChatEvent(state, { type: "user_message", text: "Hola" });
    state = reduceChatEvent(state, { type: "agent_chunk", text: "Busco " });
    state = reduceChatEvent(state, { type: "agent_chunk", text: "el archivo." });

    expect(state.items).toHaveLength(2);
    expect(state.items[0]).toMatchObject({ kind: "user", text: "Hola" });
    expect(state.items[1]).toMatchObject({
      kind: "agent",
      text: "Busco el archivo.",
      streaming: true,
    });

    state = reduceChatEvent(state, { type: "agent_message_end" });
    expect(state.items[1]).toMatchObject({
      kind: "agent",
      text: "Busco el archivo.",
      streaming: false,
    });

    // Un chunk posterior después de agent_message_end abre una burbuja nueva.
    state = reduceChatEvent(state, { type: "agent_chunk", text: "Listo." });
    expect(state.items).toHaveLength(3);
    expect(state.items[2]).toMatchObject({
      kind: "agent",
      text: "Listo.",
      streaming: true,
    });
  });

  it("actualiza una llamada a herramienta por id sin duplicar filas", () => {
    let state = createInitialChatState();
    state = reduceChatEvent(state, {
      type: "tool_call",
      id: "tc-1",
      title: "Leyó lib/main.dart",
      status: "in_progress",
    });
    state = reduceChatEvent(state, {
      type: "tool_call",
      id: "tc-1",
      title: "",
      status: "completed",
    });

    expect(state.items).toHaveLength(1);
    expect(state.items[0]).toMatchObject({
      kind: "tool",
      id: "tc-1",
      title: "Leyó lib/main.dart",
      status: "completed",
    });
  });

  it("marca autoReviewed cuando llega tool_call con auto_reviewed y lo preserva al actualizar", () => {
    let state = createInitialChatState();
    state = reduceChatEvent(state, {
      type: "tool_call",
      id: "tc-auto",
      title: "Corrió cargo test",
      status: "in_progress",
      auto_reviewed: true,
    });
    state = reduceChatEvent(state, {
      type: "tool_call",
      id: "tc-auto",
      title: "Corrió cargo test",
      status: "completed",
    });

    expect(state.items[0]).toMatchObject({
      kind: "tool",
      id: "tc-auto",
      status: "completed",
      autoReviewed: true,
    });
  });

  it("cambia la tarjeta de permiso de pendiente a resuelta cuando llega permission_resolved", () => {
    let state = createInitialChatState();
    state = reduceChatEvent(state, {
      type: "permission_request",
      request_id: "perm-1",
      title: "Ejecutar comando",
      detail: "flutter test",
    });

    expect(state.items).toHaveLength(1);
    expect(state.items[0]).toMatchObject({
      kind: "permission",
      requestId: "perm-1",
      title: "Ejecutar comando",
      detail: "flutter test",
      resolution: null,
    });

    state = reduceChatEvent(state, {
      type: "permission_resolved",
      request_id: "perm-1",
      choice: "allow_session",
    });

    expect(state.items).toHaveLength(1);
    expect(state.items[0]).toMatchObject({
      kind: "permission",
      requestId: "perm-1",
      resolution: "allow_session",
    });
  });

  it("calcula líneas agregadas y borradas en un diff unificado", () => {
    let state = createInitialChatState();
    state = reduceChatEvent(state, {
      type: "diff",
      path: "src/app.ts",
      unified: "--- a/src/app.ts\n+++ b/src/app.ts\n-const a = 1;\n+const a = 2;\n+const b = 3;\n",
    });

    expect(state.items).toHaveLength(1);
    expect(state.items[0]).toMatchObject({
      kind: "diff",
      path: "src/app.ts",
      additions: 2,
      deletions: 1,
    });
  });

  it("cuenta líneas reales aunque su contenido empiece como un encabezado", () => {
    let state = createInitialChatState();
    state = reduceChatEvent(state, {
      type: "diff",
      path: "src/app.ts",
      unified: "--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,1 +1,2 @@\n++++ contenido\n línea sin cambio\n",
    });

    expect(state.items[0]).toMatchObject({ additions: 1, deletions: 0 });
  });

  it("hidrata historial + eventos en vivo solapados sin duplicar ni perder eventos", () => {
    const history: ChatEvent[] = [
      { type: "user_message", text: "Probá" },
      { type: "agent_chunk", text: "Parte 1 " },
      { type: "agent_chunk", text: "Parte 2" },
    ];
    // El evento "Parte 2" llegó también por stream mientras se cargaba chat.history,
    // seguido de un chunk nuevo y el cierre del turno.
    const buffered: ChatEvent[] = [
      { type: "agent_chunk", text: "Parte 2" },
      { type: "agent_chunk", text: " Parte 3" },
      { type: "agent_message_end" },
    ];

    const state = hydrateChatHistory(history, buffered);
    expect(state.seq).toBe(5);
    expect(state.items).toHaveLength(2);
    expect(state.items[0]).toMatchObject({ kind: "user", text: "Probá" });
    expect(state.items[1]).toMatchObject({
      kind: "agent",
      text: "Parte 1 Parte 2 Parte 3",
      streaming: false,
    });
  });

  it("ignora eventos repetidos si se rehidrata con el mismo historial", () => {
    const history: ChatEvent[] = [
      { type: "user_message", text: "Hola" },
      { type: "visual", file: "mockup.html" },
      { type: "agent_message_end" },
    ];

    const first = hydrateChatHistory(history, []);
    const second = hydrateChatHistory(history, history);

    expect(second.items).toEqual(first.items);
    expect(second.seq).toBe(3);
  });

  it("inyecta una CSP sin red en el documento HTML del visual", () => {
    const wrapped = buildVisualSrcDoc("<html><head><title>x</title></head><body>Hola</body></html>");
    expect(wrapped).toContain('http-equiv="Content-Security-Policy"');
    expect(wrapped).toContain("default-src 'none'");
    expect(wrapped).toContain("<body>Hola</body>");

    const fragment = buildVisualSrcDoc("<div>Sin head</div>");
    expect(fragment).toContain("default-src 'none'");
    expect(fragment).toContain("<div>Sin head</div>");
  });

  it("avanza seq sin agregar ítems al recibir un evento plan", () => {
    const initial = createInitialChatState();
    const next = reduceChatEvent(initial, {
      type: "plan",
      entries: [{ content: "Paso 1", status: "in_progress" }],
    });
    expect(next.seq).toBe(1);
    expect(next.items.some((i) => i.kind === "plan")).toBe(true);
  });

  it("groupTurns corta turnos en cada mensaje de usuario", () => {
    let state = createInitialChatState();
    state = reduceChatEvent(state, { type: "user_message", text: "Turno 1" });
    state = reduceChatEvent(state, { type: "agent_chunk", text: "Respuesta 1" });
    state = reduceChatEvent(state, { type: "agent_message_end" });
    state = reduceChatEvent(state, { type: "user_message", text: "Turno 2" });
    state = reduceChatEvent(state, {
      type: "tool_call",
      id: "tc-1",
      title: "Leyó app.ts",
      status: "completed",
    });

    const turns = groupTurns(state.items);
    expect(turns).toHaveLength(2);
    expect(turns[0].index).toBe(1);
    expect(turns[0].user?.text).toBe("Turno 1");
    expect(turns[0].text).toHaveLength(1);
    expect(turns[1].index).toBe(2);
    expect(turns[1].user?.text).toBe("Turno 2");
    expect(turns[1].tools).toHaveLength(1);
  });

  it("conserva el orden cronológico de los items dentro del turno", () => {
    let state = createInitialChatState();
    state = reduceChatEvent(state, { type: "user_message", text: "Ordená" });
    state = reduceChatEvent(state, { type: "agent_chunk", text: "Primero" });
    state = reduceChatEvent(state, {
      type: "tool_call",
      id: "read-1",
      title: "Leyó lib/a.dart",
      status: "completed",
    });
    state = reduceChatEvent(state, { type: "agent_message_end" });
    state = reduceChatEvent(state, {
      type: "diff",
      path: "lib/a.dart",
      unified: "@@\n-old\n+new\n",
    });

    expect(groupTurns(state.items)[0].items.map((item) => item.kind)).toEqual([
      "agent",
      "tool",
      "diff",
    ]);
  });

  it("el último plan del turno reemplaza a los anteriores", () => {
    let state = createInitialChatState();
    state = reduceChatEvent(state, { type: "user_message", text: "Hacé algo" });
    state = reduceChatEvent(state, {
      type: "plan",
      entries: [
        { content: "Paso A", status: "in_progress" },
        { content: "Paso B", status: "pending" },
      ],
    });
    state = reduceChatEvent(state, {
      type: "plan",
      entries: [
        { content: "Paso A", status: "completed" },
        { content: "Paso B", status: "in_progress" },
      ],
    });

    const turns = groupTurns(state.items);
    expect(turns).toHaveLength(1);
    expect(turns[0].plan).toEqual([
      { content: "Paso A", status: "completed" },
      { content: "Paso B", status: "in_progress" },
    ]);
  });

  it("diffTotals cuenta archivos únicos y suma +/−", () => {
    let state = createInitialChatState();
    state = reduceChatEvent(state, {
      type: "diff",
      path: "src/a.ts",
      unified: "@@ -1,1 +1,2 @@\n-old\n+new1\n+new2\n",
    });
    state = reduceChatEvent(state, {
      type: "diff",
      path: "src/a.ts",
      unified: "@@ -1,1 +1,2 @@\n+new3\n",
    });
    state = reduceChatEvent(state, {
      type: "diff",
      path: "src/b.ts",
      unified: "@@ -1,2 +1,1 @@\n-del1\n-del2\n",
    });

    const turns = groupTurns(state.items);
    expect(diffTotals(turns[0].diffs)).toEqual({
      files: 2,
      added: 3,
      removed: 3,
    });
  });

  it("turno sin plan sale con plan indefinido", () => {
    let state = createInitialChatState();
    state = reduceChatEvent(state, { type: "user_message", text: "Sin plan" });
    state = reduceChatEvent(state, {
      type: "tool_call",
      id: "tc-1",
      title: "Corrió test",
      status: "completed",
    });

    const turns = groupTurns(state.items);
    expect(turns).toHaveLength(1);
    expect(turns[0].plan).toBeUndefined();
  });

  it("resolveSessionBranch usa worktree.branch o session.branch", () => {
    const base: SessionInfo = {
      id: "s1",
      title: "test",
      cwd: "/tmp/repo",
      command: ["claude"],
      state: { state: "idle" },
      created_at: 1,
      project_id: null,
      account_id: null,
      mode: "chat",
    };
    expect(resolveSessionBranch(undefined)).toBeNull();
    expect(resolveSessionBranch(base)).toBeNull();
    expect(resolveSessionBranch({ ...base, branch: "main" })).toBe("main");
    expect(
      resolveSessionBranch({
        ...base,
        branch: "main",
        worktree: {
          id: "w1",
          project_id: "p1",
          branch: "wt-feat",
          base: "main",
          path: "/tmp/wt",
          session_id: "s1",
          state: "active",
          created_at: 1,
        },
      }),
    ).toBe("wt-feat");
  });

  it("splitActivityCommand separa el comando de pasos Corrió/Ejecutó", () => {
    expect(splitActivityCommand("Corrió npm test")).toEqual({
      prefix: "Corrió ",
      command: "npm test",
      suffix: "",
    });
    expect(splitActivityCommand("Corrió cargo test · 0 errores · 18 s")).toEqual({
      prefix: "Corrió ",
      command: "cargo test",
      suffix: " · 0 errores · 18 s",
    });
    expect(splitActivityCommand("Ejecutó git status")).toEqual({
      prefix: "Ejecutó ",
      command: "git status",
      suffix: "",
    });
    expect(splitActivityCommand("Leyó crates/pasd/src/rpc.rs")).toBeNull();
  });

  it("isChatConnecting es true solo durante el handshake inicial (running sin ítems)", () => {
    expect(isChatConnecting({ state: "running" }, [])).toBe(true);
    expect(isChatConnecting({ state: "idle" }, [])).toBe(false);
    expect(isChatConnecting({ state: "exited", code: 1 }, [])).toBe(false);
    expect(
      isChatConnecting({ state: "running" }, [
        { kind: "user", key: "u-1", text: "Hola" },
      ]),
    ).toBe(false);
    expect(isChatConnecting(undefined, [])).toBe(false);
  });

  it("resolveQueuedChatAction espera en running, envía en idle y falla en exited o error", () => {
    expect(
      resolveQueuedChatAction({
        state: { state: "running" },
        queuedPrompt: null,
        items: [],
      }),
    ).toEqual({ action: "none" });

    expect(
      resolveQueuedChatAction({
        state: { state: "running" },
        queuedPrompt: "Corré los tests",
        items: [],
      }),
    ).toEqual({ action: "wait" });

    expect(
      resolveQueuedChatAction({
        state: { state: "idle" },
        queuedPrompt: "Corré los tests",
        items: [],
      }),
    ).toEqual({ action: "send", text: "Corré los tests" });

    expect(
      resolveQueuedChatAction({
        state: { state: "exited", code: 1 },
        queuedPrompt: "Corré los tests",
        items: [],
      }),
    ).toEqual({ action: "fail", reason: "exited", code: 1 });

    expect(
      resolveQueuedChatAction({
        state: { state: "running" },
        queuedPrompt: "Corré los tests",
        items: [{ kind: "error", key: "e-1", message: "falló auth" }],
      }),
    ).toEqual({ action: "fail", reason: "error", message: "falló auth" });
  });

  it("mergeCreatedSessions no pisa el estado idle recibido por onState con un listSessions viejo en running", () => {
    const base = {
      id: "s1",
      title: "Chat",
      cwd: "/tmp/repo",
      command: ["claude"],
      created_at: 100,
      project_id: null,
      account_id: null,
      mode: "chat" as const,
    };
    const prev = [{ ...base, state: { state: "idle" as const } }];
    const staleRefreshed = [{ ...base, state: { state: "running" as const } }];
    const merged = mergeCreatedSessions(prev, staleRefreshed);
    expect(merged).toHaveLength(1);
    expect(merged[0].state).toEqual({ state: "idle" });
  });

  it("matchToolDiffStats muestra conteo solo en ediciones, nunca en lecturas ni comandos", () => {
    const diffs = [
      {
        kind: "diff" as const,
        key: "d-1",
        path: "lib/gastos/form.dart",
        unified: "-a\n-b\n+c\n+d\n+e\n",
        additions: 3,
        deletions: 2,
      },
    ];
    expect(matchToolDiffStats("Leyó lib/gastos/form.dart", diffs)).toBeNull();
    expect(matchToolDiffStats("Read lib/gastos/form.dart", diffs)).toBeNull();
    expect(matchToolDiffStats("Corrió flutter test lib/gastos/form.dart", diffs)).toBeNull();
    expect(matchToolDiffStats("Editó lib/gastos/form.dart", diffs)).toEqual({
      additions: 3,
      deletions: 2,
    });
    expect(matchToolDiffStats("Escribió lib/gastos/form.dart", diffs)).toEqual({
      additions: 3,
      deletions: 2,
    });
  });
});
