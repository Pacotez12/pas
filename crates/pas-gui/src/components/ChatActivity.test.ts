import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "../api/pas";
import { es } from "../i18n/es";
import { createInitialChatState, finishedTurnClock, groupTurns, reduceChatEvent, visiblePermissions } from "../state/chat";
import { TaskCard, TurnActivity } from "./ChatPane";

const run = (events: ChatEvent[]) =>
  groupTurns(events.reduce((s, e) => reduceChatEvent(s, e, 1_000), createInitialChatState()).items)[0];
const user: ChatEvent = { type: "user_message", text: "dale" };
const tool = (status: string): ChatEvent => ({ type: "tool_call", id: "t1", title: "sleep 3; date", status });
const card = (turn: ReturnType<typeof run>, isTurnRunning: boolean) =>
  renderToStaticMarkup(
    createElement(TaskCard, { turn, isTurnRunning, turnClock: "4 s", onOpenFile: vi.fn(), onOpenUrl: vi.fn() }),
  );
const activity = (turn: ReturnType<typeof run>) =>
  renderToStaticMarkup(createElement(TurnActivity, { turn, clock: "4 s" }));

describe("actividad del turno", () => {
  it("junta el razonamiento y lo separa de la respuesta", () => {
    const turn = run([
      user,
      { type: "thought_chunk", text: "Reviso " },
      { type: "thought_chunk", text: "la fecha." },
      { type: "agent_chunk", text: "Listo." },
      { type: "agent_message_end" },
    ]);
    expect(turn.items.map((i) => [i.kind, "text" in i ? i.text : "", "streaming" in i && i.streaming])).toEqual([
      ["thought", "Reviso la fecha.", false],
      ["agent", "Listo.", false],
    ]);
  });

  it("muestra el razonamiento abierto mientras llega y plegado después", () => {
    const turn = run([user, { type: "thought_chunk", text: "Reviso la fecha." }]);
    expect(card(turn, true)).toContain("Reviso la fecha.");
    const done = card(turn, false);
    expect(done).toContain(es.chat.reasoning);
    expect(done).not.toContain("Reviso la fecha.");
  });

  it("dice Pensando o Trabajando según lo que hace el agente", () => {
    expect(activity(run([user]))).toContain(es.chat.thinking);
    expect(activity(run([user, tool("in_progress")]))).toContain(es.chat.working);
    expect(activity(run([user, tool("in_progress"), tool("completed")]))).toContain(es.chat.thinking);
  });

  it("la duración queda fija al cerrar el turno y no se inventa para el historial", () => {
    const events: ChatEvent[] = [user, tool("completed"), { type: "agent_message_end" }];
    let live = createInitialChatState();
    events.forEach((e, i) => { live = reduceChatEvent(live, e, 1_000 + i * 2_000); });
    live = reduceChatEvent(live, user, 900_000);
    expect(finishedTurnClock(groupTurns(live.items)[0])).toBe("4 s");
    const old = events.reduce((s, e) => reduceChatEvent(s, e), createInitialChatState());
    expect(finishedTurnClock(groupTurns(old.items)[0])).toBeNull();
  });

  it("el permiso aprobado no se repite debajo de la fila de su herramienta", () => {
    const ask: ChatEvent = { type: "permission_request", request_id: "t1", title: "Ver la fecha", detail: "date" };
    const answer = (choice: "allow" | "deny"): ChatEvent => ({ type: "permission_resolved", request_id: "t1", choice });
    const count = (...events: ChatEvent[]) => visiblePermissions(run([user, ...events])).length;
    expect(count(tool("pending"), ask)).toBe(1);
    expect(count(tool("pending"), ask, answer("allow"))).toBe(0);
    expect(count(tool("pending"), ask, answer("deny"))).toBe(1);
    expect(count(ask, answer("allow"))).toBe(1); // sin fila propia, la tarjeta es el único registro
  });

  it("no dice Terminó mientras el turno sigue", () => {
    const turn = run([user, tool("completed")]);
    expect(card(turn, true)).not.toContain("Terminó");
    expect(card(turn, false)).toContain("Terminó en 4 s");
  });
});
