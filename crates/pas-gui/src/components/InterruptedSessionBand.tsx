import type { ReactNode } from "react";
import { es } from "../i18n/es";

interface InterruptedSessionBandProps {
  historyTruncated?: boolean;
  actionLabel: string;
  onAction: () => void;
  onClose?: () => void;
  children?: ReactNode;
}

export function InterruptedSessionBand({
  historyTruncated,
  actionLabel,
  onAction,
  onClose,
  children,
}: InterruptedSessionBandProps) {
  return (
    <div className="pas-interrupted-band" data-testid="interrupted-band" role="status">
      <div className="pas-interrupted-copy">
        <b>{es.pane.interruptedMessage}</b>
        <span>{es.pane.interruptedDetail}{historyTruncated ? " Historial recortado." : ""}</span>
      </div>
      {onClose && (
        <button type="button" className="pas-btn pas-btn-sm is-ghost" onClick={onClose}>
          {es.pane.closeExited}
        </button>
      )}
      <button type="button" className="pas-btn pas-btn-sm is-primary" onClick={onAction}>
        {actionLabel}
      </button>
      {children}
    </div>
  );
}
