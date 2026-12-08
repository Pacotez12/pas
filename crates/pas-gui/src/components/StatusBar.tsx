import { useEffect, useRef, useState } from "react";
import { StateIcon } from "./SessionStateIndicator";
import type { AccountInfo, Quota } from "../api/pas";
import { es } from "../i18n/es";
import { rollDirection } from "../state/motion";

interface StatusBarProps {
  needsCount: number;
  workingCount: number;
  shortcutLabel?: string;
  onJumpNextWaiting: () => void;
  accounts?: AccountInfo[];
  quotasByAccountId?: ReadonlyMap<string, Quota | null>;
  onOpenAccounts?: () => void;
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
  onOpenAccounts,
}: StatusBarProps) {
  const hasNeeds = needsCount > 0;
  const needsFull = es.statusBar.needsYouCount(needsCount);
  const workingFull = es.statusBar.workingCount(workingCount);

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

    </footer>
  );
}
