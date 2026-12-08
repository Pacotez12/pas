import { describe, expect, it } from "vitest";
import type { ChatEvent, Quota, SessionInfo, SessionState } from "../api/pas";
import {
  applySessionStateEvent,
  extractLastChatActivity,
  formatCountdown,
  formatQuotaTooltipLine,
  formatSessionSubline,
  orderSessionsWithChildren,
  formatSince,
  groupByState,
  quotaRing,
  sessionChangedAtMs,
  sessionDisplayTitle,
  sessionRowActivity,
} from "./sidebar";

function makeSession(
  id: string,
  state: SessionState,
  opts: { created_at?: number; state_changed_at?: number } = {},
): SessionInfo {
  return {
    id,
    title: id,
    cwd: "/tmp/repo",
    command: ["bash"],
    state,
    created_at: opts.created_at ?? 1_700_000_000,
    state_changed_at: opts.state_changed_at,
    project_id: "p1",
    account_id: null,
    mode: "chat",
    worktree: null,
  };
}

describe("sidebar state helpers", () => {
  it("falls back to created_at * 1000 when state_changed_at is 0 or missing", () => {
    const s0 = makeSession("s0", { state: "idle" }, { created_at: 1000, state_changed_at: 0 });
    const sUndef = makeSession("s1", { state: "idle" }, { created_at: 2000 });
    const sSet = makeSession("s2", { state: "idle" }, { created_at: 1000, state_changed_at: 3_500_000 });

    expect(sessionChangedAtMs(s0)).toBe(1_000_000);
    expect(sessionChangedAtMs(sUndef)).toBe(2_000_000);
    expect(sessionChangedAtMs(sSet)).toBe(3_500_000);
  });

  it("groupByState splits into needs/working/done and sorts each descending by state_changed_at", () => {
    const sessions: SessionInfo[] = [
      makeSession("w-old", { state: "waiting" }, { state_changed_at: 1000 }),
      makeSession("w-new", { state: "waiting" }, { state_changed_at: 3000 }),
      makeSession("r-old", { state: "running" }, { state_changed_at: 2000 }),
      makeSession("r-new", { state: "running" }, { state_changed_at: 5000 }),
      makeSession("d-idle", { state: "idle" }, { state_changed_at: 4000 }),
      makeSession("d-exit0", { state: "exited", code: 0 }, { state_changed_at: 6000 }),
      makeSession("d-exit1", { state: "exited", code: 1 }, { created_at: 2, state_changed_at: 0 }),
    ];

    const grouped = groupByState(sessions);
    expect(grouped.needs.map((s) => s.id)).toEqual(["w-new", "w-old"]);
    expect(grouped.working.map((s) => s.id)).toEqual(["r-new", "r-old"]);
    expect(grouped.done.map((s) => s.id)).toEqual(["d-exit0", "d-idle", "d-exit1"]);
  });

  it("formatSince formats elapsed seconds, minutes, and hours at boundaries for active states", () => {
    const now = new Date(2026, 11, 5, 14, 30, 0).getTime();

    expect(formatSince(now - 59_000, now, { state: "waiting" })).toBe("59 s");
    expect(formatSince(now - 60_000, now, { state: "running" })).toBe("1m 00s");
    expect(formatSince(now - 3_599_000, now, { state: "running" })).toBe("59m 59s");
    expect(formatSince(now - 3_600_000, now, { state: "waiting" })).toBe("1h 00m");
    expect(formatSince(now - 3_900_000, now, { state: "running" })).toBe("1h 05m");
  });

  it("formatSince formats HH:MM for today and dd/MM for earlier days in done states", () => {
    const now = new Date(2026, 11, 5, 14, 30, 0).getTime();
    const todayMorning = new Date(2026, 11, 5, 8, 14, 0).getTime();
    const yesterday = new Date(2026, 11, 4, 21, 5, 0).getTime();

    expect(formatSince(todayMorning, now, { state: "idle" })).toBe("08:14");
    expect(formatSince(yesterday, now, { state: "exited", code: 0 })).toBe("04/12");
  });

  it("applySessionStateEvent stores state_changed_at in ms so finished sessions today format HH:MM, not 21/01", () => {
    const now = new Date(2026, 11, 6, 11, 10, 0).getTime();
    const initial = makeSession("s-done", { state: "running" }, { state_changed_at: now - 5_000 });
    const updated = applySessionStateEvent(
      initial,
      { id: "s-done", state: { state: "exited", code: 0 } },
      now,
    );
    expect(updated.state_changed_at).toBe(now);
    expect(formatSince(sessionChangedAtMs(updated), now, updated.state)).toBe("11:10");
  });

  it("quotaRing returns none when missing, ok below 80, warn 80..99, and err at 100 of max window", () => {
    expect(quotaRing(null, 80)).toEqual({ percent: null, level: "none" });
    expect(quotaRing(undefined, 80)).toEqual({ percent: null, level: "none" });

    const qEmpty: Quota = { five_h: null, week: null, updated_at: 100 };
    expect(quotaRing(qEmpty, 80)).toEqual({ percent: null, level: "none" });

    const q = (fiveH: number, week?: number): Quota => ({
      five_h: { used_percent: fiveH, resets_at: 1_700_000_000 },
      week: week === undefined ? null : { used_percent: week, resets_at: 1_700_000_000 },
      updated_at: 100,
    });

    expect(quotaRing(q(0), 80)).toEqual({ percent: 0, level: "ok" });
    expect(quotaRing(q(79), 80)).toEqual({ percent: 79, level: "ok" });
    expect(quotaRing(q(80), 80)).toEqual({ percent: 80, level: "warn" });
    expect(quotaRing(q(99), 80)).toEqual({ percent: 99, level: "warn" });
    expect(quotaRing(q(100), 80)).toEqual({ percent: 100, level: "err" });
    expect(quotaRing(q(20, 85), 80)).toEqual({ percent: 85, level: "warn" });
    expect(quotaRing(q(20, 100), 80)).toEqual({ percent: 100, level: "err" });
  });

  it("sessionDisplayTitle returns basename for absolute paths and preserves normal titles", () => {
    expect(sessionDisplayTitle("/home/user/target/e2e/debug/fake-agent")).toBe("fake-agent");
    expect(sessionDisplayTitle("/usr/bin/zsh/")).toBe("zsh");
    expect(sessionDisplayTitle("/")).toBe("/");
    expect(sessionDisplayTitle("C:\\tools\\codex.exe")).toBe("codex.exe");
    expect(sessionDisplayTitle("Vista Todos")).toBe("Vista Todos");
    expect(sessionDisplayTitle("claude · pas")).toBe("claude · pas");
  });

  it("formatSessionSubline shows agent · project · activity and omits missing parts", () => {
    expect(
      formatSessionSubline({
        agentName: "Claude",
        projectName: "pas",
        activity: "Conectar tarjetas a pasd",
      }),
    ).toBe("Claude · pas · Conectar tarjetas a pasd");

    expect(
      formatSessionSubline({
        agentName: "agy",
        projectName: "pedidos_rest",
        activity: null,
      }),
    ).toBe("agy · pedidos_rest");

    expect(
      formatSessionSubline({
        agentName: null,
        projectName: "pas",
        activity: "Running npm test",
      }),
    ).toBe("pas · Running npm test");

    expect(
      formatSessionSubline({
        agentName: null,
        projectName: "pas",
        activity: null,
      }),
    ).toBe("pas");
  });

  it("sessionRowActivity ignores a waiting_summary that is only the prompt", () => {
    const s = { ...makeSession("t9", { state: "waiting" }), mode: "terminal" as const, last_line: ">", waiting_summary: ">" };
    expect(sessionRowActivity(s, null)).toBe("esperando tu respuesta");
    const real = { ...s, waiting_summary: "¿Aplico el cambio?" };
    expect(sessionRowActivity(real, null)).toBe("¿Aplico el cambio?");
  });

  it("sessionRowActivity uses last_line for terminal and omits it when empty", () => {
    const termWithLine = {
      ...makeSession("t1", { state: "running" }),
      mode: "terminal" as const,
      last_line: "  Running php artisan test  ",
    };
    expect(sessionRowActivity(termWithLine, null)).toBe("Running php artisan test");

    const termNoLine = {
      ...makeSession("t2", { state: "running" }),
      mode: "terminal" as const,
      last_line: "   ",
    };
    expect(sessionRowActivity(termNoLine, null)).toBeNull();

    const termWaiting = {
      ...makeSession("t3", { state: "waiting" }),
      mode: "terminal" as const,
      last_line: null,
    };
    expect(sessionRowActivity(termWaiting, null)).toBe("esperando tu respuesta");

    const chatSes = {
      ...makeSession("c1", { state: "running" }),
      mode: "chat" as const,
      last_line: "ignored",
    };
    expect(sessionRowActivity(chatSes, "Editando App.tsx")).toBe("Editando App.tsx");
    expect(sessionRowActivity(chatSes, null)).toBe("trabajando");
  });

  it("extractLastChatActivity extracts the active plan step, tool call, or permission title", () => {
    const planEv: ChatEvent = {
      type: "plan",
      entries: [
        { content: "Leer spec", status: "completed" },
        { content: "Editar sidebar", status: "in_progress" },
      ],
    };
    expect(extractLastChatActivity(planEv)).toBe("Editar sidebar");
    expect(
      extractLastChatActivity({
        type: "tool_call",
        id: "t1",
        title: "php artisan test",
        status: "in_progress",
      }),
    ).toBe("php artisan test");
    expect(
      extractLastChatActivity({
        type: "permission_request",
        request_id: "r1",
        title: "Correr npm test",
      }),
    ).toBe("Correr npm test");
    expect(extractLastChatActivity({ type: "agent_message_end" })).toBeNull();
  });

  it("formatCountdown formats m:ss and clamps at 0:00", () => {
    const now = 1_000_000;
    expect(formatCountdown(now + 102_000, now)).toBe("1:42");
    expect(formatCountdown(now + 5_000, now)).toBe("0:05");
    expect(formatCountdown(now - 2_000, now)).toBe("0:00");
  });

  it("orderSessionsWithChildren indents children under parent in same group and puts orphans at root", () => {
    const parent = makeSession("p1", { state: "running" });
    const child = { ...makeSession("c1", { state: "idle" }), parent_id: "p1", depth: 1 };
    const grandchild = { ...makeSession("g1", { state: "idle" }), parent_id: "c1", depth: 2 };
    const orphan = { ...makeSession("o1", { state: "idle" }), parent_id: "missing", depth: 1 };

    const ordered = orderSessionsWithChildren([orphan, grandchild, child, parent]);
    expect(ordered.map((row) => [row.session.id, row.indented])).toEqual([
      ["o1", false],
      ["p1", false],
      ["c1", true],
      ["g1", true],
    ]);
  });

  it("formatQuotaTooltipLine incluye día abreviado cuando el reinicio no es hoy", () => {
    const now = new Date(2026, 11, 7, 10, 0, 0).getTime(); // lunes 7 dic 2026
    const todayReset = Math.floor(new Date(2026, 11, 7, 14, 30, 0).getTime() / 1000);
    const tomorrowReset = Math.floor(new Date(2026, 11, 8, 10, 7, 0).getTime() / 1000); // martes

    expect(formatQuotaTooltipLine("Semana", undefined, now)).toBe("Semana · —");
    expect(
      formatQuotaTooltipLine("Sesión de 5 h", { used_percent: 73, resets_at: todayReset }, now),
    ).toBe("Sesión de 5 h · 73 % usado · vuelve 14:30");
    expect(
      formatQuotaTooltipLine("Semana", { used_percent: 41, resets_at: tomorrowReset }, now),
    ).toBe("Semana · 41 % usado · vuelve mar 10:07");
  });
});
