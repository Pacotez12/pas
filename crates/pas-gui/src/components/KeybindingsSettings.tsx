import { useEffect, useState } from "react";
import { ArrowCounterClockwise, MagnifyingGlass, X } from "@phosphor-icons/react";
import {
  applyBinding,
  bindingFromKeyboardEvent,
  bindingsEqual,
  DEFAULT_ACTIONS,
  findConflict,
  formatBindingParts,
  formatBindingText,
  isReservedBinding,
  resetBinding,
  serializeKeybindingsDiff,
  type KeyBinding,
} from "../state/keybindings";
import { SettingsHeader } from "./PageChrome";

interface KeybindingsSettingsProps {
  bindings: Record<string, KeyBinding | null>;
  warning: string | null;
  onSaveBindings: (next: Record<string, KeyBinding | null>) => Promise<void>;
}

export function KeybindingsSettings({
  bindings,
  warning,
  onSaveBindings,
}: KeybindingsSettingsProps) {
  const [query, setQuery] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [pendingBinding, setPendingBinding] = useState<KeyBinding | null>(null);
  const [reservedErr, setReservedErr] = useState<string | null>(null);

  const conflictAction =
    editingId && pendingBinding
      ? findConflict(bindings, editingId, pendingBinding)
      : null;

  useEffect(() => {
    if (!editingId) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      ev.preventDefault();
      ev.stopPropagation();

      if (ev.key === "Escape") {
        setEditingId(null);
        setPendingBinding(null);
        setReservedErr(null);
        return;
      }

      if (ev.key === "Enter" && pendingBinding) {
        const next = applyBinding(bindings, editingId, pendingBinding, true);
        setEditingId(null);
        setPendingBinding(null);
        setReservedErr(null);
        void onSaveBindings(next);
        return;
      }

      const candidate = bindingFromKeyboardEvent(ev);
      if (!candidate) return;

      const reservedMsg = isReservedBinding(candidate);
      if (reservedMsg) {
        setReservedErr(reservedMsg);
        setPendingBinding(null);
        return;
      }

      setReservedErr(null);
      setPendingBinding(candidate);
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [editingId, pendingBinding, bindings, onSaveBindings]);

  const normalizedQuery = query.trim().toLowerCase();
  const filteredActions = DEFAULT_ACTIONS.filter((act) => {
    if (!normalizedQuery) return true;
    const bindingStr = formatBindingText(bindings[act.id]).toLowerCase();
    return (
      act.label.toLowerCase().includes(normalizedQuery) ||
      (act.description?.toLowerCase().includes(normalizedQuery) ?? false) ||
      bindingStr.includes(normalizedQuery)
    );
  });

  void serializeKeybindingsDiff;

  return (
    <div className="pas-set-col">
      <SettingsHeader title="Atajos" />
      <label className="pas-set-srch">
        <MagnifyingGlass size={16} aria-hidden="true" />
        <input
          type="text"
          value={query}
          placeholder="Buscar acción o tecla"
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>

      {warning && (
        <div className="pas-set-warn" role="status">
          <span className="pas-dot is-need is-wait" aria-hidden="true" />
          <span>{warning}</span>
        </div>
      )}

      <div className="pas-set-pan">
        {filteredActions.map((act) => {
          const isEditing = editingId === act.id;
          const activeBinding = isEditing
            ? pendingBinding ?? bindings[act.id]
            : bindings[act.id];
          const parts = formatBindingParts(activeBinding);
          const isDefault = bindingsEqual(bindings[act.id], act.defaultBinding);

          return (
            <div key={act.id}>
              <div className={`pas-set-kr${isEditing && (conflictAction || reservedErr) ? " is-bad" : ""}`}>
                <span>
                  {act.label}
                  {isEditing ? (
                    <small>ahora mismo: apretá las teclas nuevas</small>
                  ) : act.description ? (
                    <small>{act.description}</small>
                  ) : null}
                </span>

                <button
                  type="button"
                  className={`pas-set-keys${isEditing ? " is-rec" : ""}`}
                  aria-label={`Cambiar atajo de ${act.label}`}
                  onClick={() => {
                    setEditingId(act.id);
                    setPendingBinding(null);
                    setReservedErr(null);
                  }}
                >
                  {parts.length > 0 ? (
                    parts.map((p, idx) => <kbd key={idx}>{p}</kbd>)
                  ) : (
                    <span className="pas-set-unbound">Sin atajo</span>
                  )}
                </button>

                {isEditing ? (
                  <button
                    type="button"
                    className="pas-icon-button"
                    aria-label="Cancelar edición de atajo"
                    onClick={() => {
                      setEditingId(null);
                      setPendingBinding(null);
                      setReservedErr(null);
                    }}
                  >
                    <X size={16} />
                  </button>
                ) : !isDefault ? (
                  <button
                    type="button"
                    className="pas-icon-button"
                    title="Restaurar atajo de fábrica"
                    aria-label={`Restaurar atajo de ${act.label}`}
                    onClick={() => void onSaveBindings(resetBinding(bindings, act.id))}
                  >
                    <ArrowCounterClockwise size={16} />
                  </button>
                ) : (
                  <span />
                )}
              </div>

              {isEditing && reservedErr && (
                <div className="pas-set-warn" role="alert">
                  <span className="pas-dot is-need is-wait" aria-hidden="true" />
                  <span>{reservedErr}</span>
                </div>
              )}

              {isEditing && conflictAction && pendingBinding && (
                <div className="pas-set-warn" role="status">
                  <span className="pas-dot is-need is-wait" aria-hidden="true" />
                  <span>
                    {formatBindingText(pendingBinding)} ya es &ldquo;{conflictAction.label}&rdquo;. Si lo guardás, &ldquo;{conflictAction.label}&rdquo; queda sin atajo. <b>Enter</b> guarda igual, <b>Esc</b> cancela.
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="pas-set-hint">
        Se guardan en <code>~/.config/pas/keybindings.json</code>. Las teclas que el sistema o la terminal ya usan (Ctrl+C, Ctrl+D, Ctrl+Z) no se pueden tomar.
      </div>
    </div>
  );
}
