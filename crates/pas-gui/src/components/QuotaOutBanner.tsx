import { Clock } from "@phosphor-icons/react";

export function QuotaOutBanner({ resetLabel, onSchedule }: { resetLabel?: string; onSchedule: () => void }) {
  return (
    <div className="pas-quota-out-banner" role="status">
      <span>Se terminó la cuota{resetLabel ? ` · vuelve ${resetLabel}` : ""}.</span>
      <button type="button" className="pas-btn" onClick={onSchedule}>
        <Clock size={16} aria-hidden="true" /> Programar…
      </button>
    </div>
  );
}
