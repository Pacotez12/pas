import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowClockwise,
  ArrowUUpLeft,
  Bell,
  BellSlash,
  CaretDown,
  CaretRight,
  ChartBar,
  ChatCircle,
  Code,
  Copy,
  FolderOpen,
  FolderPlus,
  GearSix,
  GitBranch,
  GitMerge,
  MagnifyingGlass,
  NotePencil,
  PencilSimple,
  Plugs,
  PlugsConnected,
  Plus,
  Repeat,
  Rows,
  SlidersHorizontal,
  SidebarSimple,
  SquaresFour,
  Terminal,
  TerminalWindow,
  DotsThreeVertical,
  Trash,
  Tray,
  UserCircle,
  Wrench,
  X,
} from "@phosphor-icons/react";
import type {
  AccountInfo,
  GroupInfo,
  OpenTarget,
  ProjectInfo,
  Quota,
  SessionInfo,
  SessionState,
} from "../api/pas";
import pasMarkUrl from "../assets/pas-mark-sin-broche.svg";
import { es } from "../i18n/es";
import "../sidebar.css";
import {
  formatCountdown,
  formatSince,
  finishedTodaySessions,
  groupByState,
  orderSessionsWithChildren,
  sessionAgentDisplayName,
  sessionAgentLogoKind,
  sessionChangedAtMs,
  sessionDisplayTitle,
  sessionNeedsAttention,
  sessionRowActivity,
  sessionStateLabel,
  type SidebarViewMode,
  formatQuotaTooltipLine,
} from "../state/sidebar";
import { ownerAvatarUrl } from "../state/projectAvatar";
import { quotaPillLabel } from "../state/accounts";
import { AgentLogo } from "./AgentLogo";
import { GithubMark } from "./AssociateRepoDialog";
import { canAssociateRepo } from "../state/associateRepo";
import { SessionStateIndicator, StateIcon } from "./SessionStateIndicator";
import { flipDeltas, playFlip, prefersReducedMotion } from "../state/motion";
import {
  remoteQuotaAccountLabel,
  sshHostToSessionState,
  sshStateIcon,
  sshStateLabel,
  type RemoteHostRuntimeData,
  type RemoteQuotaItem,
  type SshHostView,
} from "../state/ssh";
import {
  isQuotaOverThreshold,
  pickQuotaWindow,
  quotaWindowLevel,
  remainingPercentOf,
  resolveQuotaAppearance,
  usedPercentOf,
  type QuotaAppearancePrefs,
} from "../state/quotaDisplay";

interface SidebarProps {
  groups: GroupInfo[];
  projects: ProjectInfo[];
  sessions: SessionInfo[];
  accounts: AccountInfo[];
  accountsById: Map<string, AccountInfo>;
  quotasByAccountId: Map<string, Quota | null>;
  quotaPrefs?: Partial<QuotaAppearancePrefs>;
  lastActivityBySessionId: Map<string, string>;
  activeSessionId: string | null;
  viewMode: SidebarViewMode;
  onChangeViewMode: (mode: SidebarViewMode) => void;
  inboxOpen?: boolean;
  inboxPendingCount?: number;
  onOpenInbox?: () => void;
  overviewOpen: boolean;
  onOpenOverview: () => void;
  paletteOpen: boolean;
  accountsViewOpen: boolean;
  settingsViewOpen: boolean;
  usageViewOpen?: boolean;
  recurringViewOpen?: boolean;
  recurringActiveCount?: number;
  onOpenPalette: () => void;
  onOpenAccounts: () => void;
  onOpenSettings: () => void;
  onOpenUsage?: () => void;
  onOpenRecurring?: () => void;
  onOpenExtensions?: () => void;
  onNewSession: () => void;
  onNewSessionForProject: (project: ProjectInfo) => void;
  onSelectSession: (sessionId: string) => void;
  onAddProject: () => void;
  onOpenProjectPath: (project: ProjectInfo, target: OpenTarget) => void;
  onCopyPath: (path: string) => void;
  onRenameProject: (project: ProjectInfo) => void;
  onMoveProject: (projectId: string, groupId: string) => void;
  onCreateGroupAndMove: (project: ProjectInfo) => void;
  onUnpinProject: (projectId: string) => void;
  onRemoveProject: (project: ProjectInfo) => void;
  onOpenWorktrees: (project: ProjectInfo) => void;
  onOpenWorktree?: (project: ProjectInfo) => void;
  onAssociateRepo?: (project: ProjectInfo) => void;
  onOpenPorts?: (project: ProjectInfo) => void;
  onOpenSetup?: (project: ProjectInfo) => void;
  onRenameGroup: (group: GroupInfo) => void;
  onKeepSession?: (sessionId: string) => void;
  compactRows?: boolean;
  onToggleCompactRows?: () => void;
  collapsed?: boolean;
  toggleSidebarShortcut?: string;
  onToggleCollapsed?: () => void;
  mutedSessionIds?: ReadonlySet<string>;
  onRenameSession?: (session: SessionInfo) => void;
  onToggleMuteSession?: (sessionId: string) => void;
  onCloseSession?: (sessionId: string) => void;
  sshHosts?: SshHostView[];
  selectedSshHostId?: string | null;
  onSelectSshHost?: (host: SshHostView) => void;
  onConnectSshHost?: (host: SshHostView) => void;
  onDisconnectSshHost?: (host: SshHostView) => void;
  onOpenSshTerminal?: (host: SshHostView) => void;
  onRefreshSshHosts?: () => void;
  onAddSshHost?: () => void;
  remoteHostsData?: ReadonlyMap<string, RemoteHostRuntimeData>;
  remoteQuotaItems?: RemoteQuotaItem[];
  onNewSessionForSshHost?: (host: SshHostView, projectId?: string | null) => void;
  onAddProjectForSshHost?: (host: SshHostView) => void;
  onSelectRemoteSession?: (hostId: string, sessionId: string) => void;
  onCloseRemoteSession?: (hostId: string, sessionId: string) => void;
}

interface RepoContextState {
  project: ProjectInfo;
  x: number;
  y: number;
  showMoveSubmenu: boolean;
}

interface GroupContextState {
  group: GroupInfo;
  x: number;
  y: number;
}

export function sanitizeSessionActivity(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/(?:\s*[›>])+$/, "").trim();
  if (!cleaned || /^[›>❯$%#\s]+$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function folderBasename(path: string): string {
  const clean = path.replace(/\/+$/, "");
  const parts = clean.split("/");
  return parts[parts.length - 1] || clean;
}

function clampMenuPosition(x: number, y: number, width: number, height: number) {
  const maxX = Math.max(8, window.innerWidth - width - 8);
  const maxY = Math.max(8, window.innerHeight - height - 8);
  return {
    left: Math.min(x, maxX),
    top: Math.min(y, maxY),
  };
}

export function orderRailProjects(
  groups: readonly GroupInfo[],
  projects: readonly ProjectInfo[],
): ProjectInfo[] {
  const projectsByGroup = new Map<string, ProjectInfo[]>();
  for (const project of projects) {
    const list = projectsByGroup.get(project.group_id) ?? [];
    list.push(project);
    projectsByGroup.set(project.group_id, list);
  }
  const ordered: ProjectInfo[] = [];
  const seen = new Set<string>();
  for (const group of groups) {
    for (const project of projectsByGroup.get(group.id) ?? []) {
      ordered.push(project);
      seen.add(project.id);
    }
  }
  for (const project of projects) {
    if (!seen.has(project.id)) {
      ordered.push(project);
    }
  }
  return ordered;
}

export function repoUrgencyDotClass(
  repoSessions: readonly SessionInfo[],
): "is-need" | "is-work" | "is-err" | "is-ok" | "is-interrupted" | null {
  if (repoSessions.length === 0) return null;
  if (repoSessions.some(sessionNeedsAttention)) return "is-need";
  if (repoSessions.some((s) => s.state.state === "running")) return "is-work";
  if (repoSessions.some((s) => s.state.state === "exited" && s.state.code !== 0)) {
    return "is-err";
  }
  if (repoSessions.every((s) => s.state.state === "interrupted")) {
    return "is-interrupted";
  }
  return "is-ok";
}

export function formatFlyoutSessionMeta(session: SessionInfo, now: number): string {
  if (session.state.state === "starting") return es.sessionState.starting;
  if (session.state.state === "interrupted") {
    return "interrumpida";
  }
  const statusText = sessionNeedsAttention(session)
    ? "te necesita"
    : session.state.state === "running"
      ? "trabajando"
      : session.state.state === "exited"
        ? session.state.code === 0
          ? "terminó"
          : session.state.code === null
            ? "terminó con error"
            : `terminó (${session.state.code})`
        : "inactiva";
  return `${statusText} · ${formatSince(sessionChangedAtMs(session), now, session.state)}`;
}

function ProjectAvatar({
  project,
  size = 16,
}: {
  project: ProjectInfo;
  size?: 16 | 17;
}) {
  const avatarUrl = ownerAvatarUrl(project.remote_owner);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showImg = Boolean(avatarUrl && failedUrl !== avatarUrl);

  if (showImg && avatarUrl) {
    return (
      <img
        data-testid={size === 16 ? "project-avatar" : undefined}
        className={`pas-proj-av${size === 17 ? " is-rail" : ""}`}
        src={avatarUrl}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailedUrl(avatarUrl)}
      />
    );
  }

  return (
    <FolderOpen
      className="pas-project-folder"
      size={size}
      aria-hidden="true"
    />
  );
}

interface RepoContextMenuProps {
  project: ProjectInfo;
  pos: { left: number; top: number };
  showMoveSubmenu: boolean;
  onHoverItem: () => void;
  onToggleMoveSubmenu: (open?: boolean) => void;
  onOpenPath: (target: OpenTarget) => void;
  onCopyPath: () => void;
  onNewSession: () => void;
  onOpenWorktree?: () => void;
  onOpenWorktrees: () => void;
  onAssociateRepo?: () => void;
  onOpenPorts?: () => void;
  onOpenSetup?: () => void;
  onRename: () => void;
  onUnpin: () => void;
  onRemove: () => void;
}

export function RepoContextMenu({
  project,
  pos,
  showMoveSubmenu,
  onHoverItem,
  onToggleMoveSubmenu,
  onOpenPath,
  onCopyPath,
  onNewSession,
  onOpenWorktree,
  onOpenWorktrees,
  onAssociateRepo,
  onOpenPorts,
  onOpenSetup,
  onRename,
  onUnpin,
  onRemove,
}: RepoContextMenuProps) {
  const showAssociate = canAssociateRepo(project);
  return (
    <div
      className="pas-menu pas-project-menu"
      role="menu"
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        role="menuitem"
        className="pas-menu-item"
        onMouseEnter={onHoverItem}
        onClick={() => onOpenPath("editor")}
      >
        <Code size={16} className="pas-menu-ico" />
        <span>{es.contextMenu.openInEditor}</span>
        <kbd className="pas-menu-kbd">{es.contextMenu.openInEditorShortcut}</kbd>
      </button>

      <button
        type="button"
        role="menuitem"
        className="pas-menu-item"
        onMouseEnter={onHoverItem}
        onClick={() => onOpenPath("files")}
      >
        <FolderOpen size={16} className="pas-menu-ico" />
        <span>{es.contextMenu.openInFiles}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="pas-menu-item"
        onMouseEnter={onHoverItem}
        onClick={() => onOpenPath("terminal")}
      >
        <Terminal size={16} className="pas-menu-ico" />
        <span>{es.contextMenu.openInTerminal}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="pas-menu-item"
        onMouseEnter={onHoverItem}
        onClick={onCopyPath}
      >
        <Copy size={16} className="pas-menu-ico" />
        <span>{es.contextMenu.copyPath}</span>
      </button>

      <div className="pas-menu-sep" />

      <button
        type="button"
        role="menuitem"
        className="pas-menu-item"
        onMouseEnter={onHoverItem}
        onClick={onNewSession}
      >
        <Plus size={16} className="pas-menu-ico" />
        <span>{es.contextMenu.newSessionIn(project.name)}</span>
      </button>

      {onOpenWorktree && (
        <button
          type="button"
          role="menuitem"
          className="pas-menu-item"
          onClick={onOpenWorktree}
        >
          <span>{es.contextMenu.openWorktree}</span>
        </button>
      )}

      <button
        type="button"
        role="menuitem"
        className="pas-menu-item"
        onMouseEnter={onHoverItem}
        onClick={onOpenWorktrees}
      >
        <GitMerge size={16} className="pas-menu-ico" />
        <span>{es.contextMenu.worktrees}</span>
      </button>

      {showAssociate && (
        <button
          type="button"
          role="menuitem"
          className="pas-menu-item"
          onMouseEnter={onHoverItem}
          onClick={() => onAssociateRepo?.()}
        >
          <span className="pas-menu-ico">
            <GithubMark size={15} />
          </span>
          <span>{es.contextMenu.associateRepo}</span>
        </button>
      )}

      {onOpenPorts && (
        <button
          type="button"
          role="menuitem"
          className="pas-menu-item"
          onMouseEnter={onHoverItem}
          onClick={onOpenPorts}
        >
          <SquaresFour size={16} className="pas-menu-ico" />
          <span>{es.contextMenu.ports}</span>
        </button>
      )}

      {onOpenSetup && (
        <button
          type="button"
          role="menuitem"
          className="pas-menu-item"
          onMouseEnter={onHoverItem}
          onClick={onOpenSetup}
        >
          <Wrench size={16} className="pas-menu-ico" />
          <span>Preparar worktrees…</span>
        </button>
      )}

      <button
        type="button"
        role="menuitem"
        className="pas-menu-item"
        onMouseEnter={onHoverItem}
        onClick={onRename}
      >
        <PencilSimple size={16} className="pas-menu-ico" />
        <span>{es.contextMenu.rename}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        className={`pas-menu-item${showMoveSubmenu ? " is-active" : ""}`}
        onMouseEnter={() => onToggleMoveSubmenu(true)}
        onClick={() => onToggleMoveSubmenu()}
      >
        <FolderOpen size={16} className="pas-menu-ico" />
        <span>{es.contextMenu.moveToGroup}</span>
        <CaretRight size={16} style={{ marginLeft: "auto", color: "var(--mu)" }} />
      </button>

      <button
        type="button"
        role="menuitem"
        className={`pas-menu-item${!project.group_pinned ? " is-muted" : ""}`}
        disabled={!project.group_pinned}
        onMouseEnter={onHoverItem}
        onClick={onUnpin}
      >
        <ArrowUUpLeft size={16} className="pas-menu-ico" />
        <span>{es.contextMenu.returnToAutoGroup}</span>
      </button>

      <div className="pas-menu-sep" />

      <button
        type="button"
        role="menuitem"
        className="pas-menu-item is-danger"
        onMouseEnter={onHoverItem}
        onClick={onRemove}
      >
        <Trash size={16} className="pas-menu-ico" />
        <span>{es.contextMenu.removeFromPas}</span>
      </button>
    </div>
  );
}

export function Sidebar({
  groups,
  projects,
  sessions,
  accounts,
  accountsById,
  quotasByAccountId,
  quotaPrefs: quotaPrefsProp,
  lastActivityBySessionId,
  activeSessionId,
  viewMode,
  onChangeViewMode,
  inboxOpen = false,
  inboxPendingCount = 0,
  onOpenInbox = () => {},
  overviewOpen,
  onOpenOverview,
  paletteOpen,
  accountsViewOpen,
  settingsViewOpen,
  usageViewOpen = false,
  recurringViewOpen = false,
  recurringActiveCount = 0,
  onOpenPalette,
  onOpenAccounts,
  onOpenSettings,
  onOpenUsage = () => {},
  onOpenRecurring = () => {},
  onOpenExtensions,
  onNewSession,
  onNewSessionForProject,
  onSelectSession,
  onAddProject,
  onOpenProjectPath,
  onCopyPath,
  onRenameProject,
  onMoveProject,
  onCreateGroupAndMove,
  onUnpinProject,
  onRemoveProject,
  onOpenWorktrees,
  onOpenWorktree,
  onAssociateRepo,
  onOpenPorts,
  onOpenSetup,
  onRenameGroup,
  onKeepSession,
  compactRows = false,
  onToggleCompactRows,
  collapsed = false,
  toggleSidebarShortcut,
  onToggleCollapsed,
  mutedSessionIds,
  onRenameSession,
  onToggleMuteSession,
  onCloseSession,
  sshHosts = [],
  selectedSshHostId = null,
  onSelectSshHost,
  onConnectSshHost,
  onDisconnectSshHost,
  onOpenSshTerminal,
  onRefreshSshHosts,
  onAddSshHost,
  remoteHostsData,
  remoteQuotaItems = [],
  onNewSessionForSshHost,
  onAddProjectForSshHost,
  onSelectRemoteSession,
  onCloseRemoteSession,
}: SidebarProps) {
  const [now, setNow] = useState<number>(() => Date.now());
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [collapsedRepos, setCollapsedRepos] = useState<Set<string>>(new Set());
  const [dragOverGroupId, setDragOverGroupId] = useState<string | null>(null);
  const [repoMenu, setRepoMenu] = useState<RepoContextState | null>(null);
  const [groupMenu, setGroupMenu] = useState<GroupContextState | null>(null);
  const [sessionMenu, setSessionMenu] = useState<{
    session: SessionInfo;
    x: number;
    y: number;
  } | null>(null);
  const [groupingMenuOpen, setGroupingMenuOpen] = useState(false);
  const groupingRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!groupingMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!groupingRef.current?.contains(e.target as Node)) setGroupingMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setGroupingMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [groupingMenuOpen]);
  const [showPrevious, setShowPrevious] = useState(false);
  const [flyout, setFlyout] = useState<{
    projectId: string;
    top: number;
    left: number;
    arrowTop: number;
  } | null>(null);
  const [quotaPopAccountId, setQuotaPopAccountId] = useState<string | null>(null);
  const lastCloseAtRef = useRef(0);
  const railRef = useRef<HTMLElement | null>(null);
  const flyoutRef = useRef<HTMLDivElement | null>(null);
  const flyoutCloseTimerRef = useRef<number | null>(null);
  const previousRowRectsRef = useRef<Map<string, number> | null>(null);
  const flipAnimationsRef = useRef<Map<string, Animation>>(new Map());
  const firstRowsLayoutRef = useRef(true);
  const quotaPrefs = resolveQuotaAppearance(quotaPrefsProp);

  function renderQuotaTooltip(
    account: AccountInfo,
    quota: Quota | null | undefined,
    hostName?: string,
  ) {
    const title = hostName
      ? remoteQuotaAccountLabel(account.agent, hostName)
      : quotaPillLabel(account);
    return (
      <span className="pas-quota-pop" data-testid="quota-pop" role="tooltip">
        <span className="pas-quota-pop-title">{title}</span>
        {account.identity?.email && <span className="pas-quota-pop-email">{account.identity.email}</span>}
        {account.identity?.plan && <span>{account.identity.plan}</span>}
        <span>{formatQuotaTooltipLine("Sesión de 5 h", quota?.five_h, now)}</span>
        <span>{formatQuotaTooltipLine("Semana", quota?.week, now)}</span>
      </span>
    );
  }

  function quotaAccountDisplayName(account: AccountInfo, hostName?: string): string {
    if (hostName) {
      return remoteQuotaAccountLabel(account.agent, hostName);
    }
    if (account.agent === "agy" && account.name.trim().toLowerCase() === "predeterminada") {
      return "agy";
    }
    return account.name;
  }

  function levelClassFor(level: "normal" | "warn" | "err"): string {
    return level === "err" ? "is-err" : level === "warn" ? "is-warn" : "";
  }

  function visibleQuotaEntriesForStyle(): Array<{
    key: string;
    account: AccountInfo;
    quota: Quota | null | undefined;
    hostName?: string;
  }> {
    if (quotaPrefs.quota_style === "anillos") return [];
    const localEntries = accounts.map((account) => ({
      key: account.id,
      account,
      quota: quotasByAccountId.get(account.id),
      hostName: undefined as string | undefined,
    }));
    const remoteEntries = remoteQuotaItems.map((item) => ({
      key: item.key,
      account: item.account,
      quota: item.quota,
      hostName: item.hostName as string | undefined,
    }));
    const all = [...localEntries, ...remoteEntries];
    if (quotaPrefs.quota_style === "avisos") {
      return all.filter((entry) => {
        const picked = pickQuotaWindow(entry.quota, quotaPrefs.quota_window);
        return picked
          ? isQuotaOverThreshold(usedPercentOf(picked.window), quotaPrefs.quota_warn_percent)
          : false;
      });
    }
    return all;
  }

  const hasActiveTimers = sessions.some(
    (s) => s.state.state === "waiting" || s.state.state === "running",
  );

  useEffect(() => {
    if (!hasActiveTimers) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasActiveTimers]);

  useLayoutEffect(() => {
    const sidebar = document.querySelector<HTMLElement>(".pas-sidebar");
    if (!sidebar) return;
    const rows = new Map<string, number>();
    sidebar.querySelectorAll<HTMLElement>(".pas-ses[data-session-id]").forEach((row) => {
      const id = row.dataset.sessionId;
      if (id) rows.set(id, row.getBoundingClientRect().top);
    });

    const previous = previousRowRectsRef.current;
    previousRowRectsRef.current = rows;
    if (firstRowsLayoutRef.current) {
      firstRowsLayoutRef.current = false;
      return;
    }

    const deltas = flipDeltas(previous ?? new Map(), rows);
    if (prefersReducedMotion() || document.documentElement.classList.contains("pas-reduced-motion")) {
      for (const animation of flipAnimationsRef.current.values()) animation.cancel();
      flipAnimationsRef.current.clear();
      return;
    }

    for (const [id, animation] of flipAnimationsRef.current) {
      if (!deltas.has(id)) animation.cancel();
    }
    for (const [id, dy] of deltas) {
      const row = sidebar.querySelector<HTMLElement>(`.pas-ses[data-session-id="${CSS.escape(id)}"]`);
      if (!row) continue;
      flipAnimationsRef.current.get(id)?.cancel();
      const animation = playFlip(row, dy);
      if (animation) {
        flipAnimationsRef.current.set(id, animation);
        void animation.finished.finally(() => {
          if (flipAnimationsRef.current.get(id) === animation) flipAnimationsRef.current.delete(id);
        });
      }
    }
  });

  function changeViewMode(next: SidebarViewMode) {
    onChangeViewMode(next);
  }

  useEffect(() => {
    if (!collapsed) {
      setFlyout(null);
      if (flyoutCloseTimerRef.current !== null) {
        window.clearTimeout(flyoutCloseTimerRef.current);
        flyoutCloseTimerRef.current = null;
      }
    }
  }, [collapsed]);

  useEffect(() => {
    if (!flyout) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFlyout(null);
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        (flyoutRef.current?.contains(target) || railRef.current?.contains(target))
      ) {
        return;
      }
      setFlyout(null);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onMouseDown);
    };
  }, [flyout]);

  useEffect(() => {
    if (!repoMenu && !groupMenu && !sessionMenu) return;
    const close = () => {
      setRepoMenu(null);
      setGroupMenu(null);
      setSessionMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [repoMenu, groupMenu, sessionMenu]);

  const projectsByGroup = new Map<string, ProjectInfo[]>();
  for (const project of projects) {
    const list = projectsByGroup.get(project.group_id) ?? [];
    list.push(project);
    projectsByGroup.set(project.group_id, list);
  }

  const sessionsByProject = new Map<string, SessionInfo[]>();
  const ungroupedSessions: SessionInfo[] = [];
  const knownProjectIds = new Set(projects.map((p) => p.id));
  const sshTerminalIds = new Set(sshHosts.flatMap((h) => h.terminal_session_ids));

  for (const session of sessions) {
    if (session.project_id && knownProjectIds.has(session.project_id)) {
      const list = sessionsByProject.get(session.project_id) ?? [];
      list.push(session);
      sessionsByProject.set(session.project_id, list);
    } else if (!sshTerminalIds.has(session.id)) {
      ungroupedSessions.push(session);
    }
  }

  function toggleGroup(id: string) {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleRepo(id: string) {
    setCollapsedRepos((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function renderRowActions(session: SessionInfo) {
    return (
      <div className="pas-row-acts">
        <button
          type="button"
          className="pas-row-act"
          aria-label="Más acciones"
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            setSessionMenu({ session, x: rect.right, y: rect.bottom + 4 });
          }}
        >
          <DotsThreeVertical size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="pas-row-act is-danger"
          aria-label={es.sidebar.actionClose}
          onClick={(e) => {
            e.stopPropagation();
            // Al cerrar, la fila de abajo sube bajo el puntero: un doble click no tiene que cerrar también esa.
            if (e.detail > 1 || Date.now() - lastCloseAtRef.current < 500) return;
            lastCloseAtRef.current = Date.now();
            onCloseSession?.(session.id);
          }}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
    );
  }

  function renderSession(
    session: SessionInfo,
    indentClass: "is-sub" | "is-sub0" | "",
    isChild = false,
  ) {
    return renderStateRow(session, isChild, indentClass);
  }

  const repoMenuPos = repoMenu
    ? clampMenuPosition(
        repoMenu.x,
        repoMenu.y,
        260,
        canAssociateRepo(repoMenu.project) ? 370 : 340,
      )
    : null;
  const submenuPos =
    repoMenu && repoMenuPos && repoMenu.showMoveSubmenu
      ? clampMenuPosition(
          repoMenuPos.left + 264,
          repoMenuPos.top + 188,
          200,
          Math.min(320, groups.length * 32 + 50),
        )
      : null;

  const groupMenuPos = groupMenu
    ? clampMenuPosition(groupMenu.x, groupMenu.y, 200, 60)
    : null;
  const sessionMenuPos = sessionMenu
    ? clampMenuPosition(sessionMenu.x, sessionMenu.y, 220, 140)
    : null;

  const projectsById = new Map(projects.map((p) => [p.id, p]));
  const sessionsById = new Map(sessions.map((s) => [s.id, s]));
  const stateGroups = groupByState(sessions);
  const doneToday = finishedTodaySessions(sessions, now);
  const doneTodayIds = new Set(doneToday.map((session) => session.id));
  const doneEarlier = stateGroups.done.filter((session) => !doneTodayIds.has(session.id));
  const shownSessionCount =
    stateGroups.needs.length +
    stateGroups.starting.length +
    stateGroups.working.length +
    stateGroups.interrupted.length +
    stateGroups.done.length;

  function renderStateIndicator(state: SessionState) {
    return <StateIcon state={state} hasWorked />;
  }

  function renderStateRow(
    session: SessionInfo,
    isChild = false,
    indentClass: "is-sub" | "is-sub0" | "" = "",
  ) {
    const isActive = session.id === activeSessionId;
    const isMuted = mutedSessionIds?.has(session.id) ?? false;
    const isInterrupted = session.state.state === "interrupted";
    const needs = sessionNeedsAttention(session);
    const isCompactRow = compactRows && !needs;
    const logoKind = sessionAgentLogoKind(session, accountsById) ?? "command";
    const account = session.account_id
      ? accountsById.get(session.account_id)
      : undefined;
    const agentName = sessionAgentDisplayName(session, accountsById);
    const accountOrAgentName = account?.name ?? agentName;
    const branch = session.worktree?.branch ?? null;
    const liveChatActivity = lastActivityBySessionId.get(session.id) ?? null;
    const liveActivity = sanitizeSessionActivity(
      session.mode === "chat"
        ? liveChatActivity
        : (session.last_line?.trim() || null),
    );
    const autoClose = session.auto_close;
    const countdown =
      autoClose && !autoClose.kept && autoClose.closes_at
        ? `Se cierra en ${formatCountdown(autoClose.closes_at, now)}`
        : null;
    const rowActivity = sanitizeSessionActivity(sessionRowActivity(session, liveChatActivity));
    const activity = countdown ?? rowActivity ?? branch;
    const tooltipActivity = session.restored ? "pas se reinició" : activity;
    const fullSub = [accountOrAgentName, tooltipActivity]
      .filter((part): part is string => Boolean(part && part.trim().length > 0))
      .join(" · ");
    const timeLabel = formatSince(sessionChangedAtMs(session), now, session.state);

    return (
      <div
        key={session.id}
        className={`pas-st-row-wrap${isActive ? " is-active" : ""}${isCompactRow ? " is-compact" : ""}`}
        data-session-id={session.id}
        data-state={session.state.state}
        onClick={() => onSelectSession(session.id)}
      >
        <button
          type="button"
          className={`pas-ses${indentClass ? ` ${indentClass}` : ""}${isChild ? " is-child" : ""}${isActive ? " is-active" : ""}${isCompactRow ? " is-compact" : ""}${isInterrupted ? " is-interrupted" : ""} pas-st-row`}
          data-session-id={session.id}
          onClick={(e) => {
            e.stopPropagation();
            onSelectSession(session.id);
          }}
          onContextMenu={(e) => {
            if (autoClose && !autoClose.kept && onKeepSession) {
              e.preventDefault();
              setRepoMenu(null);
              setGroupMenu(null);
              setSessionMenu({ session, x: e.clientX, y: e.clientY });
            }
          }}
        >
          <span className="pas-st-lead">
            {/* Una terminal sin agente: el ícono de terminal es a la vez logo e ícono de modo (uno solo). */}
            {logoKind === "command" && session.mode !== "chat" ? (
              <span className="pas-ses-logo pas-agent-logo" aria-hidden="true">
                <TerminalWindow className="pas-ses-mode-icon" data-testid="mode-icon" data-mode="terminal" size={16} aria-hidden="true" />
              </span>
            ) : (
              <>
                <span className="pas-ses-logo pas-agent-logo" aria-hidden="true">
                  <AgentLogo agent={logoKind} size={16} />
                </span>
                {session.mode === "chat" ? <ChatCircle className="pas-ses-mode-icon" data-testid="mode-icon" data-mode="chat" size={16} aria-hidden="true" /> : <TerminalWindow className="pas-ses-mode-icon" data-testid="mode-icon" data-mode="terminal" size={16} aria-hidden="true" />}
              </>
            )}
            <SessionStateIndicator session={session} />
          </span>
          <span className="pas-st-copy">
            <span className="pas-st-title pas-srow-title" title={fullSub ? `${session.title} · ${fullSub}` : session.title}>
              {sessionDisplayTitle(session.title)}
            </span>
          </span>
          <span className="pas-st-right">
            {isMuted && <BellSlash size={12} className="pas-st-muted-ico" aria-hidden="true" />}
            {session.pr && <span className="pas-st-time">#{session.pr.number}</span>}
            <span className="pas-st-time">{timeLabel}</span>
          </span>
        </button>
        {renderRowActions(session)}
      </div>
    );
  }

  function cancelCloseFlyout() {
    if (flyoutCloseTimerRef.current !== null) {
      window.clearTimeout(flyoutCloseTimerRef.current);
      flyoutCloseTimerRef.current = null;
    }
  }

  function scheduleCloseFlyout() {
    cancelCloseFlyout();
    flyoutCloseTimerRef.current = window.setTimeout(() => {
      setFlyout(null);
      flyoutCloseTimerRef.current = null;
    }, 160);
  }

  function openFlyoutFor(projectId: string, anchor: HTMLElement) {
    cancelCloseFlyout();
    const rect = anchor.getBoundingClientRect();
    const repoSessions = sessionsByProject.get(projectId) ?? [];
    const estimatedHeight = Math.min(360, 44 + Math.max(1, repoSessions.length) * 44 + 16);
    const top = Math.max(8, Math.min(rect.top - 8, window.innerHeight - estimatedHeight - 8));
    const arrowTop = Math.max(12, Math.min(rect.top + rect.height / 2 - top - 6, estimatedHeight - 24));
    const left = Math.max(rect.right + 10, 66);
    setFlyout({ projectId, top, left, arrowTop });
  }

  function handleFlyoutBlur(e: React.FocusEvent<HTMLElement>) {
    const next = e.relatedTarget as Node | null;
    if (
      next &&
      (flyoutRef.current?.contains(next) ||
        (railRef.current?.contains(next) &&
          (next as HTMLElement).closest?.('[data-testid="rail-repo"]')))
    ) {
      return;
    }
    setFlyout(null);
  }

  if (collapsed) {
    const railProjects = orderRailProjects(groups, projects);
    const flyoutProject = flyout ? projectsById.get(flyout.projectId) ?? null : null;
    const flyoutGrouped = flyoutProject
      ? groupByState(sessionsByProject.get(flyoutProject.id) ?? [])
      : null;
    const flyoutSessions = flyoutGrouped
      ? [
          ...flyoutGrouped.needs,
          ...flyoutGrouped.starting,
          ...flyoutGrouped.working,
          ...flyoutGrouped.done,
          ...flyoutGrouped.interrupted,
        ]
      : [];
    const expandTitle = toggleSidebarShortcut
      ? `${es.sidebar.expandSidebar} (${toggleSidebarShortcut})`
      : es.sidebar.expandSidebar;

    const railQuotaEntries =
      quotaPrefs.quota_show_collapsed && quotaPrefs.quota_style !== "anillos"
        ? visibleQuotaEntriesForStyle()
        : [];

    return (
      <aside ref={railRef} className="pas-sidebar is-collapsed">
        <img src={pasMarkUrl} alt="" className="pas-brand-mark is-rail" />
        <button
          type="button"
          className="pas-brand-btn"
          data-testid="sidebar-collapse"
          title={expandTitle}
          aria-label={es.sidebar.expandSidebar}
          aria-expanded={false}
          onClick={onToggleCollapsed}
        >
          <SidebarSimple size={16} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="pas-rail-btn"
          aria-label={es.sidebar.search}
          aria-pressed={paletteOpen}
          title={`${es.sidebar.search} (${es.sidebar.searchShortcut})`}
          onClick={onOpenPalette}
        >
          <MagnifyingGlass size={16} weight={paletteOpen ? "fill" : "regular"} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="pas-rail-btn"
          aria-label={es.sidebar.newSession}
          title={`${es.sidebar.newSession} (${es.sidebar.newSessionShortcut})`}
          onClick={onNewSession}
        >
          <NotePencil size={16} aria-hidden="true" />
        </button>

        <hr className="pas-rail-sep" />

        <button
          type="button"
          className={`pas-rail-btn${inboxOpen ? " is-active" : ""}`}
          data-testid="nav-inbox"
          aria-label={es.inbox.title}
          aria-pressed={inboxOpen}
          title={es.inbox.title}
          onClick={onOpenInbox}
        >
          <Tray
            size={16}
            weight={inboxOpen ? "fill" : "regular"}
            aria-hidden="true"
          />
          {inboxPendingCount > 0 && (
            <span className="pas-rail-cnt" data-testid="nav-inbox-count" aria-hidden="true">
              {inboxPendingCount}
            </span>
          )}
        </button>

        <button
          type="button"
          className={`pas-rail-btn${overviewOpen ? " is-active" : ""}`}
          aria-label={es.sidebar.all}
          aria-pressed={overviewOpen}
          title={es.sidebar.all}
          onClick={onOpenOverview}
        >
          <SquaresFour
            size={16}
            weight={overviewOpen || stateGroups.needs.length > 0 ? "fill" : "regular"}
            aria-hidden="true"
          />
          {stateGroups.needs.length > 0 && <i className="pas-rail-dot is-need" aria-hidden="true" />}
        </button>
        <button
          type="button"
          className={`pas-rail-btn${usageViewOpen ? " is-active" : ""}`}
          aria-label="Uso"
          aria-pressed={usageViewOpen}
          data-testid="sidebar-usage-nav"
          title="Uso"
          onClick={onOpenUsage}
        >
          <ChartBar size={16} weight={usageViewOpen ? "fill" : "regular"} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`pas-rail-btn${recurringViewOpen ? " is-active" : ""}`}
          aria-label="Recurrentes"
          aria-pressed={recurringViewOpen}
          data-testid="sidebar-recurring-nav"
          title="Recurrentes"
          onClick={onOpenRecurring}
        >
          <Repeat size={16} weight={recurringViewOpen ? "fill" : "regular"} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`pas-rail-btn${accountsViewOpen ? " is-active" : ""}`}
          aria-label={es.accounts.title}
          aria-pressed={accountsViewOpen}
          data-testid="sidebar-accounts-nav"
          title={es.accounts.title}
          onClick={onOpenAccounts}
        >
          <UserCircle size={16} weight={accountsViewOpen ? "fill" : "regular"} aria-hidden="true" />
        </button>
        {onOpenExtensions && (
          <button
            type="button"
            className="pas-rail-btn"
            aria-label={es.sidebar.extensionsNav}
            data-testid="sidebar-extensions-nav"
            title={es.sidebar.extensionsNav}
            onClick={onOpenExtensions}
          >
            <Code size={16} aria-hidden="true" />
          </button>
        )}

        <hr className="pas-rail-sep" />

        <div className="pas-sidebar-scroll pas-rail-repos">
          {railProjects.map((project) => {
            const repoSessions = sessionsByProject.get(project.id) ?? [];
            const needsCount = repoSessions.filter(sessionNeedsAttention).length;
            const urgencyClass = repoUrgencyDotClass(repoSessions);
            const isRepoActive = repoSessions.some((s) => s.id === activeSessionId);
            const isFlyoutOpen = flyout?.projectId === project.id;
            return (
              <button
                key={project.id}
                type="button"
                data-testid="rail-repo"
                className={`pas-rail-repo${isRepoActive ? " is-active" : ""}${isFlyoutOpen ? " is-open" : ""}`}
                aria-label={`${project.name}, ${es.statusBar.sessionCount(repoSessions.length)}`}
                aria-expanded={isFlyoutOpen}
                onMouseEnter={(e) => openFlyoutFor(project.id, e.currentTarget)}
                onMouseLeave={scheduleCloseFlyout}
                onFocus={(e) => openFlyoutFor(project.id, e.currentTarget)}
                onBlur={handleFlyoutBlur}
                onClick={(e) => openFlyoutFor(project.id, e.currentTarget)}
              >
                <ProjectAvatar project={project} size={17} />
                {urgencyClass && (
                  <i className={`pas-rail-dot ${urgencyClass}`} aria-hidden="true" />
                )}
                {needsCount > 0 && (
                  <span className="pas-rail-cnt" aria-hidden="true">
                    {needsCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {railQuotaEntries.length > 0 && (
          <div className="pas-rail-quotas" data-testid="rail-quota-list">
            {railQuotaEntries.map(({ key, account, quota, hostName }) => {
              const displayName = quotaAccountDisplayName(account, hostName);
              const picked = pickQuotaWindow(quota, quotaPrefs.quota_window);
              const usedPct = picked ? usedPercentOf(picked.window) : null;
              const displayPct =
                picked && quotaPrefs.quota_style === "restante"
                  ? remainingPercentOf(picked.window)
                  : usedPct;
              const level =
                usedPct !== null
                  ? quotaWindowLevel(usedPct, quotaPrefs.quota_warn_percent)
                  : "normal";
              const logoAgent = account.agent === "agy" ? "antigravity" : account.agent;
              return (
                <button
                  key={key}
                  type="button"
                  className="pas-rail-quota"
                  data-testid="quota-item"
                  data-account-id={key}
                  onClick={onOpenAccounts}
                  onMouseEnter={() => setQuotaPopAccountId(key)}
                  onFocus={() => setQuotaPopAccountId(key)}
                  onMouseLeave={() => setQuotaPopAccountId(null)}
                  onBlur={() => setQuotaPopAccountId(null)}
                  aria-label={
                    displayPct !== null
                      ? `${displayName}: ${displayPct} %`
                      : `${displayName}: ${es.quota.noData}`
                  }
                >
                  <AgentLogo agent={logoAgent} size={12} />
                  <b className={levelClassFor(level)}>
                    {displayPct !== null ? String(displayPct) : "—"}
                  </b>
                  {quotaPopAccountId === key && renderQuotaTooltip(account, quota, hostName)}
                </button>
              );
            })}
          </div>
        )}

        <button
          type="button"
          className={`pas-brand-gear is-rail is-bottom${settingsViewOpen ? " is-active" : ""}`}
          title="Ajustes"
          aria-label="Ajustes"
          aria-pressed={settingsViewOpen}
          onClick={onOpenSettings}
        >
          <GearSix size={16} weight={settingsViewOpen ? "fill" : "regular"} aria-hidden="true" />
        </button>

        {flyout && flyoutProject && (
          <div
            ref={flyoutRef}
            data-testid="rail-flyout"
            className="pas-rail-flyout"
            role="region"
            aria-label={flyoutProject.name}
            style={{
              top: flyout.top,
              left: flyout.left,
              ["--pas-flyout-arrow-top" as string]: `${flyout.arrowTop}px`,
            }}
            onMouseEnter={cancelCloseFlyout}
            onMouseLeave={scheduleCloseFlyout}
            onBlur={handleFlyoutBlur}
          >
            <div className="pas-rail-flyout-hd">
              <ProjectAvatar project={flyoutProject} size={16} />
              <span>{flyoutProject.name}</span>
            </div>
            {flyoutSessions.length === 0 ? (
              <div className="pas-rail-flyout-empty">
                <span>{es.sidebar.noSessionsInRepo}</span>
                <button
                  type="button"
                  className="pas-rail-flyout-new"
                  onClick={() => {
                    setFlyout(null);
                    onNewSessionForProject(flyoutProject);
                  }}
                >
                  <Plus size={12} aria-hidden="true" />
                  <span>{es.sidebar.newSession}</span>
                </button>
              </div>
            ) : (
              <div className="pas-rail-flyout-list">
                {flyoutSessions.map((session) => {
                  const logoKind = sessionAgentLogoKind(session, accountsById);
                  const meta = formatFlyoutSessionMeta(session, now);
                  return (
                    <button
                      key={session.id}
                      type="button"
                      className={`pas-rail-flyout-row${session.id === activeSessionId ? " is-active" : ""}`}
                      data-session-id={session.id}
                      onClick={() => {
                        setFlyout(null);
                        onSelectSession(session.id);
                      }}
                    >
                      <span className="pas-rail-flyout-title">
                        {sessionDisplayTitle(session.title)}
                      </span>
                      <small className="pas-rail-flyout-meta">
                        {logoKind && <AgentLogo agent={logoKind} size={12} />}
                        <span>{meta}</span>
                      </small>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </aside>
    );
  }

  const collapseTitle = toggleSidebarShortcut
    ? `${es.sidebar.collapseSidebar} (${toggleSidebarShortcut})`
    : es.sidebar.collapseSidebar;

  return (
    <aside className="pas-sidebar">
      <div className="pas-brand">
        <img src={pasMarkUrl} alt="" className="pas-brand-mark" />
        <span className="pas-brand-name">{es.app.name}</span>
        <div className="pas-brand-actions">
          <button
            type="button"
            className="pas-brand-btn"
            data-testid="sidebar-collapse"
            title={collapseTitle}
            aria-label={es.sidebar.collapseSidebar}
            aria-expanded={true}
            onClick={onToggleCollapsed}
          >
            <SidebarSimple size={16} aria-hidden="true" />
          </button>
          <button type="button" className="pas-brand-btn" aria-label={es.sidebar.search} title={`${es.sidebar.search} (${es.sidebar.searchShortcut})`} aria-pressed={paletteOpen} onClick={onOpenPalette}>
            <MagnifyingGlass size={16} weight={paletteOpen ? "fill" : "regular"} aria-hidden="true" />
          </button>
          <button type="button" className="pas-brand-btn pas-new-btn" aria-label={es.sidebar.newSession} title={`${es.sidebar.newSession} (${es.sidebar.newSessionShortcut})`} onClick={onNewSession}>
            <NotePencil size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      <button
        type="button"
        className={`pas-nav-item${inboxOpen ? " is-active" : ""}`}
        data-testid="nav-inbox"
        aria-pressed={inboxOpen}
        onClick={onOpenInbox}
      >
        <Tray
          size={16}
          weight={inboxOpen ? "fill" : "regular"}
          aria-hidden="true"
        />
        <span>{es.inbox.title}</span>
        {inboxPendingCount > 0 && (
          <span className="pas-nav-cnt" data-testid="nav-inbox-count">
            <span>{inboxPendingCount}</span>
          </span>
        )}
      </button>

      <button
        type="button"
        className={`pas-nav-item${overviewOpen ? " is-active" : ""}`}
        aria-pressed={overviewOpen}
        onClick={onOpenOverview}
      >
        <SquaresFour
          size={16}
          weight={overviewOpen || stateGroups.needs.length > 0 ? "fill" : "regular"}
        />
        <span>{es.sidebar.all}</span>
        {stateGroups.needs.length > 0 && (
          <span className="pas-nav-cnt">
            <span>{stateGroups.needs.length}</span>
          </span>
        )}
      </button>

      <button
        type="button"
        className={`pas-nav-item${usageViewOpen ? " is-active" : ""}`}
        aria-pressed={usageViewOpen}
        data-testid="sidebar-usage-nav"
        onClick={onOpenUsage}
      >
        <ChartBar size={16} weight={usageViewOpen ? "fill" : "regular"} />
        <span>Uso</span>
      </button>

      <button
        type="button"
        className={`pas-nav-item${recurringViewOpen ? " is-active" : ""}`}
        aria-pressed={recurringViewOpen}
        data-testid="sidebar-recurring-nav"
        onClick={onOpenRecurring}
      >
        <Repeat size={16} weight={recurringViewOpen ? "fill" : "regular"} aria-hidden="true" />
        <span>Recurrentes</span>
        {recurringActiveCount > 0 && (
          <span className="pas-nav-cnt">
            <span>{recurringActiveCount}</span>
          </span>
        )}
      </button>

      <button
        type="button"
        className={`pas-nav-item${accountsViewOpen ? " is-active" : ""}`}
        aria-pressed={accountsViewOpen}
        data-testid="sidebar-accounts-nav"
        onClick={onOpenAccounts}
      >
        <UserCircle size={16} weight={accountsViewOpen ? "fill" : "regular"} />
        <span>{es.accounts.title}</span>
      </button>

      {onOpenExtensions && <button type="button" className="pas-nav-item" onClick={onOpenExtensions} data-testid="sidebar-extensions-nav"><Code size={16} /><span>Skills y MCP</span></button>}

      <div className="pas-sb-seg" ref={groupingRef}>
        <span>
          {es.sidebar.sessionsCount(
            shownSessionCount,
          )}
        </span>
        <button type="button" className="pas-grouping-trigger" aria-label="Agrupar sesiones" aria-expanded={groupingMenuOpen} onClick={() => setGroupingMenuOpen((open) => !open)}>
          <SlidersHorizontal size={15} aria-hidden="true" />
        </button>
        {groupingMenuOpen && (
          <div className="pas-sidebar-grouping-menu" role="menu">
            <span className="pas-grouping-label">Agrupar por</span>
            {(["state", "project"] as const).map((mode) => (
              <button key={mode} type="button" role="menuitemradio" aria-checked={viewMode === mode} onClick={() => { changeViewMode(mode); setGroupingMenuOpen(false); }}>
                {mode === "state" ? es.sidebar.modeState : es.sidebar.modeProject}
              </button>
            ))}
            <div role="separator" />
            <button type="button" role="menuitemcheckbox" aria-checked={compactRows} onClick={onToggleCompactRows}>{es.sidebar.compactRows}</button>
            <button type="button" role="menuitemcheckbox" aria-checked={showPrevious} onClick={() => setShowPrevious((value) => !value)}>Mostrar Anteriores</button>
          </div>
        )}
      </div>

      <div className="pas-sidebar-scroll">
        {viewMode === "state" ? (
          <div className="pas-state-list">
            {stateGroups.needs.length > 0 && (
              <>
                <div className="pas-st-group">
                  <b>{es.sidebar.stateGroups.needs}</b>
                  <span>{stateGroups.needs.length}</span>
                </div>
                {orderSessionsWithChildren(stateGroups.needs).map((r) =>
                  renderStateRow(r.session, r.indented),
                )}
              </>
            )}
            {stateGroups.working.length > 0 && (
              <>
                <div className="pas-st-group">
                  <b>{es.sidebar.stateGroups.working}</b>
                  <span>{stateGroups.working.length}</span>
                </div>
                {orderSessionsWithChildren(stateGroups.working).map((r) =>
                  renderStateRow(r.session, r.indented),
                )}
              </>
            )}
            {stateGroups.starting.length > 0 && (
              <>
                <div className="pas-st-group">
                  <b>{es.sessionState.starting}</b>
                  <span>{stateGroups.starting.length}</span>
                </div>
                {orderSessionsWithChildren(stateGroups.starting).map((r) =>
                  renderStateRow(r.session, r.indented),
                )}
              </>
            )}
            {stateGroups.interrupted.length > 0 && (
              <>
                <div className="pas-st-group">
                  <b>{es.sidebar.stateGroups.interrupted}</b>
                  <span>{stateGroups.interrupted.length}</span>
                </div>
                {orderSessionsWithChildren(stateGroups.interrupted).map((r) =>
                  renderStateRow(r.session, r.indented),
                )}
              </>
            )}
            {doneToday.length > 0 && (
              <>
                <div className="pas-st-group">
                  <b>Hoy</b>
                  <span>{doneToday.length}</span>
                </div>
                {orderSessionsWithChildren(doneToday).map((r) =>
                  renderStateRow(r.session, r.indented),
                )}
              </>
            )}
            {doneEarlier.length > 0 && (
              <>
                <button type="button" className="pas-st-group pas-st-group-toggle" onClick={() => setShowPrevious((value) => !value)}>
                  {showPrevious ? <CaretDown size={12} /> : <CaretRight size={12} />}
                  <b>Anteriores · {doneEarlier.length}</b>
                </button>
                {showPrevious && orderSessionsWithChildren(doneEarlier).map((r) => renderStateRow(r.session, r.indented))}
              </>
            )}
            <div className="pas-projects-section">
              <div className="pas-st-group"><b>Proyectos</b><span>{projects.length}</span></div>
              {projects.map((project) => (
                <button key={project.id} type="button" className="pas-rep pas-project-summary" onClick={() => {
                  const first = sessionsByProject.get(project.id)?.[0];
                  if (first) onSelectSession(first.id);
                }}>
                  <ProjectAvatar project={project} size={16} />
                  <span className="pas-rep-name">{project.name}</span>
                  <span className="pas-fam-cnt">{sessionsByProject.get(project.id)?.length ?? 0}</span>
                </button>
              ))}
              <button type="button" className="pas-add-project pas-proj-add-row" onClick={onAddProject}>
                <Plus size={16} />
                <span>{es.sidebar.addProject}</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            {groups.length === 0 && ungroupedSessions.length === 0 && (
              <div className="pas-sidebar-empty">
                <p>{es.sidebar.emptyProjects}</p>
                <span>{es.sidebar.emptyProjectsHint}</span>
              </div>
            )}

        {groups.map((group) => {
          const groupProjects = projectsByGroup.get(group.id) ?? [];
          if (groupProjects.length === 0) return null;

          const isGroupClosed = collapsedGroups.has(group.id);
          const singleProject = groupProjects.length === 1 ? groupProjects[0] : null;
          const groupSessions = groupProjects.flatMap(
            (p) => sessionsByProject.get(p.id) ?? [],
          );
          const isDropTarget = dragOverGroupId === group.id;

          return (
            <div
              key={group.id}
              className={`pas-group${isDropTarget ? " is-drop-target" : ""}`}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes("text/pas-project-id")) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  if (dragOverGroupId !== group.id) {
                    setDragOverGroupId(group.id);
                  }
                }
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setDragOverGroupId((cur) => (cur === group.id ? null : cur));
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverGroupId(null);
                const draggedProjectId = e.dataTransfer.getData("text/pas-project-id");
                if (draggedProjectId) {
                  const dragged = projects.find((p) => p.id === draggedProjectId);
                  if (dragged && dragged.group_id !== group.id) {
                    onMoveProject(draggedProjectId, group.id);
                  }
                }
              }}
            >
              <button
                type="button"
                className={`pas-fam${isGroupClosed ? " is-closed" : ""}`}
                draggable={singleProject !== null}
                onDragStart={(e) => {
                  if (!singleProject) return;
                  e.dataTransfer.setData("text/pas-project-id", singleProject.id);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onClick={() => toggleGroup(group.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (singleProject) {
                    setGroupMenu(null);
                    setRepoMenu({
                      project: singleProject,
                      x: e.clientX,
                      y: e.clientY,
                      showMoveSubmenu: false,
                    });
                  } else {
                    setRepoMenu(null);
                    setGroupMenu({ group, x: e.clientX, y: e.clientY });
                  }
                }}
              >
                {isGroupClosed ? (
                  <CaretRight size={12} />
                ) : (
                  <CaretDown size={12} />
                )}
                {singleProject && <ProjectAvatar project={singleProject} size={16} />}
                <span className="pas-fam-name">{group.name}</span>
                <span className="pas-fam-cnt">
                  {es.sidebar.repoCount(groupProjects.length)}
                </span>
                {isGroupClosed && groupSessions.length > 0 && (
                  <span className="pas-mini-dots">
                    {groupSessions.map((s) => <SessionStateIndicator key={s.id} session={s} />)}
                  </span>
                )}
              </button>

              {!isGroupClosed && singleProject && (
                <div>
                  {orderSessionsWithChildren(
                    sessionsByProject.get(singleProject.id) ?? [],
                  ).map((r) => renderSession(r.session, "is-sub0", r.indented))}
                </div>
              )}

              {!isGroupClosed &&
                !singleProject &&
                groupProjects.map((project) => {
                  const repoSessions = sessionsByProject.get(project.id) ?? [];
                  const isRepoClosed = collapsedRepos.has(project.id);
                  const base = folderBasename(project.path);
                  const showBase = base.toLowerCase() !== project.name.toLowerCase();
                  const isContextOpen = repoMenu?.project.id === project.id;

                  return (
                    <div key={project.id}>
                      <button
                        type="button"
                        draggable
                        className={`pas-rep${isContextOpen ? " is-context-open" : ""}`}
                        onDragStart={(e) => {
                          e.dataTransfer.setData("text/pas-project-id", project.id);
                          e.dataTransfer.effectAllowed = "move";
                        }}
                        onClick={() => toggleRepo(project.id)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setGroupMenu(null);
                          setRepoMenu({
                            project,
                            x: e.clientX,
                            y: e.clientY,
                            showMoveSubmenu: false,
                          });
                        }}
                      >
                        {isRepoClosed ? (
                          <CaretRight size={12} />
                        ) : (
                          <CaretDown size={12} />
                        )}
                        <ProjectAvatar project={project} size={16} />
                        <span className="pas-rep-name">{project.name}</span>
                        {showBase && <small>{base}</small>}
                        {isRepoClosed && repoSessions.length > 0 && (
                          <span className="pas-mini-dots">
                            {repoSessions.map((s) => <SessionStateIndicator key={s.id} session={s} />)}
                          </span>
                        )}
                      </button>

                      {!isRepoClosed &&
                        repoSessions.map((s) => renderSession(s, "is-sub"))}
                    </div>
                  );
                })}
            </div>
          );
        })}

        {ungroupedSessions.length > 0 && (
          <div className="pas-group">
            <div className="pas-fam is-closed">
              <span className="pas-fam-name">{es.sidebar.ungroupedSessions}</span>
            </div>
            {ungroupedSessions.map((s) => renderSession(s, ""))}
          </div>
        )}

            <button
              type="button"
              className="pas-add-project pas-proj-add-row"
              onClick={onAddProject}
            >
              <Plus size={16} />
              <span>{es.sidebar.addProject}</span>
            </button>
          </>
        )}

        {sshHosts.length > 0 && (
          <div className="pas-ssh-section-sb">
            <div className="pas-st-group pas-ssh-grp">
              <b>Hosts SSH</b>
              <span>{sshHosts.length}</span>
              {(onRefreshSshHosts || onAddSshHost) && (
                <span className="pas-ssh-grp-acts">
                  {onRefreshSshHosts && (
                    <button
                      type="button"
                      className="pas-row-act"
                      title="Actualizar desde ~/.ssh/config"
                      aria-label="Actualizar hosts SSH"
                      onClick={onRefreshSshHosts}
                    >
                      <ArrowClockwise size={13} aria-hidden="true" />
                    </button>
                  )}
                  {onAddSshHost && (
                    <button
                      type="button"
                      className="pas-row-act"
                      title="Agregar host SSH"
                      aria-label="Agregar host SSH"
                      onClick={onAddSshHost}
                    >
                      <Plus size={13} aria-hidden="true" />
                    </button>
                  )}
                </span>
              )}
            </div>
            {sshHosts.map((host) => {
              const iconKind = sshStateIcon(host.state);
              const iconState = sshHostToSessionState(host.state);
              const isSelected = selectedSshHostId === host.id;
              const isConn = host.state.state === "connected";
              const isWorking =
                host.state.state === "connecting" ||
                host.state.state === "reconnecting";
              return (
                <div key={host.id} className="pas-ssh-host-wrap">
                  <div className={`pas-ssh-row-wrap${isSelected ? " is-active" : ""}`}>
                    <button
                      type="button"
                      className={`pas-ssh-row${isSelected ? " is-active" : ""}${
                        host.state.state === "disconnected" ? " is-idle" : ""
                      }`}
                      onClick={() => onSelectSshHost?.(host)}
                    >
                      <span className="pas-ssh-ico" aria-hidden="true">
                        {iconKind && <StateIcon state={iconState} hasWorked size={16} />}
                      </span>
                      <span className="pas-ssh-copy">
                        <span className="pas-ssh-name">{host.name}</span>
                        <small className="pas-ssh-state">{sshStateLabel(host.state)}</small>
                      </span>
                    </button>
                    <div className="pas-ssh-row-acts">
                      {isConn && onOpenSshTerminal && (
                        <button
                          type="button"
                          className="pas-row-act"
                          title={`Abrir terminal en ${host.name}`}
                          aria-label={`Abrir terminal en ${host.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenSshTerminal(host);
                          }}
                        >
                          <TerminalWindow size={16} aria-hidden="true" />
                        </button>
                      )}
                      {(isConn || isWorking) && onDisconnectSshHost ? (
                        <button
                          type="button"
                          className="pas-row-act"
                          title={`Desconectar ${host.name}`}
                          aria-label={`Desconectar ${host.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onDisconnectSshHost(host);
                          }}
                        >
                          <Plugs size={14} aria-hidden="true" />
                        </button>
                      ) : (
                        onConnectSshHost && (
                          <button
                            type="button"
                            className="pas-row-act"
                            title={`Conectar a ${host.name}`}
                            aria-label={`Conectar a ${host.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onConnectSshHost(host);
                            }}
                          >
                            <PlugsConnected size={14} aria-hidden="true" />
                          </button>
                        )
                      )}
                      {onSelectSshHost && (
                        <button
                          type="button"
                          className="pas-row-act"
                          title={`Ajustes de ${host.name}`}
                          aria-label={`Ajustes de ${host.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectSshHost(host);
                          }}
                        >
                          <GearSix size={14} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                  {(() => {
                    const remoteData = remoteHostsData?.get(host.id);
                    if (!remoteData?.connected) return null;
                    const rProjIds = new Set(remoteData.projects.map((p) => p.id));
                    const rSessionsByProj = new Map<string, SessionInfo[]>();
                    const rUngrouped: SessionInfo[] = [];
                    for (const rs of remoteData.sessions) {
                      if (rs.project_id && rProjIds.has(rs.project_id)) {
                        const list = rSessionsByProj.get(rs.project_id) ?? [];
                        list.push(rs);
                        rSessionsByProj.set(rs.project_id, list);
                      } else {
                        rUngrouped.push(rs);
                      }
                    }

                    const rAccountsById = new Map(remoteData.accounts.map((a) => [a.id, a]));
                    const renderRemoteSessionRow = (rs: SessionInfo) => {
                      const subActive = rs.id === activeSessionId;
                      const logoKind = sessionAgentLogoKind(rs, rAccountsById);
                      return (
                        <div key={rs.id} className="pas-ssh-sub-wrap">
                          <button
                            type="button"
                            className={`pas-ssh-sub${subActive ? " is-active" : ""}`}
                            onClick={() => {
                              if (onSelectRemoteSession) onSelectRemoteSession(host.id, rs.id);
                              else onSelectSession(rs.id);
                            }}
                          >
                            {logoKind ? (
                              <AgentLogo agent={logoKind} size={15} />
                            ) : (
                              <TerminalWindow size={15} aria-hidden="true" />
                            )}
                            <span className="pas-ssh-sub-title">
                              {sessionDisplayTitle(rs.title)}
                            </span>
                            <SessionStateIndicator session={rs} />
                          </button>
                          {onCloseRemoteSession && (
                            <button
                              type="button"
                              className="pas-row-act is-danger pas-ssh-sub-close"
                              aria-label={es.sidebar.actionClose}
                              onClick={(e) => {
                                e.stopPropagation();
                                onCloseRemoteSession(host.id, rs.id);
                              }}
                            >
                              <X size={13} aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      );
                    };

                    return (
                      <div className="pas-ssh-remote-tree">
                        {(onNewSessionForSshHost || onAddProjectForSshHost) && (
                          <div className="pas-ssh-remote-acts">
                            {onNewSessionForSshHost && (
                              <button
                                type="button"
                                className="pas-ssh-remote-act"
                                onClick={() => onNewSessionForSshHost(host, null)}
                              >
                                <Plus size={12} aria-hidden="true" />
                                <span>{es.sshRemote.hostNewSession}</span>
                              </button>
                            )}
                            {onAddProjectForSshHost && (
                              <button
                                type="button"
                                className="pas-ssh-remote-act"
                                onClick={() => onAddProjectForSshHost(host)}
                              >
                                <FolderPlus size={12} aria-hidden="true" />
                                <span>{es.sshRemote.hostAddProject}</span>
                              </button>
                            )}
                          </div>
                        )}
                        {remoteData.projects.map((rp) => {
                          const projSessions = rSessionsByProj.get(rp.id) ?? [];
                          return (
                            <div key={rp.id} className="pas-ssh-proj-block">
                              <div className="pas-ssh-proj-row">
                                <FolderOpen size={14} aria-hidden="true" />
                                <span className="pas-ssh-proj-name" title={rp.path}>
                                  {rp.name}
                                </span>
                                {onNewSessionForSshHost && (
                                  <button
                                    type="button"
                                    className="pas-row-act"
                                    title={`Nueva sesión en ${rp.name}`}
                                    aria-label={`Nueva sesión en ${rp.name}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onNewSessionForSshHost(host, rp.id);
                                    }}
                                  >
                                    <Plus size={12} aria-hidden="true" />
                                  </button>
                                )}
                              </div>
                              {projSessions.map(renderRemoteSessionRow)}
                            </div>
                          );
                        })}
                        {rUngrouped.map(renderRemoteSessionRow)}
                      </div>
                    );
                  })()}
                  {host.terminal_session_ids.map((sid) => {
                    const sess = sessionsById.get(sid);
                    const subActive = sid === activeSessionId;
                    return (
                      <button
                        key={sid}
                        type="button"
                        className={`pas-ssh-sub${subActive ? " is-active" : ""}`}
                        onClick={() => onSelectSession(sid)}
                      >
                        <TerminalWindow size={16} aria-hidden="true" />
                        <span className="pas-ssh-sub-title">
                          {sess ? sessionDisplayTitle(sess.title) : "Terminal SSH"}
                        </span>
                        {sess && <SessionStateIndicator session={sess} />}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {(() => {
        const footerEntries = visibleQuotaEntriesForStyle();
        const isDetalle = quotaPrefs.quota_style === "detalle";
        return (
          <div className={`pas-sidebar-bottom${isDetalle ? " is-detalle" : ""}${footerEntries.length > 0 ? " has-quotas" : ""}`}>
            {footerEntries.length > 0 && (
              <div
                className={`pas-quota-list${isDetalle ? " is-detalle" : ""}`}
                data-testid="quota-list"
              >
                {footerEntries.map(({ key, account, quota, hostName }) => {
                  const logoAgent = account.agent === "agy" ? "antigravity" : account.agent;
                  const displayName = quotaAccountDisplayName(account, hostName);
                  const picked = pickQuotaWindow(quota, quotaPrefs.quota_window);
                  const usedPct = picked ? usedPercentOf(picked.window) : null;
                  const level =
                    usedPct !== null
                      ? quotaWindowLevel(usedPct, quotaPrefs.quota_warn_percent)
                      : "normal";
                  const lc = levelClassFor(level);

                  if (quotaPrefs.quota_style === "barras") {
                    const p5 = quota?.five_h ? usedPercentOf(quota.five_h) : null;
                    const p7 = quota?.week ? usedPercentOf(quota.week) : null;
                    const l5 = p5 !== null ? levelClassFor(quotaWindowLevel(p5, quotaPrefs.quota_warn_percent)) : "";
                    const l7 = p7 !== null ? levelClassFor(quotaWindowLevel(p7, quotaPrefs.quota_warn_percent)) : "";
                    const ariaText = `${displayName} · Sesión de 5 h: ${p5 !== null ? `${p5} %` : "—"} · 7 días: ${p7 !== null ? `${p7} %` : "—"}`;
                    return (
                      <button
                        key={key}
                        type="button"
                        className="pas-quota-item is-barras"
                        data-testid="quota-item"
                        data-account-id={key}
                        onClick={onOpenAccounts}
                        onMouseEnter={() => setQuotaPopAccountId(key)}
                        onFocus={() => setQuotaPopAccountId(key)}
                        onMouseLeave={() => setQuotaPopAccountId(null)}
                        onBlur={() => setQuotaPopAccountId(null)}
                        aria-label={ariaText}
                      >
                        <AgentLogo agent={logoAgent} size={14} />
                        <span className="pas-quota-name">{displayName}</span>
                        <span className="pas-quota-bars" aria-hidden="true">
                          <s><i className={l5} style={{ width: `${p5 ?? 0}%` }} /></s>
                          <s><i className={l7} style={{ width: `${p7 ?? 0}%` }} /></s>
                        </span>
                        {quotaPopAccountId === key && renderQuotaTooltip(account, quota, hostName)}
                      </button>
                    );
                  }

                  if (isDetalle) {
                    const p5 = quota?.five_h ? usedPercentOf(quota.five_h) : null;
                    const p7 = quota?.week ? usedPercentOf(quota.week) : null;
                    const l5 = p5 !== null ? levelClassFor(quotaWindowLevel(p5, quotaPrefs.quota_warn_percent)) : "";
                    const l7 = p7 !== null ? levelClassFor(quotaWindowLevel(p7, quotaPrefs.quota_warn_percent)) : "";
                    return (
                      <button
                        key={key}
                        type="button"
                        className="pas-quota-item is-detalle"
                        data-testid="quota-item"
                        data-account-id={key}
                        onClick={onOpenAccounts}
                        onMouseEnter={() => setQuotaPopAccountId(key)}
                        onFocus={() => setQuotaPopAccountId(key)}
                        onMouseLeave={() => setQuotaPopAccountId(null)}
                        onBlur={() => setQuotaPopAccountId(null)}
                        aria-label={`${displayName}: 5 h ${p5 ?? "—"} %, 7 d ${p7 ?? "—"} %`}
                      >
                        <AgentLogo agent={logoAgent} size={14} />
                        <span className="pas-quota-name is-visible">{displayName}</span>
                        <i className="pas-quota-win">5 h</i>
                        <b className={l5}>{p5 !== null ? `${p5} %` : "—"}</b>
                        <i className="pas-quota-win">7 d</i>
                        <b className={l7}>{p7 !== null ? `${p7} %` : "—"}</b>
                        {quotaPopAccountId === key && renderQuotaTooltip(account, quota, hostName)}
                      </button>
                    );
                  }

                  const isRestante = quotaPrefs.quota_style === "restante";
                  const shownPct =
                    picked && isRestante ? remainingPercentOf(picked.window) : usedPct;
                  const label = shownPct === null ? "—" : `${shownPct} %`;
                  const suffix =
                    shownPct === null
                      ? null
                      : isRestante
                        ? "libre"
                        : picked?.kind === "5h"
                          ? "5 h"
                          : "7 d";

                  return (
                    <button
                      key={key}
                      type="button"
                      className="pas-quota-item"
                      data-testid="quota-item"
                      data-account-id={key}
                      onClick={onOpenAccounts}
                      onMouseEnter={() => setQuotaPopAccountId(key)}
                      onFocus={() => setQuotaPopAccountId(key)}
                      onMouseLeave={() => setQuotaPopAccountId(null)}
                      onBlur={() => setQuotaPopAccountId(null)}
                      aria-label={suffix ? `${displayName}: ${label} (${suffix})` : `${displayName}: ${label}`}
                    >
                      <AgentLogo agent={logoAgent} size={14} />
                      <span className="pas-quota-name">{displayName}</span>
                      <b className={lc}>{label}</b>
                      {suffix && <i className="pas-quota-win">{suffix}</i>}
                      {quotaPopAccountId === key && renderQuotaTooltip(account, quota, hostName)}
                    </button>
                  );
                })}
              </div>
            )}

            <button
              type="button"
              className={`pas-sidebar-settings${settingsViewOpen ? " is-active" : ""}`}
              aria-label="Ajustes"
              aria-pressed={settingsViewOpen}
              onClick={onOpenSettings}
            >
              <GearSix size={16} weight={settingsViewOpen ? "fill" : "regular"} aria-hidden="true" />
              <span>Ajustes</span>
            </button>
          </div>
        );
      })()}

      {repoMenu && repoMenuPos && (
        <RepoContextMenu
          project={repoMenu.project}
          pos={repoMenuPos}
          showMoveSubmenu={repoMenu.showMoveSubmenu}
          onHoverItem={() =>
            setRepoMenu((cur) => (cur ? { ...cur, showMoveSubmenu: false } : null))
          }
          onToggleMoveSubmenu={(open) =>
            setRepoMenu((cur) =>
              cur
                ? {
                    ...cur,
                    showMoveSubmenu: open ?? !cur.showMoveSubmenu,
                  }
                : null,
            )
          }
          onOpenPath={(openTarget) => {
            const target = repoMenu.project;
            setRepoMenu(null);
            onOpenProjectPath(target, openTarget);
          }}
          onCopyPath={() => {
            const target = repoMenu.project;
            setRepoMenu(null);
            onCopyPath(target.path);
          }}
          onNewSession={() => {
            const target = repoMenu.project;
            setRepoMenu(null);
            onNewSessionForProject(target);
          }}
          onOpenWorktree={
            onOpenWorktree
              ? () => {
                  const target = repoMenu.project;
                  setRepoMenu(null);
                  onOpenWorktree(target);
                }
              : undefined
          }
          onOpenWorktrees={() => {
            const target = repoMenu.project;
            setRepoMenu(null);
            onOpenWorktrees(target);
          }}
          onAssociateRepo={() => {
            const target = repoMenu.project;
            setRepoMenu(null);
            onAssociateRepo?.(target);
          }}
          onOpenPorts={
            onOpenPorts
              ? () => {
                  const target = repoMenu.project;
                  setRepoMenu(null);
                  onOpenPorts(target);
                }
              : undefined
          }
          onOpenSetup={
            onOpenSetup
              ? () => {
                  const target = repoMenu.project;
                  setRepoMenu(null);
                  onOpenSetup(target);
                }
              : undefined
          }
          onRename={() => {
            const target = repoMenu.project;
            setRepoMenu(null);
            onRenameProject(target);
          }}
          onUnpin={() => {
            const id = repoMenu.project.id;
            setRepoMenu(null);
            onUnpinProject(id);
          }}
          onRemove={() => {
            const target = repoMenu.project;
            setRepoMenu(null);
            onRemoveProject(target);
          }}
        />
      )}

      {repoMenu && submenuPos && (
        <div
          className="pas-menu pas-submenu"
          role="menu"
          style={{ left: submenuPos.left, top: submenuPos.top }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {groups.map((g) => {
            const isCurrent = g.id === repoMenu.project.group_id;
            return (
              <button
                key={g.id}
                type="button"
                role="menuitem"
                className={`pas-menu-item${isCurrent ? " is-active" : ""}`}
                onClick={() => {
                  const pid = repoMenu.project.id;
                  setRepoMenu(null);
                  if (!isCurrent) {
                    onMoveProject(pid, g.id);
                  }
                }}
              >
                <FolderOpen size={16} className="pas-menu-ico" />
                {g.name}
              </button>
            );
          })}
          <div className="pas-menu-sep" />
          <button
            type="button"
            role="menuitem"
            className="pas-menu-item is-accent"
            onClick={() => {
              const target = repoMenu.project;
              setRepoMenu(null);
              onCreateGroupAndMove(target);
            }}
          >
            <FolderPlus size={16} className="pas-menu-ico" />
            {es.contextMenu.newGroup}
          </button>
        </div>
      )}

      {groupMenu && groupMenuPos && (
        <div
          className="pas-menu"
          role="menu"
          style={{ left: groupMenuPos.left, top: groupMenuPos.top }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="pas-menu-item"
            onClick={() => {
              const target = groupMenu.group;
              setGroupMenu(null);
              onRenameGroup(target);
            }}
          >
            <PencilSimple size={16} className="pas-menu-ico" />
            {es.contextMenu.rename}
          </button>
        </div>
      )}
      {sessionMenu && sessionMenuPos && (
        <div
          className="pas-menu"
          role="menu"
          style={{ left: sessionMenuPos.left, top: sessionMenuPos.top }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button type="button" role="menuitem" className="pas-menu-item" onClick={() => { const target = sessionMenu.session; setSessionMenu(null); onRenameSession?.(target); }}>
            <PencilSimple size={16} className="pas-menu-ico" />
            Renombrar
          </button>
          <button type="button" role="menuitem" className="pas-menu-item" onClick={() => { const target = sessionMenu.session; setSessionMenu(null); onToggleMuteSession?.(target.id); }}>
            {mutedSessionIds?.has(sessionMenu.session.id) ? <Bell size={16} className="pas-menu-ico" /> : <BellSlash size={16} className="pas-menu-ico" />}
            {mutedSessionIds?.has(sessionMenu.session.id) ? "Reactivar avisos" : "Silenciar"}
          </button>
          <button
            type="button"
            role="menuitem"
            className="pas-menu-item"
            onClick={() => {
              const target = sessionMenu.session;
              setSessionMenu(null);
              onKeepSession?.(target.id);
            }}
          >
            Conservar abierta
          </button>
        </div>
      )}
    </aside>
  );
}
