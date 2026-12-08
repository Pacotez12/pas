import { useEffect, useState } from "react";
import { Check, DotsThree, X } from "@phosphor-icons/react";
import { api } from "../api/pas";
import pasMarkUrl from "../assets/pas-mark-sin-broche.svg";
import "../overview.css";
import { buildMiniRows } from "../state/mini";
import { markSeen } from "../state/overview";
import { useLiveOverviewData } from "../state/useLiveOverviewData";

export function MiniList() {
  const { sessions, seenAt, setSeenAt } = useLiveOverviewData({ withChat: false });
  const [now, setNow] = useState(() => Date.now());
  const [menuOpen, setMenuOpen] = useState(false);
  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [onTopNotice, setOnTopNotice] = useState<string | null>(null);

  useEffect(() => {
    void api
      .getMiniAlwaysOnTop()
      .then((val) => setAlwaysOnTop(val))
      .catch(() => {});
  }, []);

  const hasActive = sessions.some(
    (s) => s.state.state === "waiting" || s.state.state === "running",
  );

  useEffect(() => {
    if (!hasActive) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasActive]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = () => setMenuOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const { needsCount, rows } = buildMiniRows(sessions, seenAt, now);

  async function toggleAlwaysOnTop() {
    const next = !alwaysOnTop;
    setMenuOpen(false);
    try {
      const actual = await api.setMiniAlwaysOnTop(next);
      setAlwaysOnTop(next);
      if (next && !actual) {
        setOnTopNotice(
          "Tu escritorio no deja que pas se ponga siempre encima. Activalo vos: click derecho en la barra de título → Siempre encima.",
        );
      } else {
        setOnTopNotice(null);
      }
    } catch {
      setOnTopNotice(
        "Tu escritorio no deja que pas se ponga siempre encima. Activalo vos: click derecho en la barra de título → Siempre encima.",
      );
    }
  }

  return (
    <div className="pas-mini" aria-label="Mini ventana">
      <div className="pas-mini-head">
        <img src={pasMarkUrl} alt="" className="pas-mini-mark" />
        <span className="pas-mini-brand">pas</span>
        <button
          type="button"
          className="pas-mini-menu-btn"
          title="Opciones"
          aria-label="Opciones"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(e) => {
            e.stopPropagation();
            setMenuOpen((prev) => !prev);
          }}
        >
          <DotsThree size={16} />
        </button>
        {menuOpen && (
          <div
            className="pas-menu pas-mini-menu"
            role="menu"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={alwaysOnTop}
              className="pas-menu-item"
              onClick={() => void toggleAlwaysOnTop()}
            >
              <span>Siempre encima</span>
              {alwaysOnTop && <Check size={16} style={{ marginLeft: "auto" }} />}
            </button>
          </div>
        )}
      </div>

      {onTopNotice && (
        <div className="pas-mini-notice" role="status">
          <span>{onTopNotice}</span>
          <button
            type="button"
            className="pas-mini-notice-x"
            aria-label="Cerrar aviso"
            onClick={() => setOnTopNotice(null)}
          >
            <X size={12} />
          </button>
        </div>
      )}

      {needsCount > 0 && (
        <div className="pas-mini-needs">
          <span className="pas-dot is-need" aria-hidden="true" />
          <span>
            {needsCount === 1 ? "1 te necesita" : `${needsCount} te necesitan`}
          </span>
        </div>
      )}

      <div className="pas-mini-list">
        {rows.length === 0 ? (
          <div className="pas-mini-empty">No hay sesiones activas</div>
        ) : (
          rows.map((row) => (
            <button
              key={row.sessionId}
              type="button"
              className="pas-mini-row"
              data-session-id={row.sessionId}
              title={row.rawTitle}
              onClick={() => {
                setSeenAt((prev) => markSeen(row.sessionId, Date.now(), prev));
                void api.focusSession(row.sessionId);
              }}
            >
              {row.stateKind === "waiting" ? (
                <span className="pas-dot is-need" aria-hidden="true" />
              ) : row.stateKind === "running" ? (
                <span className="pas-st-spin" aria-hidden="true" />
              ) : row.isError ? (
                <span className="pas-dot is-err" aria-hidden="true" />
              ) : (
                <span className="pas-dot is-ok" aria-hidden="true" />
              )}
              <span className="pas-mini-title">{row.title}</span>
              <span className="pas-mini-time">{row.timeLabel}</span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}
