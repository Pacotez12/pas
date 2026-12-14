import { useEffect, useRef, useState } from "react";
import { Coffee } from "@phosphor-icons/react";
import { StateIcon } from "./SessionStateIndicator";
import { AgentLogo } from "./AgentLogo";
import type { AccountInfo, PowerStatus, Quota, QuotaWindowPref } from "../api/pas";
import { es } from "../i18n/es";
import { rollDirection } from "../state/motion";
import { powerStatusTooltip } from "../state/power";
import { pickQuotaWindow, quotaWindowLevel, usedPercentOf } from "../state/quotaDisplay";
import { remoteQuotaAccountLabel } from "../state/ssh";

interface StatusBarProps {
  needsCount: number;
  workingCount: number;
  shortcutLabel?: string;
  onJumpNextWaiting: () => void;
  accounts?: AccountInfo[];
  quotasByAccountId?: ReadonlyMap<string, Quota | null>;
  hostNamesByAccountId?: ReadonlyMap<string, string>;
  onOpenAccounts?: () => void;
  showQuotas?: boolean;
  quotaWindow?: QuotaWindowPref;
  quotaWarnPercent?: number;
  powerStatus?: PowerStatus | null;
}

function RollingCount({ value }: { value: number }) {
  const previous = useRef(value);
  const [values, setValues] = useState<number[]>([value]);
  const [direction, setDirection] = useState<"up" | "down" | null>(null);
  const [reducedMotion, setReducedMotion] = useState(() =>
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);

  useEffect(() => {
    const prev = previous.current;
    if (prev === value) return;
    previous.current = value;
    if (reducedMotion) {
      setValues([value]);
      setDirection(null);
      return;
    }
    setDirection(rollDirection(prev, value));
    setValues([prev, value]);
    const timer = window.setTimeout(() => {
      setValues([value]);
      setDirection(null);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [reducedMotion, value]);

  return (
    <span className="pas-sb-num-stack">
      {/* Solo el valor nuevo: el viejo no se dibuja al lado (se veía "1⁰"). */}
      <span key={values[values.length - 1]} className={`pas-sb-num${direction ? ` is-roll-${direction}` : ""}`}>
        {values[values.length - 1]}
      </span>
    </span>
  );
}

export function StatusBar({
  needsCount,
  workingCount,
  shortcutLabel,
  onJumpNextWaiting,
  accounts = [],
  quotasByAccountId,
  hostNamesByAccountId,
  onOpenAccounts,
  showQuotas = false,
  quotaWindow = "justa",
  quotaWarnPercent = 80,
  powerStatus = null,
}: StatusBarProps) {
  const hasNeeds = needsCount > 0;
  const needsFull = es.statusBar.needsYouCount(needsCount);
  const workingFull = es.statusBar.workingCount(workingCount);
  const powerTooltip = powerStatus?.active ? powerStatusTooltip(powerStatus) : null;

  return (
    <footer className="pas-status-bar" data-testid="status-bar">
      <button
        type="button"
        className="pas-sb-status"
        disabled={!hasNeeds}
        onClick={onJumpNextWaiting}
        aria-label={needsFull}
        title={
          hasNeeds
            ? `${es.statusBar.jumpNextWaitingTitle}${shortcutLabel ? ` (${shortcutLabel})` : ""}`
            : needsFull
        }
      >
        {hasNeeds && <StateIcon state={{ state: "waiting" }} hasWorked />}
        <RollingCount value={needsCount} />
        <span className="pas-sb-label">{` ${es.statusBar.needsYouSuffix(needsCount)}`}</span>
        {hasNeeds && shortcutLabel && (
          <kbd className="pas-sb-kbd">{shortcutLabel}</kbd>
        )}
      </button>

      <span
        className="pas-sb-status"
        role="status"
        aria-label={workingFull}
        title={workingFull}
      >
        {workingCount > 0 && <StateIcon state={{ state: "running" }} hasWorked />}
        <RollingCount value={workingCount} />
        <span className="pas-sb-label">{` ${es.statusBar.workingSuffix}`}</span>
      </span>

      <span className="pas-spacer" />

      {powerTooltip && (
        <span className="pas-sb-power-wrap">
          <span
            className="pas-sb-power"
            tabIndex={0}
            aria-label={powerTooltip.text}
            aria-describedby="pas-sb-power-tip"
          >
            <Coffee size={14} aria-hidden="true" />
          </span>
          <span id="pas-sb-power-tip" className="pas-sb-power-tooltip" role="tooltip">
            <b>{powerTooltip.title}</b>
            <span>{powerTooltip.detail}</span>
          </span>
        </span>
      )}

      {showQuotas && accounts.length > 0 && (
        <div className="pas-sb-quotas" aria-label="Cuotas en barra de estado">
          {accounts.map((account) => {
            const quota = quotasByAccountId?.get(account.id);
            const picked = pickQuotaWindow(quota, quotaWindow);
            const pct = picked ? usedPercentOf(picked.window) : null;
            const level = pct !== null ? quotaWindowLevel(pct, quotaWarnPercent) : "normal";
            const levelClass = level === "err" ? "is-err" : level === "warn" ? "is-warn" : "";
            const winLabel = picked ? (picked.kind === "5h" ? "5 h" : "7 d") : null;
            const logoAgent = account.agent === "agy" ? "antigravity" : account.agent;
            const hostName = hostNamesByAccountId?.get(account.id);
            const accLabel = hostName
              ? remoteQuotaAccountLabel(account.agent, hostName)
              : account.name;
            return (
              <button
                key={account.id}
                type="button"
                className="pas-sb-quota-item"
                onClick={onOpenAccounts}
                aria-label={
                  pct !== null && winLabel
                    ? `${accLabel}: ${pct} % (${winLabel})`
                    : `${accLabel}: ${es.quota.noData}`
                }
              >
                <AgentLogo agent={logoAgent} size={12} />
                {hostName && <span className="pas-sb-quota-host">{accLabel}</span>}
                <b className={levelClass}>{pct !== null ? `${pct} %` : "—"}</b>
                {winLabel && <i className="pas-sb-quota-win">{winLabel}</i>}
              </button>
            );
          })}
        </div>
      )}
    </footer>
  );
}
