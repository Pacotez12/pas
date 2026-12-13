import { useEffect, useState } from "react";
import {
  CaretUp,
  File,
  PaperPlaneTilt,
  ShareFat,
  Stack,
} from "@phosphor-icons/react";
import type { SendMode } from "../state/notes";

interface SendNotesMenuProps {
  totalCount: number;
  pendingCount: number;
  filePendingCount: number;
  busy: boolean;
  onSend: (mode: SendMode) => void;
  onOpenOtherSession: () => void;
  onDeleteSent: () => void;
}

export function SendNotesMenu({
  totalCount,
  pendingCount,
  filePendingCount,
  busy,
  onSend,
  onOpenOtherSession,
  onDeleteSent,
}: SendNotesMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    if (!menuOpen) return;
    const close = () => setMenuOpen(false);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menuOpen]);

  const sendLabel = busy
    ? "Enviando…"
    : pendingCount === 0
      ? "No hay notas sin enviar"
      : "Enviar al agente";

  if (totalCount === 0) return null;

  return (
    <div className="pas-send-wrap" onMouseDown={(e) => e.stopPropagation()}>
      {menuOpen && (
        <div className="pas-send-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            className="pas-send-mi"
            disabled={busy || pendingCount === 0}
            onClick={() => {
              setMenuOpen(false);
              onSend("pending");
            }}
          >
            <PaperPlaneTilt size={16} aria-hidden="true" />
            <span>Notas sin enviar</span>
            <span className="pas-send-mn">{pendingCount}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="pas-send-mi"
            disabled={busy || filePendingCount === 0}
            onClick={() => {
              setMenuOpen(false);
              onSend("file");
            }}
          >
            <File size={16} aria-hidden="true" />
            <span>Solo este archivo</span>
            <span className="pas-send-mn">{filePendingCount}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="pas-send-mi"
            disabled={busy || totalCount === 0}
            onClick={() => {
              setMenuOpen(false);
              onSend("all");
            }}
          >
            <Stack size={16} aria-hidden="true" />
            <span>Todas, incluso enviadas</span>
            <span className="pas-send-mn">{totalCount}</span>
          </button>
          <div className="pas-menu-sep" />
          <button
            type="button"
            role="menuitem"
            className="pas-send-mi"
            disabled={busy || pendingCount === 0}
            onClick={() => {
              setMenuOpen(false);
              onOpenOtherSession();
            }}
          >
            <ShareFat size={16} aria-hidden="true" />
            <span>A otra sesión…</span>
          </button>
        </div>
      )}

      <div className="pas-send-bar">
        <span className="pas-send-sum">
          <b>
            {totalCount} {totalCount === 1 ? "nota" : "notas"}
          </b>{" "}
          · {pendingCount} sin enviar
        </span>
        {totalCount > pendingCount && (
          <button
            type="button"
            className="pas-cp-btn is-ghost"
            disabled={busy}
            onClick={onDeleteSent}
          >
            Borrar enviadas
          </button>
        )}
        <div className="pas-send-split">
          <button
            type="button"
            className="pas-send-main"
            data-testid="send-notes-btn"
            disabled={busy || pendingCount === 0}
            onClick={() => onSend("pending")}
          >
            <PaperPlaneTilt size={16} weight="fill" aria-hidden="true" />
            <span>{sendLabel}</span>
          </button>
          <button
            type="button"
            className="pas-send-caret"
            aria-label="Opciones de envío"
            aria-expanded={menuOpen}
            disabled={busy}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <CaretUp size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
