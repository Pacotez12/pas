import type {
  WorktreeJob,
  WorktreeJobOutcome,
  WorktreeJobStep,
  WorktreeJobStepKind,
  WorktreeJobStepState,
} from "../api/pas";

export type WorktreeUiStepKind = WorktreeJobStepKind | "open";

export interface WorktreeUiStep {
  kind: WorktreeUiStepKind;
  state: WorktreeJobStepState;
  ms?: number | null;
}

export function isTerminalOutcome(outcome: WorktreeJobOutcome): boolean {
  return outcome.state !== "running";
}

/** Compara job_id y host (local vs remoto) para no mezclar eventos entre equipos. */
export function matchesWorktreeJobEvent(
  event: WorktreeJob & { host?: string },
  expectedJobId: string,
  expectedHostId: string | null,
): boolean {
  if (event.id !== expectedJobId) return false;
  const evHost = event.host ?? null;
  return evHost === (expectedHostId ?? null);
}

/** Los eventos son fotos completas; nunca vuelve de un estado final a running. */
export function applyWorktreeJobEvent(
  current: WorktreeJob | null,
  incoming: WorktreeJob,
): WorktreeJob {
  if (current && isTerminalOutcome(current.outcome) && !isTerminalOutcome(incoming.outcome)) {
    return current;
  }
  return incoming;
}

export function isMethodNotFoundError(err: unknown): boolean {
  const text = String(err).toLowerCase();
  return text.includes("method not found") || text.includes("-32601") || text.includes("unknown method");
}

export function isJobNotFoundError(err: unknown): boolean {
  const text = String(err).toLowerCase();
  return (
    text.includes("1020") ||
    text.includes("no encontré ese trabajo") ||
    text.includes("worktree job not found") ||
    text.includes("unknown job")
  );
}

export function canCancelWorktreeJob(openState: WorktreeJobStepState): boolean {
  return openState !== "running" && openState !== "done";
}

export function nextStepStartedAtMs(
  prevJob: WorktreeJob | null,
  nextJob: WorktreeJob,
  prevStartedAtMs: number | null,
  nowMs: number,
): number | null {
  const prevRunning = prevJob?.steps.find((s) => s.state === "running")?.kind ?? null;
  const nextRunning = nextJob.steps.find((s) => s.state === "running")?.kind ?? null;
  if (!nextRunning) return null;
  if (prevRunning !== nextRunning || prevStartedAtMs === null) return nowMs;
  return prevStartedAtMs;
}

export interface ActiveWorktreeJobRef {
  jobId: string;
  hostId: string | null;
}

export interface WorktreeRunGuard {
  start: (hostId: string | null) => number;
  isCurrent: (runId: number) => boolean;
  attachJobId: (runId: number, jobId: string) => boolean;
  activeJob: () => ActiveWorktreeJobRef | null;
  finish: (runId: number) => void;
  cancel: () => ActiveWorktreeJobRef | null;
}

export function createWorktreeRunGuard(): WorktreeRunGuard {
  let seq = 0;
  let current: { runId: number; jobId: string | null; hostId: string | null; cancelled: boolean } | null = null;
  return {
    start(hostId) {
      seq += 1;
      current = { runId: seq, jobId: null, hostId, cancelled: false };
      return seq;
    },
    isCurrent(runId) {
      return current !== null && current.runId === runId && !current.cancelled;
    },
    attachJobId(runId, jobId) {
      if (!current || current.runId !== runId || current.cancelled) {
        return false;
      }
      current = { ...current, jobId };
      return true;
    },
    activeJob() {
      if (!current || current.cancelled || !current.jobId) return null;
      return { jobId: current.jobId, hostId: current.hostId };
    },
    finish(runId) {
      if (current && current.runId === runId) {
        current = null;
      }
    },
    cancel() {
      if (!current) return null;
      const job = current.jobId ? { jobId: current.jobId, hostId: current.hostId } : null;
      current = { ...current, cancelled: true };
      current = null;
      return job;
    },
  };
}

export function formatJobElapsed(ms: number): string {
  const safe = Math.max(0, ms);
  const totalSec = safe / 1000;
  if (totalSec < 60) {
    return `${totalSec.toFixed(1).replace(".", ",")} s`;
  }
  const mins = Math.floor(totalSec / 60);
  const remSec = Math.floor(totalSec % 60);
  return `${mins} min ${remSec} s`;
}

export function buildUiSteps(
  backendSteps: readonly WorktreeJobStep[],
  openState: WorktreeJobStepState,
  openMs: number | null,
): WorktreeUiStep[] {
  return [
    ...backendSteps.map((s) => ({ kind: s.kind, state: s.state, ms: s.ms })),
    { kind: "open", state: openState, ms: openMs },
  ];
}

export function formatFilesProgress(done: number, total: number): string {
  const fmt = (n: number) => Math.max(0, Math.round(n)).toLocaleString("es-AR");
  return `${fmt(done)} de ${fmt(total)} archivos`;
}
