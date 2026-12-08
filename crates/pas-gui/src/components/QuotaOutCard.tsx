import { Clock } from "@phosphor-icons/react";

export function QuotaOutCard({ resetLabel, onSchedule }: { resetLabel?: string; onSchedule: () => void }) {
  return (
    <section className="pas-quota-out-card" role="status">
      <strong>Se terminó la cuota</strong>
      <p>{resetLabel ? `Podés volver a enviar ${resetLabel}.` : "Podés programar el mensaje para cuando vuelva."}</p>
      <button type="button" className="pas-btn-primary" onClick={onSchedule}>
        <Clock size={16} aria-hidden="true" /> Programar mensaje
      </button>
    </section>
  );
}
