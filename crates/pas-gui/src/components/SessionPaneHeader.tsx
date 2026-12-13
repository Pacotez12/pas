import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent } from "react";
import { ChatCircle, Clipboard, Columns, DotsThree, FolderSimple, GitBranch, GitDiff, Info, PencilSimple, PushPin, Rows, TerminalWindow, UserCircle, X } from "@phosphor-icons/react";
import { api, type AccountInfo, type GitIdentity, type SessionInfo, type SessionState } from "../api/pas";
import { es } from "../i18n/es";
import type { SplitDir } from "../state/layout";
import { formatSince } from "../state/sidebar";
import { AgentLogo, type AgentLogoKind } from "./AgentLogo";
import { SessionStateIndicator } from "./SessionStateIndicator";
import { PrControls } from "./PrControls";
import "../chat.css";

export function formatChatElapsed(ms: number, now: number, isDone: boolean): string {
  return formatSince(ms, now, isDone ? { state: "idle" } : { state: "running" });
}

export function pathBaseName(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

export function buildGitMismatchNotice(email: string | null, account: string | null): string {
  return `Tus commits salen como ${email ?? "un correo no configurado"}, pero la cuenta ${account ?? "activa"} no tiene ese correo. Revisá git config y agregá el correo a GitHub si corresponde.`;
}

export function formatGitConfigSource(source: string | null): string {
  if (!source) return "Configuración de Git";
  const origin = source.split("\n")[0].replace(/^file:/, "").replace(/\s+(user\.(name|email))\s+.*$/, "");
  if (origin === ".git/config" || origin.endsWith("/.git/config")) return ".git/config del repo";
  if (origin.endsWith("/.gitconfig") || origin === ".gitconfig") return "~/.gitconfig (global)";
  return origin || "Configuración de Git";
}

function GitHubMark({ size = 14 }: { size?: number }) {
  return (
    <svg className="pas-github-mark" width={size} height={size} viewBox="0 0 24 24" aria-label="GitHub" role="img">
      <path fill="currentColor" d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12Z" />
    </svg>
  );
}

export function resolveAgentLogoKind(
  session: SessionInfo | undefined,
  account: AccountInfo | undefined,
): AgentLogoKind {
  if (account) {
    return account.agent === "agy" ? "antigravity" : account.agent;
  }
  const first = session?.command[0] ?? "";
  const base = (first.split("/").pop() ?? "").toLowerCase();
  if (base === "claude" || base === "claude-agent-acp" || base.startsWith("claude-")) {
    return "claude";
  }
  if (base === "codex" || base === "codex-acp" || base.startsWith("codex-")) {
    return "codex";
  }
  if (base === "agy" || base === "agy-acp" || base.includes("antigravity")) {
    return "antigravity";
  }
  return "command";
}

export function usePaneHeaderContext(
  projectId: string | null | undefined,
  isRunning: boolean,
): { projectName: string | null; waitingCount: number; nowMs: number } {
  const [projectName, setProjectName] = useState<string | null>(null);
  const [waitingCount, setWaitingCount] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    if (!projectId) {
      setProjectName(null);
      return;
    }
    void api
      .listProjects()
      .then((projects) => {
        if (cancelled) return;
        const found = projects.find((p) => p.id === projectId);
        setProjectName(found?.name ?? null);
      })
      .catch(() => {
        if (!cancelled) setProjectName(null);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  useEffect(() => {
    let disposed = false;
    const states = new Map<string, string>();
    const recompute = () => {
      let count = 0;
      for (const st of states.values()) {
        if (st === "waiting") count += 1;
      }
      setWaitingCount(count);
    };

    void api
      .listSessions()
      .then((list) => {
        if (disposed) return;
        for (const s of list) states.set(s.id, s.state.state);
        recompute();
      })
      .catch(() => {});

    let unState: (() => void) | null = null;
    let unCreated: (() => void) | null = null;
    let unRemoved: (() => void) | null = null;
    void (async () => {
      unState = await api.onState((ev) => {
        if (disposed) return;
        states.set(ev.id, ev.state.state);
        recompute();
      });
      unCreated = await api.onCreated((ev) => {
        if (disposed) return;
        states.set(ev.info.id, ev.info.state.state);
        recompute();
      });
      unRemoved = await api.onRemoved((ev) => {
        if (disposed) return;
        states.delete(ev.id);
        recompute();
      });
    })();

    return () => {
      disposed = true;
      unState?.();
      unCreated?.();
      unRemoved?.();
    };
  }, []);

  useEffect(() => {
    if (!isRunning) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isRunning]);

  return { projectName, waitingCount, nowMs };
}

export function formatTerminalDimensions(
  cols: number,
  rows: number,
  agentLabel?: string,
  version?: string,
): string {
  const base = `Terminal ${cols}×${rows}`;
  if (!agentLabel) return base;
  return version ? `${base} · ${agentLabel} ${version}` : `${base} · ${agentLabel}`;
}

export function formatSessionAccountLabel(accountName: string, model?: string | null): string {
  return model?.trim() ? `${accountName} · ${model.trim()}` : accountName;
}

export function terminalToChatLabel(waiting: boolean): string {
  return waiting ? "Pasar cuando termine" : "Pasar a chat";
}

export function isPaneNarrow(width: number): boolean {
  return width < 520;
}

export function formatPaneStateTitle(
  state: SessionState["state"],
  stateChangedAt: number,
  nowMs: number,
): string {
  const labels: Record<SessionState["state"], string> = {
    starting: es.chat.stateLabels.starting,
    running: "Trabajando",
    waiting: "Te necesita",
    idle: "Quieto",
    interrupted: es.chat.stateLabels.interrupted,
    exited: "Terminó",
  };
  if (state === "starting") return labels[state];
  return `${labels[state]} · ${formatChatElapsed(stateChangedAt, nowMs, state === "idle" || state === "exited")}`;
}

function titleIncludesProject(title: string | undefined, projectName: string | undefined): boolean {
  const t = title?.trim();
  const p = projectName?.trim();
  if (!t || !p) return false;
  const escaped = p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, "iu").test(t);
}

export function resolvePaneHeaderMeta(
  projectName: string | undefined,
  branch: string | null,
  title?: string,
): { text: string; hasBranch: boolean } {
  const effectiveProject = titleIncludesProject(title, projectName) ? undefined : projectName;
  const parts = [effectiveProject, branch].filter((p): p is string => Boolean(p));
  return {
    text: parts.join(" · "),
    hasBranch: Boolean(branch),
  };
}

export function GitAccount({
  gitIdentity,
  accountPinned,
  accountVisible,
  setAccountHover,
  setAccountPinned,
}: {
  gitIdentity: GitIdentity;
  accountPinned: boolean;
  accountVisible: boolean;
  setAccountHover: (value: boolean) => void;
  setAccountPinned: (value: boolean | ((value: boolean) => boolean)) => void;
}) {
  return <div className="pas-git-account-wrap" onMouseEnter={() => setAccountHover(true)} onMouseLeave={() => { if (!accountPinned) setAccountHover(false); }}>
    <button type="button" data-testid="git-account" className={`pas-git-account${gitIdentity.mismatch ? " is-warn" : ""}${accountPinned ? " is-pinned" : ""}`} title={gitIdentity.account ? `Cuenta de Git: ${gitIdentity.account}` : "Sin cuenta de Git"} aria-label={gitIdentity.account ? `Cuenta de Git: ${gitIdentity.account}` : "Sin cuenta de Git"} aria-expanded={accountVisible} onClick={() => setAccountPinned((pinned) => !pinned)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setAccountPinned(true); } }}>
      {gitIdentity.provider === "github" && gitIdentity.account ? <GitHubMark /> : <UserCircle size={14} aria-hidden="true" />}
      <span className="pas-git-account-name">{gitIdentity.account ? `${gitIdentity.account} · git` : "sin cuenta de git"}</span>
      {gitIdentity.mismatch && <span className="pas-git-warning-icon" role="img" aria-label="Aviso">!</span>}
    </button>
    {accountVisible && <div className={`pas-git-account-details${accountPinned ? " is-pinned" : ""}`} data-testid="git-account-details">
      {accountPinned && <div className="pas-git-account-top"><PushPin size={16} weight="fill" aria-hidden="true" /> Fijado <button type="button" aria-label="Cerrar detalles de cuenta" onClick={() => setAccountPinned(false)}><X size={16} aria-hidden="true" /></button></div>}
      {gitIdentity.account && <div className="pas-git-row"><b>Push y PR con</b><span><GitHubMark /> {gitIdentity.account} · {gitIdentity.host}</span></div>}
      {gitIdentity.commit_email && gitIdentity.mismatch && <p className="pas-git-note"><Info size={14} aria-hidden="true" />{buildGitMismatchNotice(gitIdentity.commit_email, gitIdentity.account)}</p>}
      <div className="pas-git-row"><b>Commits como</b><span className="pas-git-commit"><span title={gitIdentity.commit_name ?? "—"}>{gitIdentity.commit_name ?? "—"}</span> <code title={gitIdentity.commit_email ?? "sin correo"}>{gitIdentity.commit_email ?? "sin correo"}</code></span></div>
      {gitIdentity.repo && <div className="pas-git-row"><b>Repo</b><code>{gitIdentity.repo}</code></div>}
      {gitIdentity.source && <div className="pas-git-row"><b>Sale de</b><code title={formatGitConfigSource(gitIdentity.source)}>{formatGitConfigSource(gitIdentity.source)}</code></div>}
      {accountPinned && gitIdentity.commit_email && <div className="pas-git-actions"><button type="button" onClick={() => void navigator.clipboard?.writeText(gitIdentity.commit_email ?? "")}>Copiar correo</button><button type="button" onClick={() => { if (gitIdentity.repo) window.open(`https://${gitIdentity.host}/${gitIdentity.repo}`, "_blank", "noopener"); }}>Abrir en GitHub</button></div>}
    </div>}
  </div>;
}

interface SessionPaneHeaderProps {
  account?: AccountInfo;
  model?: string | null;
  sessionId?: string;
  sessionMode?: "chat" | "terminal";
  agentLogo: AgentLogoKind;
  title: string;
  projectName?: string;
  branch: string | null;
  state?: SessionState;
  hasWorked?: boolean;
  stateChangedAt: number;
  nowMs: number;
  waitingCount: number;
  onContextMenu: (e: MouseEvent<HTMLDivElement>) => void;
  onKeyDown?: (e: ReactKeyboardEvent<HTMLDivElement>) => void;
  onOpenQuickTerminal?: () => void;
  editingTitle?: boolean;
  onStartRename?: () => void;
  onCommitRename?: (newTitle: string) => void;
  onCancelRename?: () => void;
  changesOpen?: boolean;
  changesCount?: number;
  onToggleChanges?: () => void;
  compact?: boolean;
  onConvertToChat?: () => Promise<void>;
  onSplit?: (dir: SplitDir) => void;
  onClose?: () => void;
}

export function PaneMoreActionsMenu({
  onCloseMenu,
  onOpenQuickTerminal,
  canConvert = false,
  waitForIdle = false,
  onConvertToChat,
  onToggleChanges,
  onSplit,
  onRename,
  onCloseSession,
}: {
  onCloseMenu: () => void;
  onOpenQuickTerminal?: () => void;
  canConvert?: boolean;
  waitForIdle?: boolean;
  onConvertToChat?: () => void;
  onToggleChanges?: () => void;
  onSplit?: (dir: SplitDir) => void;
  onRename?: () => void;
  onCloseSession?: () => void;
}) {
  const hasTop = Boolean(onOpenQuickTerminal || canConvert || onToggleChanges);
  const hasSessionActions = Boolean(onRename || onCloseSession);
  return (
    <div className="pas-menu pas-chat-head-more-menu" role="menu" onMouseDown={(event) => event.stopPropagation()}>
      {onOpenQuickTerminal && (
        <button type="button" role="menuitem" className="pas-menu-item" onClick={() => { onCloseMenu(); onOpenQuickTerminal(); }}>
          <TerminalWindow size={16} aria-hidden="true" />
          <span>{es.pane.quickTerminal}</span>
        </button>
      )}
      {canConvert && onConvertToChat && (
        <button type="button" role="menuitem" className="pas-menu-item" onClick={() => { onCloseMenu(); onConvertToChat(); }}>
          <ChatCircle size={16} aria-hidden="true" />
          <span>{terminalToChatLabel(waitForIdle)}</span>
        </button>
      )}
      {onToggleChanges && (
        <button type="button" role="menuitem" className="pas-menu-item" onClick={() => { onCloseMenu(); onToggleChanges(); }}>
          <GitDiff size={16} aria-hidden="true" />
          <span>{es.pane.changes}</span>
        </button>
      )}
      {hasTop && (onSplit || hasSessionActions) && <div className="pas-menu-sep" />}
      {onSplit && (
        <>
          <button type="button" role="menuitem" className="pas-menu-item" onClick={() => { onCloseMenu(); onSplit("row"); }}>
            <Columns size={16} aria-hidden="true" />
            <span>{es.pane.splitRight}</span>
            <span className="pas-menu-shortcut">{es.pane.splitRightShortcut}</span>
          </button>
          <button type="button" role="menuitem" className="pas-menu-item" onClick={() => { onCloseMenu(); onSplit("col"); }}>
            <Rows size={16} aria-hidden="true" />
            <span>{es.pane.splitDown}</span>
            <span className="pas-menu-shortcut">{es.pane.splitDownShortcut}</span>
          </button>
        </>
      )}
      {onSplit && hasSessionActions && <div className="pas-menu-sep" />}
      {onRename && (
        <button type="button" role="menuitem" className="pas-menu-item" onClick={() => { onCloseMenu(); onRename(); }}>
          <PencilSimple size={16} aria-hidden="true" />
          <span>{es.pane.rename}</span>
        </button>
      )}
      {onCloseSession && (
        <button type="button" role="menuitem" className="pas-menu-item" onClick={() => { onCloseMenu(); onCloseSession(); }}>
          <X size={16} aria-hidden="true" />
          <span>{es.pane.closeSession}</span>
          <span className="pas-menu-shortcut">{es.pane.closeSessionShortcut}</span>
        </button>
      )}
    </div>
  );
}

/**
 * Encabezado píldora compartido entre ChatPane y TerminalPane.
 */
export function SessionPaneHeader({
  account,
  model,
  sessionId,
  sessionMode = "terminal",
  agentLogo,
  title,
  projectName,
  branch,
  state,
  hasWorked,
  stateChangedAt,
  nowMs,
  waitingCount,
  onContextMenu,
  onKeyDown,
  onOpenQuickTerminal,
  editingTitle,
  onStartRename,
  onCommitRename,
  onCancelRename,
  changesOpen,
  changesCount,
  onToggleChanges,
  compact = false,
  onConvertToChat,
  onSplit,
  onClose,
}: SessionPaneHeaderProps) {
  const stateKind = state?.state ?? "idle";
  const [localEditing, setLocalEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isEditing = editingTitle ?? localEditing;
  const [gitIdentity, setGitIdentity] = useState<GitIdentity | null>(null);
  const [accountHover, setAccountHover] = useState(false);
  const [accountPinned, setAccountPinned] = useState(false);
  const [confirmConvert, setConfirmConvert] = useState(false);
  const [waitForIdle, setWaitForIdle] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [openPrRequest, setOpenPrRequest] = useState(0);
  const [fetchedChangesCount, setFetchedChangesCount] = useState(0);
  const detailsRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLDivElement | null>(null);
  const canConvert = sessionMode === "terminal" && Boolean(onConvertToChat) && Boolean(sessionId) && (agentLogo === "claude" || agentLogo === "codex") && Boolean(state);
  const agentWorking = stateKind === "running" || stateKind === "waiting";
  const canRename = Boolean(onStartRename || onCommitRename);
  const hasMoreActions = Boolean(onOpenQuickTerminal || canConvert || onToggleChanges || onSplit || canRename || onClose);
  const resolvedChangesCount = changesCount ?? fetchedChangesCount;
  const headerMeta = resolvePaneHeaderMeta(projectName, branch, title);

  useEffect(() => {
    if (changesCount !== undefined || !sessionId || !onToggleChanges) return;
    let cancelled = false;
    const refreshChangesCount = () => {
      void api.diffGet(sessionId, { kind: "uncommitted" }).then((res) => {
        if (!cancelled) setFetchedChangesCount(res.files.length);
      }).catch(() => {
        if (!cancelled) setFetchedChangesCount(0);
      });
    };
    refreshChangesCount();
    let unCp: (() => void) | undefined;
    let unChat: (() => void) | undefined;
    void api.onCheckpointChanged((ev) => {
      if (!cancelled && ev.session_id === sessionId) refreshChangesCount();
    }).then((u) => {
      if (cancelled) u();
      else unCp = u;
    }).catch(() => {});
    void api.onChatEvent((ev) => {
      if (!cancelled && ev.id === sessionId && ev.event.type === "diff") refreshChangesCount();
    }).then((u) => {
      if (cancelled) u();
      else unChat = u;
    }).catch(() => {});
    window.addEventListener("focus", refreshChangesCount);
    return () => {
      cancelled = true;
      unCp?.();
      unChat?.();
      window.removeEventListener("focus", refreshChangesCount);
    };
  }, [changesCount, sessionId, stateKind, Boolean(onToggleChanges)]);

  useEffect(() => {
    if (!moreOpen) return;
    const close = (event: globalThis.MouseEvent | globalThis.KeyboardEvent) => {
      if (event.type === "keydown" && (event as KeyboardEvent).key !== "Escape") return;
      if (event.type === "mousedown" && moreRef.current?.contains(event.target as Node)) return;
      setMoreOpen(false);
    };
    document.addEventListener("mousedown", close, true);
    document.addEventListener("keydown", close, true);
    return () => {
      document.removeEventListener("mousedown", close, true);
      document.removeEventListener("keydown", close, true);
    };
  }, [moreOpen]);

  useEffect(() => {
    if (!detailsOpen) return;
    const close = (event: globalThis.MouseEvent | globalThis.KeyboardEvent) => {
      if (event.type === "keydown" && (event as KeyboardEvent).key !== "Escape") return;
      if (event.type === "mousedown" && detailsRef.current?.contains(event.target as Node)) return;
      setDetailsOpen(false);
    };
    document.addEventListener("mousedown", close, true);
    document.addEventListener("keydown", close, true);
    return () => {
      document.removeEventListener("mousedown", close, true);
      document.removeEventListener("keydown", close, true);
    };
  }, [detailsOpen]);

  useEffect(() => {
    if (waitForIdle && !agentWorking) {
      setWaitForIdle(false);
      void onConvertToChat?.();
    }
  }, [agentWorking, onConvertToChat, waitForIdle]);

  async function confirmConversion() {
    setConfirmConvert(false);
    if (agentWorking) {
      setWaitForIdle(true);
      return;
    }
    await onConvertToChat?.();
  }

  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    void api.gitIdentity(sessionId).then((next) => {
      if (!cancelled) setGitIdentity(next);
    }).catch(() => {
      if (!cancelled) setGitIdentity(null);
    });
    return () => { cancelled = true; };
  }, [sessionId]);

  useEffect(() => {
    if (!accountPinned) return;
    const close = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" || event.key === "Esc" || event.key === "\uE00C" || event.code === "Escape" || event.keyCode === 27) {
        setAccountPinned(false);
        setAccountHover(false);
      }
    };
    window.addEventListener("keydown", close, true);
    window.addEventListener("keyup", close, true);
    document.addEventListener("keydown", close, true);
    return () => { window.removeEventListener("keydown", close, true); window.removeEventListener("keyup", close, true); document.removeEventListener("keydown", close, true); };
  }, [accountPinned]);

  const accountVisible = Boolean(gitIdentity?.account || gitIdentity?.provider === "none") && (accountHover || accountPinned);

  useEffect(() => {
    if (isEditing) {
      setDraft(title);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [isEditing, title]);

  function finishRename(save: boolean) {
    setLocalEditing(false);
    const trimmed = draft.trim();
    if (save && trimmed && trimmed !== title) {
      onCommitRename?.(trimmed);
    } else {
      onCancelRename?.();
    }
  }

  return (
    <>
    <div
      className={`pas-pane-header pas-chat-head${compact ? " is-compact" : ""}`}
      data-compact={compact ? "true" : undefined}
      tabIndex={onKeyDown ? 0 : undefined}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
    >
      <span
        className="pas-chat-logo-wrap"
        data-testid="session-agent-logo"
        data-agent={agentLogo}
      >
        <AgentLogo agent={agentLogo} size={16} />
      </span>
      {isEditing ? (
        <input
          ref={inputRef}
          type="text"
          className="pas-head-rename-input"
          value={draft}
          aria-label="Nombre de la sesión"
          onMouseDown={(e) => e.stopPropagation()}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              finishRename(true);
            } else if (e.key === "Escape") {
              e.preventDefault();
              finishRename(false);
            }
          }}
          onBlur={() => finishRename(true)}
        />
      ) : (
        <button
          type="button"
          className="pas-chat-head-title"
          data-testid="pane-title-btn"
          title={title}
          aria-expanded={detailsOpen}
          onClick={() => setDetailsOpen((open) => !open)}
        >
          {title}
        </button>
      )}
      {!isEditing && headerMeta.text && (
        <span className="pas-chat-head-meta" data-testid="pane-head-meta" title={headerMeta.text}>
          {headerMeta.text}
        </span>
      )}
      <span className="pas-spacer" />
      <span className="pas-chat-head-state" data-testid="pane-state" title={formatPaneStateTitle(stateKind, stateChangedAt, nowMs)}>
        <SessionStateIndicator state={state} hasWorked={hasWorked} />
        <span data-testid="pane-state-time" className="pas-pane-state-time">{formatChatElapsed(stateChangedAt, nowMs, stateKind === "idle" || stateKind === "exited")}</span>
      </span>
      {onToggleChanges && (
        <button
          type="button"
          className={`pas-header-changes-btn pas-chat-head-changes${changesOpen ? " is-on" : ""}`}
          data-testid="header-changes-btn"
          aria-label="Cambios"
          title="Cambios"
          aria-pressed={changesOpen}
          onClick={onToggleChanges}
        >
          <GitDiff size={16} aria-hidden="true" />
          <span>
            {es.pane.changes}
            {resolvedChangesCount > 0 && (
              <>
                {" "}
                <span className="pas-header-changes-count">{resolvedChangesCount}</span>
              </>
            )}
          </span>
        </button>
      )}
      {hasMoreActions && (
        <div ref={moreRef} className="pas-chat-head-more">
          <button
            type="button"
            className="pas-icon-button pas-chat-head-more-trigger"
            data-testid="session-head-more"
            aria-label={es.pane.moreActions}
            title={es.pane.moreActions}
            aria-expanded={moreOpen}
            aria-haspopup="menu"
            onClick={() => setMoreOpen((open) => !open)}
          >
            <DotsThree size={18} weight="bold" aria-hidden="true" />
          </button>
          {moreOpen && (
            <PaneMoreActionsMenu
              onCloseMenu={() => setMoreOpen(false)}
              onOpenQuickTerminal={onOpenQuickTerminal}
              canConvert={canConvert}
              waitForIdle={waitForIdle}
              onConvertToChat={() => setConfirmConvert(true)}
              onToggleChanges={onToggleChanges}
              onSplit={onSplit}
              onRename={canRename ? () => {
                if (onStartRename) onStartRename();
                else setLocalEditing(true);
              } : undefined}
              onCloseSession={onClose}
            />
          )}
        </div>
      )}
      {confirmConvert && (
        <div className="pas-confirm-popover" role="dialog" aria-label="Pasar esta sesión a chat" onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void confirmConversion(); } if (event.key === "Escape") setConfirmConvert(false); }}>
          <strong>Pasar esta sesión a chat</strong>
          <p>Seguís la misma conversación en el historial de chat.</p>
          <div><button type="button" className="pas-btn pas-btn-sm" onClick={() => setConfirmConvert(false)}>Cancelar</button><button type="button" className="pas-btn pas-btn-sm is-primary" onClick={() => void confirmConversion()}>Pasar a chat</button></div>
        </div>
      )}
    </div>
    <div className="pas-pane-footer" data-testid="pane-footer">
      <span className="pas-pane-footer-item"><FolderSimple size={14} aria-hidden="true" /><span>{projectName ?? "sin proyecto"}</span></span>
      {branch && <span className="pas-pane-footer-item"><GitBranch size={14} aria-hidden="true" /><span title={branch}>{branch}</span></span>}
      {gitIdentity && <GitAccount gitIdentity={gitIdentity} accountPinned={accountPinned} accountVisible={accountVisible} setAccountHover={setAccountHover} setAccountPinned={setAccountPinned} />}
      <span className="pas-spacer" />
      {sessionId && <PrControls sessionId={sessionId} mode={sessionMode} openRequest={openPrRequest} />}
    </div>
    {detailsOpen && <div ref={detailsRef} className="pas-menu pas-pane-details" data-testid="pane-details" role="dialog" aria-label="Detalles de la sesión">
      <div className="pas-pane-details-row"><b>Proyecto</b><span>{projectName ?? "sin proyecto"}</span></div>
      <div className="pas-pane-details-row"><b>Rama</b><span>{branch ?? "sin rama"}{branch && <button type="button" data-testid="pane-details-copy-branch" aria-label="Copiar rama" title="Copiar rama" onClick={() => void navigator.clipboard?.writeText(branch)}><Clipboard size={14} aria-hidden="true" /></button>}</span></div>
      <div className="pas-pane-details-row"><b>Git</b><span>{gitIdentity?.account ?? "sin cuenta de git"}</span></div>
      <div className="pas-pane-details-row"><b>PR</b><span>{sessionId ? <button type="button" className="pas-link-button" onClick={() => { setDetailsOpen(false); setOpenPrRequest((request) => request + 1); }}>Abrir PR</button> : "sin PR"}</span></div>
      <div className="pas-pane-details-row"><b>Cuenta</b><span>{account ? <span className="pas-session-account-wrap"><button type="button" data-testid="session-account" className="pas-session-account" style={{ "--session-account-color": account.color } as CSSProperties} aria-describedby="session-account-pop"><AgentLogo agent={account.agent === "agy" ? "antigravity" : account.agent} size={14} /><span>{formatSessionAccountLabel(account.name, model)}</span></button><span role="tooltip" data-testid="session-account-pop" id="session-account-pop" className="pas-session-account-pop"><strong>Cuenta</strong><span>{account.name}</span><strong>Correo</strong><span>{account.identity?.email ?? "sin correo"}</span><strong>Plan</strong><span>{account.identity?.plan ?? "—"}</span><strong>Carpeta</strong><span>{account.config_dir}</span></span></span> : "sin cuenta"}</span></div>
      <div className="pas-menu-sep" />
      {canConvert && <button type="button" className="pas-menu-item" data-testid="pass-to-chat" onClick={() => { setDetailsOpen(false); setConfirmConvert(true); }}><ChatCircle size={16} aria-hidden="true" /><span>{terminalToChatLabel(waitForIdle)}</span></button>}
      {onOpenQuickTerminal && <button type="button" className="pas-menu-item" onClick={() => { setDetailsOpen(false); onOpenQuickTerminal(); }}><TerminalWindow size={16} aria-hidden="true" /><span>Abrir terminal</span></button>}
    </div>}
    </>
  );
}
