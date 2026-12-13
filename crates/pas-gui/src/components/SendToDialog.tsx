import type { SessionInfo } from "../api/pas";
import { es } from "../i18n/es";

export function SendToDialog({ open, sessions, onClose, onSelect }: { open: boolean; sessions: SessionInfo[]; onClose: () => void; onSelect: (session: SessionInfo) => void }) {
  if (!open) return null;
  return <div className="pas-dialog-backdrop" role="presentation"><section className="pas-dialog-card pas-picker-dlg" role="dialog" aria-modal="true" aria-labelledby="send-to-title">
    <h2 id="send-to-title">{es.chat.sendToDialog.title}</h2><p>{es.chat.sendToDialog.subtitle}</p>
    <div className="pas-dialog-list">{sessions.map((session) => <button className="pas-picker-row" type="button" key={session.id} onClick={() => onSelect(session)}>{session.title}<small>{session.cwd}</small></button>)}</div>
    <div className="pas-dialog-actions"><button type="button" className="pas-btn" onClick={onClose}>{es.chat.sendToDialog.cancel}</button></div>
  </section></div>;
}
