export type ScheduleTrigger =
  | { at: { ts: number } }
  | { quota_reset: { ts: number; account_id?: string | null } };

export type ScheduleOption = {
  label: string;
  at?: number;
  trigger?: ScheduleTrigger;
  error?: string;
};

export type QuotaResetInfo = {
  resetsAt?: number | null;
  accountId?: string | null;
};

export const UNKNOWN_QUOTA_RESET_MESSAGE =
  "No sé cuándo vuelve la cuota de esta cuenta. Elegí una hora.";

export type SendContextOption = { value: "message" | "summary" | "full"; label: string; disabled: boolean };

let configuredMorning: string | null = null;

export function setScheduledMorning(value: string): void {
  configuredMorning = value;
}

export function resolveQuotaReset(
  nowMs: number,
  quotaReset?: QuotaResetInfo | null,
): Pick<ScheduleOption, "at" | "trigger" | "error"> {
  const raw = quotaReset?.resetsAt;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    const resetMs = raw > 10_000_000_000 ? raw : raw * 1000;
    if (resetMs > nowMs) {
      const ts = Math.floor(resetMs / 1000);
      const accountId = quotaReset?.accountId;
      return {
        at: resetMs,
        trigger: {
          quota_reset: accountId ? { ts, account_id: accountId } : { ts },
        },
      };
    }
  }
  return { error: UNKNOWN_QUOTA_RESET_MESSAGE };
}

export function scheduleOptions(
  now: Date,
  morning: string,
  quotaOut: boolean,
  quotaReset?: QuotaResetInfo | null,
): ScheduleOption[] {
  const match = /^(\d{2}):(\d{2})$/.exec(configuredMorning ?? morning);
  const hour = Number(match?.[1]);
  const minute = Number(match?.[2]);
  const valid = match && hour < 24 && minute < 60;
  const time = valid ? morning : "08:30";
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(valid ? hour : 8, valid ? minute : 30, 0, 0);
  const in30Min = now.getTime() + 30 * 60_000;
  const in2Hours = now.getTime() + 120 * 60_000;
  const tomorrowAt = tomorrow.getTime();
  const options: ScheduleOption[] = [
    { label: "Enviar ahora" },
    { label: "En 30 minutos", at: in30Min, trigger: { at: { ts: Math.floor(in30Min / 1000) } } },
    { label: "En 2 horas", at: in2Hours, trigger: { at: { ts: Math.floor(in2Hours / 1000) } } },
    { label: `Mañana a las ${time}`, at: tomorrowAt, trigger: { at: { ts: Math.floor(tomorrowAt / 1000) } } },
  ];
  if (quotaOut) {
    options.push({
      label: "Cuando vuelva la cuota",
      ...resolveQuotaReset(now.getTime(), quotaReset),
    });
  }
  options.push({ label: "Elegir fecha y hora…" });
  return options;
}

export function scheduledStatusLabel(state: string): string {
  if (state === "sent") return "Enviado";
  if (state === "missed") return "No enviado";
  if (state === "cancelled") return "Cancelado";
  return "Pendiente";
}

export function targetLabel(target: { enabled: boolean; reason?: string | null }): string {
  return target.enabled ? "Disponible" : target.reason ?? "No disponible";
}

export function sendContextOptions(hasTranscript: boolean): SendContextOption[] {
  return [
    { value: "message", label: "Solo el mensaje", disabled: false },
    { value: "summary", label: "Resumen", disabled: false },
    { value: "full", label: "Conversación completa", disabled: !hasTranscript },
  ];
}

export function canRefreshAgy(lastRefreshAt: number | null, now: number): boolean {
  return lastRefreshAt === null || now - lastRefreshAt >= 5 * 60_000;
}
