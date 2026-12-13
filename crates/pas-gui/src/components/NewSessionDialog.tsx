import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  CaretDown,
  ChatCircle,
  Check,
  FolderPlus,
  GitBranch,
  Terminal,
  TerminalWindow,
  WarningCircle,
} from "@phosphor-icons/react";
import { AgentLogo } from "./AgentLogo";
import {
  api,
  type AccountInfo,
  type AcpAdapterStatus,
  type AgentKind,
  type ClaudeConversation,
  type ProjectInfo,
  type Quota,
  type SessionMode,
  type WorktreeInfo,
  type WorktreeRequest,
} from "../api/pas";
import { es } from "../i18n/es";
import { filterAccountsByAgent } from "../state/accounts";
import { buildAgentCardOptions, resolveDialogKey } from "../state/dialog";
import type { SplitDir } from "../state/layout";
import {
  buildNewSessionCommand,
  PRESET_SHORT,
  splitCommandString,
  type AgentPreset,
} from "../state/sessionCommand";
import { computeWorktreePreviewPath } from "../state/worktree";
import { agentOpenMode } from "../state/agentOpenMode";
import type { RemoteAgentAvailability } from "../state/ssh";

const MONTHS_ES = [
  "ene",
  "feb",
  "mar",
  "abr",
  "may",
  "jun",
  "jul",
  "ago",
  "sep",
  "oct",
  "nov",
  "dic",
];

function formatConvDateShort(epochSec: number): string {
  if (!epochSec) return "";
  const d = new Date(epochSec * 1000);
  return `${d.getDate()} ${MONTHS_ES[d.getMonth()]}`;
}

function formatConvDateFull(epochSec: number): string {
  if (!epochSec) return "";
  const d = new Date(epochSec * 1000);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${d.getDate()} ${MONTHS_ES[d.getMonth()]} ${hh}:${mm}`;
}

export interface NewSessionFormResult {
  projectId: string | null;
  accountId: string | null;
  command: string[];
  title: string | null;
  cwd: string;
  mode: SessionMode;
  worktree: WorktreeRequest | null;
  openInSplit: boolean;
  splitDir: SplitDir;
}

interface NewSessionDialogProps {
  open: boolean;
  projects: ProjectInfo[];
  accounts: AccountInfo[];
  quotasByAccountId: Map<string, Quota | null>;
  defaultProjectId: string | null;
  defaultAccountId?: string | null;
  existingWorktree?: WorktreeInfo | null;
  selectedProjectIdOverride: string | null;
  onConsumeProjectIdOverride: () => void;
  onRequestAddProject: () => void;
  suppressed?: boolean;
  canSplit: boolean;
  defaultOpenInSplit: boolean;
  defaultSplitDir: SplitDir;
  remoteHost?: { id: string; name: string; agents?: RemoteAgentAvailability | null } | null;
  onClose: () => void;
  onSubmit: (data: NewSessionFormResult) => Promise<void>;
}

function shortenPath(path: string): string {
  const homeMatch = path.match(/^\/home\/[^/]+(.*)$/);
  return homeMatch ? `~${homeMatch[1]}` : path;
}

export function NewSessionDialog({
  open,
  projects,
  accounts,
  quotasByAccountId,
  defaultProjectId,
  defaultAccountId = null,
  existingWorktree = null,
  selectedProjectIdOverride,
  onConsumeProjectIdOverride,
  onRequestAddProject,
  suppressed = false,
  canSplit,
  defaultOpenInSplit,
  defaultSplitDir,
  remoteHost = null,
  onClose,
  onSubmit,
}: NewSessionDialogProps) {
  const [mode, setMode] = useState<SessionMode>("terminal");
  const [projectId, setProjectId] = useState<string>("");
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [agent, setAgent] = useState<AgentPreset>("claude");
  const [folderMode, setFolderMode] = useState<"main" | "worktree">("main");
  const [wtBranch, setWtBranch] = useState("");
  const [wtBranchTouched, setWtBranchTouched] = useState(false);
  const [wtBase, setWtBase] = useState("");
  const [wtBaseTouched, setWtBaseTouched] = useState(false);
  const [wtBranches, setWtBranches] = useState<string[]>([]);
  const [baseDropdownOpen, setBaseDropdownOpen] = useState(false);
  const [wtSuggestedBranch, setWtSuggestedBranch] = useState("");
  const [wtSuggestedPath, setWtSuggestedPath] = useState("");
  const [wtLoadingSuggest, setWtLoadingSuggest] = useState(false);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [customCmd, setCustomCmd] = useState("");
  const [customCwd, setCustomCwd] = useState("");
  const [conversations, setConversations] = useState<ClaudeConversation[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [convDropdownOpen, setConvDropdownOpen] = useState(false);
  const [loadingConvs, setLoadingConvs] = useState(false);
  const [acpStatuses, setAcpStatuses] = useState<AcpAdapterStatus[]>([]);
  const [pasDataDir, setPasDataDir] = useState("~/.local/share/pas");
  const [confirmInstallAgent, setConfirmInstallAgent] = useState<AgentKind | null>(null);
  const [installingAdapter, setInstallingAdapter] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [titleTouched, setTitleTouched] = useState(false);
  const [openInSplit, setOpenInSplit] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const cardRef = useRef<HTMLFormElement | null>(null);
  const selectWrapRef = useRef<HTMLDivElement | null>(null);
  const convSelectWrapRef = useRef<HTMLDivElement | null>(null);
  const baseSelectWrapRef = useRef<HTMLDivElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    const initialProject =
      existingWorktree && projects.some((p) => p.id === existingWorktree.project_id)
        ? existingWorktree.project_id
        : defaultProjectId && projects.some((p) => p.id === defaultProjectId)
          ? defaultProjectId
          : projects[0]?.id ?? "";
    const initialAgent: AgentPreset = remoteHost?.agents
      ? (["claude", "codex", "agy"] as const).find((k) => remoteHost.agents?.[k]) ?? "custom"
      : "claude";
    const agentAccts = initialAgent === "custom" ? [] : filterAccountsByAgent(accounts, initialAgent);
    const initialAccount =
      defaultAccountId && agentAccts.some((a) => a.id === defaultAccountId)
        ? defaultAccountId
        : agentAccts[0]?.id ?? null;

    setMode(initialAgent === "custom" ? "terminal" : agentOpenMode(initialAgent));
    setProjectId(initialProject);
    setDropdownOpen(false);
    setConvDropdownOpen(false);
    setAgent(initialAgent);
    setFolderMode("main");
    setWtBranch("");
    setWtBranchTouched(false);
    setWtBase("");
    setWtBaseTouched(false);
    setWtBranches([]);
    setBaseDropdownOpen(false);
    setWtSuggestedBranch("");
    setWtSuggestedPath("");
    setWtLoadingSuggest(false);
    setAccountId(initialAccount);
    setCustomCmd("");
    setCustomCwd("");
    setConversations([]);
    setConversationId(null);
    setConfirmInstallAgent(null);
    setInstallingAdapter(false);
    setInstallError(null);
    setTitleTouched(false);
    setOpenInSplit(canSplit && defaultOpenInSplit);
    setError(null);
    setSubmitting(false);

    const acpPromise = remoteHost
      ? api.remoteRpc<AcpAdapterStatus[]>(remoteHost.id, "acp.status", {})
      : api.acpStatus();
    void acpPromise
      .then((list) => setAcpStatuses(list))
      .catch(() => setAcpStatuses([]));
    if (!remoteHost) {
      void api
        .pasDataDir()
        .then((dir) => setPasDataDir(dir))
        .catch(() => {});
    }

    const proj = projects.find((p) => p.id === initialProject);
    const titlePrefix = initialAgent === "custom" ? "cmd" : PRESET_SHORT[initialAgent];
    setTitle(proj ? `${titlePrefix} · ${proj.name}` : titlePrefix);

    const frame = window.requestAnimationFrame(() => {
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
    canSplit,
    defaultOpenInSplit,
    remoteHost,
  ]);

  useEffect(() => {
    if (!open || !selectedProjectIdOverride) return;
    if (projects.some((p) => p.id === selectedProjectIdOverride)) {
      setProjectId(selectedProjectIdOverride);
      setConversationId(null);
      onConsumeProjectIdOverride();
    }
  }, [open, selectedProjectIdOverride, projects, onConsumeProjectIdOverride]);

  const selectedProject = projects.find((p) => p.id === projectId) ?? null;
  const effectiveCwd = existingWorktree
    ? existingWorktree.path
    : selectedProject
      ? selectedProject.path
      : customCwd.trim();
  const agentAccounts = filterAccountsByAgent(accounts, agent);
  const selectedAccount =
    agentAccounts.find((a) => a.id === accountId) ?? null;

  useEffect(() => {
    if (!selectedProject && folderMode === "worktree") {
      setFolderMode("main");
    }
  }, [selectedProject, folderMode]);

  useEffect(() => {
    if (!open || existingWorktree || !selectedProject) {
      return;
    }
    let cancelled = false;
    const branchesReq = remoteHost
      ? api.remoteRpc<{ current: string | null; branches: string[] }>(
          remoteHost.id,
          "worktree.branches",
          { project_id: selectedProject.id },
        )
      : api.worktreeBranches(selectedProject.id);
    void branchesReq
      .then((res) => {
        if (cancelled) return;
        setWtBranches(res.branches);
        if (!wtBaseTouched && res.current) {
          setWtBase(res.current);
        } else if (!wtBaseTouched && !res.current && res.branches[0]) {
          setWtBase(res.branches[0]);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setWtBranches([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, existingWorktree, selectedProject, wtBaseTouched, remoteHost]);

  useEffect(() => {
    if (!open || existingWorktree || !selectedProject || folderMode !== "worktree") {
      return;
    }
    let cancelled = false;
    setWtLoadingSuggest(true);
    const agentForSuggest =
      agent === "custom" ? splitCommandString(customCmd)[0] || null : agent;
    const titleForSuggest = titleTouched ? title.trim() || null : null;

    const suggestReq = remoteHost
      ? api.remoteRpc<{ branch: string; base: string; path: string }>(
          remoteHost.id,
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
        if (!wtBranchTouched) {
          setWtBranch(res.branch);
        }
        if (!wtBaseTouched) {
          setWtBase(res.base);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setWtSuggestedPath("");
      })
      .finally(() => {
        if (!cancelled) {
          setWtLoadingSuggest(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    open,
    existingWorktree,
    selectedProject,
    folderMode,
    agent,
    customCmd,
    title,
    titleTouched,
    wtBranchTouched,
    wtBaseTouched,
    remoteHost,
  ]);

  useEffect(() => {
    if (!open || mode !== "terminal" || agent !== "claude") return;
    setConversationId(null);
    if (!effectiveCwd) {
      setConversations([]);
      setLoadingConvs(false);
      return;
    }

    let cancelled = false;
    setLoadingConvs(true);
    const convsReq = remoteHost
      ? api.remoteRpc<ClaudeConversation[]>(remoteHost.id, "claude.conversations", {
          cwd: effectiveCwd,
          account_id: accountId,
        })
      : api.claudeConversations(effectiveCwd, accountId);
    void convsReq
      .then((list) => {
        if (!cancelled) {
          setConversations(list);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setConversations([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingConvs(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, mode, agent, effectiveCwd, accountId, remoteHost]);

  useEffect(() => {
    if (!open || titleTouched) return;
    const proj = projects.find((p) => p.id === projectId);
    const prefix =
      agent === "custom"
        ? splitCommandString(customCmd)[0] || "cmd"
        : PRESET_SHORT[agent];
    setTitle(proj ? `${prefix} · ${proj.name}` : prefix);
  }, [open, projectId, agent, customCmd, projects, titleTouched]);

  useEffect(() => {
    if (!open || suppressed) return;
    const anyDropdownOpen = dropdownOpen || convDropdownOpen || baseDropdownOpen;
    const onKey = (e: KeyboardEvent) => {
      const action = resolveDialogKey(e.key, anyDropdownOpen);
      if (action === "close-dropdown") {
        e.preventDefault();
        e.stopPropagation();
        setDropdownOpen(false);
        setConvDropdownOpen(false);
        setBaseDropdownOpen(false);
      } else if (action === "close-dialog") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [
    open,
    suppressed,
    dropdownOpen,
    convDropdownOpen,
    baseDropdownOpen,
    onClose,
  ]);

  useEffect(() => {
    if (!dropdownOpen && !convDropdownOpen && !baseDropdownOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (dropdownOpen && selectWrapRef.current && !selectWrapRef.current.contains(target)) {
        setDropdownOpen(false);
      }
      if (
        convDropdownOpen &&
        convSelectWrapRef.current &&
        !convSelectWrapRef.current.contains(target)
      ) {
        setConvDropdownOpen(false);
      }
      if (
        baseDropdownOpen &&
        baseSelectWrapRef.current &&
        !baseSelectWrapRef.current.contains(target)
      ) {
        setBaseDropdownOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [dropdownOpen, convDropdownOpen, baseDropdownOpen]);

  const selectedConversation =
    conversations.find((c) => c.id === conversationId) ?? null;

  const chatAgentKind: AgentKind | null =
    mode === "chat" && agent !== "custom" ? agent : null;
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
      if (remoteHost) {
        await api.remoteRpc(remoteHost.id, "acp.install", { agent: targetAgent });
        const updated = await api.remoteRpc<AcpAdapterStatus[]>(
          remoteHost.id,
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

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const effectiveAgent: AgentPreset =
      mode === "chat" && agent === "custom" ? "claude" : agent;
    const command = buildNewSessionCommand(
      effectiveAgent,
      customCmd,
      mode === "terminal" ? conversationId : null,
    );
    if (command.length === 0) {
      setError(es.newSessionDialog.errorNoCommand);
      return;
    }

    const cwd = existingWorktree
      ? existingWorktree.path
      : selectedProject
        ? selectedProject.path
        : customCwd.trim();
    if (!cwd) {
      setError(es.newSessionDialog.errorNoCwd);
      return;
    }

    const worktree: WorktreeRequest | null =
      !existingWorktree && selectedProject && folderMode === "worktree"
        ? {
            branch: wtBranch.trim() || null,
            base: wtBase.trim() || null,
          }
        : null;

    setSubmitting(true);
    try {
      await onSubmit({
        projectId: selectedProject ? selectedProject.id : null,
        accountId: effectiveAgent === "custom" ? null : selectedAccount?.id ?? null,
        command,
        title: title.trim() || null,
        cwd,
        mode,
        worktree,
        openInSplit: canSplit && openInSplit,
        splitDir: defaultSplitDir,
      });
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) return null;

  return (
    <div
      className="pas-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-session-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !suppressed) onClose();
      }}
    >
      <form
        ref={cardRef}
        tabIndex={-1}
        className="pas-dialog-card is-wide"
        style={{ outline: "none" }}
        onSubmit={handleSubmit}
      >
        <h4 id="new-session-title">
          {remoteHost ? es.sshRemote.remoteNewSessionTitle(remoteHost.name) : es.newSessionDialog.title}
        </h4>

        <div className="pas-field">
          <label>{es.newSessionDialog.agentLabel}</label>
          <div
            className={`pas-ag-grid${mode === "chat" ? " is-three" : ""}`}
            role="radiogroup"
            aria-label={es.newSessionDialog.agentLabel}
          >
            {buildAgentCardOptions({
              accounts,
              selectedAccountId: accountId ?? "",
              labels: es.newSessionDialog.agentCardLabels,
              emptyAccountSublabel: es.newSessionDialog.emptyAccountSublabel,
              agySublabel: es.newSessionDialog.agySublabel,
              customSublabel: es.newSessionDialog.customSublabel,
              remoteHost,
            })
              .map((card) => (
                <button
                  key={card.value}
                  type="button"
                  role="radio"
                  aria-checked={agent === card.value}
                  disabled={card.disabled}
                  className={`pas-ag-card${agent === card.value ? " is-active" : ""}${card.disabled ? " is-disabled" : ""}`}
                  data-agent={card.value === "custom" ? undefined : card.value}
                  onClick={() => {
                    if (card.disabled) return;
                    setAgent(card.value);
                    setMode(card.value === "custom" ? "terminal" : agentOpenMode(card.value));
                    const nextAccounts = filterAccountsByAgent(accounts, card.value);
                    setAccountId(nextAccounts[0]?.id ?? null);
                    setConvDropdownOpen(false);
                    setConfirmInstallAgent(null);
                    setInstallError(null);
                    setError(null);
                  }}
                >
                  {card.value === "custom" ? (
                    <Terminal size={22} />
                  ) : (
                    <AgentLogo
                      agent={card.value === "agy" ? "antigravity" : card.value}
                      size={22}
                    />
                  )}
                  <span className="pas-ag-card-label">{card.label}</span>
                  {card.sublabel && (
                    <small className="pas-ag-card-sub">{card.sublabel}</small>
                  )}
                </button>
              ))}
          </div>
        </div>

        <div className={selectedProject && !existingWorktree ? "pas-two" : undefined}>
          <div className="pas-field">
            <label>{es.newSessionDialog.modeLabel}</label>
            <div className="pas-seg2" role="radiogroup" aria-label={es.newSessionDialog.modeLabel}>
              {(["terminal", "chat"] as SessionMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={mode === m}
                  className={`pas-seg2-btn${mode === m ? " is-active" : ""}`}
                  onClick={() => {
                    setMode(m);
                    setConfirmInstallAgent(null);
                    setInstallError(null);
                    setError(null);
                    if (m === "chat" && agent === "custom") {
                      setAgent("claude");
                      const nextAccounts = filterAccountsByAgent(accounts, "claude");
                      setAccountId(nextAccounts[0]?.id ?? null);
                    }
                  }}
                >
                  {m === "terminal" ? (
                    <TerminalWindow size={16} aria-hidden="true" />
                  ) : (
                    <ChatCircle size={16} aria-hidden="true" />
                  )}
                  <span>{es.newSessionDialog.modes[m]}</span>
                </button>
              ))}
            </div>
          </div>

          {!existingWorktree && selectedProject && (
            <div className="pas-field">
              <label>{es.newSessionDialog.folderLabel}</label>
              <div
                className="pas-seg2"
                role="radiogroup"
                aria-label={es.newSessionDialog.folderLabel}
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={folderMode === "main"}
                  className={`pas-seg2-btn${folderMode === "main" ? " is-active" : ""}`}
                  onClick={() => {
                    setFolderMode("main");
                    setError(null);
                  }}
                >
                  {es.newSessionDialog.folderMainRepo}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={folderMode === "worktree"}
                  className={`pas-seg2-btn${folderMode === "worktree" ? " is-active" : ""}`}
                  onClick={() => {
                    setFolderMode("worktree");
                    setError(null);
                  }}
                >
                  {es.newSessionDialog.folderNewWorktree}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="pas-field">
          <label id="ns-project-label">{es.newSessionDialog.projectLabel}</label>
          <div ref={selectWrapRef} className="pas-select-wrap">
            <button
              type="button"
              role="combobox"
              aria-labelledby="ns-project-label"
              aria-expanded={dropdownOpen}
              aria-haspopup="listbox"
              className="pas-select-trigger"
              onClick={() => {
                setConvDropdownOpen(false);
                setDropdownOpen((v) => !v);
              }}
            >
              <span className="pas-select-label">
                {selectedProject ? (
                  <>
                    <span>{selectedProject.name}</span>
                    <span className="pas-select-option-path">
                      {shortenPath(selectedProject.path)}
                      {wtBase ? ` · ${wtBase}` : ""}
                    </span>
                  </>
                ) : (
                  es.newSessionDialog.noProjectOption
                )}
              </span>
              <CaretDown size={16} className="pas-select-chevron" />
            </button>

            {dropdownOpen && (
              <div className="pas-select-menu" role="listbox">
                {projects.map((p) => {
                  const isSelected = p.id === projectId;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      className={`pas-select-option${isSelected ? " is-selected" : ""}`}
                      onClick={() => {
                        setProjectId(p.id);
                        setDropdownOpen(false);
                      }}
                    >
                      <span className="pas-select-option-text">
                        {p.name}{" "}
                        <span className="pas-select-option-path">
                          {shortenPath(p.path)}
                        </span>
                      </span>
                      {isSelected && (
                        <Check size={16} style={{ color: "var(--acc)", flex: "none" }} />
                      )}
                    </button>
                  );
                })}
                <button
                  type="button"
                  role="option"
                  aria-selected={projectId === ""}
                  className={`pas-select-option${projectId === "" ? " is-selected" : ""}`}
                  onClick={() => {
                    setProjectId("");
                    setDropdownOpen(false);
                  }}
                >
                  <span className="pas-select-option-text">
                    {es.newSessionDialog.noProjectOption}
                  </span>
                  {projectId === "" && (
                    <Check size={16} style={{ color: "var(--acc)", flex: "none" }} />
                  )}
                </button>
                <div className="pas-menu-sep" />
                <button
                  type="button"
                  role="option"
                  aria-selected={false}
                  className="pas-select-option is-accent"
                  onClick={() => {
                    setDropdownOpen(false);
                    onRequestAddProject();
                  }}
                >
                  <FolderPlus size={16} style={{ flex: "none" }} />
                  <span className="pas-select-option-text">
                    {es.newSessionDialog.addProjectOption}
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>

        {!selectedProject && (
          <div className="pas-field">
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

        {mode === "chat" && adapterMissing && currentAdapter && (
          <div className="pas-adapter-alert" role="status">
            <div className="pas-adapter-alert-head">
              <WarningCircle size={16} style={{ flex: "none", marginTop: 1 }} />
              <span>
                {currentAdapter.agent === "agy"
                  ? es.newSessionDialog.adapterMissingAgy
                  : es.newSessionDialog.adapterMissing(
                      es.newSessionDialog.agents[currentAdapter.agent],
                      currentAdapter.bin,
                    )}
              </span>
            </div>

            {currentAdapter.package && installCommand && (
              confirmInstallAgent === currentAdapter.agent ? (
                <div className="pas-adapter-confirm">
                  <p className="pas-adapter-confirm-intro">
                    {es.newSessionDialog.installAdapterConfirmIntro}
                  </p>
                  <div className="pas-hooks-path">{installCommand}</div>
                  {installError && <p className="pas-field-error">{installError}</p>}
                  <div className="pas-adapter-confirm-actions">
                    <button
                      type="button"
                      className="pas-btn pas-btn-sm"
                      disabled={installingAdapter}
                      onClick={() => {
                        setConfirmInstallAgent(null);
                        setInstallError(null);
                      }}
                    >
                      {es.newSessionDialog.cancel}
                    </button>
                    <button
                      type="button"
                      className="pas-btn pas-btn-sm is-primary"
                      disabled={installingAdapter}
                      onClick={() => void handleInstallAdapter(currentAdapter.agent)}
                    >
                      {installingAdapter
                        ? es.newSessionDialog.installingAdapter
                        : es.newSessionDialog.installAdapterConfirmButton}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="pas-adapter-alert-actions">
                  <button
                    type="button"
                    className="pas-btn pas-btn-sm is-primary"
                    onClick={() => {
                      setInstallError(null);
                      setConfirmInstallAgent(currentAdapter.agent);
                    }}
                  >
                    {es.newSessionDialog.installAdapterButton}
                  </button>
                </div>
              )
            )}
          </div>
        )}

        {agent !== "custom" && (
          <div className="pas-field">
            <label id="ns-account-label">{es.newSessionDialog.accountLabel}</label>
            {agentAccounts.length === 0 ? (
              <div className="pas-select-trigger" aria-live="polite">
                {agent === "agy" ? es.newSessionDialog.agySystemAccount : es.newSessionDialog.noAccountOption}
              </div>
            ) : (
              <div className="pas-account-choices" role="radiogroup" aria-labelledby="ns-account-label">
                {agentAccounts.map((acc, index) => {
                  const isSelected = acc.id === accountId;
                  const quota = quotasByAccountId.get(acc.id);
                  const quotaWindows = quota
                    ? [
                        quota.five_h && { text: `5 h ${Math.round(quota.five_h.used_percent)} %`, percent: quota.five_h.used_percent },
                        quota.week && { text: `7 d ${Math.round(quota.week.used_percent)} %`, percent: quota.week.used_percent },
                      ].filter((window): window is { text: string; percent: number } => Boolean(window))
                    : [];
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      role="radio"
                      aria-labelledby="ns-account-label"
                      data-testid="account-choice"
                      data-account-id={acc.id}
                      aria-checked={isSelected}
                      className={`pas-account-choice${isSelected ? " is-selected" : ""}`}
                      onClick={() => setAccountId(acc.id)}
                      onKeyDown={(event) => {
                        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                        event.preventDefault();
                        const next = event.key === "ArrowDown"
                          ? (index + 1) % agentAccounts.length
                          : (index - 1 + agentAccounts.length) % agentAccounts.length;
                        setAccountId(agentAccounts[next].id);
                        document.querySelector<HTMLButtonElement>(`[data-testid="account-choice"][data-account-id="${agentAccounts[next].id}"]`)?.focus();
                      }}
                    >
                      <span className="pas-account-choice-main">
                        <strong>{acc.name}</strong>
                        <span
                          className={`pas-account-choice-email${acc.identity?.email ? "" : " is-missing"}`}
                        >
                          {acc.identity?.email ?? "sin correo"}
                        </span>
                      </span>
                      {acc.identity?.plan && (
                        <span className="pas-account-choice-plan">{acc.identity.plan}</span>
                      )}
                      <span className="pas-account-choice-quota">
                        {quotaWindows.length > 0
                          ? quotaWindows.map((window, quotaIndex) => (
                              <span key={window.text}>
                                {quotaIndex > 0 ? " · " : ""}
                                <span className={window.percent >= 100 ? "is-error" : window.percent >= 80 ? "is-needed" : undefined}>
                                  {window.text}
                                </span>
                              </span>
                            ))
                          : es.quota.noData}
                      </span>
                      <span className="pas-account-choice-check" aria-hidden="true">
                        {isSelected ? <Check size={16} /> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {existingWorktree && (
          <div className="pas-field">
            <label>{es.newSessionDialog.folderLabel}</label>
            <div className="pas-input" style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="pas-br">
                <GitBranch size={12} />
                <span>{existingWorktree.branch}</span>
              </span>
              <span className="pas-wt-path" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {shortenPath(existingWorktree.path)}
              </span>
            </div>
          </div>
        )}

        {!existingWorktree && selectedProject && folderMode === "worktree" && (
              <>
                <div className="pas-wt-row">
                  <div className="pas-field pas-wt-col-branch">
                    <label htmlFor="ns-wt-branch">
                      {es.newSessionDialog.branchNewLabel}
                    </label>
                    <input
                      id="ns-wt-branch"
                      className="pas-input pas-input-mono"
                      type="text"
                      value={wtBranch}
                      placeholder={es.newSessionDialog.branchPlaceholder}
                      onChange={(e) => {
                        setWtBranchTouched(true);
                        setWtBranch(e.target.value);
                      }}
                    />
                  </div>
                  <div className="pas-field pas-wt-col-base">
                    <label id="ns-wt-base-label">
                      {es.newSessionDialog.baseBranchLabel}
                    </label>
                    <div ref={baseSelectWrapRef} className="pas-select-wrap">
                      <button
                        id="ns-wt-base"
                        type="button"
                        role="combobox"
                        aria-labelledby="ns-wt-base-label"
                        aria-expanded={baseDropdownOpen}
                        aria-haspopup="listbox"
                        className="pas-select-trigger"
                        disabled={wtBranches.length === 0 && !wtBase}
                        onClick={() => {
                          setDropdownOpen(false);
                          setConvDropdownOpen(false);
                          setBaseDropdownOpen((v) => !v);
                        }}
                      >
                        <span className="pas-select-label">
                          {wtBase || es.newSessionDialog.baseBranchPlaceholder}
                        </span>
                        <CaretDown size={16} className="pas-select-chevron" />
                      </button>

                      {baseDropdownOpen && wtBranches.length > 0 && (
                        <div className="pas-select-menu" role="listbox">
                          {wtBranches.map((br) => {
                            const isSelected = br === wtBase;
                            return (
                              <button
                                key={br}
                                type="button"
                                role="option"
                                aria-selected={isSelected}
                                className={`pas-select-option${isSelected ? " is-selected" : ""}`}
                                onClick={() => {
                                  setWtBaseTouched(true);
                                  setWtBase(br);
                                  setBaseDropdownOpen(false);
                                }}
                              >
                                <span className="pas-select-option-text">{br}</span>
                                {isSelected && (
                                  <Check
                                    size={16}
                                    style={{ color: "var(--acc)", flex: "none" }}
                                  />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
                <div className="pas-wt-hint">
                  {wtLoadingSuggest && !wtSuggestedPath ? (
                    es.newSessionDialog.worktreeLoadingSuggestion
                  ) : wtSuggestedPath ? (
                    <>
                      {es.newSessionDialog.worktreeDestinationHint}{" "}
                      <span className="pas-wt-path">
                        {shortenPath(
                          computeWorktreePreviewPath(
                            wtSuggestedPath,
                            wtSuggestedBranch,
                            wtBranch,
                          ),
                        )}
                      </span>
                    </>
                  ) : null}
                </div>
              </>
        )}

        {agent === "custom" && (
          <div className="pas-field">
            <label htmlFor="ns-cmd">{es.newSessionDialog.commandLabel}</label>
            <input
              id="ns-cmd"
              className="pas-input"
              type="text"
              autoFocus
              value={customCmd}
              placeholder={es.newSessionDialog.commandPlaceholder}
              onChange={(e) => setCustomCmd(e.target.value)}
            />
          </div>
        )}

        <div
          className={
            mode === "terminal" && agent === "claude" && folderMode === "main"
              ? "pas-two"
              : undefined
          }
        >
          {mode === "terminal" && agent === "claude" && folderMode === "main" && (
            <div className="pas-field">
              <label id="ns-conv-label">{es.newSessionDialog.conversationLabel}</label>
              <div ref={convSelectWrapRef} className="pas-select-wrap">
                <button
                  type="button"
                  role="combobox"
                  aria-labelledby="ns-conv-label"
                  aria-expanded={convDropdownOpen}
                  aria-haspopup="listbox"
                  className="pas-select-trigger"
                  onClick={() => {
                    setDropdownOpen(false);
                    setConvDropdownOpen((v) => !v);
                  }}
                >
                  <span className="pas-select-label">
                    {selectedConversation
                      ? `${selectedConversation.title}${
                          selectedConversation.modified_at
                            ? ` · ${formatConvDateShort(selectedConversation.modified_at)}`
                            : ""
                        }`
                      : loadingConvs
                        ? es.newSessionDialog.loadingConversations
                        : es.newSessionDialog.newConversation}
                  </span>
                  <CaretDown size={16} className="pas-select-chevron" />
                </button>

                {convDropdownOpen && (
                  <div className="pas-select-menu" role="listbox">
                    <button
                      type="button"
                      role="option"
                      aria-selected={conversationId === null}
                      className={`pas-select-option${conversationId === null ? " is-selected" : ""}`}
                      onClick={() => {
                        setConversationId(null);
                        setConvDropdownOpen(false);
                      }}
                    >
                      <span className="pas-select-option-text">
                        {es.newSessionDialog.newConversation}
                      </span>
                      {conversationId === null && (
                        <Check size={16} style={{ color: "var(--acc)", flex: "none" }} />
                      )}
                    </button>
                    {conversations.map((conv) => {
                      const isSelected = conv.id === conversationId;
                      return (
                        <button
                          key={conv.id}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          className={`pas-select-option${isSelected ? " is-selected" : ""}`}
                          onClick={() => {
                            setConversationId(conv.id);
                            setConvDropdownOpen(false);
                          }}
                        >
                          <span className="pas-select-option-text">{conv.title}</span>
                          <span className="pas-select-option-meta">
                            {formatConvDateFull(conv.modified_at)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="pas-field">
            <label htmlFor="ns-title">{es.newSessionDialog.titleLabel}</label>
            <input
              id="ns-title"
              className="pas-input"
              type="text"
              value={title}
              placeholder={es.newSessionDialog.titlePlaceholder}
              onChange={(e) => {
                setTitleTouched(true);
                setTitle(e.target.value);
              }}
            />
          </div>
        </div>

        {canSplit && (
          <label className="pas-check">
            <input
              type="checkbox"
              checked={openInSplit}
              onChange={(e) => setOpenInSplit(e.target.checked)}
            />
            <span>{es.newSessionDialog.openInSplit}</span>
          </label>
        )}

        {error && <p className="pas-field-error">{error}</p>}

        <div className="pas-dialog-actions">
          <span className="pas-dialog-kbd-hint">
            <b>{es.newSessionDialog.shortcutEnter}</b>{" "}
            {es.newSessionDialog.shortcutEnterLabel} ·{" "}
            <b>{es.newSessionDialog.shortcutEsc}</b>{" "}
            {es.newSessionDialog.shortcutEscLabel}
          </span>
          <button type="button" className="pas-btn" onClick={onClose}>
            {es.newSessionDialog.cancel}
          </button>
          <button
            type="submit"
            className="pas-btn is-primary"
            disabled={submitting || installingAdapter || (mode === "chat" && adapterMissing)}
          >
            {submitting
              ? es.newSessionDialog.submitting
              : mode === "chat"
                ? es.newSessionDialog.submitChat
                : es.newSessionDialog.submit}
          </button>
        </div>
      </form>
    </div>
  );
}
