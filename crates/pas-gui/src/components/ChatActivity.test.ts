import fs from "node:fs";
import path from "node:path";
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
const card = (turn: ReturnType<typeof run>, isTurnRunning: boolean, workOpen?: boolean) =>
  renderToStaticMarkup(
    createElement(TaskCard, { turn, isTurnRunning, turnClock: "4 s", workOpen, onOpenFile: vi.fn(), onOpenUrl: vi.fn() }),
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
    const doneOpen = card(turn, false, true);
    expect(doneOpen).toContain(es.chat.reasoning);
    expect(doneOpen).not.toContain("Reviso la fecha.");
    const doneCollapsed = card(turn, false, false);
    expect(doneCollapsed).toContain("Trabajó durante 4 s");
    expect(doneCollapsed).not.toContain("Reviso la fecha.");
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

  it("no dice Terminó ni mientras el turno sigue ni al terminar sin archivos", () => {
    const turn = run([user, tool("completed")]);
    expect(card(turn, true)).not.toContain("Terminó");
    expect(card(turn, false)).not.toContain("Terminó en");
    expect(card(turn, false)).not.toContain("pas-chat-turn-end");
  });
});

describe("plegar el trabajo del turno", () => {
  it("muestra toggle Trabajó durante X con aria-expanded=false y oculta herramientas del DOM cuando está plegado", () => {
    const turn = run([
      user,
      { type: "thought_chunk", text: "Analizo el archivo." },
      { type: "agent_chunk", text: "Paso intermedio." },
      { type: "agent_message_end" },
      tool("completed"),
      { type: "agent_chunk", text: "Respuesta final." },
      { type: "agent_message_end" },
    ]);

    const collapsed = renderToStaticMarkup(
      createElement(TaskCard, {
        turn,
        isTurnRunning: false,
        turnClock: "6 min 45 s",
        workOpen: false,
        onOpenFile: vi.fn(),
        onOpenUrl: vi.fn(),
      }),
    );
    expect(collapsed).toContain('data-testid="turn-work-toggle"');
    expect(collapsed).toContain('aria-expanded="false"');
    expect(collapsed).toContain("Trabajó durante 6 min 45 s");
    expect(collapsed).toContain("Respuesta final.");
    expect(collapsed).not.toContain("Paso intermedio.");
    expect(collapsed).not.toContain("sleep 3; date");
    expect(collapsed).not.toContain("Analizo el archivo.");
    expect(collapsed).not.toContain("Terminó en");
    expect(collapsed).not.toContain("pas-chat-turn-end");

    const expanded = renderToStaticMarkup(
      createElement(TaskCard, {
        turn,
        isTurnRunning: false,
        turnClock: "6 min 45 s",
        workOpen: true,
        onOpenFile: vi.fn(),
        onOpenUrl: vi.fn(),
      }),
    );
    expect(expanded).toContain('aria-expanded="true"');
    expect(expanded).toContain("Paso intermedio.");
    expect(expanded).toContain("sleep 3; date");
    expect(expanded).toContain("Respuesta final.");
    expect(expanded).toContain(es.chat.reasoning);
  });

  it("dice solo Trabajó cuando no hay duración conocida (historial) y no muestra toggle si no hay nada para plegar", () => {
    const withTool = run([user, tool("completed")]);
    const histHtml = renderToStaticMarkup(
      createElement(TaskCard, {
        turn: withTool,
        isTurnRunning: false,
        turnClock: null,
        workOpen: false,
        onOpenFile: vi.fn(),
        onOpenUrl: vi.fn(),
      }),
    );
    expect(histHtml).toContain('data-testid="turn-work-toggle"');
    expect(histHtml).toContain(">Trabajó<");
    expect(histHtml).not.toContain("Trabajó durante");

    const onlyAnswer = run([
      user,
      { type: "agent_chunk", text: "Solo texto." },
      { type: "agent_message_end" },
    ]);
    const plainHtml = renderToStaticMarkup(
      createElement(TaskCard, {
        turn: onlyAnswer,
        isTurnRunning: false,
        turnClock: "2 s",
        workOpen: false,
        onOpenFile: vi.fn(),
        onOpenUrl: vi.fn(),
      }),
    );
    expect(plainHtml).not.toContain('data-testid="turn-work-toggle"');
    expect(plainHtml).toContain("Solo texto.");
  });

  it("no envuelve los bloques en un contenedor extra y solo anima al desplegar a mano", () => {
    const turn = run([user, tool("completed"), { type: "agent_chunk", text: "Listo." }, { type: "agent_message_end" }]);
    const runningHtml = card(turn, true);
    const openAutoHtml = card(turn, false, true);
    const openManualHtml = renderToStaticMarkup(
      createElement(TaskCard, {
        turn,
        isTurnRunning: false,
        turnClock: "4 s",
        workOpen: true,
        animateReveal: true,
        onOpenFile: vi.fn(),
        onOpenUrl: vi.fn(),
      }),
    );

    expect(runningHtml).not.toContain("pas-chat-work-enter");
    expect(openAutoHtml).not.toContain("pas-chat-work-enter");
    expect(openAutoHtml).not.toContain("is-work-revealed");
    expect(openManualHtml).toContain("is-work-revealed");
    expect(openManualHtml).not.toContain("pas-chat-work-enter");
  });

  it("chat.css define toggle sin tarjeta >= 28px, foco visible y opacidad 150ms respetando reduced-motion y html.pas-reduced-motion", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../chat.css"), "utf8");
    expect(css).toMatch(/\.pas-chat-work-toggle\s*\{[^}]*min-height:\s*28px/s);
    expect(css).toMatch(/\.pas-chat-work-toggle\s*\{[^}]*font-size:\s*12px/s);
    expect(css).toMatch(/\.pas-chat-work-toggle\s*\{[^}]*color:\s*var\(--mu\)/s);
    expect(css).toContain(".pas-chat-work-toggle:focus-visible");
    expect(css).toMatch(/\.pas-chat-thread-work\.is-work-revealed[\s\S]*?150ms/);
    expect(css).toContain("html.pas-reduced-motion .pas-chat-thread-work.is-work-revealed");
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*\.pas-chat-thread-work\.is-work-revealed[\s\S]*?animation:\s*none/);
  });
});
