import { describe, expect, it } from "vitest";
import type { WorktreeJob } from "../api/pas";
import {
  applyWorktreeJobEvent,
  canCancelWorktreeJob,
  createWorktreeRunGuard,
  formatJobElapsed,
  isJobNotFoundError,
  isMethodNotFoundError,
  isTerminalOutcome,
  matchesWorktreeJobEvent,
  nextStepStartedAtMs,
} from "./worktreeJob";

const runningJob: WorktreeJob = {
  id: "wtj-1",
  project_id: "p1",
  steps: [
    { kind: "read_pr", state: "done", ms: 600 },
    { kind: "fetch", state: "running" },
    { kind: "create", state: "pending" },
  ],
  progress: null,
  log_tail: ["$ gh pr view 128"],
  outcome: { state: "running" },
};

const doneJob: WorktreeJob = {
  ...runningJob,
  steps: runningJob.steps.map((s) => ({ ...s, state: "done" as const, ms: 1000 })),
  outcome: {
    state: "done",
    worktree: {
      id: "wt-1",
      project_id: "p1",
      branch: "feat/x",
      base: "main",
      path: "/tmp/wt/feat-x",
      session_id: null,
      state: "active",
      created_at: 1,
    },
    first_message: null,
  },
};

describe("state/worktreeJob", () => {
  it("matchesWorktreeJobEvent compara job_id y host (local vs remoto)", () => {
    expect(matchesWorktreeJobEvent(runningJob, "wtj-1", null)).toBe(true);
    expect(matchesWorktreeJobEvent({ ...runningJob, host: "srv-a" }, "wtj-1", "srv-a")).toBe(true);
    expect(matchesWorktreeJobEvent({ ...runningJob, host: "srv-a" }, "wtj-1", "srv-b")).toBe(false);
    expect(matchesWorktreeJobEvent({ ...runningJob, host: "srv-a" }, "wtj-1", null)).toBe(false);
    expect(matchesWorktreeJobEvent(runningJob, "wtj-1", "srv-a")).toBe(false);
    expect(matchesWorktreeJobEvent(runningJob, "wtj-2", null)).toBe(false);
  });

  it("applyWorktreeJobEvent nunca vuelve de un estado final a running", () => {
    expect(isTerminalOutcome(runningJob.outcome)).toBe(false);
    expect(isTerminalOutcome(doneJob.outcome)).toBe(true);
    expect(applyWorktreeJobEvent(doneJob, runningJob)).toBe(doneJob);
    expect(applyWorktreeJobEvent(runningJob, doneJob)).toBe(doneJob);
    expect(applyWorktreeJobEvent(null, runningJob)).toBe(runningJob);
  });

  it("isMethodNotFoundError detecta pasd viejo en host remoto", () => {
    expect(isMethodNotFoundError("method not found: worktree.start")).toBe(true);
    expect(isMethodNotFoundError("error -32601: unknown method")).toBe(true);
    expect(isMethodNotFoundError("sin conexión")).toBe(false);
  });

  it("formatJobElapsed formatea milisegundos con coma decimal en español", () => {
    expect(formatJobElapsed(600)).toBe("0,6 s");
    expect(formatJobElapsed(4800)).toBe("4,8 s");
    expect(formatJobElapsed(65_000)).toBe("1 min 5 s");
  });

  it("createWorktreeRunGuard invalida una ejecución cancelada antes de tener jobId", () => {
    const guard = createWorktreeRunGuard();
    const runId = guard.start("srv-a");
    expect(guard.isCurrent(runId)).toBe(true);

    const cancelled = guard.cancel();
    expect(cancelled).toBeNull();
    expect(guard.isCurrent(runId)).toBe(false);

    // Si después llega el jobId de la ejecución cancelada, no se guarda como activa.
    expect(guard.attachJobId(runId, "wtj-late")).toBe(false);
    expect(guard.activeJob()).toBeNull();
  });

  it("canCancelWorktreeJob bloquea cancelar mientras se abre la sesión (paso 4)", () => {
    expect(canCancelWorktreeJob("pending")).toBe(true);
    expect(canCancelWorktreeJob("running")).toBe(false);
    expect(canCancelWorktreeJob("done")).toBe(false);
    expect(canCancelWorktreeJob("failed")).toBe(true);
  });

  it("nextStepStartedAtMs reinicia el cronómetro cuando cambia el paso en curso", () => {
    const step1: WorktreeJob = {
      ...runningJob,
      steps: [
        { kind: "read_pr", state: "running" },
        { kind: "fetch", state: "pending" },
        { kind: "create", state: "pending" },
      ],
    };
    const step2: WorktreeJob = {
      ...runningJob,
      steps: [
        { kind: "read_pr", state: "done", ms: 600 },
        { kind: "fetch", state: "running" },
        { kind: "create", state: "pending" },
      ],
    };
    const step2Again: WorktreeJob = {
      ...step2,
      log_tail: ["$ git fetch origin", "remote: Counting objects: 10"],
    };

    expect(nextStepStartedAtMs(step1, step1, 1000, 1500)).toBe(1000);
    expect(nextStepStartedAtMs(step1, step2, 1000, 1600)).toBe(1600);
    expect(nextStepStartedAtMs(step2, step2Again, 1600, 2100)).toBe(1600);
  });

  it("isJobNotFoundError solo marca reinicio cuando pasd no conoce el trabajo", () => {
    expect(
      isJobNotFoundError("Error 1020: No encontré ese trabajo de worktree. Volvé a intentar crearlo."),
    ).toBe(true);
    expect(isJobNotFoundError("No encontré ese trabajo de worktree")).toBe(true);
    expect(isJobNotFoundError("connection reset by peer")).toBe(false);
    expect(isJobNotFoundError("timeout waiting for daemon")).toBe(false);
  });
});
