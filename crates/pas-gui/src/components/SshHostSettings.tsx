import { useEffect, useState, type DragEvent, type FormEvent } from "react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowSquareOut,
  Code,
  Plus,
  TerminalWindow,
  Trash,
  UploadSimple,
  X,
} from "@phosphor-icons/react";
import { api, type SessionInfo } from "../api/pas";
import {
  formatBytesCompact,
  sshErrorMessage,
  sshHostSubtitle,
  sshHostToSessionState,
  sshRetryText,
  sshStateIcon,
  sshStateLabel,
  sshTunnelMapping,
  sshTunnelStateLabel,
  sshTunnelToSessionState,
  type RemoteHostRuntimeData,
  type SshHostView,
} from "../state/ssh";
import { es } from "../i18n/es";
import { ReconnectStrip } from "./ReconnectStrip";
import { StateIcon } from "./SessionStateIndicator";

interface SshHostSettingsProps {
  open: boolean;
  host: SshHostView | null;
  mode: "edit" | "add";
  sessionsById?: ReadonlyMap<string, SessionInfo>;
  onClose: () => void;
  onHostUpdated: (host: SshHostView) => void;
  onHostAdded: (host: SshHostView) => void;
  onHostRemoved: (hostId: string) => void;
  onRefreshHosts: () => Promise<void>;
  onOpenTerminal: (hostId: string) => Promise<void>;
  onSelectSession?: (sessionId: string) => void;
  remoteData?: RemoteHostRuntimeData | null;
  onOpenRemoteInstall?: (hostId: string) => void;
}

export function SshHostSettings({
  open,
  host,
  mode,
  sessionsById,
  onClose,
  onHostUpdated,
  onHostAdded,
  onHostRemoved,
  onRefreshHosts,
  onOpenTerminal,
  onSelectSession,
  remoteData,
  onOpenRemoteInstall,
}: SshHostSettingsProps) {
  const [nameInput, setNameInput] = useState("");
  const [hostnameInput, setHostnameInput] = useState("");
  const [userInput, setUserInput] = useState("");
  const [portInput, setPortInput] = useState("22");
  const [preConnectInput, setPreConnectInput] = useState("");
  const [savingHost, setSavingHost] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [hostError, setHostError] = useState<string | null>(null);

  const [connBusy, setConnBusy] = useState(false);
  const [connError, setConnError] = useState<string | null>(null);

  const [tunLocalPort, setTunLocalPort] = useState("");
  const [tunRemoteHost, setTunRemoteHost] = useState("127.0.0.1");
  const [tunRemotePort, setTunRemotePort] = useState("");
  const [tunIsWeb, setTunIsWeb] = useState(false);
  const [tunBusy, setTunBusy] = useState(false);
  const [tunError, setTunError] = useState<string | null>(null);

  const [remoteDir, setRemoteDir] = useState("~");
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const [vscodePath, setVscodePath] = useState("~");
  const [vscodeBusy, setVscodeBusy] = useState(false);
  const [vscodeError, setVscodeError] = useState<string | null>(null);

  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (mode === "add" || !host) {
      setNameInput("");
      setHostnameInput("");
      setUserInput("");
      setPortInput("22");
      setPreConnectInput("");
    } else {
      setNameInput(host.name);
      setHostnameInput(host.hostname);
      setUserInput(host.user);
      setPortInput(String(host.port || 22));
      setPreConnectInput(host.pre_connect ?? "");
    }
    setSavedNotice(false);
    setHostError(null);
    setConnError(null);
    setTunError(null);
    setUploadStatus(null);
    setUploadError(null);
    setVscodeError(null);
    setConfirmRemove(false);
  }, [open, mode, host?.id]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  if (mode === "add" || !host) {
    async function handleAddHost(e: FormEvent) {
      e.preventDefault();
      const trimmedHost = hostnameInput.trim();
      const portNum = Number(portInput || "22");
      if (!trimmedHost) {
        setHostError("Escribí el hostname o la IP del servidor.");
        return;
      }
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        setHostError("El puerto tiene que estar entre 1 y 65535.");
        return;
      }
      setSavingHost(true);
      setHostError(null);
      try {
        const created = await api.sshHostAdd({
          name: nameInput.trim() || null,
          hostname: trimmedHost,
          user: userInput.trim(),
          port: portNum,
          pre_connect: preConnectInput.trim() || null,
        });
        onHostAdded(created);
      } catch (err) {
        setHostError(sshErrorMessage(err, "agregar el host SSH"));
      } finally {
        setSavingHost(false);
      }
    }

    return (
      <div
        className="pas-dialog-backdrop"
        role="presentation"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <form
          className="pas-dialog-card pas-ssh-settings-card"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ssh-add-title"
          onSubmit={(e) => void handleAddHost(e)}
        >
          <div className="pas-ssh-set-head">
            <div>
              <h4 id="ssh-add-title">Agregar host SSH</h4>
              <p className="pas-ssh-set-sub">
                Los hosts de <code>~/.ssh/config</code> aparecen solos al actualizar. Acá podés
                sumar un host manual.
              </p>
            </div>
            <button type="button" className="pas-icon-btn" aria-label="Cerrar" onClick={onClose}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="pas-ssh-form-grid">
            <div className="pas-field">
              <label htmlFor="ssh-add-name">Nombre visible (opcional)</label>
              <input
                id="ssh-add-name"
                className="pas-input"
                type="text"
                autoFocus
                placeholder="ej. srv-alfa"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
              />
            </div>
            <div className="pas-field">
              <label htmlFor="ssh-add-hostname">Host o IP</label>
              <input
                id="ssh-add-hostname"
                className="pas-input pas-input-mono"
                type="text"
                placeholder="ej. 192.0.2.50"
                value={hostnameInput}
                onChange={(e) => setHostnameInput(e.target.value)}
              />
            </div>
            <div className="pas-field">
              <label htmlFor="ssh-add-user">Usuario</label>
              <input
                id="ssh-add-user"
                className="pas-input pas-input-mono"
                type="text"
                placeholder="ej. root"
                value={userInput}
                onChange={(e) => setUserInput(e.target.value)}
              />
            </div>
            <div className="pas-field">
              <label htmlFor="ssh-add-port">Puerto</label>
              <input
                id="ssh-add-port"
                className="pas-input pas-input-mono"
                type="number"
                min={1}
                max={65535}
                value={portInput}
                onChange={(e) => setPortInput(e.target.value)}
              />
            </div>
          </div>

          <div className="pas-field">
            <label htmlFor="ssh-add-pre">Antes de conectar (opcional)</label>
            <input
              id="ssh-add-pre"
              className="pas-input pas-input-mono"
              type="text"
              placeholder="ej. sudo -n openfortivpn …"
              value={preConnectInput}
              onChange={(e) => setPreConnectInput(e.target.value)}
            />
          </div>
          <p className="pas-field-hint">
            Corre sin terminal interactiva (tope 60 s). Si usás <code>sudo</code>, agregá{" "}
            <code>-n</code> con una regla NOPASSWD.
          </p>

          {hostError && (
            <p className="pas-field-error" role="alert">
              {hostError}
            </p>
          )}

          <div className="pas-dialog-actions">
            <button type="button" className="pas-btn is-ghost" onClick={onClose}>
              Cancelar
            </button>
            <button type="submit" className="pas-btn is-primary" disabled={savingHost}>
              {savingHost ? "Agregando…" : "Agregar host"}
            </button>
          </div>
        </form>
      </div>
    );
  }

  const currentHost = host;
  const isConnected = currentHost.state.state === "connected";
  const isConnecting = currentHost.state.state === "connecting";
  const isReconnecting = currentHost.state.state === "reconnecting";
  const isManual = currentHost.source === "manual";
  const retryText = sshRetryText(currentHost.state);
  const iconState = sshHostToSessionState(currentHost.state);
  const hasStateIcon = sshStateIcon(currentHost.state) !== null;

  async function handleConnect() {
    setConnBusy(true);
    setConnError(null);
    try {
      const updated = await api.sshConnect(currentHost.id);
      onHostUpdated(updated);
    } catch (err) {
      setConnError(sshErrorMessage(err, "conectar con el servidor"));
    } finally {
      setConnBusy(false);
    }
  }

  async function handleDisconnect() {
    setConnBusy(true);
    setConnError(null);
    try {
      const updated = await api.sshDisconnect(currentHost.id);
      onHostUpdated(updated);
    } catch (err) {
      setConnError(sshErrorMessage(err, "desconectar el servidor"));
    } finally {
      setConnBusy(false);
    }
  }

  async function handleSaveHost(e: FormEvent) {
    e.preventDefault();
    const trimmedName = nameInput.trim();
    if (!trimmedName) {
      setHostError("El nombre del host no puede quedar vacío.");
      return;
    }
    const portNum = Number(portInput || "22");
    if (isManual) {
      if (!hostnameInput.trim()) {
        setHostError("El hostname no puede quedar vacío.");
        return;
      }
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        setHostError("El puerto tiene que estar entre 1 y 65535.");
        return;
      }
    }
    setSavingHost(true);
    setSavedNotice(false);
    setHostError(null);
    try {
      const updated = await api.sshHostUpdate({
        id: currentHost.id,
        name: trimmedName,
        ...(isManual
          ? {
              hostname: hostnameInput.trim(),
              user: userInput.trim(),
              port: portNum,
            }
          : {}),
        pre_connect: preConnectInput.trim(),
      });
      onHostUpdated(updated);
      setSavedNotice(true);
    } catch (err) {
      setHostError(sshErrorMessage(err, "guardar los ajustes del host"));
    } finally {
      setSavingHost(false);
    }
  }

  async function handleAddTunnel(e: FormEvent) {
    e.preventDefault();
    const localPort = Number(tunLocalPort);
    const remotePort = Number(tunRemotePort);
    const rHost = tunRemoteHost.trim() || "127.0.0.1";
    if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) {
      setTunError("El puerto local tiene que estar entre 1 y 65535.");
      return;
    }
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
      setTunError("El puerto remoto tiene que estar entre 1 y 65535.");
      return;
    }
    setTunBusy(true);
    setTunError(null);
    try {
      await api.sshTunnelAdd({
        host_id: currentHost.id,
        local_port: localPort,
        remote_host: rHost,
        remote_port: remotePort,
        is_web: tunIsWeb,
        enabled: true,
      });
      setTunLocalPort("");
      setTunRemotePort("");
      setTunIsWeb(false);
      await onRefreshHosts();
    } catch (err) {
      setTunError(sshErrorMessage(err, "agregar el túnel"));
    } finally {
      setTunBusy(false);
    }
  }

  async function handleToggleTunnel(tunnelId: string, active: boolean) {
    setTunBusy(true);
    setTunError(null);
    try {
      if (active) await api.sshTunnelStop(currentHost.id, tunnelId);
      else await api.sshTunnelStart(currentHost.id, tunnelId);
      await onRefreshHosts();
    } catch (err) {
      setTunError(sshErrorMessage(err, active ? "detener el túnel" : "activar el túnel"));
    } finally {
      setTunBusy(false);
    }
  }

  async function handleRemoveTunnel(tunnelId: string) {
    setTunBusy(true);
    setTunError(null);
    try {
      await api.sshTunnelRemove(currentHost.id, tunnelId);
      await onRefreshHosts();
    } catch (err) {
      setTunError(sshErrorMessage(err, "quitar el túnel"));
    } finally {
      setTunBusy(false);
    }
  }

  async function handleOpenTunnel(tunnelId: string) {
    setTunError(null);
    try {
      await api.sshTunnelOpen(currentHost.id, tunnelId);
    } catch (err) {
      setTunError(sshErrorMessage(err, "abrir el túnel en el navegador"));
    }
  }

  async function runUpload(localPath: string) {
    setUploading(true);
    setUploadStatus(null);
    setUploadError(null);
    try {
      const res = await api.sshUpload(currentHost.id, localPath, remoteDir.trim() || "~");
      setUploadStatus(`Subido a ${res.remote_path} (${formatBytesCompact(res.bytes)}).`);
    } catch (err) {
      setUploadError(sshErrorMessage(err, "subir el archivo"));
    } finally {
      setUploading(false);
    }
  }

  async function handleChooseUploadFile() {
    setUploadError(null);
    try {
      const chosen = await openFileDialog({ directory: false, multiple: false });
      if (typeof chosen === "string" && chosen.trim()) {
        await runUpload(chosen);
      }
    } catch (err) {
      setUploadError(sshErrorMessage(err, "elegir el archivo"));
    }
  }

  function handleDropUpload(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0] as (File & { path?: string }) | undefined;
    if (file?.path) {
      void runUpload(file.path);
    } else if (file) {
      setUploadError("Usá \"Elegir archivo…\" para seleccionar la ruta completa del archivo.");
    }
  }

  async function handleOpenVscode() {
    setVscodeBusy(true);
    setVscodeError(null);
    try {
      await api.sshOpenVscode(currentHost.id, vscodePath.trim() || "~");
    } catch (err) {
      setVscodeError(sshErrorMessage(err, "abrir en VS Code"));
    } finally {
      setVscodeBusy(false);
    }
  }

  async function handleRemoveHost() {
    setRemoving(true);
    setHostError(null);
    try {
      await api.sshHostRemove(currentHost.id);
      onHostRemoved(currentHost.id);
    } catch (err) {
      setHostError(sshErrorMessage(err, "quitar el host SSH"));
      setRemoving(false);
    }
  }

  return (
    <div
      className="pas-dialog-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="pas-dialog-card pas-ssh-settings-card is-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ssh-host-settings-title"
      >
        <div className="pas-ssh-set-head">
          <div className="pas-ssh-set-title-wrap">
            <div className="pas-ssh-set-title-row">
              {hasStateIcon && <StateIcon state={iconState} hasWorked size={16} />}
              <h4 id="ssh-host-settings-title">{currentHost.name}</h4>
              <span className="pas-ssh-set-state">{sshStateLabel(currentHost.state)}</span>
            </div>
            <p className="pas-ssh-set-sub">
              <span>{sshHostSubtitle(currentHost)}</span>
              <span>·</span>
              <span>{isManual ? "manual" : "~/.ssh/config"}</span>
              {retryText && (
                <>
                  <span>·</span>
                  <span>{retryText}</span>
                </>
              )}
            </p>
          </div>

          <div className="pas-ssh-set-head-acts">
            {isConnected ? (
              <>
                <button
                  type="button"
                  className="pas-btn pas-btn-sm is-primary"
                  disabled={connBusy}
                  onClick={() => void onOpenTerminal(currentHost.id)}
                >
                  <TerminalWindow size={14} aria-hidden="true" />
                  <span>Abrir terminal</span>
                </button>
                <button
                  type="button"
                  className="pas-btn pas-btn-sm is-ghost"
                  disabled={connBusy}
                  onClick={() => void handleDisconnect()}
                >
                  Desconectar
                </button>
              </>
            ) : isConnecting || isReconnecting ? (
              <button
                type="button"
                className="pas-btn pas-btn-sm is-ghost"
                disabled={connBusy}
                onClick={() => void handleDisconnect()}
              >
                Desconectar
              </button>
            ) : (
              <button
                type="button"
                className="pas-btn pas-btn-sm is-primary"
                disabled={connBusy}
                onClick={() => void handleConnect()}
              >
                {connBusy ? "Conectando…" : "Conectar"}
              </button>
            )}
            <button type="button" className="pas-icon-btn" aria-label="Cerrar" onClick={onClose}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        {connError && (
          <p className="pas-field-error" role="alert">
            {connError}
          </p>
        )}

        {currentHost.config_error && (
          <div className="pas-ssh-warn-box" role="alert">
            <span>{currentHost.config_error}</span>
            <button
              type="button"
              className="pas-btn pas-btn-sm"
              onClick={() => void onRefreshHosts()}
            >
              Reintentar lectura
            </button>
          </div>
        )}

        <ReconnectStrip
          host={currentHost}
          busy={connBusy}
          onRetryNow={() => void handleConnect()}
          onDisconnect={() => void handleDisconnect()}
        />

        <div className="pas-ssh-set-sections">
          {isConnected && onOpenRemoteInstall && (
            <div className="pas-ssh-section">
              <h5>{es.sshRemote.panelTitle}</h5>
              <div className="pas-ssh-remote-status-row">
                <span className="pas-ssh-empty-note">
                  {remoteData?.probe?.installed
                    ? remoteData.probe.up_to_date
                      ? es.sshRemote.hostCurrentSummary(remoteData.probe.remote_version ?? remoteData.probe.local_version)
                      : es.sshRemote.hostUpdateSummary(remoteData.probe.remote_version ?? "")
                    : es.sshRemote.hostNotInstalledSummary}
                </span>
                <button
                  type="button"
                  className="pas-btn pas-btn-sm"
                  onClick={() => onOpenRemoteInstall(currentHost.id)}
                >
                  {remoteData?.probe?.installed
                    ? remoteData.probe.up_to_date
                      ? es.sshRemote.hostConnectRemoteButton
                      : es.sshRemote.hostUpdateButton
                    : es.sshRemote.hostInstallButton}
                </button>
              </div>
            </div>
          )}

          <form className="pas-ssh-section" onSubmit={(e) => void handleSaveHost(e)}>
            <h5>Conexión y antes de conectar</h5>
            <div className="pas-ssh-form-grid">
              <div className="pas-field">
                <label htmlFor="ssh-edit-name">Nombre</label>
                <input
                  id="ssh-edit-name"
                  className="pas-input"
                  type="text"
                  value={nameInput}
                  onChange={(e) => {
                    setNameInput(e.target.value);
                    setSavedNotice(false);
                  }}
                />
              </div>
              {isManual && (
                <>
                  <div className="pas-field">
                    <label htmlFor="ssh-edit-hostname">Host o IP</label>
                    <input
                      id="ssh-edit-hostname"
                      className="pas-input pas-input-mono"
                      type="text"
                      value={hostnameInput}
                      onChange={(e) => {
                        setHostnameInput(e.target.value);
                        setSavedNotice(false);
                      }}
                    />
                  </div>
                  <div className="pas-field">
                    <label htmlFor="ssh-edit-user">Usuario</label>
                    <input
                      id="ssh-edit-user"
                      className="pas-input pas-input-mono"
                      type="text"
                      value={userInput}
                      onChange={(e) => {
                        setUserInput(e.target.value);
                        setSavedNotice(false);
                      }}
                    />
                  </div>
                  <div className="pas-field">
                    <label htmlFor="ssh-edit-port">Puerto</label>
                    <input
                      id="ssh-edit-port"
                      className="pas-input pas-input-mono"
                      type="number"
                      min={1}
                      max={65535}
                      value={portInput}
                      onChange={(e) => {
                        setPortInput(e.target.value);
                        setSavedNotice(false);
                      }}
                    />
                  </div>
                </>
              )}
            </div>

            <div className="pas-field">
              <label htmlFor="ssh-edit-pre">Antes de conectar</label>
              <input
                id="ssh-edit-pre"
                className="pas-input pas-input-mono"
                type="text"
                placeholder="ej. sudo -n openfortivpn …"
                value={preConnectInput}
                onChange={(e) => {
                  setPreConnectInput(e.target.value);
                  setSavedNotice(false);
                }}
              />
            </div>
            <p className="pas-field-hint">
              Corre en tu máquina antes de ssh (tope 60 s, sin TTY). Si usás <code>sudo</code>,
              necesita <code>-n</code> y regla NOPASSWD.
            </p>
            {hostError && (
              <p className="pas-field-error" role="alert">
                {hostError}
              </p>
            )}
            <div className="pas-ssh-sec-foot">
              {savedNotice && <span className="pas-ssh-saved">Guardado</span>}
              <button type="submit" className="pas-btn pas-btn-sm" disabled={savingHost}>
                {savingHost ? "Guardando…" : "Guardar"}
              </button>
            </div>
          </form>

          <div className="pas-ssh-section">
            <h5>Túneles</h5>
            {currentHost.tunnels.length === 0 ? (
              <p className="pas-ssh-empty-note">Todavía no configuraste túneles para este host.</p>
            ) : (
              <div className="pas-ssh-tunnels">
                {currentHost.tunnels.map((t) => {
                  const isActive = t.state.state === "active";
                  const tStateIcon = sshTunnelToSessionState(t.state);
                  return (
                    <div key={t.id} className="pas-ssh-tun-row">
                      <div className="pas-ssh-tun-main">
                        {tStateIcon && <StateIcon state={tStateIcon} hasWorked size={14} />}
                        <code className="pas-ssh-tun-map">{sshTunnelMapping(t)}</code>
                        <span className="pas-ssh-tun-st">{sshTunnelStateLabel(t.state)}</span>
                        {t.state.state === "error" && (
                          <span className="pas-ssh-tun-err">{t.state.message}</span>
                        )}
                      </div>
                      <div className="pas-ssh-tun-acts">
                        {isActive && t.open_url && (
                          <button
                            type="button"
                            className="pas-btn pas-btn-sm"
                            onClick={() => void handleOpenTunnel(t.id)}
                          >
                            <ArrowSquareOut size={13} aria-hidden="true" />
                            <span>Abrir</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="pas-btn pas-btn-sm"
                          disabled={tunBusy || !isConnected}
                          onClick={() => void handleToggleTunnel(t.id, isActive)}
                        >
                          {isActive ? "Detener" : "Activar"}
                        </button>
                        <button
                          type="button"
                          className="pas-icon-btn"
                          aria-label="Quitar túnel"
                          disabled={tunBusy}
                          onClick={() => void handleRemoveTunnel(t.id)}
                        >
                          <Trash size={14} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <form className="pas-ssh-tun-add" onSubmit={(e) => void handleAddTunnel(e)}>
              <input
                className="pas-input pas-input-mono"
                type="number"
                min={1}
                max={65535}
                aria-label="Puerto local"
                placeholder="Local (8080)"
                value={tunLocalPort}
                onChange={(e) => setTunLocalPort(e.target.value)}
              />
              <input
                className="pas-input pas-input-mono"
                type="text"
                aria-label="Host remoto"
                placeholder="127.0.0.1"
                value={tunRemoteHost}
                onChange={(e) => setTunRemoteHost(e.target.value)}
              />
              <input
                className="pas-input pas-input-mono"
                type="number"
                min={1}
                max={65535}
                aria-label="Puerto remoto"
                placeholder="Remoto (80)"
                value={tunRemotePort}
                onChange={(e) => setTunRemotePort(e.target.value)}
              />
              <label className="pas-check pas-ssh-tun-web">
                <input
                  type="checkbox"
                  checked={tunIsWeb}
                  onChange={(e) => setTunIsWeb(e.target.checked)}
                />
                <span>Es web</span>
              </label>
              <button type="submit" className="pas-btn pas-btn-sm" disabled={tunBusy}>
                <Plus size={13} aria-hidden="true" />
                <span>Agregar túnel</span>
              </button>
            </form>
            {tunError && (
              <p className="pas-field-error" role="alert">
                {tunError}
              </p>
            )}
          </div>

          <div className="pas-ssh-two-col">
            <div className="pas-ssh-section">
              <h5>Subir archivo</h5>
              <div className="pas-field">
                <label htmlFor="ssh-upload-dir">Carpeta remota</label>
                <input
                  id="ssh-upload-dir"
                  className="pas-input pas-input-mono"
                  type="text"
                  value={remoteDir}
                  onChange={(e) => setRemoteDir(e.target.value)}
                />
              </div>
              <div
                className={`pas-ssh-drop${dragOver ? " is-drag" : ""}${!isConnected ? " is-disabled" : ""}`}
                onDragOver={(e) => {
                  if (!isConnected) return;
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={handleDropUpload}
              >
                <UploadSimple size={16} aria-hidden="true" />
                <span>
                  {isConnected
                    ? "Arrastrá un archivo o elegilo desde tu máquina"
                    : "Conectate al host para subir archivos"}
                </span>
                <button
                  type="button"
                  className="pas-btn pas-btn-sm"
                  disabled={!isConnected || uploading}
                  onClick={() => void handleChooseUploadFile()}
                >
                  {uploading ? "Subiendo…" : "Elegir archivo…"}
                </button>
              </div>
              {uploadStatus && <p className="pas-ssh-saved">{uploadStatus}</p>}
              {uploadError && (
                <p className="pas-field-error" role="alert">
                  {uploadError}
                </p>
              )}
            </div>

            <div className="pas-ssh-section">
              <h5>Abrir en VS Code</h5>
              <div className="pas-field">
                <label htmlFor="ssh-vscode-path">Ruta remota</label>
                <input
                  id="ssh-vscode-path"
                  className="pas-input pas-input-mono"
                  type="text"
                  value={vscodePath}
                  onChange={(e) => setVscodePath(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="pas-btn pas-btn-sm"
                disabled={vscodeBusy}
                onClick={() => void handleOpenVscode()}
              >
                <Code size={14} aria-hidden="true" />
                <span>{vscodeBusy ? "Abriendo…" : "Abrir en VS Code"}</span>
              </button>
              {vscodeError && (
                <p className="pas-field-error" role="alert">
                  {vscodeError}
                </p>
              )}
            </div>
          </div>

          {currentHost.terminal_session_ids.length > 0 && (
            <div className="pas-ssh-section">
              <h5>Terminales abiertas</h5>
              <div className="pas-ssh-term-list">
                {currentHost.terminal_session_ids.map((sid) => {
                  const sess = sessionsById?.get(sid);
                  return (
                    <button
                      key={sid}
                      type="button"
                      className="pas-btn pas-btn-sm"
                      onClick={() => {
                        onSelectSession?.(sid);
                        onClose();
                      }}
                    >
                      <TerminalWindow size={14} aria-hidden="true" />
                      <span>{sess?.title ?? "Terminal SSH"}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {isManual && (
          <div className="pas-ssh-remove-row">
            {confirmRemove ? (
              <>
                <span>¿Quitar {currentHost.name} de pas?</span>
                <button
                  type="button"
                  className="pas-btn pas-btn-sm is-ghost"
                  disabled={removing}
                  onClick={() => setConfirmRemove(false)}
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  className="pas-btn pas-btn-sm is-danger"
                  disabled={removing}
                  onClick={() => void handleRemoveHost()}
                >
                  {removing ? "Quitando…" : "Quitar igual"}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="pas-btn pas-btn-sm is-ghost"
                onClick={() => setConfirmRemove(true)}
              >
                Quitar host
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
