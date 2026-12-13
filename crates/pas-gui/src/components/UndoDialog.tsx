import { useEffect } from "react";
import {
  ArrowCounterClockwise,
  FileText,
  Info,
  WarningCircle,
} from "@phosphor-icons/react";
import { es } from "../i18n/es";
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
            ? es.chat.undoDialog.redoTitle(plan.label)
            : es.chat.undoDialog.undoTitle(plan.label)}
        </h3>
        <p>
          {isRedo
            ? es.chat.undoDialog.redoIntro
            : es.chat.undoDialog.undoIntro(timeText)}
        </p>

        <div className="pas-undo-lst">
          {plan.changes.length === 0 ? (
            <div className="pas-undo-empty">
              {es.chat.undoDialog.empty}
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
                {es.chat.undoDialog.manualEditPrefix}{" "}
                <span className="pas-mono">
                  {plan.manual_edits.join(", ")}
                </span>{" "}
                {es.chat.undoDialog.manualEditSuffix}
              </b>{" "}
              {es.chat.undoDialog.manualEditNote}
            </span>
          </div>
        )}

        <div className="pas-undo-alert is-info">
          <Info size={16} aria-hidden="true" />
          <span>
            {es.chat.undoDialog.agentMemoryPrefix} <b>{es.chat.undoDialog.agentMemoryBold}</b>{" "}
            {es.chat.undoDialog.agentMemorySuffix}{" "}
            {isTerminal
              ? es.chat.undoDialog.agentNoteTerminal
              : es.chat.undoDialog.agentNoteChat}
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
            {es.chat.undoDialog.cancel}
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
              {submitting ? es.chat.undoDialog.restoring : undoButtonLabel(plan, isRedo)}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
