import type { AccountInfo, AgentKind, Quota } from "../api/pas";
import { es } from "../i18n/es";
import type { AgentPreset } from "./sessionCommand";
import { formatResetTime } from "./sidebar";

export type QuotaLevel = "normal" | "warn" | "high";

export interface FormattedQuotaWindow {
  key: "5h" | "7d";
  text: string;
  level: QuotaLevel;
}

export interface FormattedQuota {
  hasData: boolean;
  windows: FormattedQuotaWindow[];
}

export function quotaLevel(percent: number): QuotaLevel {
  if (percent >= 80) return "high";
  if (percent >= 50) return "warn";
  return "normal";
}

export function formatQuotaWindows(quota: Quota | null | undefined): FormattedQuota {
  if (!quota) {
    return { hasData: false, windows: [] };
  }
  const windows: FormattedQuotaWindow[] = [];
  if (quota.five_h) {
    const pct = Math.round(quota.five_h.used_percent);
    windows.push({
      key: "5h",
      text: `5h ${pct}%`,
      level: quotaLevel(quota.five_h.used_percent),
    });
  }
  if (quota.week) {
    const pct = Math.round(quota.week.used_percent);
    windows.push({
      key: "7d",
      text: `7d ${pct}%`,
      level: quotaLevel(quota.week.used_percent),
    });
  }
  return {
    hasData: windows.length > 0,
    windows,
  };
}

export function formatQuotaInline(
  quota: Quota | null | undefined,
  noDataLabel: string,
): string {
  const formatted = formatQuotaWindows(quota);
  if (!formatted.hasData) return noDataLabel;
  return formatted.windows.map((w) => w.text).join(" · ");
}

export function formatAccountChoiceQuota(
  quota: Quota | null | undefined,
  noDataLabel: string,
): string {
  if (!quota) return noDataLabel;
  const parts: string[] = [];
  if (quota.five_h) {
    parts.push(`5 h ${Math.round(quota.five_h.used_percent)} %`);
  }
  if (quota.week) {
    parts.push(`7 d ${Math.round(quota.week.used_percent)} %`);
  }
  return parts.length > 0 ? parts.join(" · ") : noDataLabel;
}

const AGENT_SHORT_LABEL: Record<AgentKind, string> = {
  claude: "Claude",
  codex: "Codex",
  agy: "agy",
};

export function quotaPillLabel(account: AccountInfo): string {
  if (
    account.agent === "agy" &&
    account.name.trim().toLowerCase() === "predeterminada"
  ) {
    return "agy";
  }
  return `${AGENT_SHORT_LABEL[account.agent]} · ${account.name}`;
}

export function filterAccountsByAgent(
  accounts: AccountInfo[],
  agent: AgentPreset,
): AccountInfo[] {
  if (agent === "custom") return [];
  return accounts.filter((a) => a.agent === agent);
}

export interface HooksTargetInfo {
  filePath: string;
  backupName: string;
  wrapsStatusline: boolean;
}

export function formatUtcYyyymmdd(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, "0");
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

export function hooksTargetInfo(
  account: AccountInfo,
  now: Date = new Date(),
): HooksTargetInfo {
  const base = account.config_dir.replace(/\/+$/, "");
  const yyyymmdd = formatUtcYyyymmdd(now);

  if (account.agent === "claude") {
    return {
      filePath: `${base}/settings.json`,
      backupName: `settings.json.bak-pas-${yyyymmdd}`,
      wrapsStatusline: true,
    };
  }
  if (account.agent === "codex") {
    return {
      filePath: `${base}/hooks.json`,
      backupName: `hooks.json.bak-pas-${yyyymmdd}`,
      wrapsStatusline: false,
    };
  }
  const isGeminiRoot = base.endsWith("/.gemini") || base === ".gemini";
  return {
    filePath: isGeminiRoot ? `${base}/config/hooks.json` : `${base}/hooks.json`,
    backupName: `hooks.json.bak-pas-${yyyymmdd}`,
    wrapsStatusline: true,
  };
}

export function missingHooksAccounts(accounts: readonly AccountInfo[]): AccountInfo[] {
  return accounts.filter((a) => !a.hooks_installed);
}

export function accountsSummaryText(accountCount: number, agentCount: number): string {
  const accWord = accountCount === 1 ? "cuenta" : "cuentas";
  const agWord = agentCount === 1 ? "agente" : "agentes";
  return `${accountCount} ${accWord} · ${agentCount} ${agWord}`;
}

export function countAccountsAndAgents(accounts: readonly AccountInfo[]): {
  accountCount: number;
  agentCount: number;
} {
  const agents = new Set<AgentKind>();
  for (const acc of accounts) {
    agents.add(acc.agent);
  }
  return { accountCount: accounts.length, agentCount: agents.size };
}

export function accountCardQuotaText(
  agent: AgentKind,
  quota: Quota | null | undefined,
  nowMs = Date.now(),
  lastError?: string | null,
): string {
  const win = quota?.five_h ?? quota?.week ?? null;
  if (!win) {
    if (agent === "agy") {
      return lastError
        ? es.quota.agyRefreshFailed(lastError)
        : es.quota.agyNoDataYet;
    }
    return es.quota.noDataYet;
  }
  const label = quota?.five_h ? "5 h" : "7 d";
  const pct = Math.max(0, Math.min(100, Math.round(win.used_percent)));
  if (win.resets_at > 0) {
    return `${label}: ${pct} % · ${formatResetTime(win.resets_at, nowMs)}`;
  }
  if (quota?.five_h && quota.week) {
    const weekPct = Math.max(0, Math.min(100, Math.round(quota.week.used_percent)));
    return `5 h: ${pct} % · 7 d: ${weekPct} %`;
  }
  return `${label}: ${pct} %`;
}

export function accountTokenEmailNote(agent: AgentKind): string | null {
  if (agent === "codex") {
    return "Codex guarda el correo solo dentro de sus tokens y pas no los lee. Si querés verlo acá, escribilo una vez.";
  }
  if (agent === "agy") {
    return "agy guarda el correo solo dentro de los tokens y pas no los lee. Si querés verlo acá, escribilo una vez.";
  }
  return null;
}

export const QUOTA_STALE_SECS = 15 * 60;

export function isQuotaStale(updatedAtSec: number, nowSec: number): boolean {
  return nowSec - updatedAtSec > QUOTA_STALE_SECS;
}

export function quotaAgeTooltip(updatedAtSec: number, nowSec: number): string {
  const mins = Math.max(1, Math.floor((nowSec - updatedAtSec) / 60));
  return `Último dato hace ${mins} min`;
}
