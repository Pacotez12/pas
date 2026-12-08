import { useState } from "react";
import { api, type SetupTrustRequired } from "../api/pas";
import { trustCommandList } from "../state/setup";

interface Props {
  sessionId: string;
  projectId: string | null;
  trust: SetupTrustRequired;
}

export function SetupTrustDialog({ sessionId, projectId, trust }: Props) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const commands = trustCommandList(trust);

  async function onTrust() {
    if (!projectId || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await api.setupTrust(projectId, trust.hash);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function onSkip() {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      await api.setupSkipAndStart(sessionId);
    } catch (e) {
      setErr(String(e));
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
      <div className="setup-pan">
        <div className="setup-trust">
          <span className="dot" />
          <div>
            <strong>¿Confiar en {trust.file_name}?</strong>
            <div>
              Este repositorio define comandos automáticos al crear un worktree.
              Revisalos antes de ejecutarlos.
            </div>
          </div>
        </div>

        <div className="setup-steps">
          {commands.map((cmd, idx) => (
            <div className="setup-sp" key={idx}>
              <span className="ic">
                <span className="em" />
              </span>
              <span className="c">{cmd}</span>
              <span className="t"></span>
            </div>
          ))}
        </div>

        {err && <p style={{ color: "var(--err)", margin: 0 }}>{err}</p>}

        <div className="setup-acts">
          <button
            type="button"
            className="setup-btn go"
            disabled={busy || !projectId}
            onClick={onTrust}
          >
            Confiar y ejecutar
          </button>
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
    </div>
  );
}
