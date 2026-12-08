import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

export interface SessionCloseDialogProps {
  title: string;
  program: string;
  agent: string | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function SessionCloseDialog({
  title,
  program,
  agent,
  busy,
  onCancel,
  onConfirm,
}: SessionCloseDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    return () => previous?.focus();
  }, []);

  return createPortal(
    <div className="pas-session-close-overlay">
      <section
        className="pas-session-close-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="pas-session-close-title"
        aria-describedby="pas-session-close-description"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !busy) {
            event.preventDefault();
            onCancel();
          } else if (event.key === "Enter" && !busy) {
            event.preventDefault();
            onConfirm();
          }
        }}
      >
        <h3 id="pas-session-close-title">¿Cerrar «{title}»?</h3>
        <p id="pas-session-close-description">
          Se va a terminar {program}.{agent ? " La conversación queda guardada y la podés retomar desde el agente." : ""}
        </p>
        <div className="pas-dialog-actions">
          <button ref={cancelRef} type="button" className="pas-btn" disabled={busy} onClick={onCancel}>
            Cancelar
          </button>
          <button type="button" className="pas-session-close-danger" disabled={busy} onClick={onConfirm}>
            Cerrar sesión
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
}
