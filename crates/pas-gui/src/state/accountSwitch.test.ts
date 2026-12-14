import { describe, expect, it } from "vitest";
import type { AccountInfo, Quota, SessionInfo } from "../api/pas";
import {
  countdownRemainingSeconds,
  handleAccountOrderKeyMove,
  mergeAccountOrder,
  moveAccountOrderItem,
  reorderAccountOrderIds,
  resolveQuotaBandState,
} from "./accountSwitch";

const accounts: AccountInfo[] = [
  {
    id: "acc-1",
    agent: "claude",
    name: "personal",
    config_dir: "/tmp/c1",
    owned: true,
    created_at: 100,
    hooks_installed: true,
    identity: null,
    color: "#6f9bff",
  },
  {
    id: "acc-2",
    agent: "claude",
    name: "trabajo",
    config_dir: "/tmp/c2",
    owned: true,
    created_at: 101,
    hooks_installed: true,
    identity: null,
    color: "#62d6a0",
  },
  {
    id: "acc-3",
    agent: "codex",
    name: "codex-a",
    config_dir: "/tmp/x1",
    owned: true,
    created_at: 102,
    hooks_installed: true,
    identity: null,
    color: "#e7b04a",
  },
];

function makeSession(overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id: "sess-1",
    title: "Parser",
    cwd: "/tmp/repo",
    command: ["claude"],
    state: { state: "idle" },
    created_at: 1000,
    project_id: "p1",
    account_id: "acc-1",
    mode: "terminal",
    quota_out: null,
    next_account: null,
    ...overrides,
  };
}

describe("resolveQuotaBandState", () => {
  it("oculta la franja cuando no hay quota_out ni aviso de cambio completado", () => {
    const state = resolveQuotaBandState({
      session: makeSession(),
      accounts,
      autoSwitchEnabled: false,
      nowMs: 1_700_000_000_000,
    });
    expect(state).toEqual({ kind: "hidden" });
  });

  it("muestra opción manual cuando automático está apagado y hay next_account", () => {
    const resetSec = 1_700_003_600;
    const state = resolveQuotaBandState({
      session: makeSession({
        quota_out: { account_id: "acc-1", resets_at: resetSec },
        next_account: "acc-2",
      }),
      accounts,
      autoSwitchEnabled: false,
      nowMs: 1_700_000_000_000,
      formatReset: () => "22:40",
    });
    expect(state).toEqual({
      kind: "manual_available",
      currentAccountLabel: "personal",
      nextAccountId: "acc-2",
      nextAccountLabel: "trabajo",
      resetLabel: "22:40",
    });
  });

  it("muestra cuenta regresiva cuando hay account_switch_pending y calcula los segundos restantes", () => {
    const nowMs = 1_700_000_000_000;
    expect(countdownRemainingSeconds(nowMs + 5000, nowMs)).toBe(5);
    expect(countdownRemainingSeconds(nowMs + 4200, nowMs)).toBe(5);
    expect(countdownRemainingSeconds(nowMs + 1001, nowMs)).toBe(2);
    expect(countdownRemainingSeconds(nowMs - 500, nowMs)).toBe(0);

    const state = resolveQuotaBandState({
      session: makeSession({
        quota_out: { account_id: "acc-1", resets_at: 1_700_003_600 },
        next_account: "acc-2",
      }),
      accounts,
      autoSwitchEnabled: true,
      pending: {
        session_id: "sess-1",
        from: "acc-1",
        to: "acc-2",
        deadline_ms: nowMs + 4300,
      },
      nowMs,
    });
    expect(state).toEqual({
      kind: "auto_pending",
      currentAccountLabel: "personal",
      nextAccountId: "acc-2",
      nextAccountLabel: "trabajo",
      remainingSeconds: 5,
      deadlineMs: nowMs + 4300,
    });
  });

  it("vuelve al modo manual al cancelar el cambio automático (sin pending)", () => {
    const state = resolveQuotaBandState({
      session: makeSession({
        quota_out: { account_id: "acc-1", resets_at: 1_700_003_600 },
        next_account: "acc-2",
      }),
      accounts,
      autoSwitchEnabled: true,
      pending: null,
      nowMs: 1_700_000_000_000,
      formatReset: () => "22:40",
    });
    expect(state).toEqual({
      kind: "manual_available",
      currentAccountLabel: "personal",
      nextAccountId: "acc-2",
      nextAccountLabel: "trabajo",
      resetLabel: "22:40",
    });
  });

  it("muestra aviso verde después de account_switch_done incluso sin quota_out", () => {
    const state = resolveQuotaBandState({
      session: makeSession({ id: "sess-2", account_id: "acc-2", quota_out: null }),
      accounts,
      autoSwitchEnabled: true,
      done: {
        session_id: "sess-1",
        account: "acc-2",
        new_session_id: "sess-2",
      },
      nowMs: 1_700_000_000_000,
    });
    expect(state).toEqual({
      kind: "done",
      accountId: "acc-2",
      accountLabel: "trabajo",
    });
  });

  it("muestra estado sin cuentas con cuota y toma el próximo reset más cercano del agente", () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    const quotas = new Map<string, Quota | null>([
      ["acc-1", { five_h: { used_percent: 100, resets_at: nowSec + 7200 }, week: null, updated_at: nowSec }],
      ["acc-2", { five_h: { used_percent: 100, resets_at: nowSec + 1800 }, week: null, updated_at: nowSec }],
    ]);
    const state = resolveQuotaBandState({
      session: makeSession({
        quota_out: { account_id: "acc-1", resets_at: nowSec + 7200 },
        next_account: null,
      }),
      accounts,
      quotasByAccountId: quotas,
      autoSwitchEnabled: false,
      nowMs,
      formatReset: (ts) => `t:${ts}`,
    });
    expect(state).toEqual({
      kind: "all_exhausted",
      agentLabel: "Claude",
      resetLabel: `t:${nowSec + 1800}`,
    });
  });

  it("muestra reason literal en estado failed junto con nextAccount si existe", () => {
    const state = resolveQuotaBandState({
      session: makeSession({
        quota_out: { account_id: "acc-1", resets_at: 1_700_003_600 },
        next_account: "acc-2",
      }),
      accounts,
      autoSwitchEnabled: true,
      failed: {
        session_id: "sess-1",
        reason: "La cuenta elegida no respondió a tiempo. Probá de nuevo.",
      },
      nowMs: 1_700_000_000_000,
    });
    expect(state).toEqual({
      kind: "failed",
      reason: "La cuenta elegida no respondió a tiempo. Probá de nuevo.",
      nextAccountId: "acc-2",
      nextAccountLabel: "trabajo",
    });
  });
});

describe("orden de cuentas por teclado y drag", () => {
  it("mergeAccountOrder respeta el orden guardado y agrega cuentas nuevas al final", () => {
    const claude = accounts.filter((a) => a.agent === "claude");
    const merged = mergeAccountOrder(claude, ["acc-2", "fantasma"]);
    expect(merged.map((a) => a.id)).toEqual(["acc-2", "acc-1"]);
  });

  it("moveAccountOrderItem y handleAccountOrderKeyMove responden solo a Alt+ArrowUp / Alt+ArrowDown", () => {
    expect(moveAccountOrderItem(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
    expect(moveAccountOrderItem(["a", "b", "c"], 0, -1)).toEqual(["a", "b", "c"]);
    expect(handleAccountOrderKeyMove(["a", "b", "c"], 1, { key: "ArrowUp", altKey: false })).toBeNull();
    expect(handleAccountOrderKeyMove(["a", "b", "c"], 1, { key: "ArrowUp", altKey: true })).toEqual(["b", "a", "c"]);
    expect(handleAccountOrderKeyMove(["a", "b", "c"], 1, { key: "ArrowDown", altKey: true })).toEqual(["a", "c", "b"]);
    expect(handleAccountOrderKeyMove(["a", "b", "c"], 2, { key: "ArrowDown", altKey: true })).toBeNull();
  });

  it("reorderAccountOrderIds mueve la cuenta arrastrada a la posición destino", () => {
    expect(reorderAccountOrderIds(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
    expect(reorderAccountOrderIds(["a", "b", "c"], "a", "c")).toEqual(["b", "c", "a"]);
  });
});
