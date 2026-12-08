import { useEffect } from "react";
import {
  ArrowCounterClockwise,
  FileText,
  Info,
  WarningCircle,
} from "@phosphor-icons/react";
import type { CheckpointRestorePlan } from "../api/pas";
import {
  describeEffect,
  hasManualEdits,
  undoButtonLabel,
} from "../state/checkpoints";

interface UndoDialogProps {
  open: boolean;
  plan: CheckpointRestorePlan | null;
  isRedo?: boolean;
  submitting?: boolean;
  error?: string | null;
  isTerminal?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

function formatHm(epochSec: number): string {
  const d = new Date(epochSec * 1000);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function UndoDialog({
  open,
  plan,
  isRedo = false,
  submitting = false,
  error = null,
  isTerminal = false,
  onCancel,
  onConfirm,
}: UndoDialogProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onCancel]);

  if (!open || !plan) return null;

  const manualWarning = hasManualEdits(plan);
  const timeText = formatHm(plan.created_at);

  return (
    <div
      className="pas-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pas-undo-title"
      data-testid="undo-dialog"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onCancel();
      }}
    >
      <div className="pas-undo-dlg pas-dialog-card">
        <h3 id="pas-undo-title">
          {isRedo
            ? `Rehacer el turno "${plan.label}"`
            : `Deshacer el turno "${plan.label}"`}
        </h3>
        <p>
          {isRedo
            ? "Estos archivos vuelven al estado en que estaban antes de deshacer:"
            : `Estos archivos vuelven a como estaban antes de las ${timeText}:`}
        </p>

        <div className="pas-undo-lst">
          {plan.changes.length === 0 ? (
            <div className="pas-undo-empty">
              No hay archivos distintos para restaurar.
            </div>
          ) : (
            plan.changes.map((ch) => (
              <div key={ch.path} className="pas-undo-item">
                <FileText size={16} aria-hidden="true" />
                <span className="pas-undo-path" title={ch.path}>
                  {ch.path}
                </span>
                <span className="pas-undo-tag">{describeEffect(ch.effect)}</span>
              </div>
            ))
          )}
        </div>

        {manualWarning && (
          <div className="pas-undo-alert" role="alert" data-testid="undo-manual-alert">
            <WarningCircle size={16} aria-hidden="true" />
            <span>
              <b>
                Cambiaste{" "}
                <span className="pas-mono">
                  {plan.manual_edits.join(", ")}
                </span>{" "}
                a mano después del turno.
              </b>{" "}
              Ese cambio también se pierde. Queda en el respaldo por si lo
              necesitás.
            </span>
          </div>
        )}

        <div className="pas-undo-alert is-info">
          <Info size={16} aria-hidden="true" />
          <span>
            El agente <b>no se olvida</b> de lo que hizo:{" "}
            {isTerminal
              ? "pas escribe una nota en el prompt (sin Enter) avisándole qué se deshizo. No deshace memoria, base de datos, red ni commits."
              : "pas agrega una nota al compositor avisándole que se deshizo el turno (no se envía sola). No deshace memoria, base de datos, red ni commits."}
          </span>
        </div>

        {error && (
          <div className="pas-undo-err" role="alert">
            {error}
          </div>
        )}

        <div className="pas-undo-acts">
          <button
            type="button"
            className="pas-cp-btn is-ghost"
            disabled={submitting}
            onClick={onCancel}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="pas-cp-btn is-warn"
            data-testid="undo-confirm-btn"
            disabled={submitting || plan.changes.length === 0}
            onClick={onConfirm}
          >
            <ArrowCounterClockwise size={16} aria-hidden="true" />
            <span>
              {submitting ? "Restaurando..." : undoButtonLabel(plan, isRedo)}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
