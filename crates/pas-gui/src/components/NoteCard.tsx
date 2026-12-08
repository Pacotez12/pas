import { useEffect, useState } from "react";
import { PencilSimple, Trash, WarningCircle } from "@phosphor-icons/react";
import type { DiffNoteDto } from "../api/pas";

interface NoteCardProps {
  note: DiffNoteDto;
  displayLine?: number;
  stale?: boolean;
  onUpdate: (id: number, body: string) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
}

function formatHm(epochSec: number): string {
  const d = new Date(epochSec * 1000);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function NoteCard({
  note,
  displayLine,
  stale = false,
  onUpdate,
  onDelete,
}: NoteCardProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(note.body);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDraft(note.body);
  }, [note.body]);

  const span = Math.max(0, note.end_line - note.start_line);
  const start = displayLine ?? note.start_line;
  const end = start + span;
  const locationLabel =
    note.side === "old"
      ? end > start
        ? `líneas borradas ${start}-${end}`
        : `línea borrada ${start}`
      : end > start
        ? `líneas ${start}-${end}`
        : `línea ${start}`;

  async function saveEdit() {
    const trimmed = draft.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onUpdate(note.id, trimmed);
      setEditing(false);
    } finally {
      setBusy(false);
    }
  }

  if (editing) {
    return (
      <div className="pas-note is-edit" data-note-id={note.id}>
        <div className="pas-note-h">
          <b>Editar nota</b> · {locationLabel}
        </div>
        <textarea
          className="pas-note-ta"
          rows={3}
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void saveEdit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setDraft(note.body);
              setEditing(false);
            }
          }}
        />
        <div className="pas-note-acts">
          <span className="pas-note-kb">
            <kbd>Ctrl</kbd> <kbd>Enter</kbd> guarda · <kbd>Esc</kbd> cancela
          </span>
          <button
            type="button"
            className="pas-cp-btn is-ghost"
            disabled={busy}
            onClick={() => {
              setDraft(note.body);
              setEditing(false);
            }}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="pas-cp-btn"
            disabled={busy || draft.trim().length === 0}
            onClick={() => void saveEdit()}
          >
            Guardar nota
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={`pas-note${stale ? " is-stale" : ""}`} data-note-id={note.id}>
      <div className="pas-note-h">
        <b>Nota</b> · {locationLabel}
        {stale && (
          <span className="pas-note-stale">
            <WarningCircle size={16} aria-hidden="true" />
            <span>La línea cambió</span>
          </span>
        )}
        <span className="pas-note-r">
          {note.sent_at ? (
            <span className="pas-note-sent">
              <span className="pas-dot is-ok" aria-hidden="true" />
              <span>enviada {formatHm(note.sent_at)}</span>
            </span>
          ) : null}
          <button
            type="button"
            className="pas-pane-btn"
            title="Editar nota"
            aria-label="Editar nota"
            onClick={() => setEditing(true)}
          >
            <PencilSimple size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="pas-pane-btn"
            title="Borrar nota"
            aria-label="Borrar nota"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onDelete(note.id).finally(() => setBusy(false));
            }}
          >
            <Trash size={16} aria-hidden="true" />
          </button>
        </span>
      </div>
      {stale && note.quoted && (
        <pre className="pas-note-quoted">{note.quoted}</pre>
      )}
      <div className="pas-note-body">{note.body}</div>
    </div>
  );
}
