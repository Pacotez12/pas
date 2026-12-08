import { describe, expect, it } from "vitest";
import type { AccountInfo, SessionInfo } from "../api/pas";
import { createInitialChatState, groupTurns, reduceChatEvent } from "./chat";
import {
  describeHandoffState,
  formatHandoffDuration,
  formatHandoffPrompt,
  formatHandoffTime,
  interleaveTurnsAndHandoffs,
  resolveHandoffAgent,
  resolveHandoffPrompt,
  selectChildHandoffs,
} from "./handoffs";

function makeSession(overrides: Partial<SessionInfo> & { id: string }): SessionInfo {
  return {
    title: "Sesión",
    cwd: "/repo",
    command: ["/bin/sh"],
    state: { state: "running" },
    created_at: 1_700_000_000,
    project_id: null,
    account_id: null,
    mode: "terminal",
    ...overrides,
  };
}

function makeAccount(overrides: Partial<AccountInfo> & { id: string; agent: AccountInfo["agent"]; name: string }): AccountInfo {
  return {
    config_dir: "/tmp/cfg",
    owned: false,
    created_at: 1_700_000_000,
    hooks_installed: false,
    identity: null,
    color: "#6f9bff",
    ...overrides,
  };
}

describe("state/handoffs", () => {
  it("filtra solo las sesiones hijas del padre y las ordena por hora de creación ascendente", () => {
    const sessions: SessionInfo[] = [
      makeSession({ id: "parent", created_at: 100 }),
      makeSession({ id: "c2", parent_id: "parent", created_at: 120 }),
      makeSession({ id: "other", parent_id: "someone-else", created_at: 110 }),
      makeSession({ id: "c1", parent_id: "parent", created_at: 105 }),
      makeSession({ id: "root", created_at: 101 }),
    ];

    const children = selectChildHandoffs(sessions, "parent");
    expect(children.map((s) => s.id)).toEqual(["c1", "c2"]);
  });

  it("resuelve agente y logo desde la cuenta primero, y si no tiene cuenta desde el comando", () => {
    const agyAccount = makeAccount({ id: "acc-1", agent: "agy", name: "Ag" });
    const shChild = makeSession({
      id: "c-agy",
      command: ["/bin/sh", "-c", "sleep 1"],
      account_id: "acc-1",
    });
    expect(resolveHandoffAgent(shChild, agyAccount)).toEqual({
      logo: "antigravity",
      label: "agy",
    });

    const codexAccount = makeAccount({ id: "acc-2", agent: "codex", name: "Trabajo" });
    expect(resolveHandoffAgent(shChild, codexAccount)).toEqual({
      logo: "codex",
      label: "Codex",
    });

    const claudeNoAccount = makeSession({
      id: "c-claude",
      command: ["/usr/local/bin/claude", "--print"],
    });
    expect(resolveHandoffAgent(claudeNoAccount, undefined)).toEqual({
      logo: "claude",
      label: "Claude",
    });

    const genericChild = makeSession({
      id: "c-sh",
      command: ["/bin/bash", "-lc", "echo hi"],
    });
    expect(resolveHandoffAgent(genericChild, undefined)).toEqual({
      logo: "command",
      label: "bash",
    });
  });

  it("formatea el pedido con comillas angulares y recorta con puntos suspensivos cuando excede el límite", () => {
    expect(formatHandoffPrompt("  Revisá el diff  ")).toBe("«Revisá el diff»");

    const longText =
      "Implementá Ajustes Apariencia y temas según el mockup aprobado con tarjetas de vista previa";
    const formatted = formatHandoffPrompt(longText, 64);
    expect(formatted.startsWith("«Implementá Ajustes Apariencia")).toBe(true);
    expect(formatted.endsWith("…»")).toBe(true);
    expect(formatted.length).toBeLessThanOrEqual(67);
  });

  it("resuelve el pedido desde el título y cae al primer mensaje de chat si no hay título", () => {
    const withTitle = makeSession({ id: "c1", title: "Revisá el diff" });
    expect(resolveHandoffPrompt(withTitle)).toEqual({
      raw: "Revisá el diff",
      formatted: "«Revisá el diff»",
    });

    const withoutTitle = makeSession({ id: "c2", title: "   " });
    const chatItems = [
      { kind: "user" as const, key: "u-1", text: "Arreglá los tests de sidebar" },
    ];
    expect(resolveHandoffPrompt(withoutTitle, chatItems)).toEqual({
      raw: "Arreglá los tests de sidebar",
      formatted: "«Arreglá los tests de sidebar»",
    });
  });

  it("formatea duraciones de traspaso en segundos, minutos y horas", () => {
    expect(formatHandoffDuration(3_000)).toBe("3 s");
    expect(formatHandoffDuration(530_000)).toBe("8 min 50 s");
    expect(formatHandoffDuration(840_000)).toBe("14 min");
    expect(formatHandoffDuration(3_660_000)).toBe("1 h 1 min");
  });

  it("formatea la hora de creación en HH:MM", () => {
    const d = new Date(2026, 11, 7, 8, 29, 15);
    expect(formatHandoffTime(Math.floor(d.getTime() / 1000))).toBe("08:29");
  });

  it("describe el estado en vivo: trabajando, te necesita, terminó con duración e interrumpida", () => {
    const baseSec = 1_700_000_000;
    const baseMs = baseSec * 1000;

    const running = makeSession({
      id: "r",
      created_at: baseSec,
      state: { state: "running" },
    });
    expect(describeHandoffState(running, baseMs + 14 * 60_000)).toEqual({
      kind: "running",
      label: "trabajando · 14 min",
    });

    const waiting = makeSession({
      id: "w",
      created_at: baseSec,
      state: { state: "waiting" },
    });
    expect(describeHandoffState(waiting, baseMs + 30_000)).toEqual({
      kind: "waiting",
      label: "te necesita",
    });

    const exitedOk = makeSession({
      id: "ok",
      created_at: baseSec,
      state: { state: "exited", code: 0 },
      state_changed_at: baseMs + 530_000,
    });
    expect(describeHandoffState(exitedOk, baseMs + 900_000)).toEqual({
      kind: "done",
      label: "terminó · 8 min 50 s",
    });

    const exitedErr = makeSession({
      id: "err",
      created_at: baseSec,
      state: { state: "exited", code: 2 },
      state_changed_at: baseMs + 4_000,
    });
    expect(describeHandoffState(exitedErr, baseMs + 90_000)).toEqual({
      kind: "error",
      label: "terminó con error (2) · 4 s",
    });

    const interrupted = makeSession({
      id: "int",
      created_at: baseSec,
      state: { state: "interrupted" },
    });
    expect(describeHandoffState(interrupted, baseMs + 10_000)).toEqual({
      kind: "interrupted",
      label: "interrumpida",
    });
  });

  it("intercala los traspasos en la línea de tiempo entre turnos según su hora de creación", () => {
    let state = createInitialChatState();
    state = reduceChatEvent(state, { type: "user_message", text: "Primer pedido" }, 1_700_000_010_450);
    state = reduceChatEvent(state, { type: "agent_chunk", text: "Lo reparto." }, 1_700_000_010_800);
    state = reduceChatEvent(state, { type: "agent_message_end" }, 1_700_000_010_900);
    state = reduceChatEvent(state, { type: "user_message", text: "Segundo pedido" }, 1_700_000_020_200);
    state = reduceChatEvent(state, { type: "agent_chunk", text: "Dale." }, 1_700_000_020_500);
    const turns = groupTurns(state.items);

    // c1 creado en el mismo segundo que el turno 1 (debe quedar después del turno 1, antes del turno 2)
    // c2 creado después del turno 2
    const handoffs = [
      makeSession({ id: "c1", parent_id: "p", created_at: 1_700_000_010 }),
      makeSession({ id: "c2", parent_id: "p", created_at: 1_700_000_025 }),
    ];

    const entries = interleaveTurnsAndHandoffs(turns, handoffs);
    expect(
      entries.map((e) => (e.kind === "turn" ? `turn:${e.turn.index}` : `handoff:${e.session.id}`)),
    ).toEqual(["turn:1", "handoff:c1", "turn:2", "handoff:c2"]);
  });
});
