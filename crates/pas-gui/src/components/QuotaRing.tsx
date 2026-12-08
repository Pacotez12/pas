import type { ReactNode } from "react";
import type { Quota } from "../api/pas";
import { quotaRing } from "../state/sidebar";

interface QuotaRingProps {
  quota: Quota | null | undefined;
  className?: string;
  stale?: boolean;
  title?: string;
  strokeWidth?: number;
  children?: ReactNode;
}

const CIRC = 2 * Math.PI * 14;

/** Circular quota indicator: gray (<80%), pink (80-99%), red (100%). */
export function QuotaRing({
  quota,
  className = "pas-qring-svg",
  stale = false,
  title,
  strokeWidth = 4,
  children,
}: QuotaRingProps) {
  const ring = quotaRing(quota, 80);
  const dash = ring.percent !== null ? (ring.percent / 100) * CIRC : 0;
  const stroke =
    ring.level === "err"
      ? "var(--err)"
      : ring.level === "warn"
        ? "var(--need)"
        : "var(--mu)";

  return (
    <span
      className={className}
      title={title}
      style={stale ? { opacity: 0.45, display: "inline-flex" } : { display: "inline-flex" }}
    >
      <svg viewBox="0 0 36 36" width="100%" height="100%" aria-hidden="true">
      <circle
        cx="18"
        cy="18"
        r="14"
        fill="none"
        stroke="var(--surf2)"
        strokeWidth={strokeWidth}
        strokeDasharray={ring.level === "none" ? "3 4" : undefined}
      />
      {ring.level !== "none" && ring.percent !== null && (
        <circle
          cx="18"
          cy="18"
          r="14"
          fill="none"
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={`${dash.toFixed(1)} ${CIRC.toFixed(1)}`}
          transform="rotate(-90 18 18)"
        />
      )}
      </svg>
      {children}
    </span>
  );
}
