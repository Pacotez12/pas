import { useEffect, useState } from "react";
import { ArrowCounterClockwise, ClockCounterClockwise, X } from "@phosphor-icons/react";
import {
  api,
  encodeUtf8Base64,
  type CheckpointInfo,
  type CheckpointRestorePlan,
} from "../api/pas";
import { UndoDialog } from "./UndoDialog";

interface CheckpointPanelProps {
  sessionId: string;
  hasHooks: boolean;
  onClose: () => void;
  onOpenDiff?: (seq: number, label: string) => void;
}

function formatHm(epochSec: number): string {
  const d = new Date(epochSec * 1000);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function CheckpointPanel({
  sessionId,
  hasHooks,
  onClose,
  onOpenDiff,
}: CheckpointPanelProps) {
  const [checkpoints, setCheckpoints] = useState<CheckpointInfo[]>([]);
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);
  const [plan, setPlan] = useState<CheckpointRestorePlan | null>(null);
  const [planIsRedo, setPlanIsRedo] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [redoSeq, setRedoSeq] = useState<number | null>(null);

  const load = async () => {
    try {
      const list = await api.checkpointList(sessionId);
      setCheckpoints(list);
      setSelectedSeq((prev) =>
        prev && list.some((c) => c.seq === prev)
          ? prev
          : (list[0]?.seq ?? null),
      );
    } catch (err) {
      setError(String(err));
    }
  };

  useEffect(() => {
    void load();
    let unlisten: (() => void) | undefined;
    void api
      .onCheckpointChanged((ev) => {
        if (ev.session_id === sessionId) {
          void load();
        }
      })
      .then((u) => {
        unlisten = u;
      });
    return () => {
      unlisten?.();
    };
  }, [sessionId]);

  async function openPlanFor(cp: CheckpointInfo) {
    setError(null);
    try {
      const p = await api.checkpointPlan(sessionId, cp.seq);
      setPlan(p);
      setPlanIsRedo(Boolean(cp.is_redo));
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleConfirmRestore() {
    if (!plan) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.checkpointRestore(sessionId, plan.seq);
      setRedoSeq(planIsRedo ? null : res.redo_seq);
      setPlan(null);
      if (!planIsRedo && res.note) {
        // Escribe la nota en el prompt del agente SIN Enter para no gastar cuota.
        await api.sessionInput(sessionId, encodeUtf8Base64(`${res.note} `));
      }
      await load();
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  }

  const selected =
    checkpoints.find((c) => c.seq === selectedSeq) ?? checkpoints[0] ?? null;

  return (
    <aside className="pas-cp-side" aria-label="Puntos de restauración">
      <div className="pas-cp-side-h">
        <ClockCounterClockwise size={16} aria-hidden="true" />
        <h4>Puntos de restauración</h4>
        <button
          type="button"
          className="pas-cp-close"
          aria-label="Cerrar panel de puntos"
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </div>

      {!hasHooks && checkpoints.length === 0 && (
        <div className="pas-cp-empty">
          Esta sesión no tiene hooks de pas. Instalalos desde Cuentas para
          guardar puntos de restauración.
        </div>
      )}

      {hasHooks && checkpoints.length === 0 && (
        <div className="pas-cp-empty">
          Todavía no hay puntos guardados en esta sesión.
        </div>
      )}

      {error && !plan && (
        <div className="pas-undo-err" role="alert">
          {error}
        </div>
      )}

      {redoSeq !== null && (
        <div className="pas-cp-redo-bar">
          <span>Se deshizo el turno.</span>
          <button
            type="button"
            className="pas-cp-btn"
            onClick={() => {
              const target = checkpoints.find((c) => c.seq === redoSeq);
              if (target) void openPlanFor(target);
            }}
          >
            Rehacer
          </button>
        </div>
      )}

      <div className="pas-cp-list">
        {checkpoints.map((cp) => {
          const isSel = selected?.seq === cp.seq;
          const fileWord = cp.files === 1 ? "archivo" : "archivos";
          return (
            <button
              key={cp.seq}
              type="button"
              className={`pas-cp-row${isSel ? " is-sel" : ""}`}
              onClick={() => setSelectedSeq(cp.seq)}
            >
              <span className="pas-cp-n">{cp.seq}</span>
              <span className="pas-cp-t" title={cp.label}>
                {cp.label}
              </span>
              <span className="pas-cp-tm">{formatHm(cp.created_at)}</span>
              <span className="pas-cp-s">
                {cp.state === "unavailable" ? (
                  cp.reason || "No disponible"
                ) : cp.state === "pruned" ? (
                  "Purgado por límite"
                ) : (
                  <>
                    {cp.files} {fileWord}{" "}
                    <span className="plus">+{cp.added}</span>{" "}
                    <span className="minus">−{cp.removed}</span>
                  </>
                )}
              </span>
            </button>
          );
        })}
      </div>

      {selected && selected.state === "ready" && (
        <div className="pas-cp-foot">
          <button
            type="button"
            className="pas-cp-btn"
            onClick={() => void openPlanFor(selected)}
          >
            <ArrowCounterClockwise size={16} aria-hidden="true" />
            <span>
              {selected.is_redo
                ? "Rehacer"
                : `Volver a antes del ${selected.seq}`}
            </span>
          </button>
          {onOpenDiff && !selected.is_redo && (
            <button
              type="button"
              className="pas-cp-btn is-ghost"
              onClick={() => onOpenDiff(selected.seq, selected.label)}
            >
              Ver diff
            </button>
          )}
        </div>
      )}

      <UndoDialog
        open={plan !== null}
        plan={plan}
        isRedo={planIsRedo}
        submitting={submitting}
        error={error}
        isTerminal
        onCancel={() => {
          setPlan(null);
          setError(null);
        }}
        onConfirm={() => void handleConfirmRestore()}
      />
    </aside>
  );
}
