import { GitPullRequest } from "@phosphor-icons/react";
import type { RefObject } from "react";
export interface PrCheck { name: string; state: "pending" | "running" | "ok" | "failed" | "skipped"; secs?: number | null; run_id?: number | null }
export interface PrSummary { state: string; checks: PrCheck[]; unresolved_comments: number }
export interface PrState extends PrSummary { number: number; url: string; draft: boolean }
export function colorForPr(pr: PrSummary): "err" | "need" | "work" | "ok" {
  if (pr.state === "merged") return "ok";
  if (pr.checks.some(c => c.state === "failed")) return "err";
  if (pr.unresolved_comments > 0) return "need";
  if (pr.checks.some(c => c.state === "pending" || c.state === "running")) return "work";
  return "ok";
}
export function PrPill({ pr, onClick, buttonRef }: { pr: PrState; onClick: () => void; buttonRef?: RefObject<HTMLButtonElement | null> }) {
  const color = colorForPr(pr);
  const failed = pr.checks.filter(c => c.state === "failed").length;
  const label = pr.state === "merged" ? "mergeado" : failed ? `${failed} check${failed === 1 ? " falló" : "s fallaron"}` : pr.unresolved_comments ? `${pr.unresolved_comments} comentario${pr.unresolved_comments === 1 ? "" : "s"}` : color === "work" ? "checks corriendo" : "checks aprobados";
  return <button ref={buttonRef} type="button" className="pas-pr-pill" onClick={onClick}><GitPullRequest size={16} aria-hidden="true" /><code>#{pr.number}</code>{label}</button>;
}
