import { ArrowUp, Clock, Share, Square } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { es } from "../i18n/es";
import { scheduleOptions, type ScheduleOption } from "../state/scheduled";

export function SendMenu({
  disabled = false,
  isRunning = false,
  cancelling = false,
  cancelDisabled = false,
  quotaOut = false,
  quotaResetsAt = null,
  quotaAccountId = null,
  morning = "08:30",
  onSend,
  onCancel,
  onSchedule,
  onSendTo,
}: {
  disabled?: boolean;
  isRunning?: boolean;
  cancelling?: boolean;
  cancelDisabled?: boolean;
  quotaOut?: boolean;
  quotaResetsAt?: number | null;
  quotaAccountId?: string | null;
  morning?: string;
  onSend: () => void;
  onCancel?: () => void;
  onSchedule: (at: number | undefined, option?: ScheduleOption) => void;
  onSendTo: () => void;
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="pas-chat-send-wrap" onMouseDown={(event) => event.stopPropagation()}>
      <button
        type="button"
        className="pas-chat-send-opts"
        aria-label={es.chat.sendOptions}
        title={es.chat.sendOptions}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Clock size={15} aria-hidden="true" />
      </button>
      {isRunning ? (
        <button
          type="button"
          className="pas-chat-stop"
          title={cancelling ? es.chat.cancelling : es.chat.cancel}
          aria-label={cancelling ? es.chat.cancelling : es.chat.cancel}
          disabled={cancelDisabled}
          onClick={onCancel}
        >
          <Square size={11} weight="fill" aria-hidden="true" />
        </button>
      ) : (
        <button
          type="button"
          className="pas-chat-send"
          aria-label={es.chat.send}
          title={es.chat.send}
          disabled={disabled}
          onClick={onSend}
        >
          <ArrowUp size={15} weight="bold" aria-hidden="true" />
        </button>
      )}
      {open && (
        <div className="pas-send-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            className="pas-send-mi"
            onClick={() => {
              setOpen(false);
              onSendTo();
            }}
          >
            <Share size={16} aria-hidden="true" />
            <span>{es.chat.sendTo}</span>
          </button>
          <div className="pas-menu-sep" />
          {scheduleOptions(new Date(), morning, quotaOut, {
            resetsAt: quotaResetsAt,
            accountId: quotaAccountId,
          }).map((option) => (
            <button
              key={option.label}
              type="button"
              role="menuitem"
              className="pas-send-mi"
              onClick={() => {
                setOpen(false);
                onSchedule(option.at, option);
              }}
            >
              <Clock size={16} aria-hidden="true" />
              <span>{option.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
