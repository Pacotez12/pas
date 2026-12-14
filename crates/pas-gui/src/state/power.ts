import type { PowerStatus } from "../api/pas";
import { es } from "../i18n/es";

export function powerStatusTooltip(status: PowerStatus): {
  title: string;
  detail: string;
  text: string;
} {
  const title = es.power.tooltipTitle;
  const detail =
    status.mode === "always"
      ? es.power.tooltipAlways
      : es.power.tooltipWorking(status.working_count);
  return {
    title,
    detail,
    text: `${title} — ${detail}`,
  };
}

export function shouldWarnPowerUnavailable(
  mode: PowerStatus["mode"],
  status?: PowerStatus | null,
): boolean {
  return Boolean(status && !status.available && mode !== "never");
}
