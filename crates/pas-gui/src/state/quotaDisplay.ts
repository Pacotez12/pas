import type {
  AccountQuotaRefreshState,
  AgentKind,
  AppearanceSettings,
  Quota,
  QuotaStyle,
  QuotaWarnThreshold,
  QuotaWindow,
  QuotaWindowPref,
} from "../api/pas";
import { es } from "../i18n/es";

export interface QuotaAppearancePrefs {
  quota_style: QuotaStyle;
  quota_window: QuotaWindowPref;
  quota_warn_percent: QuotaWarnThreshold;
  quota_show_collapsed: boolean;
  quota_show_status_bar: boolean;
}

export const DEFAULT_QUOTA_APPEARANCE: QuotaAppearancePrefs = {
  quota_style: "anillos",
  quota_window: "justa",
  quota_warn_percent: 80,
  quota_show_collapsed: true,
  quota_show_status_bar: false,
};

export const AGY_EXTRA_RESET_NOTE =
  "Si usás un reinicio extra, el reloj de 7 días vuelve a arrancar desde ese momento.";

const WEEKDAYS_ES = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"] as const;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function toMs(ts: number): number {
  return ts > 10_000_000_000 ? ts : ts * 1000;
}

export function resolveQuotaAppearance(
  settings?: Partial<AppearanceSettings> | null,
): QuotaAppearancePrefs {
  const warn = settings?.quota_warn_percent;
  return {
    quota_style: settings?.quota_style ?? DEFAULT_QUOTA_APPEARANCE.quota_style,
    quota_window: settings?.quota_window ?? DEFAULT_QUOTA_APPEARANCE.quota_window,
    quota_warn_percent:
      warn === 70 || warn === 80 || warn === 90
        ? warn
        : DEFAULT_QUOTA_APPEARANCE.quota_warn_percent,
    quota_show_collapsed:
      settings?.quota_show_collapsed ?? DEFAULT_QUOTA_APPEARANCE.quota_show_collapsed,
    quota_show_status_bar:
      settings?.quota_show_status_bar ?? DEFAULT_QUOTA_APPEARANCE.quota_show_status_bar,
  };
}

export function usedPercentOf(window: QuotaWindow): number {
  if (!Number.isFinite(window.used_percent)) return 0;
  return Math.max(0, Math.min(100, Math.round(window.used_percent)));
}

export function remainingPercentOf(window: QuotaWindow): number {
  return 100 - usedPercentOf(window);
}

export function isQuotaOverThreshold(usedPercent: number, threshold = 80): boolean {
  if (!Number.isFinite(usedPercent)) return false;
  return Math.max(0, Math.min(100, Math.round(usedPercent))) >= threshold;
}

export function quotaWindowLevel(
  usedPercent: number,
  threshold = 80,
): "normal" | "warn" | "err" {
  const pct = Number.isFinite(usedPercent)
    ? Math.max(0, Math.min(100, Math.round(usedPercent)))
    : 0;
  if (pct >= 100) return "err";
  if (pct >= threshold) return "warn";
  return "normal";
}

export function pickQuotaWindow(
  quota: Quota | null | undefined,
  pref: QuotaWindowPref = "justa",
): { kind: "5h" | "7d"; window: QuotaWindow } | null {
  if (!quota) return null;
  const fiveH = quota.five_h ?? null;
  const week = quota.week ?? null;
  if (!fiveH && !week) return null;

  if (pref === "5h") {
    return fiveH ? { kind: "5h", window: fiveH } : { kind: "7d", window: week! };
  }
  if (pref === "7d") {
    return week ? { kind: "7d", window: week } : { kind: "5h", window: fiveH! };
  }
  if (fiveH && week) {
    return week.used_percent > fiveH.used_percent
      ? { kind: "7d", window: week }
      : { kind: "5h", window: fiveH };
  }
  return fiveH ? { kind: "5h", window: fiveH } : { kind: "7d", window: week! };
}

export function formatCutoffDate(resetsAt: number): string {
  const d = new Date(toMs(resetsAt));
  const weekday = WEEKDAYS_ES[d.getDay()];
  return `${weekday} ${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatWindowReset(
  resetsAt: number,
  nowMs = Date.now(),
  includeDate = false,
): string {
  if (!Number.isFinite(resetsAt) || resetsAt <= 0) return "";
  const d = new Date(toMs(resetsAt));
  const nowDate = new Date(nowMs);
  const isToday =
    d.getFullYear() === nowDate.getFullYear() &&
    d.getMonth() === nowDate.getMonth() &&
    d.getDate() === nowDate.getDate();
  const hhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (isToday) return `vuelve ${hhmm}`;
  if (includeDate) {
    return `vuelve ${WEEKDAYS_ES[d.getDay()]} ${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${hhmm}`;
  }
  return `vuelve ${WEEKDAYS_ES[d.getDay()]} ${hhmm}`;
}

export function formatUpdatedAgo(
  updatedAtSec: number | null | undefined,
  nowMs = Date.now(),
  agent?: AgentKind,
): string | null {
  const suffix = agent === "codex" ? "se actualiza cuando usás Codex" : null;
  if (typeof updatedAtSec !== "number" || !Number.isFinite(updatedAtSec) || updatedAtSec <= 0) {
    return suffix;
  }
  const diffSec = Math.max(0, Math.floor(nowMs / 1000) - updatedAtSec);
  let base: string;
  if (diffSec < 60) {
    base = "actualizada recién";
  } else if (diffSec < 3600) {
    base = `actualizada hace ${Math.floor(diffSec / 60)} min`;
  } else if (diffSec < 86_400) {
    base = `actualizada hace ${Math.floor(diffSec / 3600)} h`;
  } else {
    base = `actualizada hace ${Math.floor(diffSec / 86_400)} d`;
  }
  return suffix ? `${base} · ${suffix}` : base;
}

export type DailyPaceResult =
  | { kind: "days"; days: number; perDay: number }
  | { kind: "hours"; hours: number };

export function computeDailyPace(
  remainingPercent: number,
  resetsAt: number,
  nowMs = Date.now(),
): DailyPaceResult | null {
  if (!Number.isFinite(resetsAt) || resetsAt <= 0) return null;
  const diffMs = toMs(resetsAt) - nowMs;
  if (diffMs <= 0) return null;
  if (diffMs >= MS_PER_DAY) {
    const days = Math.floor(diffMs / MS_PER_DAY);
    const perDay = Math.floor(Math.max(0, remainingPercent) / days);
    return { kind: "days", days, perDay };
  }
  const hours = Math.max(1, Math.floor(diffMs / MS_PER_HOUR));
  return { kind: "hours", hours };
}

export interface QuotaCutoffNotice {
  title: string;
  detail: string | null;
}

export function buildQuotaCutoffNotice(
  quota: Quota | null | undefined,
  options: { threshold?: number; nowMs?: number; agent?: AgentKind } = {},
): QuotaCutoffNotice | null {
  const week = quota?.week;
  if (!week) return null;
  const threshold = options.threshold ?? 80;
  const nowMs = options.nowMs ?? Date.now();
  const used = usedPercentOf(week);
  if (used < threshold) return null;

  const dateStr = week.resets_at > 0 ? formatCutoffDate(week.resets_at) : null;
  const extraNote = options.agent === "agy" ? AGY_EXTRA_RESET_NOTE : null;

  if (used >= 100) {
    return {
      title: dateStr ? `Sin cuota hasta ${dateStr}` : "Sin cuota semanal",
      detail: extraNote,
    };
  }

  const remaining = 100 - used;
  const pace = week.resets_at > 0 ? computeDailyPace(remaining, week.resets_at, nowMs) : null;
  let paceText: string;
  if (pace?.kind === "days") {
    const daysWord = pace.days === 1 ? "1 día" : `${pace.days} días`;
    paceText = `Quedan ${remaining} % para ${daysWord}: unos ${pace.perDay} % por día.`;
  } else if (pace?.kind === "hours") {
    const hoursText = pace.hours === 1 ? "queda 1 hora" : `quedan ${pace.hours} horas`;
    paceText = `Quedan ${remaining} % (${hoursText}).`;
  } else {
    paceText = `Quedan ${remaining} %.`;
  }

  return {
    title: dateStr ? `Se corta hasta ${dateStr}` : "Cuota semanal cerca del límite",
    detail: extraNote ? `${paceText} ${extraNote}` : paceText,
  };
}

export function formatTimeHHMM(ts: number): string {
  const d = new Date(toMs(ts));
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function isAccountRefreshWaiting(
  state: AccountQuotaRefreshState | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!state?.waiting) return false;
  if (
    typeof state.next_refresh_at === "number" &&
    Number.isFinite(state.next_refresh_at) &&
    state.next_refresh_at > 0
  ) {
    return toMs(state.next_refresh_at) > nowMs;
  }
  return true;
}

export function formatNextRefreshLine(
  state: AccountQuotaRefreshState | null | undefined,
  nowMs = Date.now(),
): string | null {
  if (
    typeof state?.next_refresh_at !== "number" ||
    !Number.isFinite(state.next_refresh_at) ||
    state.next_refresh_at <= 0
  ) {
    return null;
  }
  if (toMs(state.next_refresh_at) <= nowMs) return null;
  return es.quota.nextRefreshAt(formatTimeHHMM(state.next_refresh_at));
}

export function formatRetryButtonLabel(
  state: AccountQuotaRefreshState | null | undefined,
  nowMs = Date.now(),
): string | null {
  if (!isAccountRefreshWaiting(state, nowMs)) return null;
  if (
    typeof state?.next_refresh_at === "number" &&
    Number.isFinite(state.next_refresh_at) &&
    state.next_refresh_at > 0
  ) {
    return es.quota.retryAt(formatTimeHHMM(state.next_refresh_at));
  }
  return es.quota.waitingRetry;
}
