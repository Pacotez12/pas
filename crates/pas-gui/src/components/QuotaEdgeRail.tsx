import { useEffect, useRef, useState, type CSSProperties } from "react";
import type {
  AccountInfo,
  AccountQuotaRefreshState,
  AgentKind,
  Quota,
  QuotaWindow,
  QuotaWindowPref,
} from "../api/pas";
import { es } from "../i18n/es";
import {
  buildQuotaCutoffNotice,
  formatNextRefreshLine,
  formatRetryButtonLabel,
  formatUpdatedAgo,
  formatWindowReset,
  isAccountRefreshWaiting,
  isQuotaOverThreshold,
  pickQuotaWindow,
  usedPercentOf,
} from "../state/quotaDisplay";
import { CaretLeft, CaretRight } from "@phosphor-icons/react";
import { remoteQuotaAccountLabel } from "../state/ssh";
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
const EDGE_HIDE_BTN = 20;
const TAB_HEIGHT = 48;
const DRAG_THRESHOLD = 4;
const RAIL_STORE_KEY = "pas.quota-rail";

export interface RailPlacement {
  /** 0 = arriba del todo, 1 = abajo del todo, dentro del alto libre del área principal */
  frac: number;
  collapsed: boolean;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

export function readRailPlacement(storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): RailPlacement {
  try {
    const raw = JSON.parse(storage?.getItem(RAIL_STORE_KEY) ?? "null") as Partial<RailPlacement> | null;
    return {
      frac: typeof raw?.frac === "number" && Number.isFinite(raw.frac) ? clamp01(raw.frac) : 0.5,
      collapsed: raw?.collapsed === true,
    };
  } catch {
    return { frac: 0.5, collapsed: false };
  }
}

export function dragRailFrac(startFrac: number, dy: number, freeHeight: number): number {
  return freeHeight > 0 ? clamp01(startFrac + dy / freeHeight) : startFrac;
}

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
  hostName?: string,
): string {
  const label = hostName
    ? remoteQuotaAccountLabel(account.agent, hostName)
    : `${AGENT_DISPLAY_NAME[account.agent]} · ${account.name}`;
  if (!picked) {
    return `${label}: ${es.quota.noDataYet}`;
  }
  const pct = usedPercentOf(picked.window);
  const winLabel = picked.kind === "5h" ? es.quota.fiveHour : es.quota.sevenDaysShort;
  return `${label}: ${pct} % usado en ${winLabel}`;
}

export interface QuotaEdgePopoverProps {
  account: AccountInfo;
  hostName?: string;
  quota: Quota | null | undefined;
  refreshState?: AccountQuotaRefreshState | null;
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
  hostName,
  quota,
  refreshState,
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
  const title = hostName
    ? `Uso de ${remoteQuotaAccountLabel(account.agent, hostName)}`
    : `Uso de ${agentName} · ${account.name}`;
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

  const waiting = isAccountRefreshWaiting(refreshState, nowMs);
  const nextRefreshText = formatNextRefreshLine(refreshState, nowMs);
  const retryLabel = formatRetryButtonLabel(refreshState, nowMs);
  const errorLine = refreshState?.last_error?.trim() || null;
  const buttonDisabled = refreshing || waiting;
  const buttonLabel = refreshing
    ? es.quota.refreshingNow
    : retryLabel ?? es.quota.refreshShort;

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
        <div className="pas-qedge-pop-ft-info">
          <span>{updatedText}</span>
          {nextRefreshText && (
            <span className="pas-qedge-pop-next">{nextRefreshText}</span>
          )}
        </div>
        {onRefreshQuotas && (
          <button
            type="button"
            className="pas-qedge-refresh"
            disabled={buttonDisabled}
            onClick={() => {
              if (buttonDisabled) return;
              void onRefreshQuotas();
            }}
          >
            {buttonLabel}
          </button>
        )}
        {errorLine && (
          <p className="pas-qedge-pop-err" title={errorLine}>
            {errorLine}
          </p>
        )}
      </div>
    </div>
  );
}

export interface QuotaEdgeRailProps {
  accounts: AccountInfo[];
  quotasByAccountId: ReadonlyMap<string, Quota | null>;
  hostNamesByAccountId?: ReadonlyMap<string, string>;
  refreshStatesByAccountId?: ReadonlyMap<string, AccountQuotaRefreshState>;
  quotaWindow?: QuotaWindowPref;
  quotaWarnPercent?: number;
  refreshing?: boolean;
  nowMs?: number;
  onRefreshQuotas?: () => Promise<unknown> | void;
  initialPlacement?: RailPlacement;
}

export function QuotaEdgeRail({
  accounts,
  quotasByAccountId,
  hostNamesByAccountId,
  refreshStatesByAccountId,
  quotaWindow = "justa",
  quotaWarnPercent = 80,
  refreshing = false,
  nowMs,
  onRefreshQuotas,
  initialPlacement,
}: QuotaEdgeRailProps) {
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null);
  const [placement, setPlacement] = useState<RailPlacement>(() => initialPlacement ?? readRailPlacement());
  const railRef = useRef<HTMLElement | null>(null);
  const suppressClickRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);

  function savePlacement(next: RailPlacement) {
    setPlacement(next);
    try {
      globalThis.localStorage?.setItem(RAIL_STORE_KEY, JSON.stringify(next));
    } catch {
      // sin almacenamiento la posición dura hasta cerrar la app
    }
  }

  function onPointerDown(e: React.PointerEvent<HTMLElement>) {
    if (e.button !== 0 || (e.target as Element).closest(".pas-qedge-pop")) return;
    const rail = railRef.current;
    const parent = rail?.offsetParent as HTMLElement | null;
    if (!rail || !parent) return;
    const startY = e.clientY;
    const startFrac = placement.frac;
    const free = parent.clientHeight - rail.offsetHeight;
    let moved = false;
    let frac = startFrac;
    // escucha en window: un movimiento rápido saca el puntero de la columna antes del primer pointermove
    const onMove = (ev: PointerEvent) => {
      const dy = ev.clientY - startY;
      if (!moved && Math.abs(dy) < DRAG_THRESHOLD) return;
      if (!moved) {
        moved = true;
        cancelClose();
        setActiveAccountId(null);
      }
      frac = dragRailFrac(startFrac, dy, free);
      setPlacement((cur) => ({ ...cur, frac }));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (!moved) return;
      suppressClickRef.current = true;
      window.setTimeout(() => { suppressClickRef.current = false; }, 0);
      savePlacement({ ...placement, frac });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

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

  const dragProps = {
    onPointerDown,
    // después de arrastrar, el clic que suelta no abre ni pliega nada
    onClickCapture: (e: React.MouseEvent) => {
      if (!suppressClickRef.current) return;
      suppressClickRef.current = false;
      e.stopPropagation();
      e.preventDefault();
    },
  };
  const topFor = (height: number) => `calc((100% - ${height}px) * ${placement.frac})`;

  if (placement.collapsed) {
    return (
      <aside ref={railRef} className="pas-qedge is-collapsed" role="region" aria-label="Cuotas de cuentas" style={{ height: `${TAB_HEIGHT}px`, top: topFor(TAB_HEIGHT) }} title={es.quota.railMoveHint} {...dragProps}>
        <button type="button" className="pas-qedge-tab" aria-label={es.quota.railShow} onClick={() => savePlacement({ ...placement, collapsed: false })}>
          <CaretLeft size={12} weight="bold" aria-hidden="true" />
        </button>
      </aside>
    );
  }

  const totalHeight =
    EDGE_TOP_PAD * 2 +
    accounts.length * EDGE_RING_HEIGHT +
    Math.max(0, accounts.length - 1) * EDGE_RING_GAP +
    EDGE_RING_GAP + EDGE_HIDE_BTN;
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
      style={{ height: `${totalHeight}px`, top: topFor(totalHeight) }}
      title={activeAccountId ? undefined : es.quota.railMoveHint}
      {...dragProps}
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
              aria-label={ringAriaLabel(account, picked, hostNamesByAccountId?.get(account.id))}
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
        <button type="button" className="pas-qedge-hide" aria-label={es.quota.railHide} title={es.quota.railHide} onClick={() => { cancelClose(); setActiveAccountId(null); savePlacement({ ...placement, collapsed: true }); }}>
          <CaretRight size={12} weight="bold" aria-hidden="true" />
        </button>
      </div>

      {activeAccount && (
        <QuotaEdgePopover
          account={activeAccount}
          hostName={hostNamesByAccountId?.get(activeAccount.id)}
          quota={quotasByAccountId.get(activeAccount.id)}
          refreshState={refreshStatesByAccountId?.get(activeAccount.id)}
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
