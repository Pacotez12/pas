import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { AccountInfo, AgentKind, Quota, QuotaWindow, QuotaWindowPref } from "../api/pas";
import { es } from "../i18n/es";
import {
  buildQuotaCutoffNotice,
  formatUpdatedAgo,
  formatWindowReset,
  isQuotaOverThreshold,
  pickQuotaWindow,
  usedPercentOf,
} from "../state/quotaDisplay";
import { AgentLogo } from "./AgentLogo";

const AGENT_RING_COLOR: Record<AgentKind, string> = {
  claude: "#e8673a",
  codex: "#3ddc84",
  agy: "#f2d23c",
};

const AGENT_DISPLAY_NAME: Record<AgentKind, string> = {
  claude: "Claude",
  codex: "Codex",
  agy: "agy",
};

const RING_RADIUS = 17;
const RING_CIRC = 2 * Math.PI * RING_RADIUS;
const EDGE_TOP_PAD = 42;
const EDGE_RING_HEIGHT = 56;
const EDGE_RING_GAP = 16;

function capitalizeFirst(value: string): string {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function edgeContourForHeight(height: number): string {
  const curve = 58;
  const midStart = curve;
  const midEnd = Math.max(curve, height - curve);
  return `M70.5 0 C70.5 18 56 26 40 28 Q10 31 10 ${midStart} V${midEnd} Q10 ${height - 31} 40 ${height - 28} C56 ${height - 26} 70.5 ${height - 18} 70.5 ${height}`;
}

function ringAriaLabel(
  account: AccountInfo,
  picked: { kind: "5h" | "7d"; window: QuotaWindow } | null,
): string {
  const agent = AGENT_DISPLAY_NAME[account.agent];
  if (!picked) {
    return `${agent} · ${account.name}: ${es.quota.noDataYet}`;
  }
  const pct = usedPercentOf(picked.window);
  const winLabel = picked.kind === "5h" ? es.quota.fiveHour : es.quota.sevenDaysShort;
  return `${agent} · ${account.name}: ${pct} % usado en ${winLabel}`;
}

export interface QuotaEdgePopoverProps {
  account: AccountInfo;
  quota: Quota | null | undefined;
  quotaWarnPercent: number;
  refreshing?: boolean;
  nowMs?: number;
  top?: number;
  arrowTop?: number;
  onRefreshQuotas?: () => Promise<unknown> | void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}

export function QuotaEdgePopover({
  account,
  quota,
  quotaWarnPercent,
  refreshing = false,
  nowMs = Date.now(),
  top,
  arrowTop = 38,
  onRefreshQuotas,
  onMouseEnter,
  onMouseLeave,
}: QuotaEdgePopoverProps) {
  const logoAgent = account.agent === "agy" ? "antigravity" : account.agent;
  const agentName = AGENT_DISPLAY_NAME[account.agent];
  const title = `Uso de ${agentName} · ${account.name}`;
  const updatedRaw = refreshing && account.agent !== "codex"
    ? es.quota.updatingInline
    : formatUpdatedAgo(quota?.updated_at, nowMs, account.agent);
  const updatedText = updatedRaw ? capitalizeFirst(updatedRaw) : es.quota.noDataYetTitle;
  const cutoffNotice = quota
    ? buildQuotaCutoffNotice(quota, {
        threshold: quotaWarnPercent,
        nowMs,
        agent: account.agent,
      })
    : null;

  const style: CSSProperties = {
    ...(typeof top === "number" ? { top: `${top}px` } : {}),
    ["--pas-qedge-arrow-top" as string]: `${arrowTop}px`,
  };

  function renderWindowBlock(
    label: string,
    win: QuotaWindow | null | undefined,
    includeDate: boolean,
  ) {
    const pct = win ? usedPercentOf(win) : null;
    const isHot = pct !== null && isQuotaOverThreshold(pct, quotaWarnPercent);
    const barColor = isHot ? "var(--need)" : AGENT_RING_COLOR[account.agent];
    const resetText = win ? formatWindowReset(win.resets_at, nowMs, includeDate) : es.quota.noData;

    return (
      <div className="pas-qedge-pop-win">
        <div className="pas-qedge-pop-row">
          <span>{label}</span>
          <span>{resetText || es.quota.noData}</span>
        </div>
        <div className="pas-qedge-pop-bar">
          <i
            style={{
              width: `${pct ?? 0}%`,
              background: pct !== null ? barColor : "transparent",
            }}
          />
        </div>
        <div className={`pas-qedge-pop-used${isHot ? " is-hot" : ""}`}>
          {pct !== null ? `${pct} % usado` : es.quota.noDataYet}
        </div>
      </div>
    );
  }

  return (
    <div
      className="pas-qedge-pop"
      role="dialog"
      aria-label={title}
      style={style}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <div className="pas-qedge-pop-hd">
        <AgentLogo agent={logoAgent} size={16} />
        <span>{title}</span>
      </div>

      {renderWindowBlock(es.quota.fiveHour, quota?.five_h, false)}
      {renderWindowBlock(es.quota.sevenDaysShort, quota?.week, true)}

      {cutoffNotice && (
        <div className="pas-qedge-cutoff" role="note">
          <b>{cutoffNotice.title}</b>
          {cutoffNotice.detail && <span>{cutoffNotice.detail}</span>}
        </div>
      )}

      <div className="pas-qedge-pop-ft">
        <span>{updatedText}</span>
        {onRefreshQuotas && (
          <button
            type="button"
            className="pas-qedge-refresh"
            disabled={refreshing}
            onClick={() => void onRefreshQuotas()}
          >
            {refreshing ? es.quota.refreshingNow : "Actualizar"}
          </button>
        )}
      </div>
    </div>
  );
}

export interface QuotaEdgeRailProps {
  accounts: AccountInfo[];
  quotasByAccountId: ReadonlyMap<string, Quota | null>;
  quotaWindow?: QuotaWindowPref;
  quotaWarnPercent?: number;
  refreshing?: boolean;
  nowMs?: number;
  onRefreshQuotas?: () => Promise<unknown> | void;
}

export function QuotaEdgeRail({
  accounts,
  quotasByAccountId,
  quotaWindow = "justa",
  quotaWarnPercent = 80,
  refreshing = false,
  nowMs,
  onRefreshQuotas,
}: QuotaEdgeRailProps) {
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null);
  const railRef = useRef<HTMLElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  function cancelClose() {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }

  function scheduleClose() {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      setActiveAccountId(null);
      closeTimerRef.current = null;
    }, 140);
  }

  useEffect(() => {
    if (!activeAccountId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        cancelClose();
        setActiveAccountId(null);
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (target && railRef.current?.contains(target)) return;
      cancelClose();
      setActiveAccountId(null);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onPointerDown);
    };
  }, [activeAccountId]);

  useEffect(() => () => cancelClose(), []);

  if (accounts.length === 0) return null;

  const totalHeight =
    EDGE_TOP_PAD * 2 +
    accounts.length * EDGE_RING_HEIGHT +
    Math.max(0, accounts.length - 1) * EDGE_RING_GAP;
  const activeIndex = activeAccountId
    ? accounts.findIndex((account) => account.id === activeAccountId)
    : -1;
  const activeAccount = activeIndex >= 0 ? accounts[activeIndex] : null;
  const ringCenterY =
    activeIndex >= 0
      ? EDGE_TOP_PAD + activeIndex * (EDGE_RING_HEIGHT + EDGE_RING_GAP) + 20
      : 48;
  const popTop = Math.max(8, ringCenterY - 40);
  const arrowTop = Math.max(18, ringCenterY - popTop - 7);

  const contour = edgeContourForHeight(totalHeight);

  return (
    <aside
      ref={railRef}
      className="pas-qedge"
      role="region"
      aria-label="Cuotas de cuentas"
      style={{ height: `${totalHeight}px` }}
      onBlur={(e) => {
        const next = e.relatedTarget as Node | null;
        if (next && railRef.current?.contains(next)) return;
        scheduleClose();
      }}
    >
      <svg
        className="pas-qedge-shape"
        viewBox={`0 0 70 ${totalHeight}`}
        width="70"
        height={totalHeight}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path
          d={`${contour} Z`}
          fill="var(--side)"
          stroke="none"
        />
        <path
          d={contour}
          fill="none"
          stroke="var(--line)"
          strokeWidth="1"
        />
      </svg>

      <div className="pas-qedge-rings" style={{ top: `${EDGE_TOP_PAD}px` }}>
        {accounts.map((account) => {
          const quota = quotasByAccountId.get(account.id);
          const picked = pickQuotaWindow(quota, quotaWindow);
          const pct = picked ? usedPercentOf(picked.window) : null;
          const isHot = pct !== null && isQuotaOverThreshold(pct, quotaWarnPercent);
          const stroke = isHot ? "var(--need)" : AGENT_RING_COLOR[account.agent];
          const dash = pct !== null ? (pct / 100) * RING_CIRC : 0;
          const logoAgent = account.agent === "agy" ? "antigravity" : account.agent;
          const isOpen = activeAccountId === account.id;

          return (
            <button
              key={account.id}
              type="button"
              className={`pas-qedge-ring-btn${isOpen ? " is-active" : ""}`}
              aria-label={ringAriaLabel(account, picked)}
              aria-expanded={isOpen}
              aria-haspopup="dialog"
              onMouseEnter={() => {
                cancelClose();
                setActiveAccountId(account.id);
              }}
              onMouseLeave={scheduleClose}
              onFocus={() => {
                cancelClose();
                setActiveAccountId(account.id);
              }}
              onClick={() => {
                cancelClose();
                setActiveAccountId((cur) => (cur === account.id ? null : account.id));
              }}
            >
              <span className="pas-qedge-ring">
                <svg className="pas-qedge-ring-svg" viewBox="0 0 40 40" width="40" height="40" aria-hidden="true">
                  <circle
                    cx="20"
                    cy="20"
                    r={RING_RADIUS}
                    fill="none"
                    stroke="var(--surf3)"
                    strokeWidth="4"
                    strokeDasharray={pct === null ? "3 4" : undefined}
                  />
                  {pct !== null && (
                    <circle
                      cx="20"
                      cy="20"
                      r={RING_RADIUS}
                      fill="none"
                      stroke={stroke}
                      strokeWidth="4"
                      strokeLinecap="round"
                      strokeDasharray={`${dash.toFixed(1)} ${RING_CIRC.toFixed(1)}`}
                      transform="rotate(-90 20 20)"
                    />
                  )}
                </svg>
                <AgentLogo agent={logoAgent} size={16} />
              </span>
              <span className={`pas-qedge-pct${isHot ? " is-hot" : ""}`}>
                {pct !== null ? `${pct}%` : "—"}
              </span>
            </button>
          );
        })}
      </div>

      {activeAccount && (
        <QuotaEdgePopover
          account={activeAccount}
          quota={quotasByAccountId.get(activeAccount.id)}
          quotaWarnPercent={quotaWarnPercent}
          refreshing={refreshing}
          nowMs={nowMs}
          top={popTop}
          arrowTop={arrowTop}
          onRefreshQuotas={onRefreshQuotas}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
        />
      )}
    </aside>
  );
}
