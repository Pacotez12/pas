import type {
  AccountInfo,
  AccountSwitchDone,
  AccountSwitchFailed,
  AccountSwitchPending,
  AgentKind,
  Quota,
  SessionInfo,
} from "../api/pas";
import { es } from "../i18n/es";
import { formatResetTime } from "./sidebar";

export type QuotaBandState =
  | { kind: "hidden" }
  | {
      kind: "manual_available";
      currentAccountLabel: string;
      nextAccountId: string;
      nextAccountLabel: string;
      resetLabel: string | null;
    }
  | {
      kind: "auto_pending";
      currentAccountLabel: string;
      nextAccountId: string;
      nextAccountLabel: string;
      remainingSeconds: number;
      deadlineMs: number;
    }
  | {
      kind: "done";
      accountId: string;
      accountLabel: string;
    }
  | {
      kind: "all_exhausted";
      agentLabel: string;
      resetLabel: string | null;
    }
  | {
      kind: "failed";
      reason: string;
      nextAccountId: string | null;
      nextAccountLabel: string | null;
    };

export function countdownRemainingSeconds(deadlineMs: number, nowMs = Date.now()): number {
  const diff = deadlineMs - nowMs;
  if (!Number.isFinite(diff) || diff <= 0) return 0;
  return Math.ceil(diff / 1000);
}

export function resolveAccountName(
  accountIdOrName: string | null | undefined,
  accounts: readonly AccountInfo[],
): string {
  if (!accountIdOrName) return es.newSessionDialog.noAccountOption;
  const found = accounts.find((acc) => acc.id === accountIdOrName);
  return found?.name ?? accountIdOrName;
}

export function resolveSessionAgent(
  session: Pick<SessionInfo, "command" | "account_id">,
  accounts: readonly AccountInfo[],
): AgentKind | null {
  if (session.account_id) {
    const account = accounts.find((acc) => acc.id === session.account_id);
    if (account) return account.agent;
  }
  const cmd = session.command[0]?.split("/").pop()?.toLowerCase() ?? "";
  if (cmd.includes("claude")) return "claude";
  if (cmd.includes("codex")) return "codex";
  if (cmd.includes("agy")) return "agy";
  return null;
}

function agentDisplayName(agent: AgentKind | null): string {
  if (agent === "claude") return es.newSessionDialog.agentCardLabels.claude;
  if (agent === "codex") return es.newSessionDialog.agentCardLabels.codex;
  if (agent === "agy") return es.newSessionDialog.agentCardLabels.agy;
  return es.chat.findBar.fallbackAgent;
}

function resolveEarliestAgentResetSec(
  agent: AgentKind | null,
  accounts: readonly AccountInfo[],
  quotasByAccountId: ReadonlyMap<string, Quota | null> | undefined,
  fallbackResetSec: number | null | undefined,
  nowMs: number,
): number | null {
  const nowSec = Math.floor(nowMs / 1000);
  let best: number | null = null;
  if (agent && quotasByAccountId) {
    for (const acc of accounts) {
      if (acc.agent !== agent) continue;
      const quota = quotasByAccountId.get(acc.id);
      if (!quota) continue;
      for (const win of [quota.five_h, quota.week]) {
        if (win && win.resets_at > nowSec) {
          best = best === null ? win.resets_at : Math.min(best, win.resets_at);
        }
      }
    }
  }
  if (best !== null) return best;
  if (typeof fallbackResetSec === "number" && Number.isFinite(fallbackResetSec) && fallbackResetSec > 0) {
    return fallbackResetSec;
  }
  return null;
}

export function resolveQuotaBandState(params: {
  session?: Pick<SessionInfo, "id" | "account_id" | "command" | "quota_out" | "next_account">;
  accounts: readonly AccountInfo[];
  quotasByAccountId?: ReadonlyMap<string, Quota | null>;
  autoSwitchEnabled: boolean;
  pending?: AccountSwitchPending | null;
  done?: AccountSwitchDone | null;
  failed?: AccountSwitchFailed | null;
  nowMs?: number;
  formatReset?: (tsSec: number) => string;
}): QuotaBandState {
  const {
    session,
    accounts,
    quotasByAccountId,
    pending,
    done,
    failed,
    nowMs = Date.now(),
    formatReset = (ts) => formatResetTime(ts, nowMs),
  } = params;

  if (done) {
    return {
      kind: "done",
      accountId: done.account,
      accountLabel: resolveAccountName(done.account, accounts),
    };
  }

  if (!session?.quota_out) {
    return { kind: "hidden" };
  }

  const nextAccountId = session.next_account ?? session.quota_out.next_account ?? null;
  const currentAccountId = session.quota_out.account_id ?? session.account_id;

  if (failed) {
    return {
      kind: "failed",
      reason: failed.reason,
      nextAccountId,
      nextAccountLabel: nextAccountId ? resolveAccountName(nextAccountId, accounts) : null,
    };
  }

  if (pending) {
    return {
      kind: "auto_pending",
      currentAccountLabel: resolveAccountName(pending.from || currentAccountId, accounts),
      nextAccountId: pending.to,
      nextAccountLabel: resolveAccountName(pending.to, accounts),
      remainingSeconds: countdownRemainingSeconds(pending.deadline_ms, nowMs),
      deadlineMs: pending.deadline_ms,
    };
  }

  if (nextAccountId) {
    const rawReset = session.quota_out.resets_at;
    const resetLabel =
      typeof rawReset === "number" && Number.isFinite(rawReset) && rawReset > 0
        ? formatReset(rawReset)
        : null;
    return {
      kind: "manual_available",
      currentAccountLabel: resolveAccountName(currentAccountId, accounts),
      nextAccountId,
      nextAccountLabel: resolveAccountName(nextAccountId, accounts),
      resetLabel,
    };
  }

  const agent = resolveSessionAgent(session, accounts);
  const earliestSec = resolveEarliestAgentResetSec(
    agent,
    accounts,
    quotasByAccountId,
    session.quota_out.resets_at,
    nowMs,
  );
  return {
    kind: "all_exhausted",
    agentLabel: agentDisplayName(agent),
    resetLabel: earliestSec !== null ? formatReset(earliestSec) : null,
  };
}

export function mergeAccountOrder(
  agentAccounts: readonly AccountInfo[],
  persistedIds: readonly string[],
): AccountInfo[] {
  const byId = new Map(agentAccounts.map((acc) => [acc.id, acc]));
  const seen = new Set<string>();
  const ordered: AccountInfo[] = [];
  for (const id of persistedIds) {
    const acc = byId.get(id);
    if (acc && !seen.has(id)) {
      ordered.push(acc);
      seen.add(id);
    }
  }
  for (const acc of agentAccounts) {
    if (!seen.has(acc.id)) {
      ordered.push(acc);
      seen.add(acc.id);
    }
  }
  return ordered;
}

export function moveAccountOrderItem(
  ids: readonly string[],
  index: number,
  delta: -1 | 1,
): string[] {
  const nextIndex = index + delta;
  if (index < 0 || index >= ids.length || nextIndex < 0 || nextIndex >= ids.length) {
    return [...ids];
  }
  const copy = [...ids];
  const [item] = copy.splice(index, 1);
  copy.splice(nextIndex, 0, item);
  return copy;
}

export function reorderAccountOrderIds(
  ids: readonly string[],
  fromId: string,
  toId: string,
): string[] {
  if (fromId === toId) return [...ids];
  const fromIndex = ids.indexOf(fromId);
  const toIndex = ids.indexOf(toId);
  if (fromIndex === -1 || toIndex === -1) return [...ids];
  const copy = [...ids];
  const [moved] = copy.splice(fromIndex, 1);
  copy.splice(toIndex, 0, moved);
  return copy;
}

export function handleAccountOrderKeyMove(
  ids: readonly string[],
  index: number,
  event: { key: string; altKey: boolean },
): string[] | null {
  if (!event.altKey) return null;
  if (event.key === "ArrowUp") {
    if (index <= 0) return null;
    return moveAccountOrderItem(ids, index, -1);
  }
  if (event.key === "ArrowDown") {
    if (index >= ids.length - 1) return null;
    return moveAccountOrderItem(ids, index, 1);
  }
  return null;
}

export function dispatchAccountOrderKeyMove(params: {
  agent: AgentKind;
  ids: readonly string[];
  index: number;
  event: { key: string; altKey: boolean };
  saveOrder: (agent: AgentKind, nextIds: string[]) => unknown;
}): string[] | null {
  const nextIds = handleAccountOrderKeyMove(params.ids, params.index, params.event);
  if (!nextIds) return null;
  params.saveOrder(params.agent, nextIds);
  return nextIds;
}
