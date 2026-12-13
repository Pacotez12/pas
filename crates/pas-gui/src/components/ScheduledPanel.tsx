import { X } from "@phosphor-icons/react";
import { es } from "../i18n/es";

export interface ScheduledItem { id: string; text: string; due_at: number; state: string; reason?: string | null }

export function ScheduledPanel({ items, onCancel, onSendNow }: { items: ScheduledItem[]; onCancel: (id: string) => void; onSendNow: (id: string) => void }) {
  return <section className="pas-scheduled-panel" aria-labelledby="scheduled-title">
    <h2 id="scheduled-title">{es.chat.scheduledPanel.title}</h2>
    {items.length === 0 ? <p>{es.chat.scheduledPanel.empty}</p> : items.map((item) => <div className="pas-scheduled-row" key={item.id}>
      <div><strong>{new Date(item.due_at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</strong><span>{item.text}</span><small>{item.state === "missed" ? es.chat.scheduledPanel.missed(item.reason) : item.state === "sent" ? es.chat.scheduledPanel.sent : es.chat.scheduledPanel.pending}</small></div>
      {item.state === "missed" ? <button type="button" onClick={() => onSendNow(item.id)}>{es.chat.scheduledPanel.sendNow}</button> : <button type="button" aria-label={es.chat.scheduledPanel.cancelLabel} onClick={() => onCancel(item.id)}><X size={16} /></button>}
    </div>)}
  </section>;
}
