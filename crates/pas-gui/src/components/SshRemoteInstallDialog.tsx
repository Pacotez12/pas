import { useEffect, useState } from "react";
import { WarningCircle, X } from "@phosphor-icons/react";
import type { AgentKind } from "../api/pas";
import { es } from "../i18n/es";
import {
  formatBytesLocale,
  remoteUnsupportedArchText,
  remoteUpdateConfirmText,
  type RemoteProbeResult,
  type SshHostView,
} from "../state/ssh";
import { AgentLogo } from "./AgentLogo";

const MIN_REMOTE_FREE_BYTES = 50 * 1024 * 1024;

interface SshRemoteInstallDialogProps {
  open: boolean;
  host: SshHostView | null;
  probe: RemoteProbeResult | null;
  confirmingUpdate?: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onOnlySshTerminal: () => void;
  onInstallOrUpdate: () => void;
}

const REMOTE_AGENTS: Array<{ key: AgentKind; label: string; logo: "claude" | "codex" | "antigravity" }> = [
  { key: "claude", label: "Claude", logo: "claude" },
  { key: "codex", label: "Codex", logo: "codex" },
  { key: "agy", label: "agy", logo: "antigravity" },
];

export function SshRemoteInstallDialog({
  open,
  host,
  probe,
  confirmingUpdate: confirmingUpdateProp,
  busy,
  error,
  onClose,
  onOnlySshTerminal,
  onInstallOrUpdate,
}: SshRemoteInstallDialogProps) {
  const [confirmingUpdateState, setConfirmingUpdateState] = useState(false);

  useEffect(() => {
    setConfirmingUpdateState(false);
  }, [open, host?.id, probe?.remote_version]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, busy, onClose]);

  if (!open || !host || !probe) return null;

  const isUpdate = probe.installed && !probe.up_to_date;
  const lowSpace = probe.free_bytes < MIN_REMOTE_FREE_BYTES;
  const confirmingUpdate = confirmingUpdateProp ?? confirmingUpdateState;
  const sizeText =
    typeof probe.binary_size_bytes === "number" && probe.binary_size_bytes > 0
      ? `, ${formatBytesLocale(probe.binary_size_bytes)}`
      : "";
  const spaceSummary = `${probe.os} ${probe.arch} · ${es.sshRemote.freeSpaceSuffix(formatBytesLocale(probe.free_bytes))}`;

  function handlePrimaryClick() {
    if (busy || !probe?.supported || lowSpace) return;
    if (isUpdate && probe.live_sessions > 0 && !confirmingUpdate) {
      setConfirmingUpdateState(true);
      return;
    }
    onInstallOrUpdate();
  }

  return (
    <div
      className="pas-dialog-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <section
        className="pas-dialog-card pas-ssh-dialog pas-ssh-remote-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ssh-remote-install-title"
      >
        <div className="pas-ssh-set-head">
          <div className="pas-ssh-dlg-titles">
            <h4 id="ssh-remote-install-title">{es.sshRemote.panelTitle}</h4>
            <small className="pas-ssh-dlg-sub">{spaceSummary}</small>
          </div>
          <button
            type="button"
            className="pas-icon-btn"
            aria-label="Cerrar"
            disabled={busy}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {!probe.supported ? (
          <div className="pas-ssh-warn-box" role="status">
            <WarningCircle size={16} aria-hidden="true" />
            <span>{remoteUnsupportedArchText(probe.arch)}</span>
          </div>
        ) : isUpdate ? (
          <p className="pas-ssh-dlg-body">
            {es.sshRemote.updateIntro(
              host.name,
              probe.remote_version ?? "",
              probe.local_version,
            )}
          </p>
        ) : (
          <p className="pas-ssh-dlg-body">
            {es.sshRemote.installIntro(host.name, sizeText, probe.install_dir)}
          </p>
        )}

        <div className="pas-ssh-remote-agents">
          <span className="pas-ssh-remote-lbl">{es.sshRemote.agentsLabel}</span>
          {REMOTE_AGENTS.map((item) => {
            const installed = probe.agents[item.key];
            return (
              <div key={item.key} className="pas-ssh-agr">
                <AgentLogo agent={item.logo} size={18} />
                <span>{item.label}</span>
                <em className={installed ? "is-ok" : undefined}>
                  {installed ? es.sshRemote.agentInstalled : es.sshRemote.agentNotInstalled}
                </em>
              </div>
            );
          })}
        </div>

        <p className="pas-field-hint">{es.sshRemote.installHint}</p>

        {probe.supported && lowSpace && (
          <p className="pas-field-error" role="alert">
            {es.sshRemote.lowSpaceError}
          </p>
        )}

        {error && (
          <p className="pas-field-error" role="alert">
            {error}
          </p>
        )}

        {confirmingUpdate ? (
          <div className="pas-ssh-remote-confirm" role="alert">
            <p className="pas-ssh-dlg-body">
              {remoteUpdateConfirmText(host.name, probe.live_sessions)}
            </p>
            <div className="pas-dialog-actions">
              <button
                type="button"
                className="pas-btn is-ghost"
                disabled={busy}
                onClick={() => setConfirmingUpdateState(false)}
              >
                {es.sshRemote.cancel}
              </button>
              <button
                type="button"
                className="pas-btn is-primary"
                disabled={busy}
                onClick={onInstallOrUpdate}
              >
                {busy ? es.sshRemote.updating : es.sshRemote.confirmUpdateAction}
              </button>
            </div>
          </div>
        ) : (
          <div className="pas-dialog-actions">
            <button
              type="button"
              className="pas-btn is-ghost"
              disabled={busy}
              onClick={onOnlySshTerminal}
            >
              {es.sshRemote.onlySshTerminal}
            </button>
            {probe.supported && (
              <button
                type="button"
                className="pas-btn is-primary"
                disabled={busy || lowSpace}
                onClick={handlePrimaryClick}
              >
                {busy
                  ? isUpdate
                    ? es.sshRemote.updating
                    : es.sshRemote.installing
                  : isUpdate
                    ? es.sshRemote.updateRemotePas
                    : es.sshRemote.installAndContinue}
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
