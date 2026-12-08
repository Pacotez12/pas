import { useState } from "react";
import { api, type SetupState } from "../api/pas";
import { formatSecs, stepLabel } from "../state/setup";
import { SetupTrustDialog } from "./SetupTrustDialog";

interface Props {
  sessionId: string;
  projectId: string | null;
  setup: SetupState;
}

export function SetupProgress({ sessionId, projectId, setup }: Props) {
  const [busy, setBusy] = useState(false);

  if (setup.trust_required) {
    return (
      <SetupTrustDialog
        sessionId={sessionId}
        projectId={projectId}
        trust={setup.trust_required}
      />
    );
  }

  const currentStep = setup.steps[setup.current];
  const hasFailed = Boolean(setup.failed_message || setup.error_message);

  async function onRetry() {
    if (busy) return;
    setBusy(true);
    try {
      await api.setupRetry(sessionId, setup.current);
    } finally {
      setBusy(false);
    }
  }

  async function onSkip() {
    if (busy) return;
    setBusy(true);
    try {
      await api.setupSkipAndStart(sessionId);
    } finally {
      setBusy(false);
    }
  }

  async function onCancel() {
    if (busy) return;
    setBusy(true);
    try {
      await api.setupCancel(sessionId);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="setup-prep-wrap">
      <div className="setup-prep">
        <div className="setup-pan">
          <div className="setup-ph2">
            {stepLabel(setup)}
            <small>
              {hasFailed
                ? "Corregí el problema y reintentá, o arrancá el agente igual."
                : setup.waiting_for_agent
                  ? "El agente arranca apenas termine."
                  : "El agente ya está corriendo en paralelo."}
            </small>
          </div>

          <div className="setup-steps">
            {setup.steps.map((st, idx) => (
              <div
                key={idx}
                className={`setup-sp${st.state === "pending" ? " wait" : ""}`}
              >
                <span className="ic">
                  {st.state === "done" && <span className="dot ok" />}
                  {st.state === "failed" && <span className="dot err" />}
                  {st.state === "running" && <span className="spin" />}
                  {(st.state === "pending" || st.state === "skipped") && (
                    <span className="em" />
                  )}
                </span>
                <span className="c">{st.label}</span>
                <span className="t">{formatSecs(st.secs)}</span>
                {st.state === "running" && (
                  <span className="bar">
                    <i />
                  </span>
                )}
              </div>
            ))}
          </div>

          {!hasFailed && setup.waiting_for_agent && !setup.finished && (
            <div className="setup-acts">
              <button
                type="button"
                className="setup-btn"
                disabled={busy}
                onClick={onSkip}
              >
                Saltar y abrir agente ahora
              </button>
              <button
                type="button"
                className="setup-btn ghost"
                disabled={busy}
                onClick={onCancel}
              >
                Cancelar
              </button>
            </div>
          )}
        </div>

        <div className="setup-log">
          <div className="setup-lh">
            <code>{currentStep ? currentStep.label : "setup"}</code>
            {setup.steps.length > 0 && (
              <span className="r">
                Paso {Math.min(setup.current + 1, setup.steps.length)} de{" "}
                {setup.steps.length}
              </span>
            )}
          </div>
          <div className="setup-lb">
            {setup.log_tail.length > 0 ? (
              setup.log_tail.map((line, i) => (
                <div
                  key={i}
                  className={
                    hasFailed && i === setup.log_tail.length - 1 ? "e" : undefined
                  }
                >
                  {line}
                </div>
              ))
            ) : (
              <div style={{ color: "var(--mu)" }}>Esperando salida…</div>
            )}
          </div>
        </div>
      </div>

      {hasFailed && (
        <div className="setup-pan setup-fail">
          <div className="setup-fq">
            <span className="dot err" />
            <span>
              {setup.error_message ??
                (currentStep
                  ? `${currentStep.label} ${setup.failed_message ?? "falló"}`
                  : setup.failed_message ?? "Falló la preparación")}
            </span>
          </div>
          {setup.failed_hint && <p>{setup.failed_hint}</p>}
          {setup.log_path && (
            <p className="setup-hint">
              Log completo: <code>{setup.log_path}</code>
            </p>
          )}
          <div className="setup-acts">
            {!setup.error_message && (
              <button
                type="button"
                className="setup-btn go"
                disabled={busy}
                onClick={onRetry}
              >
                Reintentar desde este paso
              </button>
            )}
            <button
              type="button"
              className="setup-btn"
              disabled={busy}
              onClick={onSkip}
            >
              Arrancar agente igual
            </button>
            <button
              type="button"
              className="setup-btn ghost"
              disabled={busy}
              onClick={onCancel}
            >
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
