import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { PrState } from "./PrPill";

export interface PrSnapshot { state: PrState; comments: { id: number; path: string; line: number; body: string }[]; sent: number[] }
export interface PrPanelProps {
  snapshot: PrSnapshot;
  log?: string;
  onFailure: (name: string) => Promise<void>;
  onComment: (id: number) => Promise<void>;
}

export function PrPanel({ snapshot, log, onFailure, onComment }: PrPanelProps) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const failed = snapshot.state.checks.find(c => c.state === "failed");
  async function run(action: () => Promise<void>) { setError(""); setBusy(true); try { await action(); } catch (e) { setError(String(e)); } finally { setBusy(false); } }
  return <section className="pas-pr-panel" aria-label={`PR ${snapshot.state.number}`}>
    <h4>PR #{snapshot.state.number}<small>{snapshot.state.state === "merged" ? "mergeado" : snapshot.state.state === "closed" ? "cerrado" : "abierto"}</small></h4>
    {snapshot.state.checks.map((c, i) => <div className="pas-pr-check" key={`${c.name}-${i}`}><span className={`pas-pr-dot ${c.state === "failed" ? "err" : c.state === "ok" ? "ok" : "work"}`} aria-hidden="true" /><span>{c.name}</span><span>{c.state === "failed" ? "falló" : c.state === "running" ? "corriendo" : c.state === "pending" ? "pendiente" : c.state === "skipped" ? "omitido" : "aprobado"}</span></div>)}
    {failed && log && <pre className="pas-pr-log">{log}</pre>}
    {failed && <button type="button" className="pas-pr-primary" disabled={busy} onClick={() => void run(() => onFailure(failed.name))}>Mandarle el error</button>}
    {snapshot.comments.filter(c => !snapshot.sent.includes(c.id)).map(c => <div className="pas-pr-review" key={c.id}><strong>Comentario de revisión</strong><span>“{c.body}”</span><code>{c.path}:{c.line}</code><button type="button" disabled={busy} onClick={() => void run(() => onComment(c.id))}>Mandar el comentario</button></div>)}
    {error && <p className="pas-pr-error" role="alert">{error}</p>}
    <p className="pas-pr-hint">Se actualiza cada 60 s mientras el PR esté abierto y pas esté a la vista.</p>
  </section>;
}

export function PrPanelPortal({
  anchorRef,
  onClose,
  ...props
}: PrPanelProps & { anchorRef: RefObject<HTMLElement | null>; onClose: () => void }) {
  const panelRef = useRef<HTMLElement>(null);
  const positionRef = useRef({ left: -1, top: -1 });

  useEffect(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!anchor || !panel) return;

    let frame = 0;
    const updatePosition = () => {
      const anchorRect = anchor.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      const margin = 8;
      const left = Math.min(
        Math.max(margin, anchorRect.right - panelRect.width),
        Math.max(margin, window.innerWidth - panelRect.width - margin),
      );
      const top = Math.min(
        Math.max(margin, anchorRect.top - panelRect.height - margin),
        Math.max(margin, window.innerHeight - panelRect.height - margin),
      );
      if (positionRef.current.left !== left || positionRef.current.top !== top) {
        positionRef.current = { left, top };
        panel.style.left = `${left}px`;
        panel.style.top = `${top}px`;
      }
      frame = requestAnimationFrame(updatePosition);
    };
    const closeOnOutsidePointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panel.contains(target) && !anchor.contains(target)) onClose();
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    const resizeObserver = new ResizeObserver(updatePosition);
    resizeObserver.observe(anchor);
    resizeObserver.observe(panel);
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    frame = requestAnimationFrame(updatePosition);
    return () => {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [anchorRef, onClose]);

  return createPortal(
    <PrPanel {...props} />,
    document.body,
  );
}
