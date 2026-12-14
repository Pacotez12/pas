import { useEffect, useState } from "react";
import { ArrowsLeftRight, Check, Clock, Warning, X } from "@phosphor-icons/react";
import type {
  AccountInfo,
  AccountSwitchDone,
  AccountSwitchFailed,
  AccountSwitchPending,
  Quota,
  SessionInfo,
} from "../api/pas";
import { es } from "../i18n/es";
import { resolveQuotaBandState } from "../state/accountSwitch";

interface QuotaSwitchBandProps {
  session?: Pick<SessionInfo, "id" | "account_id" | "command" | "quota_out" | "next_account">;
  accounts: readonly AccountInfo[];
  quotasByAccountId?: ReadonlyMap<string, Quota | null>;
  autoSwitchEnabled: boolean;
  pending?: AccountSwitchPending | null;
  done?: AccountSwitchDone | null;
  failed?: AccountSwitchFailed | null;
  switching?: boolean;
  nowMs?: number;
  onSwitchAccount: (accountId: string) => void;
  onCancelAutoSwitch: () => void;
  onSchedule: () => void;
  onDismissDone: () => void;
}

export function QuotaSwitchBand({
  session,
  accounts,
  quotasByAccountId,
  autoSwitchEnabled,
  pending,
  done,
  failed,
  switching = false,
  nowMs: nowMsProp,
  onSwitchAccount,
  onCancelAutoSwitch,
  onSchedule,
  onDismissDone,
}: QuotaSwitchBandProps) {
  const [tickMs, setTickMs] = useState(() => nowMsProp ?? Date.now());

  useEffect(() => {
    if (nowMsProp !== undefined || !pending) return;
    setTickMs(Date.now());
    const id = window.setInterval(() => {
      setTickMs(Date.now());
    }, 250);
    return () => window.clearInterval(id);
  }, [nowMsProp, pending]);

  const effectiveNowMs = nowMsProp ?? tickMs;
  const band = resolveQuotaBandState({
    session,
    accounts,
    quotasByAccountId,
    autoSwitchEnabled,
    pending,
    done,
    failed,
    nowMs: effectiveNowMs,
  });

  if (band.kind === "hidden") return null;

  if (band.kind === "manual_available") {
    const text = band.resetLabel
      ? es.quotaBand.manualWithReset(band.currentAccountLabel, band.resetLabel)
      : es.quotaBand.manualNoReset(band.currentAccountLabel);
    return (
      <div className="pas-quota-band" role="status">
        <Clock size={16} className="pas-quota-band-ico is-warn" aria-hidden="true" />
        <span className="pas-quota-band-msg">{text}</span>
        <div className="pas-quota-band-acts">
          <button
            type="button"
            className="pas-btn pas-btn-sm is-primary"
            disabled={switching}
            onClick={() => onSwitchAccount(band.nextAccountId)}
          >
            <ArrowsLeftRight size={14} aria-hidden="true" />
            <span>{switching ? es.quotaBand.switching : es.quotaBand.switchWith(band.nextAccountLabel)}</span>
          </button>
          <button
            type="button"
            className="pas-btn pas-btn-sm"
            disabled={switching}
            onClick={onSchedule}
          >
            {es.quotaBand.schedule}
          </button>
        </div>
      </div>
    );
  }

  if (band.kind === "auto_pending") {
    return (
      <div className="pas-quota-band" role="status">
        <ArrowsLeftRight size={16} className="pas-quota-band-ico is-warn" aria-hidden="true" />
        <span className="pas-quota-band-msg">
          {es.quotaBand.autoPending(
            band.currentAccountLabel,
            band.nextAccountLabel,
            band.remainingSeconds,
          )}
        </span>
        <div className="pas-quota-band-acts">
          <button type="button" className="pas-btn pas-btn-sm" onClick={onCancelAutoSwitch}>
            {es.quotaBand.cancel}
          </button>
        </div>
      </div>
    );
  }

  if (band.kind === "done") {
    return (
      <div className="pas-quota-band" role="status">
        <Check size={16} className="pas-quota-band-ico is-ok" aria-hidden="true" />
        <span className="pas-quota-band-msg">{es.quotaBand.done(band.accountLabel)}</span>
        <div className="pas-quota-band-acts">
          <button
            type="button"
            className="pas-btn pas-btn-sm is-ghost"
            aria-label={es.quotaBand.dismiss}
            onClick={onDismissDone}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  if (band.kind === "failed") {
    return (
      <div className="pas-quota-band" role="status">
        <Warning size={16} className="pas-quota-band-ico is-err" aria-hidden="true" />
        <span className="pas-quota-band-msg">{band.reason}</span>
        <div className="pas-quota-band-acts">
          {band.nextAccountId && (
            <button
              type="button"
              className="pas-btn pas-btn-sm is-primary"
              disabled={switching}
              onClick={() => onSwitchAccount(band.nextAccountId!)}
            >
              {switching ? es.quotaBand.switching : es.quotaBand.retry}
            </button>
          )}
          <button
            type="button"
            className="pas-btn pas-btn-sm"
            disabled={switching}
            onClick={onSchedule}
          >
            {es.quotaBand.schedule}
          </button>
        </div>
      </div>
    );
  }

  const exhaustedText = band.resetLabel
    ? es.quotaBand.allExhaustedWithReset(band.agentLabel, band.resetLabel)
    : es.quotaBand.allExhaustedNoReset(band.agentLabel);

  return (
    <div className="pas-quota-band" role="status">
      <Clock size={16} className="pas-quota-band-ico is-warn" aria-hidden="true" />
      <span className="pas-quota-band-msg">{exhaustedText}</span>
      <div className="pas-quota-band-acts">
        <button type="button" className="pas-btn pas-btn-sm is-primary" onClick={onSchedule}>
          {es.quotaBand.schedule}
        </button>
      </div>
    </div>
  );
}
