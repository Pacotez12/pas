import { Clock } from "@phosphor-icons/react";
import { es } from "../i18n/es";

export function QuotaOutCard({ resetLabel, onSchedule }: { resetLabel?: string; onSchedule: () => void }) {
  return (
    <section className="pas-quota-out-card" role="status">
      <strong>{es.chat.quotaOut.title}</strong>
      <p>{resetLabel ? es.chat.quotaOut.resetBody(resetLabel) : es.chat.quotaOut.fallbackBody}</p>
      <button type="button" className="pas-btn-primary" onClick={onSchedule}>
        <Clock size={16} aria-hidden="true" /> {es.chat.quotaOut.action}
      </button>
    </section>
  );
}
