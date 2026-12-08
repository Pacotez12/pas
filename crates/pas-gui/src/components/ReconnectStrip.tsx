import {
  SSH_RECONNECT_STEPS,
  sshHostToSessionState,
  sshLadderIndex,
  sshRetryText,
  type SshHostView,
} from "../state/ssh";
import { StateIcon } from "./SessionStateIndicator";

interface ReconnectStripProps {
  host: SshHostView;
  busy?: boolean;
  onRetryNow: () => void;
  onDisconnect: () => void;
  onOpenSettings?: () => void;
}

export function ReconnectStrip({
  host,
  busy = false,
  onRetryNow,
  onDisconnect,
  onOpenSettings,
}: ReconnectStripProps) {
  const { state } = host;
  if (
    state.state === "disconnected" ||
    state.state === "connecting" ||
    state.state === "connected"
  ) {
    return null;
  }

  const retryText = sshRetryText(state);
  const isReconnecting = state.state === "reconnecting";
  const ladderIdx = isReconnecting ? sshLadderIndex(state.attempt) : -1;

  const title = isReconnecting
    ? `Reconectando con ${host.name}`
    : state.state === "reconnect_failed"
      ? `No se pudo reconectar con ${host.name}`
      : state.state === "auth_failed"
        ? `Falló la autenticación en ${host.name}`
        : `Error de conexión en ${host.name}`;

  const detail = isReconnecting
    ? `${retryText ?? ""} · Podés reintentar ahora o desconectar.`
    : state.message ||
      (state.state === "reconnect_failed"
        ? "Se agotaron los 10 reintentos. Revisá tu red o VPN y volvé a intentar."
        : "Revisá los datos o la clave del servidor y volvé a intentar.");

  return (
    <div
      className={`pas-ssh-rbar${state.state === "error" ? " is-error" : state.state === "auth_failed" || state.state === "reconnect_failed" ? " is-need" : ""}`}
      role="status"
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="pas-ssh-rbar-row">
        <StateIcon state={sshHostToSessionState(state)} hasWorked size={16} />
        <div className="pas-ssh-rbar-copy">
          <b>{title}</b>
          <small>{detail}</small>
        </div>
        <div className="pas-ssh-rbar-acts">
          <button
            type="button"
            className={`pas-btn pas-btn-sm${!isReconnecting ? " is-primary" : ""}`}
            disabled={busy}
            onClick={onRetryNow}
          >
            {isReconnecting ? "Reintentar ya" : "Reintentar"}
          </button>
          {onOpenSettings && !isReconnecting && (
            <button
              type="button"
              className="pas-btn pas-btn-sm"
              disabled={busy}
              onClick={onOpenSettings}
            >
              Ajustes
            </button>
          )}
          <button
            type="button"
            className="pas-btn pas-btn-sm is-ghost"
            disabled={busy}
            onClick={onDisconnect}
          >
            Desconectar
          </button>
        </div>
      </div>

      {isReconnecting && (
        <div className="pas-ssh-ladder" aria-label="Escalera de reconexión">
          {SSH_RECONNECT_STEPS.map((step, idx) => (
            <span key={step} className="pas-ssh-ladder-item">
              {idx > 0 && <span className="pas-ssh-ladder-sep">·</span>}
              <span
                className={`pas-ssh-ladder-step${
                  idx < ladderIdx ? " is-done" : idx === ladderIdx ? " is-now" : ""
                }`}
              >
                {step}
              </span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
