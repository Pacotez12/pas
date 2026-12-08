import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { GitPullRequest } from "@phosphor-icons/react";
import { api } from "../api/pas";
import { es } from "../i18n/es";
import { PrDialog, type PrDraft } from "./PrDialog";
import { PrPanelPortal, type PrSnapshot } from "./PrPanel";
import { PrPill } from "./PrPill";
import { requestDescription } from "./prDescription";
import "./pr.css";

export function shouldRefreshPr(state: string, visible: boolean): boolean { return state === "open" && visible; }
async function request<T>(method: string, params: unknown): Promise<T> { return invoke<T>("pr_request", { method, params }); }

export function PrControls({ sessionId, mode, openRequest = 0 }: { sessionId: string; mode: "chat" | "terminal"; openRequest?: number }) {
  const [draft, setDraft] = useState<PrDraft | null>(null);
  const [snapshot, setSnapshot] = useState<PrSnapshot | null>(null);
  const [dialog, setDialog] = useState(false);
  const [panel, setPanel] = useState(false);
  const [error, setError] = useState("");
  const [log, setLog] = useState("");
  const pillRef = useRef<HTMLButtonElement>(null);
  const latest = useRef<PrSnapshot | null>(null);
  const refresh = useCallback(async () => {
    const next = await request<PrSnapshot>("pr.refresh", { session_id: sessionId });
    latest.current = next; setSnapshot(next);
  }, [sessionId]);
  useEffect(() => {
    let stopped = false;
    latest.current = null; setSnapshot(null); setDraft(null);
    async function initialize() {
      if (document.visibilityState !== "visible") return;
      try { const next = await request<PrSnapshot>("pr.refresh", { session_id: sessionId }); if (!stopped) { latest.current = next; setSnapshot(next); } }
      catch { try { const next = await request<PrDraft>("pr.prepare", { session_id: sessionId }); if (!stopped && next.commits.length) setDraft(next); } catch (e) { const message = String(e); if (!stopped && (message.includes("No encontré gh") || message.includes("no tiene sesión"))) setError(message); } }
    }
    void initialize();
    const tick = () => { if (latest.current && shouldRefreshPr(latest.current.state.state, document.visibilityState === "visible")) void refresh().catch(e => setError(String(e))); };
    const timer = window.setInterval(tick, 60_000);
    const visible = () => { if (document.visibilityState === "visible") { if (latest.current) tick(); else void initialize(); } };
    document.addEventListener("visibilitychange", visible);
    return () => { stopped = true; clearInterval(timer); document.removeEventListener("visibilitychange", visible); };
  }, [refresh, sessionId]);
  useEffect(() => {
    if (openRequest > 0) setDialog(true);
  }, [openRequest]);
  const failedName = snapshot?.state.checks.find(c => c.state === "failed")?.name;
  useEffect(() => {
    let active = true; setLog("");
    if (panel && failedName && document.visibilityState === "visible") {
      void request<{ log: string }>("pr.failure_log", { session_id: sessionId, check: failedName }).then(result => { if (active) setLog(result.log); }).catch(e => { if (active) setError(String(e)); });
    }
    return () => { active = false; };
  }, [panel, failedName, sessionId]);
  async function askAgent(): Promise<string> {
    return requestDescription(callback => api.onChatEvent(({ id, event }) => { if (id === sessionId) callback(event); }), text => api.chatPrompt(sessionId, text));
  }
  const act = async (method: string, params: object) => { await request(method, { session_id: sessionId, ...params }); await refresh(); };
  return <div className="pas-pr-controls" onMouseDown={e => e.stopPropagation()}>
    {snapshot ? <PrPill pr={snapshot.state} buttonRef={pillRef} onClick={() => setPanel(!panel)} /> : draft && <button type="button" className="pas-pr-pill" aria-label={es.pane.openPr} title={es.pane.openPr} onClick={() => setDialog(true)}><GitPullRequest size={16} aria-hidden="true" /><span>{es.pane.openPr}</span></button>}
    {error && <span className="pas-pr-error" role="alert">{error}</span>}
    {dialog && draft && <PrDialog draft={draft} onClose={() => setDialog(false)} onAskAgent={mode === "chat" ? askAgent : undefined} onCreate={async (base, title, body, isDraft) => { await request("pr.create", { session_id: sessionId, base, title, body, draft: isDraft }); setDialog(false); await refresh(); }} />}
    {panel && snapshot && <PrPanelPortal anchorRef={pillRef} onClose={() => setPanel(false)} snapshot={snapshot} log={log} onFailure={check => act("pr.send_failure", { check })} onComment={comment_id => act("pr.send_comment", { comment_id })} />}
  </div>;
}
