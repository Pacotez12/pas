import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface PrDraft { base: string; title: string; commits: { id: string; message: string }[]; violations: { commit: string | null; rule: string; text: string }[] }
export interface PrDialogProps {
  draft: PrDraft;
  onClose: () => void;
  onCreate: (base: string, title: string, body: string, draft: boolean) => Promise<void>;
  onAskAgent?: () => Promise<string>;
}

// En body: el pie del panel (z-index, overflow y container-type) encerraba el diálogo debajo de la terminal.
export function PrDialog(props: PrDialogProps) {
  return createPortal(<PrDialogContent {...props} />, document.body);
}

export function PrDialogContent({ draft, onClose, onCreate, onAskAgent }: PrDialogProps) {
  const [base, setBase] = useState(draft.base);
  const [title, setTitle] = useState(draft.title);
  const [body, setBody] = useState("");
  const [isDraft, setIsDraft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.querySelector<HTMLElement>("input")?.focus();
    return () => previous?.focus();
  }, []);
  async function submit() {
    setBusy(true); setError("");
    try { await onCreate(base, title, body, isDraft); } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  async function ask() {
    if (!onAskAgent) return;
    setBusy(true); setError("");
    try { setBody(await onAskAgent()); } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  return <div className="pas-pr-overlay"><div ref={dialogRef} className="pas-pr-dialog" role="dialog" aria-modal="true" aria-labelledby="pas-pr-title" onKeyDown={e => {
    if (e.key === "Escape" && !busy) { e.stopPropagation(); onClose(); }
    if (e.key !== "Tab") return;
    const elements = [...(dialogRef.current?.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled)") ?? [])];
    if (!elements.length) return;
    if (e.shiftKey && document.activeElement === elements[0]) { e.preventDefault(); elements[elements.length - 1].focus(); }
    else if (!e.shiftKey && document.activeElement === elements[elements.length - 1]) { e.preventDefault(); elements[0].focus(); }
  }}>
    <h3 id="pas-pr-title">Abrir PR</h3>
    <label>Rama base<input value={base} onChange={e => setBase(e.target.value)} /></label>
    <label>Título<input value={title} onChange={e => setTitle(e.target.value)} /></label>
    <label>Descripción<textarea value={body} onChange={e => setBody(e.target.value)} /></label>
    {onAskAgent && <button type="button" onClick={() => void ask()} disabled={busy}>Pedírsela al agente</button>}
    <div>Commits que van</div><div className="pas-pr-commits">{draft.commits.map(c => <div key={c.id}><code>{c.id.slice(0,7)}</code> {c.message.split("\n")[0]}</div>)}</div>
    {draft.violations.map((v, i) => <p role="alert" className="pas-pr-error" key={i}>{v.text}</p>)}
    {error && <p role="alert" className="pas-pr-error">{error}</p>}
    <div className="pas-pr-footer"><label><input type="checkbox" checked={isDraft} onChange={e => setIsDraft(e.target.checked)} /> Borrador</label><button type="button" onClick={onClose}>Cancelar</button><button type="button" className="pas-pr-primary" disabled={busy || !title.trim() || !base.trim() || draft.violations.length > 0} onClick={() => void submit()}>Subir y abrir PR</button></div>
  </div></div>;
}
