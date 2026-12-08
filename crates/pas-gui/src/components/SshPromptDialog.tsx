import { useEffect, useRef, useState, type FormEvent } from "react";
import { Eye, EyeSlash, Key, Lock, ShieldWarning } from "@phosphor-icons/react";
import {
  parseHostKeyFingerprints,
  sshErrorMessage,
  sshHostSubtitle,
  sshPromptModel,
  type SshHostView,
  type SshPromptEvent,
} from "../state/ssh";

interface HostKeyChangedConfirmActionsProps {
  hostName: string;
  submitting: boolean;
  backRef?: React.RefObject<HTMLButtonElement | null>;
  onBack: () => void;
  onConfirmReplace: () => void;
}

export function HostKeyChangedConfirmActions({
  hostName,
  submitting,
  backRef,
  onBack,
  onConfirmReplace,
}: HostKeyChangedConfirmActionsProps) {
  return (
    <>
      <p className="pas-ssh-dlg-body">
        Esto borra la clave guardada de {hostName} y confía en la nueva. Hacelo solo si sabés por
        qué cambió.
      </p>
      <div className="pas-dialog-actions">
        <button
          type="button"
          className="pas-btn is-danger"
          disabled={submitting}
          onClick={onConfirmReplace}
        >
          {submitting ? "Reemplazando…" : "Sí, reemplazar"}
        </button>
        <button
          ref={backRef}
          type="submit"
          className="pas-btn is-primary"
          autoFocus
          disabled={submitting}
          onClick={(e) => {
            e.preventDefault();
            onBack();
          }}
        >
          Volver
        </button>
      </div>
    </>
  );
}

interface SshPromptDialogProps {
  prompt: SshPromptEvent | null;
  host?: SshHostView | null;
  onAnswer: (
    requestId: string,
    text: string | null,
    cancel: boolean,
  ) => Promise<void> | void;
}

export function SshPromptDialog({
  prompt,
  host,
  onAnswer,
}: SshPromptDialogProps) {
  const [inputValue, setInputValue] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const primaryBtnRef = useRef<HTMLButtonElement | null>(null);
  const secondaryBtnRef = useRef<HTMLButtonElement | null>(null);
  const backBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setInputValue("");
    if (inputRef.current) inputRef.current.value = "";
    setShowSecret(false);
    setConfirmReplace(false);
    setSubmitting(false);
    setError(null);

    if (!prompt) return;

    const model = sshPromptModel(prompt.kind);
    const frame = window.requestAnimationFrame(() => {
      if (model.focus === "input") inputRef.current?.focus();
      else if (model.focus === "primary") primaryBtnRef.current?.focus();
      else secondaryBtnRef.current?.focus();
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        void handleCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKeyDown, true);
      setInputValue("");
      if (inputRef.current) inputRef.current.value = "";
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prompt?.request_id]);

  useEffect(() => {
    if (!prompt || prompt.kind !== "HostKeyChanged") return;
    const frame = window.requestAnimationFrame(() => {
      if (confirmReplace) backBtnRef.current?.focus();
      else primaryBtnRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [prompt, confirmReplace]);

  if (!prompt) return null;

  const model = sshPromptModel(prompt.kind);
  const hostName = host?.name ?? prompt.host;
  const hostMeta = host
    ? `${sshHostSubtitle(host)} · puerto ${host.port}`
    : null;
  const fingerprints = parseHostKeyFingerprints(prompt.text);
  const isHostKeyChanged = prompt.kind === "HostKeyChanged";
  const isHostKeyNew = prompt.kind === "HostKeyNew";

  function clearSecretField() {
    setInputValue("");
    if (inputRef.current) {
      inputRef.current.value = "";
    }
  }

  async function handleCancel() {
    if (!prompt || submitting) return;
    clearSecretField();
    setSubmitting(true);
    setError(null);
    try {
      await onAnswer(prompt.request_id, null, true);
    } catch (err) {
      setError(sshErrorMessage(err, "cancelar el pedido de ssh"));
      setSubmitting(false);
    }
  }

  async function handlePrimaryAction(e?: FormEvent) {
    e?.preventDefault();
    if (!prompt || submitting) return;

    if (isHostKeyChanged) {
      if (confirmReplace) {
        setConfirmReplace(false);
        return;
      }
      await handleCancel();
      return;
    }

    if (isHostKeyNew) {
      clearSecretField();
      setSubmitting(true);
      setError(null);
      try {
        await onAnswer(prompt.request_id, "yes", false);
      } catch (err) {
        setError(sshErrorMessage(err, "confirmar la clave del servidor"));
        setSubmitting(false);
      }
      return;
    }

    const answer = inputValue;
    clearSecretField();
    setSubmitting(true);
    setError(null);
    try {
      await onAnswer(prompt.request_id, answer, false);
    } catch (err) {
      setError(sshErrorMessage(err, "enviar la respuesta a ssh"));
      setSubmitting(false);
    }
  }

  async function handleConfirmReplace() {
    if (!prompt || submitting) return;
    clearSecretField();
    setSubmitting(true);
    setError(null);
    try {
      await onAnswer(prompt.request_id, "replace", false);
    } catch (err) {
      setError(sshErrorMessage(err, "reemplazar la clave del servidor"));
      setSubmitting(false);
    }
  }

  async function handleSecondaryAction() {
    if (!prompt || submitting) return;
    if (isHostKeyChanged) {
      setError(null);
      setConfirmReplace(true);
      return;
    }
    await handleCancel();
  }

  const title = isHostKeyChanged
    ? `La clave de ${hostName} cambió`
    : isHostKeyNew
      ? `Conectar a ${hostName}`
      : prompt.kind === "Otp"
        ? `Código de verificación para ${hostName}`
        : prompt.kind === "Passphrase"
          ? `Frase de clave para ${hostName}`
          : `Conectar a ${hostName}`;

  return (
    <div
      className="pas-dialog-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) void handleCancel();
      }}
    >
      <form
        className={`pas-dialog-card pas-ssh-dialog${model.danger ? " is-danger" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ssh-prompt-title"
        onSubmit={(e) => void handlePrimaryAction(e)}
      >
        <div className="pas-ssh-dlg-head">
          {isHostKeyChanged ? (
            <ShieldWarning size={18} className="pas-ssh-dlg-ico is-danger" aria-hidden="true" />
          ) : isHostKeyNew ? (
            <Key size={18} className="pas-ssh-dlg-ico" aria-hidden="true" />
          ) : (
            <Lock size={18} className="pas-ssh-dlg-ico" aria-hidden="true" />
          )}
          <div className="pas-ssh-dlg-titles">
            <h4 id="ssh-prompt-title">{title}</h4>
            {hostMeta && <small className="pas-ssh-dlg-sub">{hostMeta}</small>}
          </div>
        </div>

        {host?.pre_connect && !isHostKeyChanged && (
          <div className="pas-ssh-pre-note">
            <span>Antes de conectar</span>
            <code>{host.pre_connect}</code>
          </div>
        )}

        {isHostKeyChanged ? (
          <>
            <p className="pas-ssh-dlg-body">
              La clave guardada no coincide con la que muestra el servidor ahora. Puede ser una
              reinstalación, o alguien en el medio. No sigas si no sabés por qué cambió.
            </p>
            {fingerprints.length > 0 ? (
              <div className="pas-ssh-fp">
                <span>{fingerprints.length > 1 ? "Huellas" : "Huella"}</span>
                <div className="pas-ssh-fp-list">
                  {fingerprints.map((fp) => (
                    <code key={fp}>{fp}</code>
                  ))}
                </div>
              </div>
            ) : (
              <pre className="pas-ssh-raw-prompt">{prompt.text.trim()}</pre>
            )}
          </>
        ) : isHostKeyNew ? (
          <>
            <p className="pas-ssh-dlg-body">
              Todavía no conocés este servidor. Revisá la huella antes de recordarla en{" "}
              <code>known_hosts</code>.
            </p>
            {fingerprints.length > 0 ? (
              <div className="pas-ssh-fp">
                <span>Huella</span>
                <div className="pas-ssh-fp-list">
                  {fingerprints.map((fp) => (
                    <code key={fp}>{fp}</code>
                  ))}
                </div>
              </div>
            ) : (
              <pre className="pas-ssh-raw-prompt">{prompt.text.trim()}</pre>
            )}
          </>
        ) : (
          <>
            <div className="pas-field">
              <label htmlFor="ssh-askpass-input">{prompt.text.trim()}</label>
              <div className="pas-ssh-secret-wrap">
                <input
                  id="ssh-askpass-input"
                  ref={inputRef}
                  className="pas-input pas-ssh-secret-input"
                  type={model.input === "secret" && !showSecret ? "password" : "text"}
                  inputMode={model.input === "code" ? "numeric" : undefined}
                  autoComplete={model.input === "code" ? "one-time-code" : "off"}
                  spellCheck={false}
                  value={inputValue}
                  onChange={(e) => setInputValue(e.target.value)}
                  disabled={submitting}
                />
                {model.input === "secret" && (
                  <button
                    type="button"
                    className="pas-icon-btn pas-ssh-eye"
                    aria-label={showSecret ? "Ocultar" : "Mostrar"}
                    onClick={() => setShowSecret((v) => !v)}
                  >
                    {showSecret ? (
                      <EyeSlash size={15} aria-hidden="true" />
                    ) : (
                      <Eye size={15} aria-hidden="true" />
                    )}
                  </button>
                )}
                <span className="pas-ssh-no-save">no se guarda</span>
              </div>
            </div>
            <p className="pas-field-hint">
              La pide el ssh de tu sistema; pas solo te muestra el cuadro. Si se corta y reconecta,
              te la vuelve a pedir. Con clave SSH no hace falta.
            </p>
          </>
        )}

        {error && (
          <p className="pas-field-error" role="alert">
            {error}
          </p>
        )}

        {isHostKeyChanged && confirmReplace ? (
          <HostKeyChangedConfirmActions
            hostName={hostName}
            submitting={submitting}
            backRef={backBtnRef}
            onBack={() => setConfirmReplace(false)}
            onConfirmReplace={() => void handleConfirmReplace()}
          />
        ) : (
          <div className="pas-dialog-actions">
            {isHostKeyChanged ? (
              <>
                <button
                  ref={secondaryBtnRef}
                  type="button"
                  className="pas-btn is-danger"
                  disabled={submitting}
                  onClick={() => void handleSecondaryAction()}
                >
                  {model.secondary}
                </button>
                <button
                  ref={primaryBtnRef}
                  type="submit"
                  className="pas-btn is-primary"
                  disabled={submitting}
                >
                  {model.primary}
                </button>
              </>
            ) : (
              <>
                <button
                  ref={secondaryBtnRef}
                  type="button"
                  className="pas-btn is-ghost"
                  disabled={submitting}
                  onClick={() => void handleSecondaryAction()}
                >
                  {model.secondary}
                </button>
                <button
                  ref={primaryBtnRef}
                  type="submit"
                  className="pas-btn is-primary"
                  disabled={submitting}
                >
                  {submitting ? "Enviando…" : model.primary}
                </button>
              </>
            )}
          </div>
        )}
      </form>
    </div>
  );
}
