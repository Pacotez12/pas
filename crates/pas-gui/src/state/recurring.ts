import type {
  AgentKind,
  Quota,
  RecurringDraft,
  RecurringRun,
  RecurringSchedule,
  RecurringTask,
} from "../api/pas";

export const DAY_LABELS = ["L", "M", "X", "J", "V", "S", "D"] as const;
const DAY_PLURAL = [
  "lunes",
  "martes",
  "miércoles",
  "jueves",
  "viernes",
  "sábados",
  "domingos",
] as const;
const DAY_SHORT = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"] as const;
const MONTH_NAMES = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
] as const;

export const ALLOWED_EVERY_HOURS = [1, 2, 3, 4, 6, 8, 12] as const;
export const RECURRING_VIEW_KEY = "pas.recurring.view";

export type RecurringViewMode = "list" | "week";

export const AGENT_LABEL: Record<AgentKind, string> = {
  claude: "Claude",
  codex: "Codex",
  agy: "agy",
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatDayList(daysMask: number): string {
  const mask = daysMask & 0x7f;
  if (mask === 31) return "de lunes a viernes";
  if (mask === 127) return "todos los días";
  const selected: string[] = [];
  for (let i = 0; i < 7; i += 1) {
    if (mask & (1 << i)) {
      selected.push(DAY_PLURAL[i]);
    }
  }
  if (selected.length === 0) return "sin días elegidos";
  if (selected.length === 1) return `los ${selected[0]}`;
  const head = selected.slice(0, -1).join(", ");
  return `los ${head} y ${selected[selected.length - 1]}`;
}

export function scheduleRuleLabel(schedule: RecurringSchedule): string {
  if (schedule.kind === "days_at") {
    return `${formatDayList(schedule.days)} a las ${schedule.time}`;
  }
  if (schedule.kind === "weekly") {
    const idx = Math.max(0, Math.min(6, schedule.day));
    return `los ${DAY_PLURAL[idx]} a las ${schedule.time}`;
  }
  const unit = schedule.n === 1 ? "1 hora" : `${schedule.n} horas`;
  return `cada ${unit} entre ${schedule.from} y ${schedule.to}`;
}

export function scheduleSentence(draft: {
  schedule: RecurringSchedule;
  projectName: string;
  agentLabel: string;
  accountName?: string | null;
  fresh_session: boolean;
}): string {
  const when = scheduleRuleLabel(draft.schedule);
  const where = draft.projectName ? ` en ${draft.projectName}` : "";
  const who = draft.accountName
    ? `${draft.agentLabel} · ${draft.accountName}`
    : draft.agentLabel;
  const sessionPart = draft.fresh_session
    ? "en una sesión nueva que se cierra sola al terminar"
    : "en la misma sesión";
  return `Corre ${when}${where} con ${who}, ${sessionPart}`;
}

export interface RecurringValidationErrors {
  name?: string;
  prompt?: string;
  days?: string;
  window?: string;
  session_id?: string;
}

export function validateDraft(d: {
  name?: string;
  prompt: string;
  schedule: RecurringSchedule;
  fresh_session?: boolean;
  session_id?: string | null;
}): RecurringValidationErrors {
  const errors: RecurringValidationErrors = {};
  if (d.name !== undefined && !d.name.trim()) {
    errors.name = "Escribí un nombre.";
  }
  if (!d.prompt.trim()) {
    errors.prompt = "Escribí qué le pedís.";
  }
  if (d.schedule.kind === "days_at" && (d.schedule.days & 0x7f) === 0) {
    errors.days = "Elegí al menos un día.";
  }
  if (d.schedule.kind === "every_hours" && d.schedule.from > d.schedule.to) {
    errors.window = "La hora de inicio no puede ser mayor que la de fin.";
  }
  if (d.fresh_session === false && !d.session_id?.trim()) {
    errors.session_id = "Elegí una sesión existente o activá sesión nueva cada vez.";
  }
  return errors;
}

export type RunDotTone = "ok" | "bad" | "run" | "none";

export interface RunDot {
  tone: RunDotTone;
  title: string;
}

function formatDotDate(tsSec: number): string {
  const d = new Date(tsSec * 1000);
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function runDots(
  runs: ReadonlyArray<{
    due_at: number;
    state: "running" | "done" | "skipped" | "failed";
    reason?: string | null;
  }>,
  n = 14,
): RunDot[] {
  const sorted = [...runs]
    .sort((a, b) => a.due_at - b.due_at)
    .slice(-n);
  const padCount = Math.max(0, n - sorted.length);
  const out: RunDot[] = [];
  for (let i = 0; i < padCount; i += 1) {
    out.push({ tone: "none", title: "No tocaba" });
  }
  for (const r of sorted) {
    const tone: RunDotTone =
      r.state === "done"
        ? "ok"
        : r.state === "running"
          ? "run"
          : "bad";
    const stamp = formatDotDate(r.due_at);
    const title = r.reason ? `${stamp} · ${r.reason}` : stamp;
    out.push({ tone, title });
  }
  return out;
}

export function loadView(): RecurringViewMode {
  try {
    const raw = globalThis.localStorage?.getItem(RECURRING_VIEW_KEY);
    return raw === "week" ? "week" : "list";
  } catch {
    return "list";
  }
}

export function saveView(v: RecurringViewMode): void {
  try {
    globalThis.localStorage?.setItem(RECURRING_VIEW_KEY, v);
  } catch {
    // Ignorar errores de almacenamiento (modo privado o restringido).
  }
}

export function nextActiveTask(
  tasks: readonly RecurringTask[],
): RecurringTask | null {
  const candidates = tasks.filter(
    (t) => t.enabled && typeof t.next_at === "number" && t.next_at > 0,
  );
  if (candidates.length === 0) return null;
  return candidates.reduce((best, cur) =>
    (cur.next_at ?? Infinity) < (best.next_at ?? Infinity) ? cur : best,
  );
}

export function formatDayTime(tsSec: number, nowSec: number): string {
  const target = new Date(tsSec * 1000);
  const now = new Date(nowSec * 1000);
  const startOfDay = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round(
    (startOfDay(target) - startOfDay(now)) / 86_400_000,
  );
  const hhmm = `${pad2(target.getHours())}:${pad2(target.getMinutes())}`;
  if (diffDays === 0) return `hoy ${hhmm}`;
  if (diffDays === 1) return `mañana ${hhmm}`;
  if (diffDays === -1) return `ayer ${hhmm}`;
  const wdIdx = (target.getDay() + 6) % 7;
  return `${DAY_SHORT[wdIdx]} ${target.getDate()} ${hhmm}`;
}

export function formatCountdownShort(
  nextAtSec: number,
  nowSec: number,
): { full: string; ring: string } {
  const diff = Math.max(0, nextAtSec - nowSec);
  if (diff < 60) {
    return { full: "en menos de 1 min", ring: "<1 m" };
  }
  const mins = Math.round(diff / 60);
  if (mins < 60) {
    return { full: `en ${mins} min`, ring: `${mins} m` };
  }
  const hours = Math.floor(diff / 3600);
  if (hours < 24) {
    return { full: `en ${hours} h`, ring: `${hours} h` };
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return {
    full: remHours > 0 ? `en ${days} d ${remHours} h` : `en ${days} d`,
    ring: `${days} d`,
  };
}

export function freeQuotaPercent(quota: Quota | null | undefined): number | null {
  if (!quota) return null;
  const used = Math.max(
    quota.five_h?.used_percent ?? 0,
    quota.week?.used_percent ?? 0,
  );
  if (!quota.five_h && !quota.week) return null;
  return Math.max(0, Math.min(100, Math.round(100 - used)));
}

export function formatRunDuration(
  startedAt?: number | null,
  finishedAt?: number | null,
): string | null {
  if (!startedAt || !finishedAt || finishedAt < startedAt) return null;
  const sec = Math.round(finishedAt - startedAt);
  if (sec < 60) return `${sec} s`;
  return `${Math.round(sec / 60)} min`;
}

export function summarizeRuns(runs: readonly RecurringRun[]): {
  done: number;
  skipped: number;
  failed: number;
  running: number;
  total: number;
  latest: RecurringRun | null;
} {
  let done = 0;
  let skipped = 0;
  let failed = 0;
  let running = 0;
  let latest: RecurringRun | null = null;
  for (const run of runs) {
    if (run.state === "done") done += 1;
    else if (run.state === "skipped") skipped += 1;
    else if (run.state === "failed") failed += 1;
    else if (run.state === "running") running += 1;
    if (!latest || run.due_at > latest.due_at) {
      latest = run;
    }
  }
  return { done, skipped, failed, running, total: runs.length, latest };
}

export function formatPreviewLine(timestamps: readonly number[]): string {
  if (timestamps.length === 0) return "";
  const dates = timestamps.map((ts) => new Date(ts * 1000));
  const times = new Set(
    dates.map((d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`),
  );
  const sameTime = times.size === 1 ? [...times][0] : null;
  const parts = dates.map((d) => {
    const wd = DAY_SHORT[(d.getDay() + 6) % 7];
    const base = `${wd} ${d.getDate()}`;
    return sameTime
      ? base
      : `${base} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  });
  const list =
    parts.length === 1
      ? parts[0]
      : `${parts.slice(0, -1).join(", ")} y ${parts[parts.length - 1]}`;
  return sameTime
    ? `Próximas: ${list} a las ${sameTime}`
    : `Próximas: ${list}`;
}

export function formatWeekRangeLabel(fromSec: number): string {
  const from = new Date(fromSec * 1000);
  const to = new Date((fromSec + 6 * 86_400) * 1000);
  if (from.getMonth() === to.getMonth()) {
    return `${from.getDate()} al ${to.getDate()} de ${MONTH_NAMES[from.getMonth()]}`;
  }
  return `${from.getDate()} de ${MONTH_NAMES[from.getMonth()]} al ${to.getDate()} de ${MONTH_NAMES[to.getMonth()]}`;
}

export function handleSheetKeyAction(ev: { key: string }): "close" | "trap-tab" | "ignore" {
  if (ev.key === "Escape") return "close";
  if (ev.key === "Tab") return "trap-tab";
  return "ignore";
}

export function wrapFocusIndex(
  currentIndex: number,
  total: number,
  shiftKey: boolean,
): number {
  if (total <= 0) return -1;
  if (currentIndex < 0) return shiftKey ? total - 1 : 0;
  if (shiftKey) {
    return (currentIndex - 1 + total) % total;
  }
  return (currentIndex + 1) % total;
}

export async function submitRecurringEditor(
  draft: RecurringDraft,
  onSave: (draft: RecurringDraft) => Promise<void> | void,
): Promise<{ ok: boolean; errors: RecurringValidationErrors }> {
  const errors = validateDraft({
    name: draft.name,
    prompt: draft.prompt,
    schedule: draft.schedule,
    fresh_session: draft.fresh_session,
    session_id: draft.session_id,
  });
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  await onSave(draft);
  return { ok: true, errors: {} };
}
