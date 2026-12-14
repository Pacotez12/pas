import {
  CaretDown,
  Check,
  ListChecks,
  PencilSimple,
  ShieldCheck,
  User,
  Warning,
} from "@phosphor-icons/react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import type {
  AccountInfo,
  ChatModelInfo,
  ChatModesInfo,
} from "../api/pas";
import { es } from "../i18n/es";
import {
  currentModelName,
  effortLabel,
  formatModelChipLabel,
  modelLogoKind,
  modeDescription,
  modeLabel,
  modeTone,
} from "../state/chatOptions";
import { AgentLogo, type AgentLogoKind } from "./AgentLogo";
import "./composerChips.css";

interface MenuPos {
  left: number;
  top: number;
  width: number;
}

function useComposerMenu(
  open: boolean,
  onClose: () => void,
  anchorRef: RefObject<HTMLElement | null>,
  menuRef: RefObject<HTMLDivElement | null>,
): MenuPos {
  const [pos, setPos] = useState<MenuPos>({ left: 8, top: 8, width: 300 });

  useLayoutEffect(() => {
    if (!open) return;

    const update = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(300, Math.max(200, vw - 16));
      const rect = anchor.getBoundingClientRect();
      const menuRect = menuRef.current?.getBoundingClientRect();
      const menuHeight = menuRect?.height ?? 260;
      const left = Math.max(8, Math.min(rect.left, vw - width - 8));
      const desiredTop = rect.top - menuHeight - 8;
      const top = Math.max(8, Math.min(desiredTop, vh - menuHeight - 8));
      setPos({ left, top, width });
    };

    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [open, anchorRef, menuRef]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        (target && anchorRef.current?.contains(target)) ||
        (target && menuRef.current?.contains(target))
      ) {
        return;
      }
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, onClose, anchorRef, menuRef]);

  return pos;
}

function ModeIcon({ id }: { id: string }) {
  switch (id) {
    case "acceptEdits":
      return <PencilSimple size={16} aria-hidden="true" />;
    case "plan":
      return <ListChecks size={16} aria-hidden="true" />;
    case "bypassPermissions":
      return <Warning size={16} aria-hidden="true" />;
    default:
      return <ShieldCheck size={16} aria-hidden="true" />;
  }
}

export function ChatModelChip({
  model,
  effort,
  account,
  agentLogoKind,
  fallbackLabel,
  disabled = false,
  onSelectModel,
  onSelectEffort,
  onNewSessionWithOtherAccount,
}: {
  model: ChatModelInfo | null | undefined;
  effort?: ChatModelInfo | null;
  account?: AccountInfo;
  agentLogoKind: AgentLogoKind;
  fallbackLabel: string;
  disabled?: boolean;
  onSelectModel: (value: string) => void;
  onSelectEffort?: (configId: string, value: string) => void;
  onNewSessionWithOtherAccount: () => void;
}) {
  const [open, setOpen] = useState(false);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const pos = useComposerMenu(open, () => setOpen(false), chipRef, menuRef);

  if (!model || model.options.length === 0) {
    return (
      <span className="pas-chat-chip" data-testid="chat-model-chip">
        <span className="pas-chat-logo-wrap is-sm">
          <AgentLogo agent={agentLogoKind} size={16} />
        </span>
        <span>{fallbackLabel}</span>
      </span>
    );
  }

  const label = formatModelChipLabel({ model, effort }, account?.name, fallbackLabel);
  const chipLogo = modelLogoKind(model.current, currentModelName(model), agentLogoKind);

  return (
    <>
      <button
        ref={chipRef}
        type="button"
        data-testid="chat-model-chip"
        className={`pas-chat-chip is-interactive${open ? " is-open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="pas-chat-logo-wrap is-sm">
          <AgentLogo agent={chipLogo} size={16} />
        </span>
        <span>{label}</span>
        <CaretDown size={11} className="pas-chat-chip-caret" aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="pas-menu pas-composer-menu"
            role="menu"
            data-testid="chat-model-menu"
            style={{ left: pos.left, top: pos.top, width: pos.width }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="pas-composer-menu-head">{es.chat.modelMenuTitle}</div>
            {model.options.map((opt) => {
              const selected = opt.value === model.current;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  className={`pas-composer-menu-opt${selected ? " is-selected" : ""}`}
                  onClick={() => {
                    setOpen(false);
                    if (!selected) {
                      onSelectModel(opt.value);
                    }
                  }}
                >
                  <span className="pas-composer-menu-ic">
                    <AgentLogo agent={modelLogoKind(opt.value, opt.name, agentLogoKind)} size={16} />
                  </span>
                  <span className="pas-composer-menu-text">
                    <b>{opt.name}</b>
                    {opt.description && <small>{opt.description}</small>}
                  </span>
                  {selected && (
                    <Check
                      size={14}
                      weight="bold"
                      className="pas-composer-menu-ck"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
            {effort && effort.options.length > 0 && (
              <>
                <div className="pas-menu-sep" />
                <div className="pas-composer-menu-head" id="chat-effort-head">
                  {es.chat.effortMenuTitle}
                </div>
                <div
                  className="pas-seg-ctrl pas-composer-menu-seg"
                  role="group"
                  aria-labelledby="chat-effort-head"
                  data-testid="chat-effort-options"
                >
                  {effort.options.map((opt) => {
                    const selected = opt.value === effort.current;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="menuitemradio"
                        aria-checked={selected}
                        className={`pas-seg-opt${selected ? " is-selected" : ""}`}
                        onClick={() => {
                          setOpen(false);
                          if (!selected) {
                            onSelectEffort?.(effort.config_id, opt.value);
                          }
                        }}
                      >
                        {effortLabel(opt.value, opt.name)}
                      </button>
                    );
                  })}
                </div>
              </>
            )}
            <div className="pas-menu-sep" />
            <div className="pas-composer-menu-acct">
              <span
                className="pas-composer-menu-dot"
                style={account?.color ? { background: account.color } : undefined}
              />
              <span>
                {account
                  ? es.chat.accountLockedNote(account.name)
                  : es.chat.systemAccountLockedNote}
              </span>
            </div>
            <button
              type="button"
              role="menuitem"
              className="pas-composer-menu-opt"
              onClick={() => {
                setOpen(false);
                onNewSessionWithOtherAccount();
              }}
            >
              <span className="pas-composer-menu-ic">
                <User size={15} aria-hidden="true" />
              </span>
              <span className="pas-composer-menu-text">
                <b>{es.chat.newSessionWithOtherAccount}</b>
              </span>
            </button>
          </div>,
          document.body,
        )}
    </>
  );
}

export function ChatModeChip({
  modes,
  disabled = false,
  onSelectMode,
}: {
  modes: ChatModesInfo | null | undefined;
  disabled?: boolean;
  onSelectMode: (modeId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const pos = useComposerMenu(open, () => setOpen(false), chipRef, menuRef);

  if (!modes || modes.available.length === 0) {
    return (
      <span className="pas-chat-chip is-perm" data-testid="chat-mode-chip">
        <ShieldCheck size={16} aria-hidden="true" />
        <span>{es.chat.askPermissionChip}</span>
      </span>
    );
  }

  const currentOpt = modes.available.find((m) => m.id === modes.current);
  const label = modeLabel(modes.current, currentOpt?.name);
  const tone = modeTone(modes.current);

  return (
    <>
      <button
        ref={chipRef}
        type="button"
        data-testid="chat-mode-chip"
        data-mode={modes.current}
        className={`pas-chat-chip is-perm is-interactive is-tone-${tone}${open ? " is-open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
      >
        <ModeIcon id={modes.current} />
        <span>{label}</span>
        <CaretDown size={11} className="pas-chat-chip-caret" aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="pas-menu pas-composer-menu"
            role="menu"
            data-testid="chat-mode-menu"
            style={{ left: pos.left, top: pos.top, width: pos.width }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="pas-composer-menu-head">{es.chat.modeMenuTitle}</div>
            {modes.available.map((m) => {
              const selected = m.id === modes.current;
              const desc = modeDescription(m.id, m.description);
              const isDanger = m.id === "bypassPermissions";
              return (
                <button
                  key={m.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  className={`pas-composer-menu-opt${selected ? " is-selected" : ""}${isDanger ? " is-danger-ic" : ""}`}
                  onClick={() => {
                    setOpen(false);
                    if (!selected) {
                      onSelectMode(m.id);
                    }
                  }}
                >
                  <span className="pas-composer-menu-ic">
                    <ModeIcon id={m.id} />
                  </span>
                  <span className="pas-composer-menu-text">
                    <b>{modeLabel(m.id, m.name)}</b>
                    {desc && <small>{desc}</small>}
                  </span>
                  {selected && (
                    <kbd className="pas-composer-menu-kbd">{es.chat.shiftTabShortcut}</kbd>
                  )}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
