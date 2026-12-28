import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  type AgentKind,
  type WorktreeInfo,
  type WorktreeJob,
  type WorktreeJobStepKind,
  type WorktreeSource,
} from "../../api/pas";
import { es } from "../../i18n/es";
import type { AgentSelection } from "../../state/newSession";
import {
  applyWorktreeJobEvent,
  buildUiSteps,
  canCancelWorktreeJob,
  createWorktreeRunGuard,
  isJobNotFoundError,
  isMethodNotFoundError,
  matchesWorktreeJobEvent,
  nextStepStartedAtMs,
  type WorktreeUiStep,
} from "../../state/worktreeJob";
import type { NewSessionFormResult } from "../NewSessionDialog";

function extractErrorText(err: unknown): string {
  const msg = String(err ?? "");
  return msg.startsWith("Error: ") ? msg.slice(7) : msg;
}

function errorTitleForJob(job: WorktreeJob, existingPath?: string | null): string {
  if (existingPath) return es.worktreeProgress.errorTitleBranchExists;
  const failedKind: WorktreeJobStepKind | undefined = job.steps.find(
    (s) => s.state === "failed",
  )?.kind;
  switch (failedKind) {
    case "read_pr":
      return es.worktreeProgress.errorTitleReadPr;
    case "read_issue":
      return es.worktreeProgress.errorTitleReadIssue;
    case "fetch":
      return es.worktreeProgress.errorTitleFetch;
    default:
      return es.worktreeProgress.errorTitleCreate;
  }
}

function initialStepsForSource(source: WorktreeSource): WorktreeJob["steps"] {
  if (source.kind === "pr") {
    return [
      { kind: "read_pr", state: "pending" },
      { kind: "fetch", state: "pending" },
      { kind: "create", state: "pending" },
    ];
  }
  if (source.kind === "issue") {
    return [
      { kind: "read_issue", state: "pending" },
      { kind: "create", state: "pending" },
    ];
  }
  if (source.remote) {
    return [
      { kind: "fetch", state: "pending" },
      { kind: "create", state: "pending" },
    ];
  }
  return [{ kind: "create", state: "pending" }];
}

export interface StartWorktreeJobParams {
  projectId: string;
  projectName: string;
  projectPath: string;
  agent: AgentSelection;
  source: WorktreeSource;
  targetLabel: string | null;
  branchName: string | null;
  prNumber: number | null;
  issueNumber: number | null;
  draftForm: NewSessionFormResult;
  hostId: string | null;
  ensureTrust?: () => Promise<void>;
}

interface WorktreeJobViewState {
  jobId: string | null;
  hostId: string | null;
  projectName: string;
  projectPath: string;
  agent: AgentSelection;
  targetLabel: string | null;
  branchName: string | null;
  prNumber: number | null;
  issueNumber: number | null;
  source: WorktreeSource | null;
  draftForm: NewSessionFormResult | null;
  job: WorktreeJob | null;
  openState: "pending" | "running" | "done" | "failed";
  openMs: number | null;
  createdWorktree: WorktreeInfo | null;
  showPanel: boolean;
  errorTitle: string | null;
  errorMessage: string | null;
  existingWorktreePath: string | null;
  stepStartedAtMs: number | null;
}

export interface UseWorktreeJobOptions {
  open: boolean;
  onSubmitSession: (data: NewSessionFormResult) => Promise<void>;
  onSuccess: () => void;
  onFormError: (message: string) => void;
  onSelectExistingWorktree: (worktree: WorktreeInfo) => void;
  onFocusSubmit: () => void;
  setSubmitting: (submitting: boolean) => void;
}

export function useWorktreeJob({
  open,
  onSubmitSession,
  onSuccess,
  onFormError,
  onSelectExistingWorktree,
  onFocusSubmit,
  setSubmitting,
}: UseWorktreeJobOptions) {
  const [jobState, setJobState] = useState<WorktreeJobViewState | null>(null);
  const [busy, setBusy] = useState(false);

  const guardRef = useRef(createWorktreeRunGuard());
  const inFlightRef = useRef(false);
  const unlistenRef = useRef<Array<() => void>>([]);
  const showTimerRef = useRef<number | null>(null);

  const cleanupListeners = useCallback(() => {
    if (showTimerRef.current !== null) {
      window.clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    for (const fn of unlistenRef.current) {
      try {
        fn();
      } catch {
        // Ignore unlisten errors.
      }
    }
    unlistenRef.current = [];
  }, []);

  const isOpening = jobState?.openState === "running";
  const hasError = Boolean(jobState?.errorMessage);
  const canCancel = canCancelWorktreeJob(jobState?.openState ?? "pending");

  const cancel = useCallback(
    (focusSubmit = true) => {
      if (jobState?.openState === "running") return;
      const active = guardRef.current.cancel();
      inFlightRef.current = false;
      cleanupListeners();
      if (active) {
        void api.worktreeCancel(active.jobId, active.hostId).catch(() => {});
      }
      setJobState(null);
      setBusy(false);
      setSubmitting(false);
      if (focusSubmit) {
        onFocusSubmit();
      }
    },
    [cleanupListeners, jobState?.openState, onFocusSubmit, setSubmitting],
  );

  useEffect(() => {
    if (!open) {
      const active = guardRef.current.cancel();
      inFlightRef.current = false;
      cleanupListeners();
      if (active) {
        void api.worktreeCancel(active.jobId, active.hostId).catch(() => {});
      }
      setJobState(null);
      setBusy(false);
    }
    return () => {
      const active = guardRef.current.cancel();
      inFlightRef.current = false;
      cleanupListeners();
      if (active) {
        void api.worktreeCancel(active.jobId, active.hostId).catch(() => {});
      }
    };
  }, [open, cleanupListeners]);

  const openSessionForCreatedWorktree = useCallback(
    async (
      runId: number | null,
      draftForm: NewSessionFormResult,
      wt: WorktreeInfo,
      firstMsg: string | null | undefined,
    ) => {
      const openStarted = Date.now();
      setBusy(true);
      setSubmitting(true);
      setJobState((prev) =>
        prev
          ? {
              ...prev,
              openState: "running",
              openMs: null,
              createdWorktree: wt,
              errorTitle: null,
              errorMessage: null,
              existingWorktreePath: null,
              stepStartedAtMs: openStarted,
            }
          : prev,
      );
      try {
        await onSubmitSession({
          ...draftForm,
          cwd: wt.path,
          worktree: null,
          worktreeId: wt.id,
          firstMessage: draftForm.firstMessage || firstMsg || null,
        });
        if (runId !== null) guardRef.current.finish(runId);
        inFlightRef.current = false;
        cleanupListeners();
        setJobState(null);
        setBusy(false);
        setSubmitting(false);
        onSuccess();
      } catch (err) {
        if (runId !== null) guardRef.current.finish(runId);
        inFlightRef.current = false;
        setBusy(false);
        setSubmitting(false);
        setJobState((prev) =>
          prev
            ? {
                ...prev,
                showPanel: true,
                openState: "failed",
                openMs: Date.now() - openStarted,
                createdWorktree: wt,
                errorTitle: es.worktreeProgress.errorTitleOpen,
                errorMessage: extractErrorText(err),
              }
            : prev,
        );
      }
    },
    [cleanupListeners, onSubmitSession, onSuccess, setSubmitting],
  );

  const runJob = useCallback(
    async (params: StartWorktreeJobParams, skipTrust = false) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      cleanupListeners();
      setSubmitting(true);
      setBusy(true);

      const runId = guardRef.current.start(params.hostId);

      if (!skipTrust && params.ensureTrust) {
        try {
          await params.ensureTrust();
        } catch (err) {
          if (guardRef.current.isCurrent(runId)) {
            guardRef.current.finish(runId);
            inFlightRef.current = false;
            setBusy(false);
            setSubmitting(false);
            onFormError(extractErrorText(err));
          }
          return;
        }
        if (!guardRef.current.isCurrent(runId)) {
          return;
        }
      }

      const placeholderJob: WorktreeJob = {
        id: "",
        project_id: params.projectId,
        steps: initialStepsForSource(params.source),
        progress: null,
        log_tail: [],
        outcome: { state: "running" },
      };

      setBusy(false);
      setJobState({
        jobId: null,
        hostId: params.hostId,
        projectName: params.projectName,
        projectPath: params.projectPath,
        agent: params.agent,
        targetLabel: params.targetLabel,
        branchName: params.branchName,
        prNumber: params.prNumber,
        issueNumber: params.issueNumber,
        source: params.source,
        draftForm: params.draftForm,
        job: placeholderJob,
        openState: "pending",
        openMs: null,
        createdWorktree: null,
        showPanel: false,
        errorTitle: null,
        errorMessage: null,
        existingWorktreePath: null,
        stepStartedAtMs: Date.now(),
      });

      showTimerRef.current = window.setTimeout(() => {
        setJobState((prev) => (prev ? { ...prev, showPanel: true } : prev));
      }, 400);

      let settled = false;
      const isRunActive = () => !settled && guardRef.current.isCurrent(runId);

      const handleSnapshot = (incoming: WorktreeJob) => {
        if (!isRunActive()) return;
        const now = Date.now();
        setJobState((prev) => {
          if (!prev) return prev;
          const merged = applyWorktreeJobEvent(prev.job, incoming);
          if (merged === prev.job) return prev;
          return {
            ...prev,
            job: merged,
            stepStartedAtMs: nextStepStartedAtMs(
              prev.job,
              merged,
              prev.stepStartedAtMs,
              now,
            ),
          };
        });
        if (incoming.outcome.state === "done") {
          settled = true;
          cleanupListeners();
          void openSessionForCreatedWorktree(
            runId,
            params.draftForm,
            incoming.outcome.worktree,
            incoming.outcome.first_message,
          );
        } else if (incoming.outcome.state === "failed") {
          settled = true;
          guardRef.current.finish(runId);
          cleanupListeners();
          inFlightRef.current = false;
          setBusy(false);
          setSubmitting(false);
          const failedMessage = incoming.outcome.message;
          const existingPath = incoming.outcome.existing_worktree ?? null;
          setJobState((prev) =>
            prev
              ? {
                  ...prev,
                  showPanel: true,
                  job: incoming,
                  errorTitle: errorTitleForJob(incoming, existingPath),
                  errorMessage: failedMessage,
                  existingWorktreePath: existingPath,
                }
              : prev,
          );
        } else if (incoming.outcome.state === "cancelled") {
          settled = true;
          guardRef.current.finish(runId);
          cleanupListeners();
          inFlightRef.current = false;
          setBusy(false);
          setSubmitting(false);
          setJobState(null);
        }
      };

      try {
        const unlistenEv = await api.onWorktreeJob((ev) => {
          if (!isRunActive()) return;
          const active = guardRef.current.activeJob();
          if (!active) return;
          if (matchesWorktreeJobEvent(ev, active.jobId, active.hostId)) {
            handleSnapshot(ev);
          }
        });
        if (!isRunActive()) {
          unlistenEv();
          return;
        }
        unlistenRef.current.push(unlistenEv);

        const res = await api.worktreeStart(
          { project_id: params.projectId, source: params.source },
          params.hostId,
        );
        if (!isRunActive() || !guardRef.current.attachJobId(runId, res.job_id)) {
          void api.worktreeCancel(res.job_id, params.hostId).catch(() => {});
          return;
        }
        setJobState((prev) => (prev ? { ...prev, jobId: res.job_id } : prev));

        const refreshJobOnce = async () => {
          if (!isRunActive()) return;
          try {
            const latest = await api.worktreeJob(res.job_id, params.hostId);
            handleSnapshot(latest);
          } catch (err) {
            if (!isRunActive()) return;
            if (!isJobNotFoundError(err)) {
              // Corte temporal de conexión: seguir esperando el próximo resync.
              return;
            }
            settled = true;
            guardRef.current.finish(runId);
            cleanupListeners();
            inFlightRef.current = false;
            setBusy(false);
            setSubmitting(false);
            setJobState((prev) =>
              prev
                ? {
                    ...prev,
                    showPanel: true,
                    errorTitle: es.worktreeProgress.errorTitleCreate,
                    errorMessage: es.worktreeProgress.daemonRestarted,
                  }
                : prev,
            );
          }
        };

        const unlistenResync = await api.onResync(() => {
          void refreshJobOnce();
        });
        if (!isRunActive()) {
          unlistenResync();
          return;
        }
        unlistenRef.current.push(unlistenResync);

        await refreshJobOnce();
      } catch (err) {
        if (!isRunActive()) return;
        settled = true;
        guardRef.current.finish(runId);
        cleanupListeners();
        inFlightRef.current = false;
        setBusy(false);
        setSubmitting(false);
        const message = isMethodNotFoundError(err)
          ? es.worktreeProgress.oldRemoteDaemon
          : extractErrorText(err);
        setJobState((prev) =>
          prev
            ? {
                ...prev,
                showPanel: true,
                errorTitle: es.worktreeProgress.errorTitleCreate,
                errorMessage: message,
              }
            : prev,
        );
      }
    },
    [cleanupListeners, onFormError, openSessionForCreatedWorktree, setSubmitting],
  );

  const backToForm = useCallback(() => {
    if (jobState?.createdWorktree) {
      onSelectExistingWorktree(jobState.createdWorktree);
    }
    setJobState(null);
    setBusy(false);
    setSubmitting(false);
    onFocusSubmit();
  }, [jobState?.createdWorktree, onFocusSubmit, onSelectExistingWorktree, setSubmitting]);

  const retry = useCallback(() => {
    if (!jobState || busy) return;
    if (jobState.createdWorktree && jobState.draftForm && jobState.openState === "failed") {
      void openSessionForCreatedWorktree(
        null,
        jobState.draftForm,
        jobState.createdWorktree,
        jobState.job?.outcome.state === "done"
          ? jobState.job.outcome.first_message
          : null,
      );
      return;
    }
    if (jobState.source && jobState.draftForm) {
      void runJob(
        {
          projectId: jobState.draftForm.projectId ?? "",
          projectName: jobState.projectName,
          projectPath: jobState.projectPath,
          agent: jobState.agent,
          source: jobState.source,
          targetLabel: jobState.targetLabel,
          branchName: jobState.branchName,
          prNumber: jobState.prNumber,
          issueNumber: jobState.issueNumber,
          draftForm: jobState.draftForm,
          hostId: jobState.hostId,
        },
        true,
      );
    }
  }, [busy, jobState, openSessionForCreatedWorktree, runJob]);

  const openExisting = useCallback(
    (existingPath: string) => {
      if (!jobState?.draftForm || busy) return;
      const form: NewSessionFormResult = {
        ...jobState.draftForm,
        cwd: existingPath,
        worktree: null,
        worktreeId: null,
      };
      setBusy(true);
      setSubmitting(true);
      void onSubmitSession(form)
        .then(() => {
          setBusy(false);
          setSubmitting(false);
          setJobState(null);
          onSuccess();
        })
        .catch((err) => {
          setBusy(false);
          setSubmitting(false);
          setJobState((prev) =>
            prev
              ? {
                  ...prev,
                  errorTitle: es.worktreeProgress.errorTitleOpen,
                  errorMessage: extractErrorText(err),
                  existingWorktreePath: null,
                }
              : prev,
          );
        });
    },
    [busy, jobState?.draftForm, onSubmitSession, onSuccess, setSubmitting],
  );

  const steps: WorktreeUiStep[] = jobState?.job
    ? buildUiSteps(jobState.job.steps, jobState.openState, jobState.openMs)
    : [];

  return {
    state: jobState,
    steps,
    showPanel: Boolean(jobState?.showPanel && jobState.job),
    isActive: inFlightRef.current || Boolean(jobState),
    isOpening,
    hasError,
    canCancel,
    busy,
    start: (params: StartWorktreeJobParams) => runJob(params, false),
    cancel,
    backToForm,
    retry,
    openExisting,
  };
}

export type EnsureTrustFn = (params: {
  projectId: string;
  projectPath: string;
  agent: AgentKind;
  hostId: string | null;
}) => Promise<void>;
