import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { GitBranch, X } from "@phosphor-icons/react";
import {
  api,
  type AccountInfo,
  type AcpAdapterStatus,
  type AgentKind,
  type ClaudeConversation,
  type GithubItem,
  type ProjectInfo,
  type Quota,
  type SessionInfo,
  type SessionMode,
  type WorktreeBranch,
  type WorktreeInfo,
  type WorktreeRequest,
  type WorktreeSource,
} from "../api/pas";
import { useWorktreeJob } from "./newSession/useWorktreeJob";
import { WorktreeProgress } from "./newSession/WorktreeProgress";
import { es } from "../i18n/es";
import { type AddProjectTab } from "../state/addProject";
import { filterAccountsByAgent } from "../state/accounts";
import { agentOpenMode } from "../state/agentOpenMode";
import { resolveDialogKey } from "../state/dialog";
import {
  createInitialGithubTabState,
  githubTabResolve,
  githubTabStartLoading,
  parseAutoGithubRef,
  resolveAutoGithubCandidates,
  type GithubSelection,
  type GithubTabState,
} from "../state/githubCreateFrom";
import type { SplitDir } from "../state/layout";
import {
  buildExecutionTargets,
  computeBranchDestination,
  formatWorktreeBranchError,
  getRecentProjects,
  isSubmitShortcut,
  resetForCreateAnother,
  resolveAutoWorktreeTarget,
  shortenHomePath,
  type AgentSelection,
  type CreateFromTab,
  type NewSessionFolderMode,
} from "../state/newSession";
import { computeWorktreePreviewPath } from "../state/worktree";
import {
  buildNewSessionCommand,
  PRESET_SHORT,
  splitCommandString,
  type AgentPreset,
} from "../state/sessionCommand";
import type { RemoteAgentAvailability, RemoteHostRuntimeData, SshHostView } from "../state/ssh";
import { AdvancedSection } from "./newSession/AdvancedSection";
import { AgentAccountSection } from "./newSession/AgentAccountSection";
import { CreateFromSection } from "./newSession/CreateFromSection";
import { ExecutionTargetSelect } from "./newSession/ExecutionTargetSelect";
import { ProjectCombobox } from "./newSession/ProjectCombobox";

export interface NewSessionFormResult {
  projectId: string | null;
  accountId: string | null;
  command: string[];
  title: string | null;
  cwd: string;
  mode: SessionMode;
  worktree: WorktreeRequest | null;
  worktreeId?: string | null;
  openInSplit: boolean;
  splitDir: SplitDir;
  firstMessage?: string | null;
  remoteHostId?: string | null;
}

export interface NewSessionDialogProps {
  open: boolean;
  projects: ProjectInfo[];
  sessions?: SessionInfo[];
  accounts: AccountInfo[];
  quotasByAccountId: Map<string, Quota | null>;
  defaultProjectId: string | null;
  defaultAccountId?: string | null;
  existingWorktree?: WorktreeInfo | null;
  initialFolderMode?: NewSessionFolderMode;
  initialCreateFromTab?: CreateFromTab;
  worktreesByProject?: ReadonlyMap<string, WorktreeInfo[]>;
  selectedProjectIdOverride: string | null;
  selectedHostIdOverride?: string | null;
  onConsumeProjectIdOverride: () => void;
  onRequestAddProject: (hostId: string | null, tab?: AddProjectTab) => void;
  onManageProjects?: () => void;
  onGoToSession?: (sessionId: string) => void;
  onEnsureTrust?: (params: {
    projectId: string;
    projectPath: string;
    agent: AgentKind;
    hostId: string | null;
  }) => Promise<void>;
  suppressed?: boolean;
  canSplit: boolean;
  defaultOpenInSplit: boolean;
  defaultSplitDir: SplitDir;
  remoteHost?: { id: string; name: string; agents?: RemoteAgentAvailability | null } | null;
  sshHosts?: SshHostView[];
  remoteHostsData?: ReadonlyMap<string, RemoteHostRuntimeData>;
  onClose: () => void;
  onSubmit: (data: NewSessionFormResult) => Promise<void>;
}

function emptyTerminalCommand(): string[] {
  return ["bash", "-l"];
}

function extractErrorText(err: unknown): string {
  const msg = String(err ?? "");
  return msg.startsWith("Error: ") ? msg.slice(7) : msg;
}

function pickInitialAgent(agents?: RemoteAgentAvailability | null): AgentSelection {
  if (!agents) return "claude";
  const first = (["claude", "codex", "agy"] as const).find((k) => agents[k]);
  return first ?? "none";
}

function computeInitialProjectId(
  projects: ProjectInfo[],
  defaultProjectId: string | null,
  existingWorktree: WorktreeInfo | null,
  selectedProjectIdOverride: string | null,
): string {
  if (selectedProjectIdOverride && projects.some((p) => p.id === selectedProjectIdOverride)) {
    return selectedProjectIdOverride;
  }
  if (existingWorktree && projects.some((p) => p.id === existingWorktree.project_id)) {
    return existingWorktree.project_id;
  }
  if (defaultProjectId && projects.some((p) => p.id === defaultProjectId)) {
    return defaultProjectId;
  }
  return projects[0]?.id ?? "";
}

function computeInitialAccountId(
  accounts: AccountInfo[],
  agent: AgentSelection,
  defaultAccountId: string | null,
): string | null {
  if (agent === "none" || agent === "custom") return null;
  const agentAccts = filterAccountsByAgent(accounts, agent);
  if (defaultAccountId && agentAccts.some((a) => a.id === defaultAccountId)) {
    return defaultAccountId;
  }
  return agentAccts[0]?.id ?? null;
}

export function NewSessionDialog({
  open,
  projects,
  sessions = [],
  accounts,
  quotasByAccountId,
  defaultProjectId,
  defaultAccountId = null,
  existingWorktree = null,
  initialFolderMode,
  initialCreateFromTab,
  worktreesByProject,
  selectedProjectIdOverride,
  selectedHostIdOverride,
  onConsumeProjectIdOverride,
  onRequestAddProject,
  onManageProjects,
  onGoToSession,
  onEnsureTrust,
  suppressed = false,
  canSplit,
  defaultOpenInSplit,
  defaultSplitDir,
  remoteHost = null,
  sshHosts = [],
  remoteHostsData,
  onClose,
  onSubmit,
}: NewSessionDialogProps) {
  const initialHostId = remoteHost?.id ?? null;
  const initialProjectsList =
    initialHostId && remoteHostsData?.get(initialHostId)
      ? remoteHostsData.get(initialHostId)!.projects
      : projects;
  const initialAccountsList =
    initialHostId && remoteHostsData?.get(initialHostId)
      ? remoteHostsData.get(initialHostId)!.accounts
      : accounts;
  const initialAgentValue = pickInitialAgent(remoteHost?.agents ?? null);

  const [selectedHostId, setSelectedHostId] = useState<string | null>(initialHostId);
  const [projectOpen, setProjectOpen] = useState(false);
  const [runInOpen, setRunInOpen] = useState(false);
  const [projectId, setProjectId] = useState(() =>
    computeInitialProjectId(
      initialProjectsList,
      defaultProjectId,
      existingWorktree,
      selectedProjectIdOverride,
    ),
  );
  const [customCwd, setCustomCwd] = useState("");

  const [folderMode, setFolderMode] = useState<NewSessionFolderMode>(() =>
    existingWorktree ? "existing-worktree" : initialFolderMode ?? "main",
  );
  const [createFromTab, setCreateFromTab] = useState<CreateFromTab>(
    () => initialCreateFromTab ?? "auto",
  );
  const [autoInput, setAutoInput] = useState("");
  const [branchQuery, setBranchQuery] = useState("");
  const [selectedRemoteBranch, setSelectedRemoteBranch] = useState<WorktreeBranch | null>(null);
  const [githubQuery, setGithubQuery] = useState("");
  const [githubState, setGithubState] = useState<GithubTabState>(() =>
    createInitialGithubTabState(),
  );
  const [githubReloadTick, setGithubReloadTick] = useState(0);
  const [selectedExistingWorktreeId, setSelectedExistingWorktreeId] = useState<string>("");
  const [projectWorktrees, setProjectWorktrees] = useState<WorktreeInfo[]>([]);

  const [wtBranch, setWtBranch] = useState("");
  const [wtBranchTouched, setWtBranchTouched] = useState(false);
  const [wtBase, setWtBase] = useState("");
  const [wtBaseTouched, setWtBaseTouched] = useState(false);
  const [wtBranches, setWtBranches] = useState<string[]>([]);
  const [wtBranchDetails, setWtBranchDetails] = useState<WorktreeBranch[]>([]);
  const [wtBranchesLoading, setWtBranchesLoading] = useState(false);
  const [wtBranchesError, setWtBranchesError] = useState<string | null>(null);
  const [wtBranchesReloadTick, setWtBranchesReloadTick] = useState(0);
  const [wtSuggestedBranch, setWtSuggestedBranch] = useState("");
  const [wtSuggestedPath, setWtSuggestedPath] = useState("");
  const [wtRoot, setWtRoot] = useState<string | null>(null);

  const [agent, setAgent] = useState<AgentSelection>(initialAgentValue);
  const [mode, setMode] = useState<SessionMode>(() =>
    initialAgentValue === "none" || initialAgentValue === "custom"
      ? "terminal"
      : agentOpenMode(initialAgentValue),
  );
  const [accountId, setAccountId] = useState<string | null>(() =>
    computeInitialAccountId(initialAccountsList, initialAgentValue, defaultAccountId),
  );
  const [customCmd, setCustomCmd] = useState("");

  const [conversations, setConversations] = useState<ClaudeConversation[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [loadingConvs, setLoadingConvs] = useState(false);
  const [acpStatuses, setAcpStatuses] = useState<AcpAdapterStatus[]>([]);
  const [pasDataDir, setPasDataDir] = useState("~/.local/share/pas");
  const [confirmInstallAgent, setConfirmInstallAgent] = useState<AgentKind | null>(null);
  const [installingAdapter, setInstallingAdapter] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [titleTouched, setTitleTouched] = useState(false);
  const [firstMessage, setFirstMessage] = useState("");
  const [openInSplit, setOpenInSplit] = useState(false);
  const [createAnother, setCreateAnother] = useState(false);
  const [createdNotice, setCreatedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const cardRef = useRef<HTMLFormElement | null>(null);
  const submitBtnRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);

  function finishAfterCreateSuccess() {
    if (createAnother) {
      const next = resetForCreateAnother({
        title,
        titleTouched,
        firstMessage,
        wtBranch,
        wtBranchTouched,
      });
      setTitle(next.title);
      setTitleTouched(next.titleTouched);
      setFirstMessage(next.firstMessage);
      setWtBranch(next.wtBranch);
      setWtBranchTouched(next.wtBranchTouched);
      setAutoInput("");
      setSelectedRemoteBranch(null);
      setGithubState((prev) => ({ ...prev, selected: null }));
      setError(null);
      setCreatedNotice(es.newSessionDialog.createdAnotherNotice);
    } else {
      onClose();
    }
  }

  const worktreeJob = useWorktreeJob({
    open,
    onSubmitSession: onSubmit,
    onSuccess: finishAfterCreateSuccess,
    onFormError: (message) => setError(message),
    onSelectExistingWorktree: (wt) => {
      setFolderMode("existing-worktree");
      setSelectedExistingWorktreeId(wt.id);
    },
    onFocusSubmit: () => {
      window.requestAnimationFrame(() => submitBtnRef.current?.focus());
    },
    setSubmitting,
  });

  const activeHostId = selectedHostId;
  const activeRemoteRuntime = activeHostId ? remoteHostsData?.get(activeHostId) ?? null : null;
  const activeRemoteHost = useMemo(() => {
    if (!activeHostId) return null;
    if (remoteHost && remoteHost.id === activeHostId) return remoteHost;
    const ssh = sshHosts.find((h) => h.id === activeHostId);
    if (!ssh) return null;
    return {
      id: ssh.id,
      name: ssh.name,
      agents: activeRemoteRuntime?.agents ?? activeRemoteRuntime?.probe?.agents ?? null,
    };
  }, [activeHostId, remoteHost, sshHosts, activeRemoteRuntime]);

  const activeProjects = useMemo(() => {
    if (activeHostId && activeRemoteRuntime) return activeRemoteRuntime.projects;
    return projects;
  }, [activeHostId, activeRemoteRuntime, projects]);

  const activeAccounts = useMemo(() => {
    if (activeHostId && activeRemoteRuntime) return activeRemoteRuntime.accounts;
    return accounts;
  }, [activeHostId, activeRemoteRuntime, accounts]);

  const activeQuotas = useMemo(() => {
    if (activeHostId && activeRemoteRuntime) return activeRemoteRuntime.quotasByAccountId;
    return quotasByAccountId;
  }, [activeHostId, activeRemoteRuntime, quotasByAccountId]);

  const activeSessions = useMemo(() => {
    if (activeHostId && activeRemoteRuntime) return activeRemoteRuntime.sessions;
    return sessions;
  }, [activeHostId, activeRemoteRuntime, sessions]);

  const recentProjectIds = useMemo(
    () => getRecentProjects(activeProjects, activeSessions, 3).map((p) => p.id),
    [activeProjects, activeSessions],
  );

  const executionTargets = useMemo(
    () => buildExecutionTargets(sshHosts, remoteHostsData, remoteHost),
    [sshHosts, remoteHostsData, remoteHost],
  );

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    const initHostId = remoteHost?.id ?? null;
    const initProjects =
      initHostId && remoteHostsData?.get(initHostId)
        ? remoteHostsData.get(initHostId)!.projects
        : projects;
    const initAccounts =
      initHostId && remoteHostsData?.get(initHostId)
        ? remoteHostsData.get(initHostId)!.accounts
        : accounts;

    const initProjId =
      existingWorktree && initProjects.some((p) => p.id === existingWorktree.project_id)
        ? existingWorktree.project_id
        : defaultProjectId && initProjects.some((p) => p.id === defaultProjectId)
          ? defaultProjectId
          : initProjects[0]?.id ?? "";

    const initAgent = pickInitialAgent(remoteHost?.agents ?? null);
    const agentAccts =
      initAgent === "none" || initAgent === "custom"
        ? []
        : filterAccountsByAgent(initAccounts, initAgent);
    const initAcctId =
      defaultAccountId && agentAccts.some((a) => a.id === defaultAccountId)
        ? defaultAccountId
        : agentAccts[0]?.id ?? null;

    const initFolder: NewSessionFolderMode = existingWorktree
      ? "existing-worktree"
      : initialFolderMode ?? "main";

    setSelectedHostId(initHostId);
    setProjectOpen(false);
    setRunInOpen(false);
    setProjectId(initProjId);
    setCustomCwd("");
    setFolderMode(initFolder);
    setCreateFromTab(initialCreateFromTab ?? "auto");
    setAutoInput("");
    setBranchQuery("");
    setSelectedRemoteBranch(null);
    setGithubQuery("");
    setGithubState(createInitialGithubTabState());
    setSelectedExistingWorktreeId(existingWorktree?.id ?? "");
    setProjectWorktrees([]);
    setWtBranch("");
    setWtBranchTouched(false);
    setWtBase("");
    setWtBaseTouched(false);
    setWtBranches([]);
    setWtBranchDetails([]);
    setWtBranchesError(null);
    setWtSuggestedBranch("");
    setWtSuggestedPath("");
    setWtRoot(null);
    setAgent(initAgent);
    setMode(
      initAgent === "none" || initAgent === "custom"
        ? "terminal"
        : agentOpenMode(initAgent),
    );
    setAccountId(initAcctId);
    setCustomCmd("");
    setConversations([]);
    setConversationId(null);
    setConfirmInstallAgent(null);
    setInstallingAdapter(false);
    setInstallError(null);
    setAdvancedOpen(false);
    setTitle("");
    setTitleTouched(false);
    setFirstMessage("");
    setOpenInSplit(canSplit && defaultOpenInSplit);
    setCreateAnother(false);
    setCreatedNotice(null);
    setError(null);
    setSubmitting(false);

    if (!initHostId) {
      void api
        .pasDataDir()
        .then((dir) => setPasDataDir(dir))
        .catch(() => {});
    }

    const frame = window.requestAnimationFrame(() => {
      if (
        initFolder === "new-worktree" &&
        ((initialCreateFromTab ?? "auto") === "branches" ||
          (initialCreateFromTab ?? "auto") === "github")
      ) {
        return;
      }
      cardRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    open,
    projects,
    accounts,
    defaultProjectId,
    defaultAccountId,
    existingWorktree,
    initialFolderMode,
    initialCreateFromTab,
    canSplit,
    defaultOpenInSplit,
    remoteHost,
    remoteHostsData,
  ]);

  useEffect(() => {
    if (!open || !selectedProjectIdOverride) return;
    if (
      selectedHostIdOverride !== undefined &&
      selectedHostIdOverride !== selectedHostId
    ) {
      handleSelectHostChange(selectedHostIdOverride);
      return;
    }
    if (activeProjects.some((p) => p.id === selectedProjectIdOverride)) {
      setProjectId(selectedProjectIdOverride);
      setConversationId(null);
      onConsumeProjectIdOverride();
    }
  }, [
    open,
    selectedProjectIdOverride,
    selectedHostIdOverride,
    selectedHostId,
    activeProjects,
    onConsumeProjectIdOverride,
  ]);

  const selectedProject = activeProjects.find((p) => p.id === projectId) ?? null;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const acpPromise = activeHostId
      ? api.remoteRpc<AcpAdapterStatus[]>(activeHostId, "acp.status", {})
      : api.acpStatus();
    void acpPromise
      .then((list) => {
        if (!cancelled) setAcpStatuses(list);
      })
      .catch(() => {
        if (!cancelled) setAcpStatuses([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeHostId]);

  useEffect(() => {
    if (!open || !selectedProject) {
      setProjectWorktrees([]);
      return;
    }
    const cached = worktreesByProject?.get(selectedProject.id);
    if (cached) {
      setProjectWorktrees(cached.filter((w) => w.state !== "removed"));
    }
    let cancelled = false;
    const listReq = activeHostId
      ? api.remoteRpc<WorktreeInfo[]>(activeHostId, "worktree.list", {
          project_id: selectedProject.id,
        })
      : api.worktreeList(selectedProject.id);
    void listReq
      .then((list) => {
        if (cancelled) return;
        const active = list.filter((w) => w.state !== "removed");
        setProjectWorktrees(active);
        setSelectedExistingWorktreeId((prev) =>
          prev && active.some((w) => w.id === prev) ? prev : active[0]?.id ?? "",
        );
      })
      .catch(() => {
        if (!cancelled && !cached) setProjectWorktrees([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, selectedProject, activeHostId, worktreesByProject]);

  useEffect(() => {
    if (!open || !selectedProject) return;
    let cancelled = false;
    setWtBranchesLoading(true);
    setWtBranchesError(null);

        const branchesReq = activeHostId
      ? api.remoteRpc<{
          current: string | null;
          branches: string[];
          remotes?: string[];
          branch_details?: WorktreeBranch[];
          worktrees_root?: string | null;
        }>(activeHostId, "worktree.branches", { project_id: selectedProject.id })
      : api.worktreeBranches(selectedProject.id);

    void branchesReq
      .then((res) => {
        if (cancelled) return;
        const details =
          res.branch_details ??
          res.branches.map((name) => ({
            name,
            remote: null,
            current: name === res.current,
            worktree_path: null,
            last_commit_at: null,
          }));
        setWtBranchDetails(details);
        setWtBranches(res.branches);
        setWtRoot(res.worktrees_root ?? null);
        const remotes =
          res.remotes ??
          [...new Set(details.map((b) => b.remote).filter((r): r is string => Boolean(r)))];
        if (!wtBaseTouched) {
          const defaultName = res.current ?? res.branches[0] ?? "";
          const hasOriginMatch =
            defaultName &&
            details.some((b) => b.remote === "origin" && b.name === defaultName);
          if (hasOriginMatch) {
            setWtBase(`origin/${defaultName}`);
          } else {
            setWtBase(defaultName);
          }
        }
        if (folderMode === "new-worktree" && createFromTab === "branches" && remotes.length > 0) {
          void Promise.all(
            remotes.map(async (remote) => ({
              remote,
              result: await (activeHostId
                ? api.remoteRpc<{ ok: boolean }>(activeHostId, "worktree.fetch", {
                    project_id: selectedProject.id,
                    remote,
                  })
                : api.worktreeFetch(selectedProject.id, remote)
              ).catch(() => ({ ok: false })),
            })),
          ).then((updates) => {
            if (cancelled) return;
            const failed = updates.find((u) => !u.result.ok);
            if (failed) setWtBranchesError(es.worktreeOpen.offline(failed.remote));
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setWtBranches([]);
          setWtBranchDetails([]);
          setWtBranchesError(es.worktreeOpen.loadError);
        }
      })
      .finally(() => {
        if (!cancelled) setWtBranchesLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    open,
    selectedProject,
    activeHostId,
    wtBaseTouched,
    folderMode,
    createFromTab,
    wtBranchesReloadTick,
  ]);

  useEffect(() => {
    if (!open || !selectedProject || folderMode !== "new-worktree") return;
    let cancelled = false;
    const agentForSuggest =
      agent === "none"
        ? "term"
        : agent === "custom"
          ? splitCommandString(customCmd)[0] || null
          : agent;
    const titleForSuggest = titleTouched ? title.trim() || null : null;

    const suggestReq = activeHostId
      ? api.remoteRpc<{ branch: string; base: string; path: string }>(
          activeHostId,
          "worktree.suggest_branch",
          {
            project_id: selectedProject.id,
            agent: agentForSuggest,
            title: titleForSuggest,
          },
        )
      : api.worktreeSuggestBranch({
          projectId: selectedProject.id,
          agent: agentForSuggest,
          title: titleForSuggest,
        });

    void suggestReq
      .then((res) => {
        if (cancelled) return;
        setWtSuggestedBranch(res.branch);
        setWtSuggestedPath(res.path);
        if (!wtBranchTouched && createFromTab !== "auto") {
          setWtBranch(res.branch);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [
    open,
    selectedProject,
    folderMode,
    createFromTab,
    agent,
    customCmd,
    title,
    titleTouched,
    wtBranchTouched,
    activeHostId,
  ]);

  const autoGithubRef = useMemo(
    () => (createFromTab === "auto" ? parseAutoGithubRef(autoInput) : null),
    [createFromTab, autoInput],
  );

  useEffect(() => {
    const needsGithub =
      open &&
      selectedProject &&
      folderMode === "new-worktree" &&
      (createFromTab === "github" || autoGithubRef !== null);
    if (!needsGithub || !selectedProject) return;

    let cancelled = false;
    const q = createFromTab === "github" ? githubQuery.trim() || null : null;
    const delayMs = createFromTab === "github" && q ? 200 : 0;

    const timer = window.setTimeout(() => {
      if (cancelled) return;
      setGithubState((prev) => githubTabStartLoading(prev));

      const fetchKind = (kind: "pr" | "issue") =>
        activeHostId
          ? api.remoteRpc<GithubItem[]>(activeHostId, "github.list", {
              project_id: selectedProject.id,
              kind,
              ...(q ? { query: q } : {}),
            })
          : api.githubList({
              project_id: selectedProject.id,
              kind,
              query: q,
            });

      void Promise.allSettled([fetchKind("pr"), fetchKind("issue")]).then(
        ([prRes, issueRes]) => {
          if (cancelled) return;
          setGithubState((prev) =>
            githubTabResolve(prev, {
              prs: prRes.status === "fulfilled" ? prRes.value : [],
              issues: issueRes.status === "fulfilled" ? issueRes.value : [],
              prError:
                prRes.status === "rejected" ? extractErrorText(prRes.reason) : null,
              issueError:
                issueRes.status === "rejected"
                  ? extractErrorText(issueRes.reason)
                  : null,
            }),
          );
        },
      );
    }, delayMs);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    open,
    selectedProject,
    activeHostId,
    folderMode,
    createFromTab,
    autoGithubRef !== null,
    githubQuery,
    githubReloadTick,
  ]);

  const activeExistingWorktree = useMemo(() => {
    if (existingWorktree && existingWorktree.project_id === projectId) {
      return existingWorktree;
    }
    return projectWorktrees.find((w) => w.id === selectedExistingWorktreeId) ?? null;
  }, [existingWorktree, projectId, projectWorktrees, selectedExistingWorktreeId]);

  const effectiveCwd =
    folderMode === "existing-worktree" && activeExistingWorktree
      ? activeExistingWorktree.path
      : selectedProject
        ? selectedProject.path
        : customCwd.trim();

  const agentAccounts = useMemo(
    () =>
      agent === "none" || agent === "custom"
        ? []
        : filterAccountsByAgent(activeAccounts, agent),
    [activeAccounts, agent],
  );

  useEffect(() => {
    if (!open || mode !== "terminal" || agent !== "claude" || folderMode === "new-worktree") {
      return;
    }
    setConversationId(null);
    if (!effectiveCwd) {
      setConversations([]);
      setLoadingConvs(false);
      return;
    }

    let cancelled = false;
    setLoadingConvs(true);
    const convsReq = activeHostId
      ? api.remoteRpc<ClaudeConversation[]>(activeHostId, "claude.conversations", {
          cwd: effectiveCwd,
          account_id: accountId,
        })
      : api.claudeConversations(effectiveCwd, accountId);

    void convsReq
      .then((list) => {
        if (!cancelled) setConversations(list);
      })
      .catch(() => {
        if (!cancelled) setConversations([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingConvs(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, mode, agent, folderMode, effectiveCwd, accountId, activeHostId]);

  const autoTitlePlaceholder = useMemo(() => {
    if (folderMode === "new-worktree") {
      if (createFromTab === "github" && githubState.selected) {
        return githubState.selected.title || `#${githubState.selected.number}`;
      }
      if (createFromTab === "auto" && autoInput.trim()) {
        return autoInput.trim();
      }
      if (wtBranch.trim()) {
        return wtBranch.split("/").pop() || wtBranch.trim();
      }
    }
    const prefix =
      agent === "none"
        ? "bash"
        : agent === "custom"
          ? splitCommandString(customCmd)[0] || "cmd"
          : PRESET_SHORT[agent];
    return selectedProject ? `${prefix} · ${selectedProject.name}` : prefix;
  }, [
    folderMode,
    createFromTab,
    githubState.selected,
    autoInput,
    wtBranch,
    agent,
    customCmd,
    selectedProject,
  ]);

  useEffect(() => {
    if (!open || suppressed) return;
    const anyOpen = projectOpen || runInOpen;
    const onKey = (e: KeyboardEvent) => {
      if (isSubmitShortcut(e)) {
        e.preventDefault();
        e.stopPropagation();
        void submitForm();
        return;
      }
      const action = resolveDialogKey(e.key, anyOpen);
      if (action === "close-dropdown") {
        e.preventDefault();
        e.stopPropagation();
        setProjectOpen(false);
        setRunInOpen(false);
      } else if (action === "close-dialog") {
        e.preventDefault();
        e.stopPropagation();
        if (worktreeJob.isOpening) {
          return;
        }
        if (worktreeJob.hasError) {
          worktreeJob.backToForm();
        } else if (worktreeJob.showPanel || worktreeJob.isActive) {
          worktreeJob.cancel(true);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const chatAgentKind: AgentKind | null =
    mode === "chat" && agent !== "none" && agent !== "custom" ? agent : null;
  const currentAdapter = chatAgentKind
    ? acpStatuses.find((s) => s.agent === chatAgentKind) ?? null
    : null;
  const adapterMissing = Boolean(currentAdapter && !currentAdapter.installed);
  const installCommand =
    currentAdapter?.package
      ? `npm install --prefix ${pasDataDir}/acp ${currentAdapter.package}`
      : null;

  async function handleInstallAdapter(targetAgent: AgentKind) {
    setInstallingAdapter(true);
    setInstallError(null);
    try {
      if (activeHostId) {
        await api.remoteRpc(activeHostId, "acp.install", { agent: targetAgent });
        const updated = await api.remoteRpc<AcpAdapterStatus[]>(
          activeHostId,
          "acp.status",
          {},
        );
        setAcpStatuses(updated);
      } else {
        await api.acpInstall(targetAgent);
        const updated = await api.acpStatus();
        setAcpStatuses(updated);
      }
      setConfirmInstallAgent(null);
    } catch (err) {
      setInstallError(String(err));
    } finally {
      setInstallingAdapter(false);
    }
  }

  function handleGoToWorktreeBranch(branch: WorktreeBranch) {
    const wt = projectWorktrees.find((w) => w.branch === branch.name);
    if (wt?.session_id && onGoToSession) {
      onGoToSession(wt.session_id);
      onClose();
      return;
    }
    const matchingSession = activeSessions.find(
      (s) =>
        branch.worktree_path &&
        s.cwd === branch.worktree_path &&
        s.state.state !== "exited",
    );
    if (matchingSession && onGoToSession) {
      onGoToSession(matchingSession.id);
      onClose();
      return;
    }
    if (wt) {
      setFolderMode("existing-worktree");
      setSelectedExistingWorktreeId(wt.id);
      return;
    }
    setFolderMode("existing-worktree");
  }

  function handleSelectHostChange(nextHostId: string | null) {
    setSelectedHostId(nextHostId);
    const nextRuntime = nextHostId ? remoteHostsData?.get(nextHostId) ?? null : null;
    const nextProjects = nextRuntime ? nextRuntime.projects : projects;
    const nextAccounts = nextRuntime ? nextRuntime.accounts : accounts;
    const nextAgents = nextRuntime?.agents ?? nextRuntime?.probe?.agents ?? null;

    setProjectId(nextProjects[0]?.id ?? "");
    const nextAgent = pickInitialAgent(nextAgents);
    setAgent(nextAgent);
    setMode(
      nextAgent === "none" || nextAgent === "custom" ? "terminal" : agentOpenMode(nextAgent),
    );
    const accts =
      nextAgent === "none" || nextAgent === "custom"
        ? []
        : filterAccountsByAgent(nextAccounts, nextAgent);
    setAccountId(accts[0]?.id ?? null);
    setWtBase("");
    setWtBaseTouched(false);
    setWtBranch("");
    setWtBranchTouched(false);
    setSelectedRemoteBranch(null);
    setGithubQuery("");
    setGithubState(createInitialGithubTabState());
    setError(null);
  }

  function handleSelectGithubItem(selection: GithubSelection) {
    setGithubState((prev) => ({ ...prev, selected: selection }));
    if (!wtBranchTouched) {
      if (selection.kind === "pr" && selection.branch) {
        setWtBranch(selection.branch);
      } else if (selection.kind === "issue") {
        setWtBranch("");
      }
    }
    setError(null);
  }

  async function submitForm() {
    if (submitting || installingAdapter || (mode === "chat" && adapterMissing)) return;
    setError(null);
    setCreatedNotice(null);

    const effectiveMode: SessionMode =
      agent === "none" || agent === "custom" ? "terminal" : mode;
    const command =
      agent === "none"
        ? emptyTerminalCommand()
        : buildNewSessionCommand(
            agent as AgentPreset,
            customCmd,
            effectiveMode === "terminal" && folderMode !== "new-worktree"
              ? conversationId
              : null,
          );
    if (command.length === 0) {
      setError(es.newSessionDialog.errorNoCommand);
      return;
    }

    let cwd = selectedProject ? selectedProject.path : customCwd.trim();
    if (!cwd) {
      setError(es.newSessionDialog.errorNoCwd);
      return;
    }

    const selectedAccount =
      agentAccounts.find((a) => a.id === accountId) ?? null;
    const effectiveTitle = title.trim() || null;
    const resolvedFirstMessage: string | null = firstMessage.trim() || null;

    const draftForm: NewSessionFormResult = {
      projectId: selectedProject ? selectedProject.id : null,
      accountId:
        agent === "none" || agent === "custom" ? null : selectedAccount?.id ?? null,
      command,
      title: effectiveTitle,
      cwd,
      mode: effectiveMode,
      worktree: null,
      openInSplit: canSplit && openInSplit,
      splitDir: defaultSplitDir,
      firstMessage: resolvedFirstMessage,
      remoteHostId: activeHostId,
    };

    if (selectedProject && folderMode === "existing-worktree") {
      if (!activeExistingWorktree) {
        setError(es.newSessionDialog.existingWorktreeSelectError);
        return;
      }
      draftForm.cwd = activeExistingWorktree.path;
    } else if (selectedProject && folderMode === "new-worktree") {
      let githubTarget: GithubSelection | null = null;
      if (createFromTab === "github") {
        if (!githubState.selected) {
          setError(es.newSessionDialog.githubSelectError);
          return;
        }
        githubTarget = githubState.selected;
      } else if (createFromTab === "auto") {
        const autoRes = resolveAutoWorktreeTarget(autoInput, wtBranchDetails);
        if (autoRes.kind === "github-ref") {
          const candidates = resolveAutoGithubCandidates(
            autoRes.ref,
            githubState.prs,
            githubState.issues,
          );
          if (
            githubState.selected &&
            githubState.selected.number === autoRes.ref.number
          ) {
            githubTarget = githubState.selected;
          } else if (candidates[0]) {
            githubTarget = {
              kind: candidates[0].kind,
              number: candidates[0].number,
              ...(candidates[0].title ? { title: candidates[0].title } : {}),
              ...(candidates[0].kind === "pr"
                ? { branch: candidates[0].branch ?? null }
                : {}),
            };
          }
        }
      }

      let source: WorktreeSource | null = null;
      let targetLabel: string | null = null;
      let prNumber: number | null = null;
      let issueNumber: number | null = null;

      if (githubTarget) {
        if (githubTarget.kind === "pr") {
          source = { kind: "pr", number: githubTarget.number };
          targetLabel = `PR nº ${githubTarget.number}`;
          prNumber = githubTarget.number;
        } else {
          source = { kind: "issue", number: githubTarget.number };
          targetLabel = `issue nº ${githubTarget.number}`;
          issueNumber = githubTarget.number;
        }
      } else if (createFromTab === "branches") {
        if (!selectedRemoteBranch) {
          setError(es.worktreeOpen.invalid);
          return;
        }
        if (selectedRemoteBranch.worktree_path) {
          draftForm.cwd = selectedRemoteBranch.worktree_path;
        } else if (selectedRemoteBranch.remote) {
          source = {
            kind: "branch",
            branch: selectedRemoteBranch.name,
            remote: `${selectedRemoteBranch.remote}/${selectedRemoteBranch.name}`,
          };
          targetLabel = selectedRemoteBranch.name;
        } else {
          source = {
            kind: "branch",
            branch: selectedRemoteBranch.name,
            base: null,
          };
          targetLabel = selectedRemoteBranch.name;
        }
      } else if (createFromTab === "auto") {
        const resolved = resolveAutoWorktreeTarget(autoInput, wtBranchDetails);
        if (resolved.kind === "current-branch") {
          setError(es.newSessionDialog.autoHintCurrentBranch(resolved.branch.name));
          return;
        }
        if (resolved.kind === "existing-worktree" && resolved.branch.worktree_path) {
          draftForm.cwd = resolved.branch.worktree_path;
        } else if (resolved.kind === "existing-branch") {
          if (resolved.branch.remote) {
            source = {
              kind: "branch",
              branch: resolved.branch.name,
              remote: `${resolved.branch.remote}/${resolved.branch.name}`,
            };
          } else {
            source = {
              kind: "branch",
              branch: resolved.branch.name,
              base: null,
            };
          }
          targetLabel = resolved.branch.name;
        } else if (resolved.kind === "new-branch") {
          const branchName = wtBranchTouched
            ? wtBranch.trim() || resolved.branchName
            : resolved.branchName;
          source = {
            kind: "branch",
            branch: branchName,
            base: wtBase.trim() || null,
          };
          targetLabel = branchName;
        } else {
          const branchName = wtBranch.trim() || null;
          source = {
            kind: "branch",
            branch: branchName,
            base: wtBase.trim() || null,
          };
          targetLabel = branchName;
        }
      } else {
        const branchName = wtBranch.trim() || null;
        source = {
          kind: "branch",
          branch: branchName,
          base: wtBase.trim() || null,
        };
        targetLabel = branchName;
      }

      if (source) {
        const branchNameForView =
          source.kind === "branch" ? source.branch ?? null : null;
        await worktreeJob.start({
          projectId: selectedProject.id,
          projectName: selectedProject.name,
          projectPath: selectedProject.path,
          agent,
          source,
          targetLabel,
          branchName: branchNameForView,
          prNumber,
          issueNumber,
          draftForm,
          hostId: activeHostId,
          ensureTrust:
            onEnsureTrust &&
            (agent === "claude" || agent === "codex" || agent === "agy")
              ? () =>
                  onEnsureTrust({
                    projectId: selectedProject.id,
                    projectPath: selectedProject.path,
                    agent,
                    hostId: activeHostId,
                  })
              : undefined,
        });
        return;
      }
    }

    setSubmitting(true);
    try {
      await onSubmit(draftForm);
      finishAfterCreateSuccess();
    } catch (err) {
      const msg = String(err);
      setError(
        msg.includes("BRANCH_EXISTS") || msg.includes("DIRTY_MAIN") || msg.includes("INVALID")
          ? formatWorktreeBranchError(err)
          : msg,
      );
    } finally {
      setSubmitting(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void submitForm();
  }

  if (!open) return null;

  return (
    <div
      className="pas-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-session-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !suppressed) {
          if (worktreeJob.isOpening) return;
          if (worktreeJob.hasError) {
            worktreeJob.backToForm();
          } else if (worktreeJob.showPanel || worktreeJob.isActive) {
            worktreeJob.cancel(true);
          } else {
            onClose();
          }
        }
      }}
    >
      <form
        ref={cardRef}
        tabIndex={-1}
        className="pas-dialog-card pas-ns-card"
        style={{ outline: "none" }}
        onSubmit={handleSubmit}
      >
        <div className="pas-ns-head">
          <h4 id="new-session-title">
            {activeRemoteHost
              ? es.sshRemote.remoteNewSessionTitle(activeRemoteHost.name)
              : es.newSessionDialog.title}
          </h4>
          <button
            type="button"
            className="pas-ns-x"
            aria-label={es.newSessionDialog.close}
            disabled={worktreeJob.isOpening}
            onClick={() => {
              if (worktreeJob.isOpening) return;
              if (worktreeJob.hasError) {
                worktreeJob.backToForm();
              } else if (worktreeJob.showPanel || worktreeJob.isActive) {
                worktreeJob.cancel(true);
              } else {
                onClose();
              }
            }}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {worktreeJob.showPanel && worktreeJob.state && worktreeJob.state.job ? (
          <WorktreeProgress
            projectName={worktreeJob.state.projectName}
            projectPath={worktreeJob.state.projectPath}
            agent={worktreeJob.state.agent}
            targetLabel={worktreeJob.state.targetLabel}
            branchName={worktreeJob.state.branchName}
            prNumber={worktreeJob.state.prNumber}
            issueNumber={worktreeJob.state.issueNumber}
            steps={worktreeJob.steps}
            progress={worktreeJob.state.job.progress}
            logTail={worktreeJob.state.job.log_tail}
            errorTitle={worktreeJob.state.errorTitle}
            errorMessage={worktreeJob.state.errorMessage}
            existingWorktreePath={worktreeJob.state.existingWorktreePath}
            stepStartedAtMs={worktreeJob.state.stepStartedAtMs}
            busy={worktreeJob.busy}
            onCancel={() => worktreeJob.cancel(true)}
            onBackToForm={() => worktreeJob.backToForm()}
            onRetry={() => worktreeJob.retry()}
            onOpenExisting={(existingPath) => worktreeJob.openExisting(existingPath)}
          />
        ) : (
        <>

        <div className="pas-ns-g2">
          <ProjectCombobox
            open={projectOpen}
            onOpenChange={(next) => {
              if (next) setRunInOpen(false);
              setProjectOpen(next);
            }}
            projects={activeProjects}
            recentProjectIds={recentProjectIds}
            selectedProjectId={projectId}
            remoteHostName={activeRemoteHost?.name ?? null}
            onSelectProject={(id) => {
              setProjectId(id);
              setSelectedRemoteBranch(null);
              setGithubQuery("");
              setGithubState(createInitialGithubTabState());
              setWtBase("");
              setWtBaseTouched(false);
              setWtBranch("");
              setWtBranchTouched(false);
              setConversationId(null);
              setError(null);
            }}
            onRequestBrowseFolder={(tab) => onRequestAddProject(activeHostId, tab)}
            onManageProjects={() => {
              onClose();
              onManageProjects?.();
            }}
          />

          <ExecutionTargetSelect
            open={runInOpen}
            onOpenChange={(next) => {
              if (next) setProjectOpen(false);
              setRunInOpen(next);
            }}
            targets={executionTargets}
            selectedHostId={activeHostId}
            onSelectHostId={handleSelectHostChange}
          />
        </div>

        {!selectedProject && (
          <div className="pas-ns-field">
            <label htmlFor="ns-cwd">{es.newSessionDialog.cwdLabel}</label>
            <input
              id="ns-cwd"
              className="pas-input"
              type="text"
              value={customCwd}
              placeholder={es.newSessionDialog.cwdPlaceholder}
              onChange={(e) => setCustomCwd(e.target.value)}
            />
          </div>
        )}

        {selectedProject && (
          <div className="pas-ns-section">
            <div className="pas-ns-lbl" id="ns-where-label">
              {es.newSessionDialog.whereLabel}
            </div>
            <div className="pas-ns-seg" role="radiogroup" aria-labelledby="ns-where-label">
              {(
                [
                  ["main", es.newSessionDialog.whereMainFolder],
                  ["new-worktree", es.newSessionDialog.whereNewWorktree],
                  ["existing-worktree", es.newSessionDialog.whereExistingWorktree],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={folderMode === value}
                  className={`pas-ns-seg-btn${folderMode === value ? " is-on" : ""}`}
                  onClick={() => {
                    setFolderMode(value);
                    setError(null);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}

        {selectedProject && folderMode === "existing-worktree" && (
          <div className="pas-ns-section">
            <div className="pas-ns-res" role="listbox" aria-label={es.newSessionDialog.whereExistingWorktree}>
              {projectWorktrees.length === 0 ? (
                <div className="pas-ns-empty">{es.newSessionDialog.existingWorktreesEmpty}</div>
              ) : (
                projectWorktrees.map((wt) => {
                  const isSel = activeExistingWorktree?.id === wt.id;
                  return (
                    <button
                      key={wt.id}
                      type="button"
                      role="option"
                      aria-selected={isSel}
                      className={`pas-ns-it${isSel ? " is-hov" : ""}`}
                      onClick={() => {
                        setSelectedExistingWorktreeId(wt.id);
                        setError(null);
                      }}
                    >
                      <GitBranch size={14} aria-hidden="true" />
                      <code className="pas-ns-branch-code">{wt.branch}</code>
                      <span className="pas-ns-it-meta">{shortenHomePath(wt.path)}</span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}

        {selectedProject && folderMode === "new-worktree" && (
          <CreateFromSection
            tab={createFromTab}
            onTabChange={(nextTab) => {
              setCreateFromTab(nextTab);
              setError(null);
            }}
            baseBranch={wtBase}
            availableBaseBranches={wtBranches}
            onBaseBranchChange={(nextBase) => {
              setWtBaseTouched(true);
              setWtBase(nextBase);
            }}
            autoInput={autoInput}
            onAutoInputChange={(value) => {
              setAutoInput(value);
              const resolved = resolveAutoWorktreeTarget(value, wtBranchDetails);
              if (resolved.kind === "github-ref") {
                const candidates = resolveAutoGithubCandidates(
                  resolved.ref,
                  githubState.prs,
                  githubState.issues,
                );
                if (candidates.length === 1) {
                  handleSelectGithubItem({
                    kind: candidates[0].kind,
                    number: candidates[0].number,
                    ...(candidates[0].title ? { title: candidates[0].title } : {}),
                    ...(candidates[0].kind === "pr"
                      ? { branch: candidates[0].branch ?? null }
                      : {}),
                  });
                } else {
                  setGithubState((prev) =>
                    prev.selected?.number === resolved.ref.number
                      ? prev
                      : { ...prev, selected: null },
                  );
                }
                return;
              }
              setGithubState((prev) => (prev.selected ? { ...prev, selected: null } : prev));
              if (resolved.kind === "new-branch" && !wtBranchTouched) {
                setWtBranch(resolved.branchName);
              } else if (resolved.kind === "existing-branch" && !wtBranchTouched) {
                setWtBranch(resolved.branch.name);
              }
            }}
            nameInput={wtBranch}
            onNameInputChange={(value) => {
              setWtBranchTouched(true);
              setWtBranch(value);
            }}
            branches={wtBranchDetails}
            branchesLoading={wtBranchesLoading}
            branchesError={wtBranchesError}
            onRetryBranches={() => setWtBranchesReloadTick((n) => n + 1)}
            selectedBranch={selectedRemoteBranch}
            onSelectBranch={(br) => {
              setSelectedRemoteBranch(br);
              if (!wtBranchTouched) setWtBranch(br.name);
              setError(null);
            }}
            onGoToExistingWorktree={handleGoToWorktreeBranch}
            branchQuery={branchQuery}
            onBranchQueryChange={setBranchQuery}
            destinationPath={
              selectedRemoteBranch
                ? selectedRemoteBranch.worktree_path ||
                  computeBranchDestination(wtRoot, selectedRemoteBranch.name)
                : computeWorktreePreviewPath(wtSuggestedPath, wtSuggestedBranch, wtBranch)
            }
            githubPrs={githubState.prs}
            githubIssues={githubState.issues}
            githubQuery={githubQuery}
            onGithubQueryChange={setGithubQuery}
            githubLoading={githubState.loading}
            githubError={githubState.error}
            onRetryGithub={() => setGithubReloadTick((n) => n + 1)}
            selectedGithub={githubState.selected}
            onSelectGithub={handleSelectGithubItem}
          />
        )}

        <AgentAccountSection
          agent={agent}
          onAgentChange={(nextAgent) => {
            setAgent(nextAgent);
            setMode(
              nextAgent === "none" || nextAgent === "custom"
                ? "terminal"
                : agentOpenMode(nextAgent),
            );
            const nextAccounts =
              nextAgent === "none" || nextAgent === "custom"
                ? []
                : filterAccountsByAgent(activeAccounts, nextAgent);
            setAccountId(nextAccounts[0]?.id ?? null);
            setConfirmInstallAgent(null);
            setInstallError(null);
            setError(null);
          }}
          accountId={accountId}
          onAccountChange={setAccountId}
          agentAccounts={agentAccounts}
          quotasByAccountId={activeQuotas}
          mode={mode}
          onModeChange={(nextMode) => {
            setMode(nextMode);
            setConfirmInstallAgent(null);
            setInstallError(null);
            setError(null);
          }}
          customCmd={customCmd}
          onCustomCmdChange={setCustomCmd}
          remoteHost={activeRemoteHost}
          currentAdapter={currentAdapter}
          adapterMissing={adapterMissing}
          installCommand={installCommand}
          confirmInstallAgent={confirmInstallAgent}
          onRequestInstall={(target) => {
            setInstallError(null);
            setConfirmInstallAgent(target);
          }}
          installingAdapter={installingAdapter}
          installError={installError}
          onInstallAdapter={(target) => void handleInstallAdapter(target)}
        />

        <AdvancedSection
          expanded={advancedOpen}
          onToggle={() => setAdvancedOpen((v) => !v)}
          showNewBranchField={Boolean(selectedProject && folderMode === "new-worktree")}
          wtBranch={wtBranch}
          wtBranchPlaceholder={wtSuggestedBranch}
          onWtBranchChange={(value) => {
            setWtBranchTouched(true);
            setWtBranch(value);
          }}
          title={title}
          titlePlaceholder={autoTitlePlaceholder}
          onTitleChange={(value) => {
            setTitleTouched(true);
            setTitle(value);
          }}
          firstMessage={firstMessage}
          firstMessagePlaceholder={
            folderMode === "new-worktree" &&
            ((createFromTab === "github" && githubState.selected?.kind === "issue") ||
              (createFromTab === "auto" &&
                autoGithubRef !== null &&
                githubState.selected?.kind === "issue")) &&
            githubState.selected
              ? es.newSessionDialog.githubIssueFirstMessagePlaceholder(
                  githubState.selected.number,
                )
              : undefined
          }
          onFirstMessageChange={setFirstMessage}
          canSplit={canSplit}
          openInSplit={openInSplit}
          onOpenInSplitChange={setOpenInSplit}
          showConversationPicker={
            agent === "claude" && mode === "terminal" && folderMode !== "new-worktree"
          }
          conversations={conversations}
          conversationId={conversationId}
          loadingConvs={loadingConvs}
          onConversationChange={setConversationId}
        />

        {createdNotice && (
          <p className="pas-ns-notice" role="status">
            {createdNotice}
          </p>
        )}
        {error && (
          <p className="pas-field-error" role="alert">
            {error}
          </p>
        )}

        <div className="pas-ns-foot">
          <div className="pas-ns-sw-wrap">
            <button
              id="ns-create-another"
              type="button"
              role="switch"
              aria-checked={createAnother}
              aria-labelledby="ns-create-another-lbl"
              className={`pas-ns-sw${createAnother ? " is-on" : ""}`}
              onClick={() => setCreateAnother((v) => !v)}
            />
            <label
              id="ns-create-another-lbl"
              htmlFor="ns-create-another"
              className="pas-ns-sw-lbl"
            >
              {es.newSessionDialog.createAnother}
            </label>
          </div>

          <button type="button" className="pas-btn" onClick={onClose}>
            {es.newSessionDialog.cancel}
          </button>
          <button
            ref={submitBtnRef}
            type="submit"
            className="pas-btn is-primary"
            disabled={submitting || installingAdapter || (mode === "chat" && adapterMissing)}
          >
            <span>
              {submitting ? es.newSessionDialog.submitting : es.newSessionDialog.submit}
            </span>
            <kbd>{es.newSessionDialog.shortcutCtrlEnter}</kbd>
          </button>
        </div>
        </>
        )}
      </form>
    </div>
  );
}
