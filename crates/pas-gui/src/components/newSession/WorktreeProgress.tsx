import { useEffect, useState } from "react";
import { CaretDown, CaretRight, Terminal, TerminalWindow } from "@phosphor-icons/react";
import type { WorktreeJobProgress } from "../../api/pas";
import { es } from "../../i18n/es";
import { shortenHomePath, type AgentSelection } from "../../state/newSession";
import {
  canCancelWorktreeJob,
  formatFilesProgress,
  formatJobElapsed,
  type WorktreeUiStep,
  type WorktreeUiStepKind,
} from "../../state/worktreeJob";
import { AgentLogo } from "../AgentLogo";
import { StateIcon } from "../SessionStateIndicator";
import "./worktreeProgress.css";

function normalizePath(p: string): string {
  return p.replace(/\/+$/, "");
}

function renderAgentMeta(agent: AgentSelection) {
  if (agent === "none") {
    return (
      <span className="pas-wt-agent">
        <Terminal size={14} aria-hidden="true" />
        <span>{es.worktreeProgress.agentTerminal}</span>
      </span>
    );
  }
  if (agent === "custom") {
    return (
      <span className="pas-wt-agent">
        <TerminalWindow size={14} aria-hidden="true" />
        <span>{es.worktreeProgress.agentCustom}</span>
      </span>
    );
  }
  const logoKind = agent === "agy" ? "antigravity" : agent;
  const label = es.agents.names[agent];
  return (
    <span className="pas-wt-agent">
      <AgentLogo agent={logoKind} size={14} />
      <span>{label}</span>
    </span>
  );
}

function stepLabel(kind: WorktreeUiStepKind, prNumber?: number | null, issueNumber?: number | null): string {
  switch (kind) {
    case "read_pr":
      return prNumber
        ? es.worktreeProgress.stepReadPr(prNumber)
        : es.worktreeProgress.stepReadPrGeneric;
    case "read_issue":
      return issueNumber
        ? es.worktreeProgress.stepReadIssue(issueNumber)
        : es.worktreeProgress.stepReadIssueGeneric;
    case "fetch":
      return es.worktreeProgress.stepFetch;
    case "create":
      return es.worktreeProgress.stepCreate;
    case "open":
      return es.worktreeProgress.stepOpen;
  }
}

function renderStepIcon(state: WorktreeUiStep["state"]) {
  switch (state) {
    case "done":
      return <StateIcon state={{ state: "exited", code: 0 }} hasWorked size={16} />;
    case "failed":
      return <StateIcon state={{ state: "exited", code: 1 }} hasWorked size={16} />;
    case "running":
      return <StateIcon state={{ state: "running" }} hasWorked size={16} />;
    default:
      return <StateIcon state={{ state: "starting" }} hasWorked size={16} />;
  }
}

export interface WorktreeProgressProps {
  projectName: string;
  projectPath?: string | null;
  targetLabel?: string | null;
  branchName?: string | null;
  agent?: AgentSelection | null;
  prNumber?: number | null;
  issueNumber?: number | null;
  steps: readonly WorktreeUiStep[];
  progress?: WorktreeJobProgress | null;
  logTail: readonly string[];
  errorTitle?: string | null;
  errorMessage?: string | null;
  existingWorktreePath?: string | null;
  stepStartedAtMs?: number | null;
  busy?: boolean;
  onCancel: () => void;
  onBackToForm: () => void;
  onRetry: () => void;
  onOpenExisting?: (path: string) => void;
}

export function WorktreeProgress({
  projectName,
  projectPath,
  targetLabel,
  branchName,
  agent,
  prNumber,
  issueNumber,
  steps,
  progress,
  logTail,
  errorTitle,
  errorMessage,
  existingWorktreePath,
  stepStartedAtMs,
  busy = false,
  onCancel,
  onBackToForm,
  onRetry,
  onOpenExisting,
}: WorktreeProgressProps) {
  const [detailOpen, setDetailOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const hasRunning = steps.some((s) => s.state === "running");
  const hasFailed = Boolean(errorMessage) || steps.some((s) => s.state === "failed");
  const activeStep = steps.find((s) => s.state === "running") ?? null;
  const openStepState = steps.find((s) => s.kind === "open")?.state ?? "pending";
  const cancelDisabled = busy || !canCancelWorktreeJob(openStepState);

  const isExistingMain =
    Boolean(existingWorktreePath) &&
    Boolean(projectPath) &&
    normalizePath(existingWorktreePath!) === normalizePath(projectPath!);
  const displayErrorTitle =
    existingWorktreePath && isExistingMain
      ? es.worktreeProgress.errorTitleBranchInMain
      : errorTitle;
  const existingBranchDisplay =
    errorMessage?.match(/`([^`]+)`/)?.[1] ||
    branchName ||
    null;

  useEffect(() => {
    if (!hasRunning) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 200);
    return () => window.clearInterval(id);
  }, [hasRunning]);

  const pct =
    progress && progress.total > 0
      ? Math.max(0, Math.min(100, Math.round((progress.done / progress.total) * 100)))
      : null;

  const liveAnnouncement = activeStep
    ? stepLabel(activeStep.kind, prNumber, issueNumber)
    : displayErrorTitle ?? "";

  return (
    <div data-testid="worktree-progress">
      <div className="pas-wt-meta">
        <span>{projectName}</span>
        {targetLabel && (
          <>
            <span>·</span>
            <span className="mono">{targetLabel}</span>
          </>
        )}
        {agent && (
          <>
            <span>·</span>
            {renderAgentMeta(agent)}
          </>
        )}
      </div>

      <div aria-live="polite" className="pas-sr-only">
        {liveAnnouncement}
      </div>

      <div className="pas-wt-steps">
        {steps.map((step) => {
          const isRunning = step.state === "running";
          const isFailed = step.state === "failed";
          const isDone = step.state === "done";
          const stateCls = isDone
            ? "is-done"
            : isFailed
              ? "is-failed"
              : isRunning
                ? "is-running"
                : "is-pending";
          const elapsedMs =
            step.ms !== undefined && step.ms !== null
              ? step.ms
              : isRunning && stepStartedAtMs
                ? Math.max(0, nowMs - stepStartedAtMs)
                : null;
          const showFiles = step.kind === "create" && progress && progress.total > 0;

          return (
            <div
              key={step.kind}
              className={`pas-wt-step ${stateCls}`}
              data-testid="worktree-step"
              data-kind={step.kind}
              data-state={step.state === "skipped" ? "pending" : step.state}
            >
              <span className="pas-wt-step-ic" aria-hidden="true">
                {renderStepIcon(step.state)}
              </span>
              <span className="pas-wt-step-main">
                <span className="pas-wt-step-label">
                  {stepLabel(step.kind, prNumber, issueNumber)}
                </span>
                {showFiles && progress && (
                  <>
                    <span
                      className="pas-wt-step-sub"
                      data-testid="worktree-progress-files"
                    >
                      {formatFilesProgress(progress.done, progress.total)}
                    </span>
                    {pct !== null && (
                      <span
                        className="pas-wt-step-bar"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={progress.total}
                        aria-valuenow={progress.done}
                      >
                        <i style={{ width: `${pct}%` }} />
                      </span>
                    )}
                  </>
                )}
              </span>
              <span className="pas-wt-step-time">
                {elapsedMs !== null ? formatJobElapsed(elapsedMs) : ""}
              </span>
            </div>
          );
        })}
      </div>

      {hasFailed && errorMessage && (
        <div className="pas-wt-err" role="alert">
          {displayErrorTitle && <strong>{displayErrorTitle}</strong>}
          {existingWorktreePath && existingBranchDisplay ? (
            <p>
              {es.worktreeProgress.branchAlreadyOpenLead}
              <code>{existingBranchDisplay}</code>
              {es.worktreeProgress.branchAlreadyOpenMid}
              <code>{shortenHomePath(existingWorktreePath)}</code>.{" "}
              {isExistingMain
                ? es.worktreeProgress.branchAlreadyOpenMainHint
                : es.worktreeProgress.branchAlreadyOpenOtherHint}
            </p>
          ) : (
            <p>{errorMessage}</p>
          )}
        </div>
      )}

      {logTail.length > 0 && (
        <div className="pas-wt-det">
          <button
            type="button"
            className="pas-wt-det-toggle"
            aria-expanded={detailOpen}
            onClick={() => setDetailOpen((v) => !v)}
          >
            {detailOpen ? (
              <CaretDown size={11} aria-hidden="true" />
            ) : (
              <CaretRight size={11} aria-hidden="true" />
            )}
            <span>{es.worktreeProgress.showDetail}</span>
          </button>
          {detailOpen && (
            <pre className="pas-wt-log">{logTail.join("\n")}</pre>
          )}
        </div>
      )}

      <div className="pas-wt-foot">
        {hasFailed ? (
          <>
            <button
              type="button"
              className="pas-btn"
              disabled={busy}
              onClick={onBackToForm}
            >
              {es.worktreeProgress.backToForm}
            </button>
            {existingWorktreePath && onOpenExisting ? (
              <button
                type="button"
                className="pas-btn is-primary"
                disabled={busy}
                onClick={() => onOpenExisting(existingWorktreePath)}
              >
                {isExistingMain
                  ? es.worktreeProgress.openMainFolder
                  : es.worktreeProgress.openExisting}
              </button>
            ) : (
              <button
                type="button"
                className="pas-btn is-primary"
                disabled={busy}
                onClick={onRetry}
              >
                {es.worktreeProgress.retry}
              </button>
            )}
          </>
        ) : (
          <button
            type="button"
            className="pas-btn"
            disabled={cancelDisabled}
            onClick={onCancel}
          >
            {es.worktreeProgress.cancel}
          </button>
        )}
      </div>
    </div>
  );
}
