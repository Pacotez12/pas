import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import { openUrl as openExternalUrl } from "@tauri-apps/plugin-opener";
import { Plus, WarningCircle, X } from "@phosphor-icons/react";
import pasMarkUrl from "./assets/pas-mark-sin-broche.svg";
import {
  api,
  type AccountInfo,
  type AccountQuotaRefreshState,
  type AccountSwitchDone,
  type AccountSwitchFailed,
  type AccountSwitchPending,
  type AgentKind,
  type AppearanceSettings,
  type ConnectionStatus,
  type GeneralSettings,
  type GroupInfo,
  type OpenTarget,
  type PermissionChoice,
  type PowerStatus,
  type ProjectInfo,
  type QuickInfo,
  type Quota,
  type RecurringTask,
  type SessionInfo,
  type TerminalCfg,
  type WorktreeInfo,
  type WorktreeListItem,
  type WorktreeStatus,
} from "./api/pas";
import { AccountsView } from "./components/AccountsView";
import { AssociateRepoDialog } from "./components/AssociateRepoDialog";
import { CommandPalette } from "./components/CommandPalette";
import {
  NewSessionDialog,
  type NewSessionFormResult,
} from "./components/NewSessionDialog";
import { Inbox } from "./components/Inbox";
import { Overview } from "./components/Overview";
import { PortsSettings } from "./components/PortsSettings";
import { ProjectSetupView } from "./components/ProjectSetupView";
import { AddProjectDialog, TextPromptDialog } from "./components/ProjectDialogs";
import { Sidebar } from "./components/Sidebar";
import { QuotaEdgeRail } from "./components/QuotaEdgeRail";
import { SessionCloseDialog } from "./components/SessionCloseDialog";
import { SshHostSettings } from "./components/SshHostSettings";
import { SshPromptDialog } from "./components/SshPromptDialog";
import { SshRemoteInstallDialog } from "./components/SshRemoteInstallDialog";
import { StatusBar } from "./components/StatusBar";
import { SettingsView } from "./components/SettingsView";
import { UsageView } from "./components/usage/UsageView";
import { RecurringView } from "./components/recurring/RecurringView";
import { TrustDialog } from "./components/TrustDialog";
import { ExtView } from "./components/ExtView";
import { QuickTerminal } from "./components/QuickTerminal";
import { SplitLayout } from "./components/SplitLayout";
import { Tabs } from "./components/Tabs";
import {
  WorktreeMergeErrorDialog,
  WorktreeRemoveConfirmDialog,
  WorktreesDialog,
} from "./components/WorktreeDialogs";
import { es } from "./i18n/es";
import {
  mergeCreatedSessions,
  reduceChatEvent,
  type ChatItem,
  type ChatTimelineState,
} from "./state/chat";
import {
  closeDialog,
  initialDialogState,
  openDialog,
} from "./state/dialog";
import { greetingFor, welcomeSubtitle } from "./state/greeting";
import type { PlacePortsSnapshot } from "./state/ports";
import {
  defaultBindingsMap,
  formatBindingText,
  loadKeybindings,
  matchesBinding,
  serializeKeybindingsDiff,
  type KeyBinding,
} from "./state/keybindings";
import {
  closePane,
  closeTab,
  cycleTab,
  dockTab,
  focusSession,
  openSessionTab,
  replacePaneSession,
  resizeSplit,
  restoreLayout,
  restoreSidebarLayoutPrefs,
  serializeLayoutWithPrefs,
  splitPane,
  undockPane,
  type DockSide,
  type GuiLayout,
  type SplitDir,
} from "./state/layout";
import {
  loadSeen,
  markAllSeen,
  markSeen,
  OVERVIEW_SEEN_KEY,
  unmarkSeen,
} from "./state/overview";
import {
  buildInbox,
  inboxPendingCount,
  shouldAutoMarkSessionSeen,
} from "./state/inbox";
import {
  applySessionStateEvent,
  extractLastChatActivity,
  groupByState,
  loadMutedSessionIds,
  loadSidebarCollapsed,
  loadSidebarCompact,
  loadSidebarViewMode,
  nextWaitingSessionId,
  saveMutedSessionIds,
  saveSidebarCollapsed,
  saveSidebarCompact,
  saveSidebarViewMode,
  sessionAgentDisplayName,
  sessionDisplayTitle,
  toggleMutedSessionId,
  type SidebarViewMode,
} from "./state/sidebar";
import { shortcutTogglesQuickTerminal } from "./state/quickTerminal";
import { setScheduledMorning } from "./state/scheduled";
import {
  DEFAULT_APPEARANCE,
  applyAppearance,
  subscribeSystemColorScheme,
} from "./state/appearance";
import { resolveQuotaAppearance } from "./state/quotaDisplay";
import { buildReopenCommand } from "./state/sessionCommand";
import {
  sshErrorMessage,
  type RemoteAgentAvailability,
  type RemoteHostRuntimeData,
  type RemoteProbeResult,
  type RemoteQuotaItem,
  type SshHostView,
  type SshPromptEvent,
} from "./state/ssh";
import { isConfirmLossError, worktreeHasLoss } from "./state/worktree";
import { closeSessionNeedsConfirmation } from "./state/sessionClose";
import {
  sendFirstMessageAfterReady,
  type CreateFromTab,
  type NewSessionFolderMode,
} from "./state/newSession";
import { type AddProjectTab } from "./state/addProject";

type TextPromptState =
  | { kind: "rename-project"; project: ProjectInfo }
  | { kind: "rename-group"; group: GroupInfo }
  | { kind: "rename-session"; session: SessionInfo }
  | { kind: "new-group-and-move"; project: ProjectInfo };

async function sessionIsGone(sessionId: string): Promise<boolean> {
  try {
    return !(await api.listSessions()).some((session) => session.id === sessionId);
  } catch {
    return false;
  }
}

function sessionProgram(session: SessionInfo): string {
  const command = session.command[0] ?? "programa";
  return command.split(/[\\/]/).pop() || command;
}

export function App() {
  const [groups, setGroups] = useState<GroupInfo[]>([]);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [terminalOriginChatIds, setTerminalOriginChatIds] = useState<Set<string>>(() => new Set());
  const [accounts, setAccounts] = useState<AccountInfo[]>([]);
  const [quotasByAccountId, setQuotasByAccountId] = useState<Map<string, Quota | null>>(
    () => new Map(),
  );
  const [quotaErrorsByAccountId, setQuotaErrorsByAccountId] = useState<Map<string, string>>(
    () => new Map(),
  );
  const [quotaRefreshStatesByAccountId, setQuotaRefreshStatesByAccountId] = useState<
    Map<string, AccountQuotaRefreshState>
  >(() => new Map());
  const [refreshingQuotas, setRefreshingQuotas] = useState(false);
  const [accountsViewOpen, setAccountsViewOpen] = useState(false);
  const [settingsViewOpen, setSettingsViewOpen] = useState(false);
  const [usageViewOpen, setUsageViewOpen] = useState(false);
  const [recurringViewOpen, setRecurringViewOpen] = useState(false);
  const [recurringTasks, setRecurringTasks] = useState<RecurringTask[]>([]);
  const [extensionsViewOpen, setExtensionsViewOpen] = useState(false);
  const [terminalSettings, setTerminalSettings] = useState<TerminalCfg | undefined>(undefined);
  const [appearanceSettings, setAppearanceSettings] = useState<AppearanceSettings>(DEFAULT_APPEARANCE);
  const [keybindings, setKeybindings] = useState<Record<string, KeyBinding | null>>(() =>
    defaultBindingsMap(),
  );
  const [keybindingsWarning, setKeybindingsWarning] = useState<string | null>(null);
  const [defaultAgyDir, setDefaultAgyDir] = useState("~/.gemini");
  const [generalSettings, setGeneralSettings] = useState<GeneralSettings | null>(null);
  const [powerStatus, setPowerStatus] = useState<PowerStatus | null>(null);
  const [accountSwitchPendingBySession, setAccountSwitchPendingBySession] = useState<
    Record<string, AccountSwitchPending>
  >({});
  const [accountSwitchDoneBySession, setAccountSwitchDoneBySession] = useState<
    Record<string, AccountSwitchDone>
  >({});
  const [accountSwitchFailedBySession, setAccountSwitchFailedBySession] = useState<
    Record<string, AccountSwitchFailed>
  >({});
  const [switchingAccountIds, setSwitchingAccountIds] = useState<Set<string>>(() => new Set());
  const [layout, setLayout] = useState<GuiLayout>({ tabs: [], activeTabId: null });
  const [dockPreview, setDockPreview] = useState<{ sessionId: string; side: DockSide } | null>(null);
  const [layoutLoaded, setLayoutLoaded] = useState(false);
  const [sidebarViewMode, setSidebarViewMode] = useState<SidebarViewMode>(() =>
    loadSidebarViewMode(),
  );
  const [sidebarCompact, setSidebarCompact] = useState<boolean>(() =>
    loadSidebarCompact(),
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    loadSidebarCollapsed(),
  );
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const layoutLoadedRef = useRef(layoutLoaded);
  layoutLoadedRef.current = layoutLoaded;
  const sidebarViewModeRef = useRef(sidebarViewMode);
  sidebarViewModeRef.current = sidebarViewMode;
  const sidebarCompactRef = useRef(sidebarCompact);
  sidebarCompactRef.current = sidebarCompact;
  const sidebarCollapsedRef = useRef(sidebarCollapsed);
  sidebarCollapsedRef.current = sidebarCollapsed;
  const sidebarCompactTouchedRef = useRef(false);
  const sidebarCollapsedTouchedRef = useRef(false);
  const paneDragRef = useRef<{ sessionId: string; x: number; y: number; moved: boolean } | null>(null);

  useEffect(() => {
    const onPointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target instanceof Element
        ? event.target.closest<HTMLElement>(".pas-pane-header")
        : null;
      const sessionId = target?.closest<HTMLElement>(".pas-pane")?.dataset.sessionId;
      if (event.button === 0 && target && sessionId) {
        paneDragRef.current = { sessionId, x: event.clientX, y: event.clientY, moved: false };
      }
    };
    const onPointerMove = (event: globalThis.PointerEvent) => {
      const drag = paneDragRef.current;
      if (!drag) return;
      drag.moved = drag.moved || Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= 6;
    };
    const onPointerUp = (event: globalThis.PointerEvent) => {
      const drag = paneDragRef.current;
      paneDragRef.current = null;
      if (!drag?.moved) return;
      const overTabs = event.target instanceof Element && event.target.closest(".pas-tabs");
      if (overTabs) setLayout((prev) => undockPane(prev, drag.sessionId));
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("pointermove", onPointerMove);
    document.addEventListener("pointerup", onPointerUp);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerup", onPointerUp);
    };
  }, []);
  const [mutedSessionIds, setMutedSessionIds] = useState<Set<string>>(() =>
    loadMutedSessionIds(),
  );
  const [lastActivityBySessionId, setLastActivityBySessionId] = useState<
    Map<string, string>
  >(() => new Map());

  const [connection, setConnection] = useState<ConnectionStatus>("connected");
  const [retryCountdown, setRetryCountdown] = useState<number>(2);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [pendingCloseSession, setPendingCloseSession] = useState<SessionInfo | null>(null);
  const [closingSession, setClosingSession] = useState(false);
  const [quickList, setQuickList] = useState<QuickInfo[]>([]);
  const [quickSessionId, setQuickSessionId] = useState<string | null>(null);
  const [quickVisible, setQuickVisible] = useState(false);

  const [newSessionDialog, setNewSessionDialog] = useState(initialDialogState);
  const [pendingTrust, setPendingTrust] = useState<{
    form?: NewSessionFormResult;
    onDone?: () => void;
    project: string;
    projectId: string;
    agent: AgentKind;
    remoteHostId?: string;
  } | null>(null);
  const [newSessionSplit, setNewSessionSplit] = useState<{
    enabled: boolean;
    dir: SplitDir;
    targetSessionId: string | null;
  }>({ enabled: false, dir: "row", targetSessionId: null });
  const [addProjectOpen, setAddProjectOpen] = useState(false);
  const [addProjectFromNewSession, setAddProjectFromNewSession] = useState(false);
  const [addProjectInitialTab, setAddProjectInitialTab] = useState<AddProjectTab>("folder");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [pendingFind, setPendingFind] = useState<{
    sessionId: string;
    query: string;
    itemId: number;
    seq: number;
  } | null>(null);
  const [overviewOpen, setOverviewOpenRaw] = useState(false);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [inboxSelectedSessionId, setInboxSelectedSessionId] = useState<string | null>(null);
  // Toda navegación (Todos, sesiones, Cuentas, Ajustes) pasa por acá: también cierra Skills y MCP.
  const setOverviewOpen = useCallback((v: SetStateAction<boolean>) => {
    setExtensionsViewOpen(false);
    setOverviewOpenRaw((prev) => {
      const next = typeof v === "function" ? v(prev) : v;
      if (next) setInboxOpen(false);
      return next;
    });
  }, []);
  const [seenAt, setSeenAt] = useState<Record<string, number>>(() => loadSeen());
  const chatTimelinesRef = useRef<Map<string, ChatTimelineState>>(new Map());
  const hydratedChatIdsRef = useRef<Set<string>>(new Set());
  const [chatBySession, setChatBySession] = useState<Map<string, ChatItem[]>>(
    () => new Map(),
  );
  const [pendingNewSessionProjectId, setPendingNewSessionProjectId] = useState<string | null>(
    null,
  );
  const [pendingNewSessionHostId, setPendingNewSessionHostId] = useState<
    string | null | undefined
  >(undefined);
  const [textPrompt, setTextPrompt] = useState<TextPromptState | null>(null);
  const [worktreesByProject, setWorktreesByProject] = useState<
    Map<string, WorktreeListItem[]>
  >(() => new Map());
  const [worktreesDialogProjectId, setWorktreesDialogProjectId] = useState<
    string | null
  >(null);
  const [portsSettingsProjectId, setPortsSettingsProjectId] = useState<
    string | null
  >(null);
  const [setupProject, setSetupProject] = useState<ProjectInfo | null>(null);
  const [portsByProject, setPortsByProject] = useState<
    Map<string, PlacePortsSnapshot[]>
  >(() => new Map());
  const [worktreesLoading, setWorktreesLoading] = useState(false);
  const [associateRepoProject, setAssociateRepoProject] = useState<ProjectInfo | null>(null);
  const [newSessionInitialFolderMode, setNewSessionInitialFolderMode] = useState<
    NewSessionFolderMode | undefined
  >(undefined);
  const [newSessionInitialCreateFromTab, setNewSessionInitialCreateFromTab] = useState<
    CreateFromTab | undefined
  >(undefined);
  const [worktreeBusyId, setWorktreeBusyId] = useState<string | null>(null);
  const [confirmRemoveTarget, setConfirmRemoveTarget] = useState<{
    item: WorktreeListItem;
    exitedSessionId: string | null;
  } | null>(null);
  const [confirmRemoveSubmitting, setConfirmRemoveSubmitting] = useState(false);
  const [confirmRemoveError, setConfirmRemoveError] = useState<string | null>(
    null,
  );
  const [confirmRemoveQuickItems, setConfirmRemoveQuickItems] = useState<QuickInfo[]>([]);
  const [mergeErrorTarget, setMergeErrorTarget] = useState<{
    worktree: WorktreeInfo;
    message: string;
  } | null>(null);
  const [newSessionExistingWorktree, setNewSessionExistingWorktree] =
    useState<WorktreeInfo | null>(null);
  const [sshHosts, setSshHosts] = useState<SshHostView[]>([]);
  const [sshPrompts, setSshPrompts] = useState<SshPromptEvent[]>([]);
  const [sshSettingsState, setSshSettingsState] = useState<{
    open: boolean;
    mode: "edit" | "add";
    hostId: string | null;
  }>({ open: false, mode: "edit", hostId: null });
  const [remoteHostsData, setRemoteHostsData] = useState<Map<string, RemoteHostRuntimeData>>(
    () => new Map(),
  );
  const [remoteInstallPrompt, setRemoteInstallPrompt] = useState<{
    hostId: string;
    probe: RemoteProbeResult;
    busy: boolean;
    error: string | null;
  } | null>(null);
  const [newSessionRemoteHostId, setNewSessionRemoteHostId] = useState<string | null>(null);
  const [addProjectRemoteHostId, setAddProjectRemoteHostId] = useState<string | null>(null);
  const sshOnlyDismissedRef = useRef<Set<string>>(new Set());
  const remoteProbingRef = useRef<Set<string>>(new Set());
  const remoteHostsDataRef = useRef(remoteHostsData);
  remoteHostsDataRef.current = remoteHostsData;
  const [extraFocusTick, setExtraFocusTick] = useState(0);
  const focusTick = newSessionDialog.focusTick + extraFocusTick;
  const reopeningIdsRef = useRef<Set<string>>(new Set());

  const remoteHostBySessionId = useMemo(() => {
    const map = new Map<string, string>();
    for (const [hostId, data] of remoteHostsData.entries()) {
      for (const s of data.sessions) {
        map.set(s.id, hostId);
      }
    }
    return map;
  }, [remoteHostsData]);

  const allSessions = useMemo(() => {
    const list = [...sessions];
    for (const data of remoteHostsData.values()) {
      list.push(...data.sessions);
    }
    return list;
  }, [sessions, remoteHostsData]);

  const allProjects = useMemo(() => {
    const list = [...projects];
    for (const data of remoteHostsData.values()) {
      list.push(...data.projects);
    }
    return list;
  }, [projects, remoteHostsData]);

  const sessionsById = useMemo(
    () => new Map(allSessions.map((s) => [s.id, s])),
    [allSessions],
  );
  const projectsById = useMemo(
    () => new Map(allProjects.map((p) => [p.id, p])),
    [allProjects],
  );
  const accountsById = useMemo(() => {
    const map = new Map(accounts.map((a) => [a.id, a]));
    for (const data of remoteHostsData.values()) {
      for (const acc of data.accounts) {
        if (!map.has(acc.id)) map.set(acc.id, acc);
      }
    }
    return map;
  }, [accounts, remoteHostsData]);
  const sshHostsById = useMemo(
    () => new Map(sshHosts.map((h) => [h.id, h])),
    [sshHosts],
  );
  const sshHostBySessionId = useMemo(() => {
    const map = new Map<string, SshHostView>();
    for (const host of sshHosts) {
      for (const sid of host.terminal_session_ids) {
        map.set(sid, host);
      }
      const remoteData = remoteHostsData.get(host.id);
      if (remoteData) {
        for (const s of remoteData.sessions) {
          map.set(s.id, host);
        }
      }
    }
    return map;
  }, [sshHosts, remoteHostsData]);
  const remoteQuotaItems = useMemo<RemoteQuotaItem[]>(() => {
    const items: RemoteQuotaItem[] = [];
    for (const host of sshHosts) {
      const data = remoteHostsData.get(host.id);
      if (!data?.connected) continue;
      for (const account of data.accounts) {
        items.push({
          key: `${host.id}:${account.id}`,
          hostId: host.id,
          hostName: host.name,
          account,
          quota: data.quotasByAccountId.get(account.id) ?? null,
        });
      }
    }
    return items;
  }, [sshHosts, remoteHostsData]);
  const allQuotaAccounts = useMemo(
    () => [
      ...accounts,
      ...remoteQuotaItems.map((item) => ({ ...item.account, id: item.key })),
    ],
    [accounts, remoteQuotaItems],
  );
  const allQuotasByAccountId = useMemo(() => {
    const map = new Map<string, Quota | null>(quotasByAccountId);
    for (const item of remoteQuotaItems) {
      map.set(item.key, item.quota);
    }
    return map;
  }, [quotasByAccountId, remoteQuotaItems]);
  const hostNamesByAccountId = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of remoteQuotaItems) {
      map.set(item.key, item.hostName);
    }
    return map;
  }, [remoteQuotaItems]);
  const accountsByIdRef = useRef(accountsById);
  accountsByIdRef.current = accountsById;
  const worktreeStatusById = useMemo(() => {
    const map = new Map<string, WorktreeStatus>();
    for (const list of worktreesByProject.values()) {
      for (const item of list) {
        map.set(item.id, item.status);
      }
    }
    return map;
  }, [worktreesByProject]);
  const worktreesDialogProject = useMemo(
    () =>
      worktreesDialogProjectId
        ? projects.find((p) => p.id === worktreesDialogProjectId) ?? null
        : null,
    [projects, worktreesDialogProjectId],
  );
  const portsSettingsProject = useMemo(
    () =>
      portsSettingsProjectId
        ? projects.find((p) => p.id === portsSettingsProjectId) ?? null
        : null,
    [projects, portsSettingsProjectId],
  );

  const watchedPortProjectIdsKey = useMemo(() => {
    const ids = new Set<string>();
    for (const s of sessions) {
      if (s.project_id) ids.add(s.project_id);
    }
    if (portsSettingsProjectId) ids.add(portsSettingsProjectId);
    return Array.from(ids).sort().join("\0");
  }, [sessions, portsSettingsProjectId]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void api
      .onPortsChanged((ev) => {
        if (cancelled) return;
        setPortsByProject((prev) => {
          const next = new Map(prev);
          next.set(ev.project_id, ev.places);
          return next;
        });
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!watchedPortProjectIdsKey) return;
    const projectIds = watchedPortProjectIdsKey.split("\0").filter(Boolean);
    let cancelled = false;
    const watcherIds: number[] = [];

    for (const pid of projectIds) {
      void api
        .portsGet(pid)
        .then((res) => {
          if (cancelled) return;
          setPortsByProject((prev) => {
            const next = new Map(prev);
            next.set(pid, res.places);
            return next;
          });
        })
        .catch(() => {});

      void api
        .portsWatch(pid)
        .then((res) => {
          if (cancelled) {
            void api.portsUnwatch(res.watcher_id).catch(() => {});
          } else {
            watcherIds.push(res.watcher_id);
          }
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
      for (const wid of watcherIds) {
        void api.portsUnwatch(wid).catch(() => {});
      }
    };
  }, [watchedPortProjectIdsKey]);

  const refreshProjectWorktrees = useCallback(async (projectId: string) => {
    const list = await api.worktreeList(projectId);
    setWorktreesByProject((prev) => {
      const next = new Map(prev);
      next.set(projectId, list);
      return next;
    });
    return list;
  }, []);

  const exitedWorktreeProjectsKey = useMemo(() => {
    const ids = new Set<string>();
    for (const s of sessions) {
      if (
        s.state.state === "exited" &&
        s.worktree &&
        s.worktree.state !== "removed"
      ) {
        ids.add(s.worktree.project_id);
      }
    }
    return Array.from(ids).sort().join(",");
  }, [sessions]);

  useEffect(() => {
    if (!exitedWorktreeProjectsKey) return;
    const projectIds = exitedWorktreeProjectsKey.split(",");
    for (const pid of projectIds) {
      void refreshProjectWorktrees(pid).catch(() => {});
    }
  }, [exitedWorktreeProjectsKey, refreshProjectWorktrees]);

  const activeTab = useMemo(
    () => layout.tabs.find((t) => t.id === layout.activeTabId) ?? null,
    [layout],
  );
  const activeSessionId = activeTab?.focusedSessionId ?? null;
  const activeSessionIdRef = useRef<string | null>(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  const sessionsAreaVisible = !(
    inboxOpen ||
    overviewOpen ||
    accountsViewOpen ||
    settingsViewOpen ||
    extensionsViewOpen ||
    usageViewOpen ||
    recurringViewOpen
  );
  const sessionsAreaVisibleRef = useRef(sessionsAreaVisible);
  sessionsAreaVisibleRef.current = sessionsAreaVisible;

  const refreshQuotaStates = useCallback(async () => {
    try {
      const states = await api.quotaRefreshState();
      setQuotaRefreshStatesByAccountId(
        new Map(states.map((s) => [s.account_id, s])),
      );
    } catch {
      // el daemon puede no exponer quota.refresh_state en versiones previas
    }
  }, []);

  useEffect(() => {
    const onFocus = () => {
      void api.guiFocus(true, activeSessionIdRef.current);
      void api.quotaRefresh().then(() => refreshQuotaStates()).catch(() => {});
    };
    const onBlur = () => {
      void api.guiFocus(false, activeSessionIdRef.current);
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    if (typeof document !== "undefined" && document.hasFocus()) {
      onFocus();
    }
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined" && document.hasFocus()) {
      void api.guiFocus(true, activeSessionId);
    }
  }, [activeSessionId]);
  const activeSession = activeSessionId
    ? sessionsById.get(activeSessionId) ?? null
    : null;

  const refreshQuickList = useCallback(async (projectId: string) => {
    const next = await api.quickList(projectId);
    setQuickList(next);
    return next;
  }, []);

  const openQuickTerminal = useCallback(async (newTerminal = false) => {
    if (!activeSession?.project_id) return;
    const worktreeId = activeSession.worktree?.id ?? null;
    const result = newTerminal
      ? await api.quickNew(activeSession.project_id, worktreeId)
      : await api.quickOpen(activeSession.project_id, worktreeId);
    const next = await refreshQuickList(activeSession.project_id);
    setQuickSessionId(next.some((item) => item.session_id === result.session_id)
      ? result.session_id
      : next[0]?.session_id ?? result.session_id);
    setQuickVisible(true);
  }, [activeSession, refreshQuickList]);

  const quickSession = useMemo(() => {
    if (!quickVisible || !quickSessionId || !activeSession) return null;
    const item = quickList.find((quick) => quick.session_id === quickSessionId);
    if (!item) return null;
    return {
      ...activeSession,
      id: item.session_id,
      title: activeSession.title,
      mode: "terminal" as const,
      kind: "quick" as const,
      place: item.place,
      cwd: activeSession.worktree?.path ?? activeSession.cwd,
      command: ["bash"],
      state: { state: "running" as const },
    };
  }, [activeSession, quickList, quickSessionId, quickVisible]);

  useEffect(() => {
    if (!quickVisible || !activeSession?.project_id) return;
    let cancelled = false;
    void refreshQuickList(activeSession.project_id).then((next) => {
      if (cancelled) return;
      const worktreeId = activeSession.worktree?.id ?? null;
      const current = next.find(
        (item) => item.place.worktree_id === worktreeId,
      );
      if (current) setQuickSessionId(current.session_id);
      else void openQuickTerminal();
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [activeSession?.id, quickVisible, refreshQuickList, openQuickTerminal]);

  const refreshAccountsAndQuotas = useCallback(async () => {
    const [nextAccounts, nextQuotas] = await Promise.all([
      api.listAccounts(),
      api.listQuotas(),
    ]);
    setAccounts(nextAccounts);
    setQuotasByAccountId(new Map(nextQuotas.map((q) => [q.account_id, q.quota])));
    void refreshQuotaStates();
  }, [refreshQuotaStates]);

  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;

  const handleRefreshQuotasNow = useCallback(async () => {
    setRefreshingQuotas(true);
    try {
      const result = await api.quotaRefreshNow();
      setQuotasByAccountId(new Map(result.quotas.map((q) => [q.account_id, q.quota])));
      const nextErrors = new Map<string, string>();
      for (const err of result.errors ?? []) {
        nextErrors.set(err.account_id, err.message);
      }
      setQuotaErrorsByAccountId(nextErrors);
      return result;
    } catch (err) {
      const detail = String(err).replace(/^Error:\s*/, "");
      const nextErrors = new Map<string, string>();
      for (const acc of accountsRef.current) {
        if (acc.agent === "agy") {
          nextErrors.set(acc.id, detail);
        }
      }
      setQuotaErrorsByAccountId(nextErrors);
      throw err;
    } finally {
      setRefreshingQuotas(false);
      void refreshQuotaStates();
    }
  }, [refreshQuotaStates]);

  const refreshRemoteHostData = useCallback(async (hostId: string) => {
    try {
      const [remoteProjects, remoteSessions, remoteAccounts, remoteQuotas, remoteAgents] =
        await Promise.all([
          api.remoteRpc<ProjectInfo[]>(hostId, "project.list", {}),
          api.remoteRpc<SessionInfo[]>(hostId, "session.list", {}),
          api.remoteRpc<AccountInfo[]>(hostId, "account.list", {}).catch(() => [] as AccountInfo[]),
          api
            .remoteRpc<Array<{ account_id: string; quota: Quota | null }>>(
              hostId,
              "quota.list",
              {},
            )
            .catch(() => [] as Array<{ account_id: string; quota: Quota | null }>),
          api
            .remoteRpc<RemoteAgentAvailability>(hostId, "agents.remote", {})
            .catch(() => null),
        ]);
      setRemoteHostsData((prev) => {
        const next = new Map(prev);
        const existing = next.get(hostId);
        next.set(hostId, {
          connected: true,
          probe: existing?.probe ?? null,
          agents: remoteAgents ?? existing?.agents ?? null,
          projects: remoteProjects,
          sessions: remoteSessions,
          accounts: remoteAccounts,
          quotasByAccountId: new Map(remoteQuotas.map((q) => [q.account_id, q.quota])),
        });
        return next;
      });
    } catch {
      // Transient remote RPC error; next resync/event retries.
    }
  }, []);

  const probeAndConnectRemoteHost = useCallback(
    async (hostId: string, forceShowDialog = false) => {
      if (remoteProbingRef.current.has(hostId)) return;
      remoteProbingRef.current.add(hostId);
      try {
        const probe = await api.sshRemoteProbe(hostId);
        setRemoteHostsData((prev) => {
          const next = new Map(prev);
          const existing = next.get(hostId);
          next.set(hostId, {
            connected: existing?.connected ?? false,
            probe,
            agents: probe.agents,
            projects: existing?.projects ?? [],
            sessions: existing?.sessions ?? [],
            accounts: existing?.accounts ?? [],
            quotasByAccountId: existing?.quotasByAccountId ?? new Map(),
          });
          return next;
        });

        if (probe.supported && probe.up_to_date) {
          await api.sshRemoteConnect(hostId);
          await refreshRemoteHostData(hostId);
          return;
        }

        if (!forceShowDialog && sshOnlyDismissedRef.current.has(hostId)) {
          return;
        }
        setRemoteInstallPrompt({
          hostId,
          probe,
          busy: false,
          error: null,
        });
      } catch (err) {
        if (forceShowDialog) {
          setErrorBanner(sshErrorMessage(err, "revisar pas en el servidor"));
        }
      } finally {
        remoteProbingRef.current.delete(hostId);
      }
    },
    [refreshRemoteHostData],
  );

  const refreshState = useCallback(async (restoreSaved: boolean) => {
    try {
      const [nextGroups, nextProjects, nextSessions, nextAccounts, nextQuotas, nextSshHosts] =
        await Promise.all([
          api.listGroups(),
          api.listProjects(),
          api.listSessions(),
          api.listAccounts(),
          api.listQuotas(),
          api.sshHosts().catch(() => [] as SshHostView[]),
        ]);
      setGroups(nextGroups);
      setProjects(nextProjects);
      setSessions(nextSessions);
      setAccounts(nextAccounts);
      setQuotasByAccountId(new Map(nextQuotas.map((q) => [q.account_id, q.quota])));
      setSshHosts(nextSshHosts);
      void refreshQuotaStates();
      void api.recurringList().then(setRecurringTasks).catch(() => {});
      void api.generalGet().then((res) => setGeneralSettings(res.settings)).catch(() => {});
      void api.powerStatus().then(setPowerStatus).catch(() => {});
      for (const host of nextSshHosts) {
        if (host.state.state === "connected") {
          void probeAndConnectRemoteHost(host.id);
        }
      }
      setConnection("connected");

      const aliveIds = [
        ...nextSessions.map((s) => s.id),
        ...Array.from(remoteHostsDataRef.current.values()).flatMap((d) =>
          d.sessions.map((s) => s.id),
        ),
      ];
      if (restoreSaved) {
        try {
          const raw = await api.loadLayout();
          const parsed = raw ? JSON.parse(raw) : null;
          setLayout(restoreLayout(parsed, aliveIds));
          const prefs = restoreSidebarLayoutPrefs(parsed);
          if (prefs.sidebarMode) {
            setSidebarViewMode(prefs.sidebarMode);
            saveSidebarViewMode(prefs.sidebarMode);
          }
          if (!sidebarCompactTouchedRef.current && prefs.sidebarCompact !== undefined) {
            setSidebarCompact(prefs.sidebarCompact);
            saveSidebarCompact(prefs.sidebarCompact);
          }
          if (!sidebarCollapsedTouchedRef.current && prefs.sidebarCollapsed !== undefined) {
            setSidebarCollapsed(prefs.sidebarCollapsed);
            saveSidebarCollapsed(prefs.sidebarCollapsed);
          }
        } catch {
          setLayout({ tabs: [], activeTabId: null });
        } finally {
          setLayoutLoaded(true);
        }
      } else {
        setLayout((prev) => restoreLayout(prev, aliveIds));
      }
    } catch (err) {
      setErrorBanner(es.errors.loadFailed(String(err)));
      if (restoreSaved) {
        setLayoutLoaded(true);
      }
    }
  }, []);

  useEffect(() => {
    void refreshState(true);
    void api
      .defaultAgyDir()
      .then((dir) => setDefaultAgyDir(dir))
      .catch(() => {});

    let unlisteners: Array<() => void> = [];
    let cancelled = false;

    void (async () => {
      const u1 = await api.onConnection((status) => {
        setConnection(status);
        if (status === "disconnected") {
          setRetryCountdown(2);
        } else {
          setErrorBanner(null);
          void refreshState(false);
        }
      });
      const u2 = await api.onState((ev) => {
        const changedNow = Date.now();
        if (ev.host) {
          const hostId = ev.host;
          setRemoteHostsData((prev) => {
            const existing = prev.get(hostId);
            if (!existing) return prev;
            const next = new Map(prev);
            next.set(hostId, {
              ...existing,
              sessions: existing.sessions.map((s) =>
                s.id === ev.id ? applySessionStateEvent(s, ev, changedNow) : s,
              ),
            });
            return next;
          });
          return;
        }
        setSessions((prev) =>
          prev.map((s) => (s.id === ev.id ? applySessionStateEvent(s, ev, changedNow) : s)),
        );
        if (
          shouldAutoMarkSessionSeen({
            sessionId: ev.id,
            activeSessionId: activeSessionIdRef.current,
            sessionsAreaVisible: sessionsAreaVisibleRef.current,
            windowFocused: typeof document !== "undefined" ? document.hasFocus() : false,
          })
        ) {
          setSeenAt((prev) => markSeen(ev.id, changedNow, prev));
        }
        // Reconcile the full record as well: hook-driven transitions can
        // update metadata that is not part of the optimistic event payload.
        void refreshState(false);
      });
      const u3 = await api.onCreated((ev) => {
        if (ev.host) {
          const hostId = ev.host;
          setRemoteHostsData((prev) => {
            const existing = prev.get(hostId);
            if (!existing) return prev;
            if (existing.sessions.some((s) => s.id === ev.info.id)) return prev;
            const next = new Map(prev);
            next.set(hostId, {
              ...existing,
              sessions: [...existing.sessions, ev.info],
            });
            return next;
          });
          return;
        }
        const addSession = () => {
          setSessions((prev) =>
            prev.some((s) => s.id === ev.info.id) ? prev : [...prev, ev.info],
          );
        };
        if (ev.info.account_id && !accountsByIdRef.current.has(ev.info.account_id)) {
          void api.listAccounts().then((next) => {
            setAccounts(next);
            addSession();
          }).catch(addSession);
        } else {
          addSession();
        }
      });
      const u4 = await api.onRemoved((ev) => {
        if (ev.host) {
          const hostId = ev.host;
          setRemoteHostsData((prev) => {
            const existing = prev.get(hostId);
            if (!existing) return prev;
            const next = new Map(prev);
            next.set(hostId, {
              ...existing,
              sessions: existing.sessions.filter((s) => s.id !== ev.id),
            });
            return next;
          });
          if (!reopeningIdsRef.current.has(ev.id)) {
            setLayout((prev) => closePane(prev, ev.id));
          }
          return;
        }
        setSessions((prev) => prev.filter((s) => s.id !== ev.id));
        setSshHosts((prev) =>
          prev.map((h) =>
            h.terminal_session_ids.includes(ev.id)
              ? { ...h, terminal_session_ids: h.terminal_session_ids.filter((id) => id !== ev.id) }
              : h,
          ),
        );
        if (!reopeningIdsRef.current.has(ev.id)) {
          setLayout((prev) => closePane(prev, ev.id));
        }
      });
      const u5 = await api.onFocusRequest((ev) => {
        setAccountsViewOpen(false);
        setInboxOpen(false);
        setLayout((prev) => openSessionTab(prev, ev.id));
        setExtraFocusTick((n) => n + 1);
      });
      const u6 = await api.onQuotaChanged((ev) => {
        if (ev.host) {
          const hostId = ev.host;
          setRemoteHostsData((prev) => {
            const existing = prev.get(hostId);
            if (!existing) return prev;
            const next = new Map(prev);
            const nextQuotas = new Map(existing.quotasByAccountId);
            nextQuotas.set(ev.account_id, ev.quota);
            next.set(hostId, { ...existing, quotasByAccountId: nextQuotas });
            return next;
          });
          return;
        }
        setQuotasByAccountId((prev) => {
          const next = new Map(prev);
          next.set(ev.account_id, ev.quota);
          return next;
        });
        void refreshQuotaStates();
      });
      const u7 = await api.onChatEvent((ev) => {
        const prevTimeline =
          chatTimelinesRef.current.get(ev.id) ?? { seq: 0, items: [] };
        const nextTimeline = reduceChatEvent(prevTimeline, ev.event);
        chatTimelinesRef.current.set(ev.id, nextTimeline);
        setChatBySession((prev) => {
          const next = new Map(prev);
          next.set(ev.id, nextTimeline.items);
          return next;
        });

        const text = extractLastChatActivity(ev.event);
        if (!text) return;
        setLastActivityBySessionId((prev) => {
          if (prev.get(ev.id) === text) return prev;
          const next = new Map(prev);
          next.set(ev.id, text);
          return next;
        });
      });

      const u8 = await api.onFocusSession((sessionId) => {
        setAccountsViewOpen(false);
        setInboxOpen(false);
        setOverviewOpen(false);
        if (sessionId) {
          setSeenAt((prev) => markSeen(sessionId, Date.now(), prev));
          setLayout((prev) => openSessionTab(prev, sessionId));
        }
        setExtraFocusTick((n) => n + 1);
      });
      const u9 = await api.onResync((ev) => {
        if (ev?.host) {
          void refreshRemoteHostData(ev.host);
          return;
        }
        void refreshState(false);
      });
      const u10 = await api.onPrChanged((ev) => setSessions(prev => prev.map(s => s.id === ev.id ? { ...s, pr: ev.pr } : s)));
      const u11 = await api.onPrQueueWarning((ev) => setErrorBanner(ev.message));
      const u12 = await api.onRecurringChanged(() => {
        void api.recurringList().then(setRecurringTasks).catch(() => {});
      });
      const u13 = await api.onSshState((ev) => {
        setSshHosts((prev) =>
          prev.map((h) => (h.id === ev.id ? { ...h, state: ev.state } : h)),
        );
        void api.sshHosts().then(setSshHosts).catch(() => {});
        if (ev.state.state === "connected") {
          void probeAndConnectRemoteHost(ev.id);
        } else if (ev.state.state === "disconnected") {
          sshOnlyDismissedRef.current.delete(ev.id);
          setRemoteHostsData((prev) => {
            if (!prev.has(ev.id)) return prev;
            const next = new Map(prev);
            next.delete(ev.id);
            return next;
          });
        }
      });
      const u14 = await api.onSshTunnels(() => {
        void api.sshHosts().then(setSshHosts).catch(() => {});
      });
      const u15 = await api.onSshPrompt((ev) => {
        setSshPrompts((prev) =>
          prev.some((p) => p.request_id === ev.request_id) ? prev : [...prev, ev],
        );
      });
      const u16 = await api.onPowerChanged((status) => {
        setPowerStatus(status);
      });
      const u17 = await api.onAccountSwitchPending((ev) => {
        setAccountSwitchFailedBySession((prev) => {
          if (!(ev.session_id in prev)) return prev;
          const next = { ...prev };
          delete next[ev.session_id];
          return next;
        });
        setAccountSwitchPendingBySession((prev) => ({ ...prev, [ev.session_id]: ev }));
      });
      const u18 = await api.onAccountSwitchDone((ev) => {
        setAccountSwitchPendingBySession((prev) => {
          if (!(ev.session_id in prev)) return prev;
          const next = { ...prev };
          delete next[ev.session_id];
          return next;
        });
        setAccountSwitchFailedBySession((prev) => {
          if (!(ev.session_id in prev)) return prev;
          const next = { ...prev };
          delete next[ev.session_id];
          return next;
        });
        setSwitchingAccountIds((prev) => {
          if (!prev.has(ev.session_id)) return prev;
          const next = new Set(prev);
          next.delete(ev.session_id);
          return next;
        });
        const targetId = ev.new_session_id || ev.session_id;
        setAccountSwitchDoneBySession((prev) => ({ ...prev, [targetId]: ev }));
        if (ev.new_session_id) {
          const nextSessionId = ev.new_session_id;
          void api
            .listSessions()
            .then((nextSessions) => {
              setSessions(nextSessions);
              setLayout((prev) =>
                openSessionTab(replacePaneSession(prev, ev.session_id, nextSessionId), nextSessionId),
              );
              setExtraFocusTick((n) => n + 1);
            })
            .catch(() => {
              setLayout((prev) =>
                openSessionTab(replacePaneSession(prev, ev.session_id, nextSessionId), nextSessionId),
              );
              setExtraFocusTick((n) => n + 1);
            });
        }
      });
      const u19 = await api.onAccountSwitchFailed((ev) => {
        setAccountSwitchPendingBySession((prev) => {
          if (!(ev.session_id in prev)) return prev;
          const next = { ...prev };
          delete next[ev.session_id];
          return next;
        });
        setSwitchingAccountIds((prev) => {
          if (!prev.has(ev.session_id)) return prev;
          const next = new Set(prev);
          next.delete(ev.session_id);
          return next;
        });
        setAccountSwitchFailedBySession((prev) => ({ ...prev, [ev.session_id]: ev }));
      });
      if (cancelled) {
        u1();
        u2();
        u3();
        u4();
        u5();
        u6();
        u7();
        u8();
        u9();
        u10();
        u11();
        u12();
        u13();
        u14();
        u15();
        u16();
        u17();
        u18();
        u19();
      } else {
        unlisteners = [u1, u2, u3, u4, u5, u6, u7, u8, u9, u10, u11, u12, u13, u14, u15, u16, u17, u18, u19];
      }
    })();

    return () => {
      cancelled = true;
      for (const u of unlisteners) u();
    };
  }, [refreshState, probeAndConnectRemoteHost, refreshRemoteHostData]);

  useEffect(() => {
    if (connection !== "disconnected") return;
    const timer = window.setInterval(() => {
      setRetryCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [connection]);

  const saveTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!layoutLoaded) return;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      void api
        .saveLayout(
          serializeLayoutWithPrefs(layout, {
            sidebarMode: sidebarViewMode,
            sidebarCompact,
            sidebarCollapsed,
          }),
        )
        .catch(() => {});
    }, 150);
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, [layout, layoutLoaded, sidebarViewMode, sidebarCompact, sidebarCollapsed]);

  const openNewSessionModal = useCallback(
    (
      splitOpts?: { dir: SplitDir; targetSessionId: string | null },
      existingWt: WorktreeInfo | null = null,
      remoteHostId: string | null = null,
      dialogPreset?: { folderMode?: NewSessionFolderMode; createFromTab?: CreateFromTab },
    ) => {
      setNewSessionRemoteHostId(remoteHostId);
      setNewSessionExistingWorktree(existingWt);
      setNewSessionInitialFolderMode(dialogPreset?.folderMode);
      setNewSessionInitialCreateFromTab(dialogPreset?.createFromTab);
      setNewSessionSplit({
        enabled: Boolean(splitOpts && splitOpts.targetSessionId),
        dir: splitOpts?.dir ?? "row",
        targetSessionId: splitOpts?.targetSessionId ?? activeSessionId,
      });
      setNewSessionDialog((prev) => openDialog(prev));
    },
    [activeSessionId],
  );

  const handleNewSessionWithProjectId = useCallback(
    (projectId: string | null) => {
      const remoteHostId = projectId
        ? Array.from(remoteHostsDataRef.current.entries()).find(([, data]) =>
            data.projects.some((p) => p.id === projectId),
          )?.[0] ?? null
        : null;
      if (projectId) {
        setPendingNewSessionProjectId(projectId);
      }
      openNewSessionModal(undefined, null, remoteHostId);
    },
    [openNewSessionModal],
  );

  const closeNewSessionModal = useCallback(() => {
    setNewSessionRemoteHostId(null);
    setNewSessionExistingWorktree(null);
    setNewSessionInitialFolderMode(undefined);
    setNewSessionInitialCreateFromTab(undefined);
    setNewSessionDialog((prev) => closeDialog(prev));
  }, []);

  const handleOpenPath = useCallback(
    async (path: string, target: OpenTarget, line?: number | null) => {
      try {
        await api.openPath(path, target, line ?? null);
      } catch (err) {
        setErrorBanner(String(err));
      }
    },
    [],
  );

  const handleOpenUrl = useCallback(async (url: string) => {
    try {
      await openExternalUrl(url);
    } catch (err) {
      setErrorBanner(
        es.errors.actionFailed(es.errors.actions.openUrl, String(err)),
      );
    }
  }, []);

  const handleCopyPath = useCallback(async (path: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(path);
      } else {
        const ta = document.createElement("textarea");
        ta.value = path;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
    } catch (err) {
      setErrorBanner(
        es.errors.actionFailed(es.errors.actions.copyPath, String(err)),
      );
    }
  }, []);

  useEffect(() => {
    void api.generalGet().then((result) => setScheduledMorning(result.settings.scheduled_morning)).catch(() => {});
    void api
      .appearanceGet()
      .then((result) => {
        setAppearanceSettings(result.settings);
        applyAppearance(result.settings);
      })
      .catch(() => {});
    void api
      .terminalSettings()
      .then((cfg) => setTerminalSettings(cfg))
      .catch(() => {});
    void api
      .readKeybindings()
      .then((res) => {
        const loaded = loadKeybindings(res.json);
        setKeybindings(loaded.bindings);
        setKeybindingsWarning(loaded.warning);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!appearanceSettings.follow_system) return;
    return subscribeSystemColorScheme((prefersDark) => {
      applyAppearance(appearanceSettings, { systemPrefersDark: prefersDark });
    });
  }, [appearanceSettings]);

  const handleSaveKeybindings = useCallback(
    async (next: Record<string, KeyBinding | null>) => {
      setKeybindings(next);
      setKeybindingsWarning(null);
      try {
        await api.writeKeybindings(serializeKeybindingsDiff(next));
      } catch (err) {
        setErrorBanner(es.errors.actionFailed("guardar los atajos", String(err)));
      }
    },
    [],
  );

  const handleRenameSession = useCallback(async (id: string, title: string) => {
    try {
      const updated = await api.renameSession(id, title);
      const remoteHost = remoteHostBySessionId.get(id);
      if (remoteHost) {
        setRemoteHostsData((prev) => {
          const existing = prev.get(remoteHost);
          if (!existing) return prev;
          const next = new Map(prev);
          next.set(remoteHost, {
            ...existing,
            sessions: existing.sessions.map((s) => (s.id === id ? updated : s)),
          });
          return next;
        });
      } else {
        setSessions((prev) => prev.map((s) => (s.id === id ? updated : s)));
      }
    } catch (err) {
      setErrorBanner(es.errors.actionFailed("renombrar la sesión", String(err)));
    }
  }, [remoteHostBySessionId]);

  const handleConvertToChat = useCallback(async (sessionId: string) => {
    try {
      const remoteHost = remoteHostBySessionId.get(sessionId);
      const created = await api.sessionToChat(sessionId);
      if (remoteHost) {
        await refreshRemoteHostData(remoteHost);
      } else {
        setSessions((prev) => [...prev.filter((s) => s.id !== created.id), created]);
      }
      setLayout((prev) => replacePaneSession(prev, sessionId, created.id));
      setTerminalOriginChatIds((prev) => new Set(prev).add(created.id));
    } catch (err) {
      setErrorBanner(es.errors.actionFailed("pasar la sesión a chat", String(err)));
    }
  }, [remoteHostBySessionId, refreshRemoteHostData]);

  const handleSwitchAccount = useCallback(async (sessionId: string, accountId: string) => {
    setAccountSwitchFailedBySession((prev) => {
      if (!(sessionId in prev)) return prev;
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });
    setAccountSwitchPendingBySession((prev) => {
      if (!(sessionId in prev)) return prev;
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });
    setSwitchingAccountIds((prev) => new Set(prev).add(sessionId));
    try {
      await api.switchAccount(sessionId, accountId);
    } catch (err) {
      const reason = String(err).replace(/^Error:\s*/, "");
      setAccountSwitchFailedBySession((prev) => ({
        ...prev,
        [sessionId]: { session_id: sessionId, reason },
      }));
    } finally {
      setSwitchingAccountIds((prev) => {
        if (!prev.has(sessionId)) return prev;
        const next = new Set(prev);
        next.delete(sessionId);
        return next;
      });
    }
  }, []);

  const handleCancelAutoSwitch = useCallback(async (sessionId: string) => {
    setAccountSwitchPendingBySession((prev) => {
      if (!(sessionId in prev)) return prev;
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });
    try {
      await api.cancelAccountSwitch(sessionId);
    } catch (err) {
      setErrorBanner(es.errors.actionFailed("cancelar el cambio de cuenta", String(err)));
    }
  }, []);

  const handleDismissAccountSwitchDone = useCallback((sessionId: string) => {
    setAccountSwitchDoneBySession((prev) => {
      if (!(sessionId in prev)) return prev;
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });
  }, []);

  const removeSession = useCallback(async (sessionId: string) => {
    const remoteHost = remoteHostBySessionId.get(sessionId);
    try {
      await api.removeSession(sessionId);
      if (remoteHost) {
        setRemoteHostsData((prev) => {
          const existing = prev.get(remoteHost);
          if (!existing) return prev;
          const next = new Map(prev);
          next.set(remoteHost, {
            ...existing,
            sessions: existing.sessions.filter((s) => s.id !== sessionId),
          });
          return next;
        });
      }
      setLayout((prev) => closePane(prev, sessionId));
    } catch (err) {
      // Doble click o cierre desde otro lado: si ya no existe, quedó cerrada; no es un error.
      if (!remoteHost && (await sessionIsGone(sessionId))) {
        setLayout((prev) => closePane(prev, sessionId));
        return;
      }
      setErrorBanner(
        es.errors.actionFailed(es.errors.actions.removeSession, String(err)),
      );
    }
  }, [remoteHostBySessionId]);

  const handleCloseSession = useCallback(async (sessionId: string) => {
    const session = sessionsById.get(sessionId);
    if (!session) return;
    if (closeSessionNeedsConfirmation(session.state)) {
      setPendingCloseSession(session);
      return;
    }
    await removeSession(sessionId);
  }, [removeSession, sessionsById]);

  const confirmCloseSession = useCallback(async () => {
    if (!pendingCloseSession) return;
    const session = pendingCloseSession;
    const remoteHost = remoteHostBySessionId.get(session.id);
    setClosingSession(true);
    try {
      await api.killSession(session.id);
      await api.removeSession(session.id);
      if (remoteHost) {
        setRemoteHostsData((prev) => {
          const existing = prev.get(remoteHost);
          if (!existing) return prev;
          const next = new Map(prev);
          next.set(remoteHost, {
            ...existing,
            sessions: existing.sessions.filter((s) => s.id !== session.id),
          });
          return next;
        });
      }
      setPendingCloseSession(null);
      setLayout((prev) => closePane(prev, session.id));
    } catch (err) {
      setErrorBanner(`No se pudo cerrar la sesión: ${String(err)}. Probá de nuevo; si sigue fallando, cerrá el proceso desde la terminal.`);
    } finally {
      setClosingSession(false);
    }
  }, [pendingCloseSession, remoteHostBySessionId]);

  const handleJumpNextWaiting = useCallback(() => {
    const targetId = nextWaitingSessionId(sessions, activeSessionId);
    if (!targetId) return;
    setInboxOpen(false);
    setOverviewOpen(false);
    setAccountsViewOpen(false);
    setSettingsViewOpen(false);
    setExtensionsViewOpen(false);
    setSeenAt((prev) => markSeen(targetId, Date.now(), prev));
    setLayout((prev) => openSessionTab(prev, targetId));
    setExtraFocusTick((n) => n + 1);
  }, [sessions, activeSessionId]);

  const handleToggleSidebarCollapsed = useCallback(() => {
    const next = !sidebarCollapsedRef.current;
    sidebarCollapsedTouchedRef.current = true;
    sidebarCollapsedRef.current = next;
    saveSidebarCollapsed(next);
    setSidebarCollapsed(next);
    if (layoutLoadedRef.current) {
      void api
        .saveLayout(
          serializeLayoutWithPrefs(layoutRef.current, {
            sidebarMode: sidebarViewModeRef.current,
            sidebarCompact: sidebarCompactRef.current,
            sidebarCollapsed: next,
          }),
        )
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      const active = document.activeElement instanceof Element ? document.activeElement : null;
      const inTerminal = !!(target?.closest(".pas-terminal-pane") || active?.closest(".pas-terminal-pane"));
      if (matchesBinding(e, keybindings["quick-terminal"])) {
        e.preventDefault();
        if (quickVisible) setQuickVisible(false);
        else void openQuickTerminal();
      } else if (matchesBinding(e, keybindings["new-session"])) {
        e.preventDefault();
        openNewSessionModal();
      } else if (matchesBinding(e, keybindings["next-waiting"])) {
        e.preventDefault();
        handleJumpNextWaiting();
      } else if (matchesBinding(e, keybindings["split-right"])) {
        e.preventDefault();
        openNewSessionModal({ dir: "row", targetSessionId: activeSessionId });
      } else if (matchesBinding(e, keybindings["split-down"])) {
        e.preventDefault();
        openNewSessionModal({ dir: "col", targetSessionId: activeSessionId });
      } else if (matchesBinding(e, keybindings["close-pane"]) && activeSessionId) {
        e.preventDefault();
        void handleCloseSession(activeSessionId);
      } else if (matchesBinding(e, keybindings["palette"])) {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      } else if (matchesBinding(e, keybindings["overview"])) {
        e.preventDefault();
        setAccountsViewOpen(false);
        setSettingsViewOpen(false);
        setExtensionsViewOpen(false);
        setUsageViewOpen(false);
        setRecurringViewOpen(false);
        setInboxOpen(false);
        setOverviewOpen((prev) => !prev);
      } else if (!inTerminal && matchesBinding(e, keybindings["toggle-sidebar"])) {
        // Ctrl+B dentro de una terminal es del shell/tmux.
        e.preventDefault();
        handleToggleSidebarCollapsed();
      } else if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
        const key = e.key.toLowerCase();
        if (key === "m") {
          e.preventDefault();
          void api.openWindow("mini").catch((err) => {
            setErrorBanner(
              es.errors.actionFailed("abrir la mini ventana", String(err)),
            );
          });
        } else if (key === "o" && activeSession) {
          e.preventDefault();
          const folder = activeSession.worktree?.path ?? activeSession.cwd;
          void handleOpenPath(folder, "editor");
        }
      } else if (
        e.key === "Escape" &&
        (inboxOpen || overviewOpen || settingsViewOpen || extensionsViewOpen) &&
        !paletteOpen &&
        !newSessionDialog.open &&
        !addProjectOpen
      ) {
        e.preventDefault();
        setInboxOpen(false);
        setOverviewOpen(false);
        setSettingsViewOpen(false);
        setExtensionsViewOpen(false);
        setExtraFocusTick((n) => n + 1);
      } else if (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
        if (e.key === "PageUp") {
          e.preventDefault();
          setLayout((prev) => cycleTab(prev, -1));
        } else if (e.key === "PageDown") {
          e.preventDefault();
          setLayout((prev) => cycleTab(prev, 1));
        } else if (e.key >= "1" && e.key <= "9") {
          const idx = Number(e.key) - 1;
          setLayout((prev) => {
            const target = prev.tabs[idx];
            if (!target) return prev;
            return { ...prev, activeTabId: target.id };
          });
          setInboxOpen(false);
          setOverviewOpen(false);
          setAccountsViewOpen(false);
          setSettingsViewOpen(false);
          setExtensionsViewOpen(false);
          setUsageViewOpen(false);
          setRecurringViewOpen(false);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeSessionId,
    activeSession,
    keybindings,
    handleJumpNextWaiting,
    handleCloseSession,
    handleToggleSidebarCollapsed,
    openQuickTerminal,
    quickVisible,
    openNewSessionModal,
    handleOpenPath,
    inboxOpen,
    overviewOpen,
    settingsViewOpen,
    extensionsViewOpen,
    paletteOpen,
    newSessionDialog.open,
    addProjectOpen,
  ]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === OVERVIEW_SEEN_KEY) {
        setSeenAt(loadSeen());
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    if (sessionsAreaVisible && activeSessionId) {
      setSeenAt((prev) => markSeen(activeSessionId, Date.now(), prev));
    }
  }, [sessionsAreaVisible, activeSessionId]);

  useEffect(() => {
    for (const s of allSessions) {
      if (s.mode !== "chat" || hydratedChatIdsRef.current.has(s.id)) continue;
      hydratedChatIdsRef.current.add(s.id);
      void api
        .chatHistory(s.id)
        .then((history) => {
          if (chatTimelinesRef.current.has(s.id)) return;
          let timeline: ChatTimelineState = { seq: 0, items: [] };
          for (const ev of history) {
            timeline = reduceChatEvent(timeline, ev);
          }
          chatTimelinesRef.current.set(s.id, timeline);
          setChatBySession((prev) => {
            const next = new Map(prev);
            next.set(s.id, timeline.items);
            return next;
          });
        })
        .catch(() => {});
    }
  }, [allSessions]);

  async function handleCreateSession(form: NewSessionFormResult) {
    const targetRemoteHostId =
      form.remoteHostId !== undefined ? form.remoteHostId : newSessionRemoteHostId;
    if (targetRemoteHostId) {
      const hostId = targetRemoteHostId;
      const remoteData = remoteHostsData.get(hostId);
      const agent = form.command[0]?.split(/[\\/]/).pop() as AgentKind | undefined;
      if (form.projectId && (agent === "claude" || agent === "codex" || agent === "agy")) {
        const project = remoteData?.projects.find((candidate) => candidate.id === form.projectId);
        const decision = await api.remoteRpc<{ granted: boolean | null }>(hostId, "trust.get", {
          project_id: form.projectId,
          agent,
        });
        if (decision.granted === null && project) {
          setPendingTrust({
            form,
            project: project.path,
            projectId: form.projectId,
            agent,
            remoteHostId: hostId,
          });
          return;
        }
      }
      const created = await api.remoteRpc<{ id: string }>(hostId, "session.create", {
        project_id: form.projectId,
        account_id: form.accountId ?? null,
        command: form.command,
        title: form.title,
        cwd: form.cwd,
        cols: 120,
        rows: 40,
        mode: form.mode,
        worktree: form.worktree ?? null,
        worktree_id: form.worktreeId ?? null,
      });
      if (form.firstMessage) {
        void sendFirstMessageAfterReady({
          sessionId: created.id,
          mode: form.mode,
          text: form.firstMessage,
          remoteHostId: hostId,
          deps: {
            sessionWait: api.sessionWait,
            sessionSend: api.sessionSend,
            chatPrompt: api.chatPrompt,
            remoteRpc: api.remoteRpc,
          },
        }).catch((err) => {
          setErrorBanner(es.newSessionDialog.errorFirstMessage(String(err)));
        });
      }
      await refreshRemoteHostData(hostId);
      setAccountsViewOpen(false);
      setInboxOpen(false);
      setOverviewOpen(false);

      const targetId = newSessionSplit.targetSessionId ?? activeSessionId;
      if (form.openInSplit && targetId) {
        setLayout((prev) => splitPane(prev, targetId, form.splitDir, created.id));
      } else {
        setLayout((prev) => openSessionTab(prev, created.id));
      }
      return;
    }

    const agent = form.command[0]?.split(/[\\/]/).pop() as AgentKind | undefined;
    if (form.projectId && (agent === "claude" || agent === "codex" || agent === "agy")) {
      const project = projects.find((candidate) => candidate.id === form.projectId);
      const decision = await api.trustGet(form.projectId, agent);
      if (decision.granted === null && project) {
        setPendingTrust({ form, project: project.path, projectId: form.projectId, agent });
        return;
      }
    }
    const created = await api.createSession({
      projectId: form.projectId,
      accountId: form.accountId,
      command: form.command,
      title: form.title,
      cwd: form.cwd,
      mode: form.mode,
      worktree: form.worktree,
      worktreeId: form.worktreeId ?? null,
    });
    if (form.firstMessage) {
      void sendFirstMessageAfterReady({
        sessionId: created.id,
        mode: form.mode,
        text: form.firstMessage,
        remoteHostId: null,
        deps: {
          sessionWait: api.sessionWait,
          sessionSend: api.sessionSend,
          chatPrompt: api.chatPrompt,
          remoteRpc: api.remoteRpc,
        },
      }).catch((err) => {
        setErrorBanner(es.newSessionDialog.errorFirstMessage(String(err)));
      });
    }
    const refreshed = await api.listSessions();
    setSessions((prev) => mergeCreatedSessions(prev, refreshed));
    if (form.projectId && form.worktree) {
      void refreshProjectWorktrees(form.projectId).catch(() => {});
    }
    setAccountsViewOpen(false);
    setInboxOpen(false);
    setOverviewOpen(false);

    const targetId = newSessionSplit.targetSessionId ?? activeSessionId;
    if (form.openInSplit && targetId) {
      setLayout((prev) => splitPane(prev, targetId, form.splitDir, created.id));
    } else {
      setLayout((prev) => openSessionTab(prev, created.id));
    }
  }


  async function handleOpenInTerminal(session: SessionInfo, command: string[]) {
    try {
      const remoteHost = remoteHostBySessionId.get(session.id);
      if (remoteHost) {
        const created = await api.remoteRpc<{ id: string }>(remoteHost, "session.create", {
          project_id: session.project_id,
          account_id: session.account_id ?? null,
          command,
          title: session.title,
          cwd: session.cwd,
          cols: 120,
          rows: 40,
          mode: "terminal",
        });
        await refreshRemoteHostData(remoteHost);
        setLayout((prev) => openSessionTab(prev, created.id));
        setExtraFocusTick((n) => n + 1);
        return;
      }
      const created = await api.createSession({
        projectId: session.project_id,
        accountId: session.account_id,
        command,
        title: session.title,
        cwd: session.cwd,
        mode: "terminal",
      });
      const refreshed = await api.listSessions();
      setSessions(refreshed);
      setLayout((prev) => openSessionTab(prev, created.id));
      setExtraFocusTick((n) => n + 1);
    } catch (err) {
      setErrorBanner(
        es.errors.actionFailed(es.errors.actions.openInTerminal, String(err)),
      );
    }
  }

  async function refreshProjectsAndGroups() {
    const [nextGroups, nextProjects] = await Promise.all([
      api.listGroups(),
      api.listProjects(),
    ]);
    setGroups(nextGroups);
    setProjects(nextProjects);
  }

  async function handleAddProjects(
    paths: string[],
    targetHostId?: string | null,
  ): Promise<ProjectInfo | null> {
    const hostId = targetHostId !== undefined ? targetHostId : addProjectRemoteHostId;
    if (hostId) {
      let firstCreated: ProjectInfo | null = null;
      for (const p of paths) {
        const created = await api.remoteRpc<ProjectInfo>(hostId, "project.add", { path: p });
        if (!firstCreated) firstCreated = created;
      }
      await refreshRemoteHostData(hostId);
      if (addProjectFromNewSession && firstCreated) {
        setPendingNewSessionHostId(hostId);
        setPendingNewSessionProjectId(firstCreated.id);
      }
      return firstCreated;
    }
    let firstCreated: ProjectInfo | null = null;
    for (const p of paths) {
      const created = await api.addProject(p);
      if (!firstCreated) firstCreated = created;
    }
    await refreshProjectsAndGroups();
    if (addProjectFromNewSession && firstCreated) {
      setPendingNewSessionHostId(null);
      setPendingNewSessionProjectId(firstCreated.id);
    }
    return firstCreated;
  }

  async function handleProjectCreated(project: ProjectInfo, hostId: string | null) {
    if (hostId) {
      await refreshRemoteHostData(hostId);
    } else {
      await refreshProjectsAndGroups();
    }
    if (addProjectFromNewSession) {
      setPendingNewSessionHostId(hostId);
      setPendingNewSessionProjectId(project.id);
    }
  }

  function handleNewSessionForProject(project: ProjectInfo) {
    setPendingNewSessionProjectId(project.id);
    openNewSessionModal();
  }

  async function handleRemoveExitedSession(sessionId: string) {
    try {
      await api.removeSession(sessionId);
    } catch (err) {
      if (await sessionIsGone(sessionId)) return;
      setErrorBanner(
        es.errors.actionFailed(es.errors.actions.removeSession, String(err)),
      );
    }
  }

  async function handleOpenWorktrees(project: ProjectInfo) {
    setWorktreesDialogProjectId(project.id);
    setWorktreesLoading(true);
    try {
      await refreshProjectWorktrees(project.id);
    } catch (err) {
      setErrorBanner(
        es.errors.actionFailed(es.errors.actions.listWorktrees, String(err)),
      );
    } finally {
      setWorktreesLoading(false);
    }
  }

  function handleOpenWorktreeDialog(project: ProjectInfo) {
    const remoteHostId =
      Array.from(remoteHostsDataRef.current.entries()).find(([, data]) =>
        data.projects.some((p) => p.id === project.id),
      )?.[0] ?? null;
    setPendingNewSessionProjectId(project.id);
    openNewSessionModal(undefined, null, remoteHostId, {
      folderMode: "new-worktree",
      createFromTab: "branches",
    });
  }

  async function openConfirmRemoveForWorktree(
    worktree: WorktreeInfo,
    exitedSessionId: string | null,
  ) {
    try {
      const list = await refreshProjectWorktrees(worktree.project_id);
      const found = list.find((item) => item.id === worktree.id);
      if (found) {
        const quick = await api.quickList(worktree.project_id).catch(() => []);
        setConfirmRemoveError(null);
        setConfirmRemoveQuickItems(quick.filter((item) => item.place.worktree_id === worktree.id && item.has_child));
        setConfirmRemoveTarget({ item: found, exitedSessionId });
        return;
      }
    } catch {
      // Fallback below if list fails.
    }
    const cached = worktreesByProject
      .get(worktree.project_id)
      ?.find((item) => item.id === worktree.id);
    if (cached) {
      const quick = await api.quickList(worktree.project_id).catch(() => []);
      setConfirmRemoveError(null);
      setConfirmRemoveQuickItems(quick.filter((item) => item.place.worktree_id === worktree.id && item.has_child));
      setConfirmRemoveTarget({ item: cached, exitedSessionId });
    }
  }

  async function handleRequestRemoveWorktree(
    worktree: WorktreeInfo,
    exitedSessionId: string | null,
  ) {
    setWorktreeBusyId(worktree.id);
    try {
      const list = await refreshProjectWorktrees(worktree.project_id);
      const latest = list.find((item) => item.id === worktree.id);
      const quick = await api.quickList(worktree.project_id).catch(() => []);
      const runningQuick = quick.filter((item) => item.place.worktree_id === worktree.id && item.has_child);
      if (latest && (worktreeHasLoss(latest.status) || runningQuick.length > 0)) {
        setConfirmRemoveError(null);
        setConfirmRemoveQuickItems(runningQuick);
        setConfirmRemoveTarget({ item: latest, exitedSessionId });
        return;
      }
      try {
        await api.worktreeRemove(worktree.id, false);
      } catch (err) {
        const msg = String(err);
        if (isConfirmLossError(msg)) {
          await openConfirmRemoveForWorktree(worktree, exitedSessionId);
          return;
        }
        throw err;
      }
      if (exitedSessionId) {
        await api.removeSession(exitedSessionId).catch(() => {});
      }
      await refreshProjectWorktrees(worktree.project_id).catch(() => {});
    } catch (err) {
      setErrorBanner(
        es.errors.actionFailed(es.errors.actions.removeWorktree, String(err)),
      );
    } finally {
      setWorktreeBusyId(null);
    }
  }

  async function handleMergeWorktreeOnly(worktree: WorktreeInfo) {
    setWorktreeBusyId(worktree.id);
    try {
      await api.worktreeMerge(worktree.id);
      await refreshProjectWorktrees(worktree.project_id).catch(() => {});
    } catch (err) {
      setMergeErrorTarget({ worktree, message: String(err) });
    } finally {
      setWorktreeBusyId(null);
    }
  }

  async function handleMergeAndRemoveWorktree(
    worktree: WorktreeInfo,
    exitedSessionId: string | null,
  ) {
    setWorktreeBusyId(worktree.id);
    try {
      try {
        await api.worktreeMerge(worktree.id);
      } catch (err) {
        setMergeErrorTarget({ worktree, message: String(err) });
        return;
      }

      try {
        await api.worktreeRemove(worktree.id, false);
      } catch (err) {
        const msg = String(err);
        if (isConfirmLossError(msg)) {
          await openConfirmRemoveForWorktree(worktree, exitedSessionId);
          return;
        }
        setErrorBanner(
          es.errors.actionFailed(es.errors.actions.removeWorktree, msg),
        );
        await refreshProjectWorktrees(worktree.project_id).catch(() => {});
        return;
      }

      if (exitedSessionId) {
        await api.removeSession(exitedSessionId).catch(() => {});
      }
      await refreshProjectWorktrees(worktree.project_id).catch(() => {});
    } finally {
      setWorktreeBusyId(null);
    }
  }

  async function handleConfirmRemoveWorktree(confirmLoss: boolean) {
    if (!confirmRemoveTarget) return;
    const { item, exitedSessionId } = confirmRemoveTarget;
    setConfirmRemoveSubmitting(true);
    setConfirmRemoveError(null);
    try {
      await api.worktreeRemove(item.id, confirmLoss);
      if (exitedSessionId) {
        await api.removeSession(exitedSessionId).catch(() => {});
      }
      setConfirmRemoveTarget(null);
      setConfirmRemoveQuickItems([]);
      await refreshProjectWorktrees(item.project_id).catch(() => {});
    } catch (err) {
      const msg = String(err);
      setConfirmRemoveError(msg);
      if (isConfirmLossError(msg)) {
        const refreshed = await refreshProjectWorktrees(item.project_id).catch(() => null);
        const latest = refreshed?.find((w) => w.id === item.id);
        if (latest) {
          setConfirmRemoveTarget({ ...confirmRemoveTarget, item: latest });
        }
      }
    } finally {
      setConfirmRemoveSubmitting(false);
    }
  }

  function handleOpenSessionInExistingWorktree(worktree: WorktreeInfo) {
    setMergeErrorTarget(null);
    setWorktreesDialogProjectId(null);
    openNewSessionModal(undefined, worktree);
  }

  async function handleReopenSession(sessionId: string): Promise<string | undefined> {
    const session = sessionsById.get(sessionId);
    if (!session) return undefined;
    const command =
      session.mode === "chat"
        ? [...session.command]
        : buildReopenCommand(session.command);
    reopeningIdsRef.current.add(sessionId);
    try {
      const cwd = await api.openExists(session.cwd, ".");
      if (!cwd.exists || !cwd.is_dir) {
        setErrorBanner(`No se pudo reabrir la sesión: la carpeta ${session.cwd} ya no existe.`);
        return undefined;
      }
      await api.removeSession(sessionId);
      const created = await api.createSession({
        projectId: session.project_id,
        accountId: session.account_id,
        command,
        title: session.title,
        cwd: session.cwd,
        mode: session.mode,
      });
      const refreshed = await api.listSessions();
      setSessions(refreshed);
      setLayout((prev) => replacePaneSession(prev, sessionId, created.id));
      setExtraFocusTick((n) => n + 1);
      return created.id;
    } catch (err) {
      setErrorBanner(
        es.errors.actionFailed(es.errors.actions.reopenSession, String(err)),
      );
      void refreshState(false);
      return undefined;
    } finally {
      reopeningIdsRef.current.delete(sessionId);
    }
  }

  async function handleResumeInterrupted(sessionId: string, accountId?: string): Promise<string | undefined> {
    try {
      const interrupted = sessionsById.get(sessionId);
      if (interrupted && interrupted.mode !== "chat" && !interrupted.conversation_id) {
        return await handleReopenSession(sessionId);
      }
      const created = await api.resumeSession(sessionId, accountId);
      const refreshed = await api.listSessions();
      setSessions(refreshed);
      setLayout((prev) => replacePaneSession(prev, sessionId, created.id));
      setLayout((prev) => openSessionTab(prev, created.id));
      setExtraFocusTick((n) => n + 1);
      return created.id;
    } catch (err) {
      if (String(err).includes("-32010") || String(err).includes("ya no está")) {
        throw err;
      }
      setErrorBanner(es.errors.actionFailed(es.errors.actions.reopenSession, String(err)));
      void refreshState(false);
      return undefined;
    }
  }

  async function handleMoveProject(projectId: string, groupId: string) {
    try {
      await api.moveProject(projectId, groupId);
      await refreshProjectsAndGroups();
    } catch (err) {
      setErrorBanner(
        es.errors.actionFailed(es.errors.actions.moveProject, String(err)),
      );
    }
  }

  async function handleUnpinProject(projectId: string) {
    try {
      await api.unpinProject(projectId);
      await refreshProjectsAndGroups();
    } catch (err) {
      setErrorBanner(
        es.errors.actionFailed(es.errors.actions.unpinProject, String(err)),
      );
    }
  }

  async function handleRemoveProject(project: ProjectInfo) {
    try {
      await api.removeProject(project.id);
      await refreshProjectsAndGroups();
    } catch (err) {
      setErrorBanner(
        es.errors.actionFailed(es.errors.actions.removeProject, String(err)),
      );
    }
  }

  async function handleTextPromptSubmit(value: string) {
    if (!textPrompt) return;
    if (textPrompt.kind === "rename-session") {
      await handleRenameSession(textPrompt.session.id, value);
      return;
    }
    if (textPrompt.kind === "rename-project") {
      await api.renameProject(textPrompt.project.id, value);
    } else if (textPrompt.kind === "rename-group") {
      await api.renameGroup(textPrompt.group.id, value);
    } else if (textPrompt.kind === "new-group-and-move") {
      const created = await api.createGroup(value);
      await api.moveProject(textPrompt.project.id, created.id);
    }
    await refreshProjectsAndGroups();
  }

  async function handleAddAccount(params: {
    agent: AgentKind;
    name: string;
    configDir?: string | null;
  }) {
    await api.addAccount(params);
    await refreshAccountsAndQuotas();
  }

  async function handleRenameAccount(id: string, name: string) {
    await api.renameAccount(id, name);
    await refreshAccountsAndQuotas();
  }

  async function handleRemoveAccount(id: string, deleteDir: boolean) {
    await api.removeAccount(id, deleteDir);
    await refreshAccountsAndQuotas();
  }

  async function handleInstallAccountHooks(id: string) {
    await api.installAccountHooks(id);
    await refreshAccountsAndQuotas();
  }

  async function handleInstallDefaultAgyHooks(configDir: string) {
    const existingAgy = accounts.find((a) => a.agent === "agy");
    const target =
      existingAgy ??
      (await api.addAccount({
        agent: "agy",
        name: es.accounts.agyDefaultName,
        configDir,
      }));
    await api.installAccountHooks(target.id);
    await refreshAccountsAndQuotas();
  }

  async function handleUninstallAccountHooks(id: string) {
    try {
      await api.uninstallAccountHooks(id);
      await refreshAccountsAndQuotas();
    } catch (err) {
      setErrorBanner(
        es.errors.actionFailed(es.errors.actions.uninstallHooks, String(err)),
      );
    }
  }

  const refreshSshHosts = useCallback(async () => {
    try {
      const list = await api.sshHosts();
      setSshHosts(list);
    } catch {
      // Ignore transient load failure here; explicit refresh surfaces errors.
    }
  }, []);

  const handleRefreshSshHostsFromConfig = useCallback(async () => {
    try {
      const list = await api.sshRefresh();
      setSshHosts(list);
    } catch (err) {
      setErrorBanner(sshErrorMessage(err, "leer ~/.ssh/config"));
    }
  }, []);

  const handleConnectSshHost = useCallback(async (hostId: string) => {
    try {
      const updated = await api.sshConnect(hostId);
      setSshHosts((prev) => prev.map((h) => (h.id === updated.id ? updated : h)));
    } catch (err) {
      setErrorBanner(sshErrorMessage(err, "conectar por SSH"));
    }
  }, []);

  const handleDisconnectSshHost = useCallback(async (hostId: string) => {
    try {
      const updated = await api.sshDisconnect(hostId);
      setSshHosts((prev) => prev.map((h) => (h.id === updated.id ? updated : h)));
    } catch (err) {
      setErrorBanner(sshErrorMessage(err, "desconectar el host SSH"));
    }
  }, []);

  const handleOpenSshTerminal = useCallback(async (hostId: string) => {
    try {
      const created = await api.sshTerminalOpen(hostId);
      const [nextSessions, nextHosts] = await Promise.all([
        api.listSessions(),
        api.sshHosts(),
      ]);
      setSessions((prev) => mergeCreatedSessions(prev, nextSessions));
      setSshHosts(nextHosts);
      setAccountsViewOpen(false);
      setInboxOpen(false);
      setOverviewOpen(false);
      setSettingsViewOpen(false);
      setUsageViewOpen(false);
      setRecurringViewOpen(false);
      setLayout((prev) => openSessionTab(prev, created.id));
      setExtraFocusTick((n) => n + 1);
    } catch (err) {
      setErrorBanner(sshErrorMessage(err, "abrir la terminal SSH"));
    }
  }, [setOverviewOpen]);

  const handleSidebarSelectSession = useCallback((sessionId: string) => {
    setAccountsViewOpen(false);
    setInboxOpen(false);
    setOverviewOpen(false);
    setSettingsViewOpen(false);
    setExtensionsViewOpen(false);
    setUsageViewOpen(false);
    setRecurringViewOpen(false);
    setPaletteOpen(false);
    setSeenAt((prev) => markSeen(sessionId, Date.now(), prev));
    setLayout((prev) => openSessionTab(prev, sessionId));
    setExtraFocusTick((n) => n + 1);
  }, []);

  const handleAnswerSshPrompt = useCallback(
    async (requestId: string, text: string | null, cancel: boolean) => {
      await api.sshAnswer(requestId, text, cancel);
      setSshPrompts((prev) => prev.filter((p) => p.request_id !== requestId));
    },
    [],
  );

  const isDisconnected = connection === "disconnected";
  const statusGroups = groupByState(sessions);
  const inboxItems = useMemo(
    () => buildInbox({ sessions, chatBySession, seenAt }),
    [sessions, chatBySession, seenAt],
  );
  const inboxPending = useMemo(
    () => inboxPendingCount(inboxItems),
    [inboxItems],
  );
  const nextWaitingShortcut = formatBindingText(keybindings["next-waiting"]);
  const quotaPrefs = useMemo(
    () => resolveQuotaAppearance(appearanceSettings),
    [appearanceSettings],
  );
  const showQuotaEdgeRail = quotaPrefs.quota_style === "anillos" && allQuotaAccounts.length > 0;

  return (
    <div className="pas-shell">
      <div className={`pas-body${isDisconnected ? " is-dimmed" : ""}`}>
        <div className="pas-workspace" style={{ display: "flex" }}>
          <Sidebar
            groups={groups}
            projects={projects}
            sessions={sessions}
            accounts={accounts}
            accountsById={accountsById}
            quotasByAccountId={quotasByAccountId}
            quotaPrefs={quotaPrefs}
            lastActivityBySessionId={lastActivityBySessionId}
            activeSessionId={activeSessionId}
            viewMode={sidebarViewMode}
            onChangeViewMode={(next) => {
              setSidebarViewMode(next);
              saveSidebarViewMode(next);
            }}
            inboxOpen={inboxOpen}
            inboxPendingCount={inboxPending}
            onOpenInbox={() => {
              setAccountsViewOpen(false);
              setOverviewOpen(false);
              setSettingsViewOpen(false);
              setExtensionsViewOpen(false);
              setUsageViewOpen(false);
              setRecurringViewOpen(false);
              setInboxOpen(true);
            }}
            overviewOpen={overviewOpen}
            onOpenOverview={() => {
              setAccountsViewOpen(false);
              setInboxOpen(false);
              setSettingsViewOpen(false);
              setExtensionsViewOpen(false);
              setUsageViewOpen(false);
              setRecurringViewOpen(false);
              setOverviewOpen(true);
            }}
            paletteOpen={paletteOpen}
            accountsViewOpen={accountsViewOpen}
            settingsViewOpen={settingsViewOpen}
            usageViewOpen={usageViewOpen}
            recurringViewOpen={recurringViewOpen}
            recurringActiveCount={recurringTasks.filter((t) => t.enabled).length}
            onKeepSession={(id) => void api.keepSession(id)}
            onOpenPalette={() => setPaletteOpen((prev) => !prev)}
            onOpenAccounts={() => {
              setInboxOpen(false);
              setOverviewOpen(false);
              setSettingsViewOpen(false);
              setExtensionsViewOpen(false);
              setUsageViewOpen(false);
              setRecurringViewOpen(false);
              setAccountsViewOpen((prev) => {
                const next = !prev;
                if (next) {
                  void refreshAccountsAndQuotas().catch(() => {});
                } else {
                  setExtraFocusTick((n) => n + 1);
                }
                return next;
              });
            }}
            onOpenSettings={() => {
              setInboxOpen(false);
              setOverviewOpen(false);
              setAccountsViewOpen(false);
              setExtensionsViewOpen(false);
              setUsageViewOpen(false);
              setRecurringViewOpen(false);
              setSettingsViewOpen(true);
            }}
            onOpenUsage={() => {
              setInboxOpen(false);
              setOverviewOpen(false);
              setAccountsViewOpen(false);
              setSettingsViewOpen(false);
              setExtensionsViewOpen(false);
              setRecurringViewOpen(false);
              setUsageViewOpen((prev) => !prev);
            }}
            onOpenRecurring={() => {
              setInboxOpen(false);
              setOverviewOpen(false);
              setAccountsViewOpen(false);
              setSettingsViewOpen(false);
              setExtensionsViewOpen(false);
              setUsageViewOpen(false);
              setRecurringViewOpen((prev) => !prev);
            }}
            onOpenExtensions={() => { setAccountsViewOpen(false); setInboxOpen(false); setOverviewOpen(false); setSettingsViewOpen(false); setUsageViewOpen(false); setRecurringViewOpen(false); setExtensionsViewOpen((prev) => !prev); }}
            onNewSession={() => openNewSessionModal()}
            onNewSessionForProject={handleNewSessionForProject}
            onSelectSession={handleSidebarSelectSession}
            onAddProject={() => {
              setAddProjectFromNewSession(false);
              setAddProjectRemoteHostId(null);
              setAddProjectInitialTab("folder");
              setAddProjectOpen(true);
            }}
            onOpenProjectPath={(project, target) => {
              void handleOpenPath(project.path, target);
            }}
            onCopyPath={(path) => {
              void handleCopyPath(path);
            }}
          onRenameProject={(project) =>
            setTextPrompt({ kind: "rename-project", project })
          }
          onMoveProject={(projectId, groupId) => {
            void handleMoveProject(projectId, groupId);
          }}
          onCreateGroupAndMove={(project) =>
            setTextPrompt({ kind: "new-group-and-move", project })
          }
          onUnpinProject={(projectId) => {
            void handleUnpinProject(projectId);
          }}
          onRemoveProject={(project) => {
            void handleRemoveProject(project);
          }}
          onOpenWorktrees={(project) => {
            void handleOpenWorktrees(project);
          }}
          onOpenWorktree={(project) => { void handleOpenWorktreeDialog(project); }}
          onAssociateRepo={(project) => setAssociateRepoProject(project)}
          onOpenPorts={(project) => {
            setPortsSettingsProjectId(project.id);
            void refreshProjectWorktrees(project.id).catch(() => {});
          }}
          onOpenSetup={(project) => {
            setSetupProject(project);
          }}
          onRenameGroup={(group) =>
            setTextPrompt({ kind: "rename-group", group })
          }
          compactRows={sidebarCompact}
          onToggleCompactRows={() => {
            const next = !sidebarCompactRef.current;
            sidebarCompactTouchedRef.current = true;
            sidebarCompactRef.current = next;
            saveSidebarCompact(next);
            setSidebarCompact(next);
            if (layoutLoadedRef.current) {
              void api
                .saveLayout(
                  serializeLayoutWithPrefs(layoutRef.current, {
                    sidebarMode: sidebarViewModeRef.current,
                    sidebarCompact: next,
                    sidebarCollapsed: sidebarCollapsedRef.current,
                  }),
                )
                .catch(() => {});
            }
          }}
          collapsed={sidebarCollapsed}
          toggleSidebarShortcut={formatBindingText(keybindings["toggle-sidebar"]) || undefined}
          onToggleCollapsed={handleToggleSidebarCollapsed}
          mutedSessionIds={mutedSessionIds}
          onRenameSession={(session) =>
            setTextPrompt({ kind: "rename-session", session })
          }
          onToggleMuteSession={(sessionId) => {
            setMutedSessionIds((prev) => {
              const next = toggleMutedSessionId(prev, sessionId);
              saveMutedSessionIds(next);
              return next;
            });
          }}
          onCloseSession={(sessionId) => {
            void handleCloseSession(sessionId);
          }}
          sshHosts={sshHosts}
          selectedSshHostId={
            sshSettingsState.open && sshSettingsState.mode === "edit"
              ? sshSettingsState.hostId
              : null
          }
          onSelectSshHost={(host) =>
            setSshSettingsState({ open: true, mode: "edit", hostId: host.id })
          }
          onConnectSshHost={(host) => {
            void handleConnectSshHost(host.id);
          }}
          onDisconnectSshHost={(host) => {
            void handleDisconnectSshHost(host.id);
          }}
          onOpenSshTerminal={(host) => {
            void handleOpenSshTerminal(host.id);
          }}
          onRefreshSshHosts={() => {
            void handleRefreshSshHostsFromConfig();
          }}
          onAddSshHost={() =>
            setSshSettingsState({ open: true, mode: "add", hostId: null })
          }
          remoteHostsData={remoteHostsData}
          remoteQuotaItems={remoteQuotaItems}
          onNewSessionForSshHost={(host, projectId) => {
            setPendingNewSessionProjectId(projectId ?? null);
            openNewSessionModal(undefined, null, host.id);
          }}
          onAddProjectForSshHost={(host) => {
            setAddProjectFromNewSession(false);
            setAddProjectRemoteHostId(host.id);
            setAddProjectInitialTab("folder");
            setAddProjectOpen(true);
          }}
          onSelectRemoteSession={(_hostId, sessionId) => {
            handleSidebarSelectSession(sessionId);
          }}
          onCloseRemoteSession={(_hostId, sessionId) => {
            void handleCloseSession(sessionId);
          }}
        />

        <div className="pas-stage">
          <div className="pas-stage-main">
        <main className="pas-main">
          {isDisconnected && (
            <div className="pas-banner" role="alert">
              <WarningCircle size={16} />
              <span>
                {retryCountdown > 0
                  ? es.disconnected.message(retryCountdown)
                  : es.disconnected.messageNow}
              </span>
              <button
                type="button"
                className="pas-banner-retry"
                onClick={() => {
                  setRetryCountdown(2);
                  void api.reconnect().catch(() => {});
                }}
              >
                {es.disconnected.retryNow}
              </button>
            </div>
          )}

          {errorBanner && !isDisconnected && (
            <div className="pas-error-bar" role="alert">
              <WarningCircle size={16} style={{ flex: "none", marginTop: 1 }} />
              <span>{errorBanner}</span>
              <button
                type="button"
                className="pas-pane-btn"
                style={{ color: "var(--banner-tx)" }}
                aria-label={es.errors.dismiss}
                onClick={() => setErrorBanner(null)}
              >
                <X size={16} />
              </button>
            </div>
          )}

          {extensionsViewOpen ? <ExtView /> : settingsViewOpen ? (
            <SettingsView
              bindings={keybindings}
              keybindingsWarning={keybindingsWarning}
              onSaveBindings={handleSaveKeybindings}
              onTerminalApplied={(cfg) => setTerminalSettings(cfg)}
              appearanceSettings={appearanceSettings}
              onAppearanceChanged={setAppearanceSettings}
              onPowerStatusChanged={setPowerStatus}
              onGeneralSettingsChanged={setGeneralSettings}
            />
          ) : accountsViewOpen ? (
            <AccountsView
              accounts={accounts}
              quotasByAccountId={quotasByAccountId}
              quotaErrorsByAccountId={quotaErrorsByAccountId}
              refreshStatesByAccountId={quotaRefreshStatesByAccountId}
              quotaWarnPercent={resolveQuotaAppearance(appearanceSettings).quota_warn_percent}
              refreshingQuotas={refreshingQuotas}
              onRefreshQuotas={handleRefreshQuotasNow}
              defaultAgyDir={defaultAgyDir}
              initialGeneralSettings={generalSettings ?? undefined}
              onGeneralSettingsChanged={setGeneralSettings}
              onBack={() => {
                setAccountsViewOpen(false);
                setExtraFocusTick((n) => n + 1);
              }}
              onAddAccount={handleAddAccount}
              onRenameAccount={handleRenameAccount}
              onRemoveAccount={handleRemoveAccount}
              onInstallHooks={handleInstallAccountHooks}
              onInstallDefaultAgyHooks={handleInstallDefaultAgyHooks}
              onUninstallHooks={handleUninstallAccountHooks}
              onAccountUpdated={(updated) => {
                setAccounts((prev) =>
                  prev.some((a) => a.id === updated.id)
                    ? prev.map((a) => (a.id === updated.id ? updated : a))
                    : [...prev, updated],
                );
                void refreshAccountsAndQuotas().catch(() => {});
              }}
            />
          ) : usageViewOpen ? (
            <UsageView
              projects={projects}
              accounts={accounts}
              sessions={sessions}
              onOpenSession={(sessionId) => {
                setUsageViewOpen(false);
                setInboxOpen(false);
                setSeenAt((prev) => markSeen(sessionId, Date.now(), prev));
                setLayout((prev) => openSessionTab(prev, sessionId));
              }}
            />
          ) : recurringViewOpen ? (
            <RecurringView
              projects={projects}
              accounts={accounts}
              quotasByAccountId={quotasByAccountId}
              sessions={sessions}
              initialTasks={recurringTasks}
              onTasksChange={setRecurringTasks}
              onOpenSession={(sessionId) => {
                setRecurringViewOpen(false);
                setInboxOpen(false);
                setSeenAt((prev) => markSeen(sessionId, Date.now(), prev));
                setLayout((prev) => openSessionTab(prev, sessionId));
              }}
            />
          ) : inboxOpen ? (
            <Inbox
              items={inboxItems}
              selectedSessionId={inboxSelectedSessionId}
              projectsById={projectsById}
              accountsById={accountsById}
              chatBySession={chatBySession}
              modalOpen={
                paletteOpen ||
                newSessionDialog.open ||
                addProjectOpen ||
                textPrompt !== null ||
                pendingCloseSession !== null ||
                worktreesDialogProjectId !== null ||
                portsSettingsProjectId !== null ||
                setupProject !== null ||
                pendingTrust !== null ||
                associateRepoProject !== null ||
                sshSettingsState.open ||
                remoteInstallPrompt !== null
              }
              onSelectSession={setInboxSelectedSessionId}
              onOpenSession={(sessionId, seenKey) => {
                setInboxOpen(false);
                if (seenKey) {
                  setSeenAt((prev) => markSeen(seenKey, Date.now(), prev));
                }
                setLayout((prev) => openSessionTab(prev, sessionId));
                setExtraFocusTick((n) => n + 1);
              }}
              onPermission={async (sessionId, requestId, choice: PermissionChoice) => {
                try {
                  await api.chatPermission(sessionId, requestId, choice);
                } catch (err) {
                  setErrorBanner(
                    es.errors.actionFailed("responder el permiso", String(err)),
                  );
                }
              }}
              onMarkSeen={(seenKey, markAsSeen) => {
                setSeenAt((prev) =>
                  markAsSeen
                    ? markSeen(seenKey, Date.now(), prev)
                    : unmarkSeen(seenKey, prev),
                );
              }}
              onMarkAllSeen={(seenKeys) => {
                setSeenAt((prev) => markAllSeen(seenKeys, Date.now(), prev));
              }}
              onOpenFile={(sessionId, rawPath, line) => {
                const sessionFolder = sessionsById.get(sessionId)?.cwd ?? "";
                if (!sessionFolder) {
                  void handleOpenPath(rawPath, "editor", line ?? null);
                  return;
                }
                void api
                  .openExists(sessionFolder, rawPath)
                  .then((check) => {
                    void handleOpenPath(
                      check.exists && check.resolved ? check.resolved : rawPath,
                      "editor",
                      line ?? null,
                    );
                  })
                  .catch(() => {
                    void handleOpenPath(rawPath, "editor", line ?? null);
                  });
              }}
              onOpenUrl={(url) => {
                void handleOpenUrl(url);
              }}
            />
          ) : overviewOpen ? (
            <Overview
              sessions={sessions}
              projectsById={projectsById}
              accountsById={accountsById}
              worktreesByProject={worktreesByProject}
              chatBySession={chatBySession}
              seenAt={seenAt}
              viewMode={sidebarViewMode}
              onChangeViewMode={(next) => {
                setSidebarViewMode(next);
                saveSidebarViewMode(next);
              }}
              onOpenSession={(sessionId) => {
                setOverviewOpen(false);
                setInboxOpen(false);
                setSeenAt((prev) => markSeen(sessionId, Date.now(), prev));
                setLayout((prev) => openSessionTab(prev, sessionId));
                setExtraFocusTick((n) => n + 1);
              }}
              onPermission={(sessionId, requestId, choice: PermissionChoice) => {
                void api.chatPermission(sessionId, requestId, choice).catch((err) => {
                  setErrorBanner(
                    es.errors.actionFailed("responder el permiso", String(err)),
                  );
                });
              }}
              onReopenSession={handleReopenSession}
              onMarkAllSeen={(ids) => {
                setSeenAt((prev) => markAllSeen(ids, Date.now(), prev));
              }}
              onNewSession={() => openNewSessionModal()}
              onOpenWindow={(kind) => {
                void api.openWindow(kind).catch((err) => {
                  setErrorBanner(
                    es.errors.actionFailed("abrir la ventana aparte", String(err)),
                  );
                });
              }}
              onAnswerInInbox={(sessionId) => {
                setInboxSelectedSessionId(sessionId);
                setOverviewOpen(false);
                setInboxOpen(true);
              }}
            />
          ) : null}

          <div
            style={{
              display:
                inboxOpen || overviewOpen || accountsViewOpen || settingsViewOpen || extensionsViewOpen || usageViewOpen || recurringViewOpen ? "none" : "flex",
              flexDirection: "column",
              flex: 1,
              minWidth: 0,
              minHeight: 0,
            }}
          >
          <Tabs
            tabs={layout.tabs}
            activeTabId={layout.activeTabId}
            sessionsById={sessionsById}
            onSelectTab={(tabId) =>
              setLayout((prev) => ({ ...prev, activeTabId: tabId }))
            }
            onCloseTab={(tabId) =>
              setLayout((prev) => closeTab(prev, tabId))
            }
            onNewSession={() => openNewSessionModal()}
            onDockTab={(tabId, targetSessionId, side) => {
              setDockPreview(null);
              setLayout((prev) => dockTab(prev, tabId, targetSessionId, side));
            }}
            onDockPreview={setDockPreview}
          />

          {layout.tabs.length === 0 ? (
            <div className="pas-empty-main">
              <img src={pasMarkUrl} alt="" className="pas-empty-mark" />
              <h2 className="pas-serif">{greetingFor(new Date())}</h2>
              <p>
                {welcomeSubtitle(
                  sessions.filter((s) => s.state.state === "waiting").length,
                  sessions.filter((s) => s.state.state === "running").length,
                )}
              </p>
              <button
                type="button"
                className="pas-empty-cta"
                onClick={() => openNewSessionModal()}
              >
                <Plus size={16} />
                <span>{es.tabs.emptyAction}</span>
              </button>
            </div>
          ) : (
            layout.tabs.map((tab) => {
              const isVisible = tab.id === layout.activeTabId;
              return (
                <div
                  key={tab.id}
                  style={{
                    flex: 1,
                    minHeight: 0,
                    display: isVisible ? "flex" : "none",
                  }}
                >
                  <SplitLayout
                    node={tab.root}
                    focusedSessionId={tab.focusedSessionId}
                    isVisible={isVisible}
                    focusTick={focusTick}
                    sessionsById={sessionsById}
                    accountsById={accountsById}
                    worktreeStatusById={worktreeStatusById}
                    portsByProject={portsByProject}
                    allSessions={allSessions}
                    chatBySession={chatBySession}
                    projects={allProjects}
                    onSwitchToSession={(targetId) => {
                      setAccountsViewOpen(false);
                      setInboxOpen(false);
                      setOverviewOpen(false);
                      setLayout((prev) => openSessionTab(prev, targetId));
                      setExtraFocusTick((n) => n + 1);
                    }}
                    onFocusSession={(sessionId) =>
                      setLayout((prev) => focusSession(prev, sessionId))
                    }
                    onSplitSession={(sessionId, dir) =>
                      openNewSessionModal({ dir, targetSessionId: sessionId })
                    }
                    onNewSessionForProjectId={handleNewSessionWithProjectId}
                    onMoveToNewTab={(sessionId) =>
                      setLayout((prev) => undockPane(prev, sessionId))
                    }
                    onClosePane={(sessionId) => {
                      void handleCloseSession(sessionId);
                    }}
                    onOpenInTerminal={handleOpenInTerminal}
                    onOpenPath={(path, target, line) => {
                      void handleOpenPath(path, target, line);
                    }}
                    onOpenUrl={(url) => {
                      void handleOpenUrl(url);
                    }}
                    onCopyPath={(path) => {
                      void handleCopyPath(path);
                    }}
                    onRemoveExitedSession={handleRemoveExitedSession}
                    onReopenSession={handleReopenSession}
                    onResumeInterrupted={(id, accountId) => handleResumeInterrupted(id, accountId)}
                    onOpenAccounts={() => {
                      setInboxOpen(false);
                      setOverviewOpen(false);
                      setSettingsViewOpen(false);
                      setExtensionsViewOpen(false);
                      setAccountsViewOpen(true);
                      void refreshAccountsAndQuotas().catch(() => {});
                    }}
                    onCloseInterrupted={handleRemoveExitedSession}
                    onRemoveWorktree={handleRequestRemoveWorktree}
                    onMergeAndRemoveWorktree={handleMergeAndRemoveWorktree}
                    onResizeSplit={(path, sizes) =>
                      setLayout((prev) => resizeSplit(prev, tab.id, path, sizes))
                    }
                    dockPreview={dockPreview}
                    onOpenQuickTerminal={() => void openQuickTerminal()}
                    terminalSettings={terminalSettings}
                    onRenameSession={handleRenameSession}
                    onConvertToChat={handleConvertToChat}
                    terminalOriginChatIds={terminalOriginChatIds}
                    pendingFind={pendingFind}
                    onConsumePendingFind={() => setPendingFind(null)}
                    sshHostBySessionId={sshHostBySessionId}
                    onConnectSshHost={(hostId) => void handleConnectSshHost(hostId)}
                    onDisconnectSshHost={(hostId) => void handleDisconnectSshHost(hostId)}
                    onOpenSshTerminal={handleOpenSshTerminal}
                    onOpenSshHostSettings={(hostId) =>
                      setSshSettingsState({ open: true, mode: "edit", hostId })
                    }
                    quotasByAccountId={quotasByAccountId}
                    autoSwitchAccount={generalSettings?.auto_switch_account ?? false}
                    accountSwitchPendingBySession={accountSwitchPendingBySession}
                    accountSwitchDoneBySession={accountSwitchDoneBySession}
                    accountSwitchFailedBySession={accountSwitchFailedBySession}
                    switchingAccountIds={switchingAccountIds}
                    onSwitchAccount={handleSwitchAccount}
                    onCancelAutoSwitch={handleCancelAutoSwitch}
                    onDismissAccountSwitchDone={handleDismissAccountSwitchDone}
                  />
                </div>
              );
            })
          )}
          </div>
        </main>
        {showQuotaEdgeRail && (
          <QuotaEdgeRail
            accounts={allQuotaAccounts}
            quotasByAccountId={allQuotasByAccountId}
            hostNamesByAccountId={hostNamesByAccountId}
            refreshStatesByAccountId={quotaRefreshStatesByAccountId}
            quotaWindow={quotaPrefs.quota_window}
            quotaWarnPercent={quotaPrefs.quota_warn_percent}
            refreshing={refreshingQuotas}
            onRefreshQuotas={handleRefreshQuotasNow}
          />
        )}
          </div>
          <StatusBar
            needsCount={statusGroups.needs.length}
            workingCount={sessions.filter((s) => s.state.state === "running").length}
            shortcutLabel={nextWaitingShortcut || undefined}
            onJumpNextWaiting={handleJumpNextWaiting}
            accounts={allQuotaAccounts}
            quotasByAccountId={allQuotasByAccountId}
            hostNamesByAccountId={hostNamesByAccountId}
            showQuotas={quotaPrefs.quota_show_status_bar}
            quotaWindow={quotaPrefs.quota_window}
            quotaWarnPercent={quotaPrefs.quota_warn_percent}
            powerStatus={powerStatus}
            onOpenAccounts={() => {
              setInboxOpen(false);
              setOverviewOpen(false);
              setSettingsViewOpen(false);
              setExtensionsViewOpen(false);
              setAccountsViewOpen(true);
              void refreshAccountsAndQuotas().catch(() => {});
            }}
          />
        </div>
        </div>
      </div>

      {pendingCloseSession && (
        <SessionCloseDialog
          title={sessionDisplayTitle(pendingCloseSession.title)}
          program={sessionAgentDisplayName(pendingCloseSession, accountsById) ?? sessionProgram(pendingCloseSession)}
          agent={sessionAgentDisplayName(pendingCloseSession, accountsById)}
          busy={closingSession}
          onCancel={() => setPendingCloseSession(null)}
          onConfirm={() => void confirmCloseSession()}
        />
      )}

      {quickSession && activeSession?.project_id && (
        <QuickTerminal
          session={quickSession}
          quickList={quickList}
          title={activeSession.title}
          path={quickSession.cwd}
          onHide={() => setQuickVisible(false)}
          onClose={async () => {
            await api.killSession(quickSession.id);
            setQuickVisible(false);
            const next = await refreshQuickList(activeSession.project_id!);
            setQuickList(next.filter((item) => item.session_id !== quickSession.id));
          }}
          onNew={() => openQuickTerminal(true)}
          onSelect={(id) => setQuickSessionId(id)}
        />
      )}

      {(() => {
        const activeRemoteHost = newSessionRemoteHostId
          ? sshHostsById.get(newSessionRemoteHostId) ?? null
          : null;
        const activeRemoteData = newSessionRemoteHostId
          ? remoteHostsData.get(newSessionRemoteHostId) ?? null
          : null;
        return (
          <NewSessionDialog
            open={newSessionDialog.open}
            projects={projects}
            sessions={sessions}
            accounts={accounts}
            quotasByAccountId={quotasByAccountId}
            defaultProjectId={activeRemoteHost ? null : activeSession?.project_id ?? null}
            defaultAccountId={activeRemoteHost ? null : activeSession?.account_id ?? null}
            existingWorktree={activeRemoteHost ? null : newSessionExistingWorktree}
            initialFolderMode={newSessionInitialFolderMode}
            initialCreateFromTab={newSessionInitialCreateFromTab}
            worktreesByProject={worktreesByProject}
            selectedProjectIdOverride={pendingNewSessionProjectId}
            selectedHostIdOverride={pendingNewSessionHostId}
            onConsumeProjectIdOverride={() => {
              setPendingNewSessionProjectId(null);
              setPendingNewSessionHostId(undefined);
            }}
            onRequestAddProject={(hostId, tab = "folder") => {
              setAddProjectFromNewSession(true);
              setAddProjectRemoteHostId(hostId);
              setAddProjectInitialTab(tab);
              setAddProjectOpen(true);
            }}
            onManageProjects={() => {
              setSidebarCollapsed(false);
              setSidebarViewMode("project");
            }}
            onGoToSession={(sessionId) => {
              setAccountsViewOpen(false);
              setInboxOpen(false);
              setOverviewOpen(false);
              setSettingsViewOpen(false);
              setExtensionsViewOpen(false);
              setUsageViewOpen(false);
              setRecurringViewOpen(false);
              setLayout((prev) => openSessionTab(prev, sessionId));
            }}
            suppressed={addProjectOpen || pendingTrust !== null}
            onEnsureTrust={async ({ projectId, projectPath, agent, hostId }) => {
              const decision = hostId
                ? await api.remoteRpc<{ granted: boolean | null }>(hostId, "trust.get", {
                    project_id: projectId,
                    agent,
                  })
                : await api.trustGet(projectId, agent);
              if (decision.granted !== null) return;
              await new Promise<void>((resolve) => {
                setPendingTrust({
                  project: projectPath,
                  projectId,
                  agent,
                  ...(hostId ? { remoteHostId: hostId } : {}),
                  onDone: resolve,
                });
              });
            }}
            canSplit={activeSessionId !== null}
            defaultOpenInSplit={newSessionSplit.enabled}
            defaultSplitDir={newSessionSplit.dir}
            sshHosts={sshHosts}
            remoteHostsData={remoteHostsData}
            remoteHost={
              activeRemoteHost
                ? {
                    id: activeRemoteHost.id,
                    name: activeRemoteHost.name,
                    agents: activeRemoteData?.agents ?? activeRemoteData?.probe?.agents ?? null,
                  }
                : null
            }
            onClose={closeNewSessionModal}
            onSubmit={handleCreateSession}
          />
        );
      })()}

      {pendingTrust && (
        <TrustDialog
          project={pendingTrust.project}
          agent={pendingTrust.agent}
          onChoice={(granted) => {
            const request = pendingTrust;
            setPendingTrust(null);
            const setTrust = request.remoteHostId
              ? api.remoteRpc(request.remoteHostId, "trust.set", {
                  project_id: request.projectId,
                  agent: request.agent,
                  granted,
                })
              : api.trustSet(request.projectId, request.agent, granted);
            void setTrust
              .then(() => {
                if (request.onDone) {
                  request.onDone();
                } else if (request.form) {
                  return handleCreateSession(request.form);
                }
              })
              .catch((error) => {
                setErrorBanner(String(error));
                request.onDone?.();
              });
          }}
        />
      )}

      <WorktreesDialog
        project={worktreesDialogProject}
        items={
          worktreesDialogProject
            ? worktreesByProject.get(worktreesDialogProject.id) ?? []
            : []
        }
        loading={worktreesLoading}
        busyId={worktreeBusyId}
        sessionsById={sessionsById}
        suppressed={confirmRemoveTarget !== null || mergeErrorTarget !== null}
        onClose={() => {
          setWorktreesDialogProjectId(null);
          setExtraFocusTick((n) => n + 1);
        }}
        onGoToSession={(sessionId) => {
          setWorktreesDialogProjectId(null);
          setAccountsViewOpen(false);
          setInboxOpen(false);
          setOverviewOpen(false);
          setLayout((prev) => openSessionTab(prev, sessionId));
          setExtraFocusTick((n) => n + 1);
        }}
        onOpenSession={(item) => handleOpenSessionInExistingWorktree(item)}
        onMerge={(item) => handleMergeWorktreeOnly(item)}
        onRemove={(item) => {
          const linked = item.session_id
            ? sessionsById.get(item.session_id)
            : undefined;
          const exitedId =
            linked && linked.state.state === "exited" ? linked.id : null;
          return handleRequestRemoveWorktree(item, exitedId);
        }}
      />

      <AssociateRepoDialog
        project={associateRepoProject}
        onClose={() => {
          setAssociateRepoProject(null);
          setExtraFocusTick((n) => n + 1);
        }}
        onAssociated={async () => {
          await refreshProjectsAndGroups();
        }}
      />

      <PortsSettings
        project={portsSettingsProject}
        worktrees={
          portsSettingsProject
            ? worktreesByProject.get(portsSettingsProject.id) ?? []
            : []
        }
        sessionsById={sessionsById}
        livePlaces={
          portsSettingsProject
            ? portsByProject.get(portsSettingsProject.id) ?? null
            : null
        }
        onUpdated={(projectId, res) => {
          setPortsByProject((prev) => {
            const next = new Map(prev);
            next.set(projectId, res.places);
            return next;
          });
        }}
        onClose={() => {
          setPortsSettingsProjectId(null);
          setExtraFocusTick((n) => n + 1);
        }}
      />

      {setupProject && (
        <ProjectSetupView
          projectId={setupProject.id}
          projectName={setupProject.name}
          onClose={() => {
            setSetupProject(null);
            setExtraFocusTick((n) => n + 1);
          }}
        />
      )}

      <WorktreeRemoveConfirmDialog
        item={confirmRemoveTarget?.item ?? null}
        quickItems={confirmRemoveQuickItems}
        submitting={confirmRemoveSubmitting}
        error={confirmRemoveError}
        onCancel={() => {
          setConfirmRemoveTarget(null);
          setConfirmRemoveQuickItems([]);
          setConfirmRemoveError(null);
          setExtraFocusTick((n) => n + 1);
        }}
        onConfirm={handleConfirmRemoveWorktree}
      />

      <WorktreeMergeErrorDialog
        target={mergeErrorTarget}
        onClose={() => {
          setMergeErrorTarget(null);
          setExtraFocusTick((n) => n + 1);
        }}
        onOpenSessionInWorktree={handleOpenSessionInExistingWorktree}
      />

      <AddProjectDialog
        open={addProjectOpen}
        initialTab={addProjectInitialTab}
        sshHosts={sshHosts}
        remoteHostsData={remoteHostsData}
        remoteHost={
          addProjectRemoteHostId
            ? (() => {
                const h = sshHostsById.get(addProjectRemoteHostId);
                return h ? { id: h.id, name: h.name } : null;
              })()
            : null
        }
        onClose={() => {
          const returnToNewSession = addProjectFromNewSession;
          setAddProjectOpen(false);
          setAddProjectFromNewSession(false);
          setAddProjectRemoteHostId(null);
          setAddProjectInitialTab("folder");
          if (!returnToNewSession) {
            setExtraFocusTick((n) => n + 1);
          }
        }}
        onSubmit={handleAddProjects}
        onProjectCreated={handleProjectCreated}
      />

      <CommandPalette
        open={paletteOpen}
        layout={layout}
        sessions={sessions}
        projects={projects}
        projectsById={projectsById}
        accountsById={accountsById}
        hasActiveSession={activeSession !== null}
        overviewShortcut={formatBindingText(keybindings["overview"]) || undefined}
        onClose={() => {
          setPaletteOpen(false);
          setExtraFocusTick((n) => n + 1);
        }}
        onSelectSession={(session) => {
          setAccountsViewOpen(false);
          setInboxOpen(false);
          setOverviewOpen(false);
          setSeenAt((prev) => markSeen(session.id, Date.now(), prev));
          setLayout((prev) => openSessionTab(prev, session.id));
          setExtraFocusTick((n) => n + 1);
        }}
        onOpenConversationHit={(session, itemId, q) => {
          setAccountsViewOpen(false);
          setInboxOpen(false);
          setOverviewOpen(false);
          setSeenAt((prev) => markSeen(session.id, Date.now(), prev));
          setLayout((prev) => openSessionTab(prev, session.id));
          setPendingFind((prev) => ({
            sessionId: session.id,
            query: q,
            itemId,
            seq: (prev?.seq ?? 0) + 1,
          }));
          setExtraFocusTick((n) => n + 1);
        }}
        onNewSessionForProject={(project) => {
          setAccountsViewOpen(false);
          setInboxOpen(false);
          setOverviewOpen(false);
          handleNewSessionForProject(project);
        }}
        onOpenPathInEditor={(path) => {
          void handleOpenPath(path, "editor");
        }}
        onRunAction={(actionId) => {
          if (actionId === "overview") {
            setAccountsViewOpen(false);
            setSettingsViewOpen(false);
            setInboxOpen(false);
            setOverviewOpen(true);
          } else if (actionId === "new-session") {
            openNewSessionModal();
          } else if (actionId === "add-project") {
            setAddProjectFromNewSession(false);
            setAddProjectRemoteHostId(null);
            setAddProjectInitialTab("folder");
            setAddProjectOpen(true);
          } else if (actionId === "add-ssh-host") {
            setSshSettingsState({ open: true, mode: "add", hostId: null });
          } else if (actionId === "refresh-ssh-hosts") {
            void handleRefreshSshHostsFromConfig();
          } else if (actionId === "accounts") {
            setInboxOpen(false);
            setOverviewOpen(false);
            setSettingsViewOpen(false);
            setAccountsViewOpen(true);
            void refreshAccountsAndQuotas().catch(() => {});
          } else if (actionId === "settings") {
            setInboxOpen(false);
            setOverviewOpen(false);
            setAccountsViewOpen(false);
            setSettingsViewOpen(true);
          } else if (actionId === "open-current-editor" && activeSession) {
            const folder = activeSession.worktree?.path ?? activeSession.cwd;
            void handleOpenPath(folder, "editor");
          }
        }}
      />

      <TextPromptDialog
        open={textPrompt !== null}
        title={
          textPrompt?.kind === "rename-project"
            ? es.renameDialog.projectTitle
            : textPrompt?.kind === "rename-group"
              ? es.renameDialog.groupTitle
              : textPrompt?.kind === "rename-session"
                ? es.renameDialog.sessionTitle
                : es.renameDialog.newGroupTitle
        }
        initialValue={
          textPrompt?.kind === "rename-project"
            ? textPrompt.project.name
            : textPrompt?.kind === "rename-group"
              ? textPrompt.group.name
              : textPrompt?.kind === "rename-session"
                ? textPrompt.session.title
                : ""
        }
        submitLabel={
          textPrompt?.kind === "new-group-and-move"
            ? es.renameDialog.createSubmit
            : es.renameDialog.submit
        }
        onClose={() => {
          setTextPrompt(null);
          setExtraFocusTick((n) => n + 1);
        }}
        onSubmit={handleTextPromptSubmit}
      />

      <SshHostSettings
        open={sshSettingsState.open}
        mode={sshSettingsState.mode}
        host={
          sshSettingsState.hostId
            ? sshHostsById.get(sshSettingsState.hostId) ?? null
            : null
        }
        sessionsById={sessionsById}
        onClose={() => {
          setSshSettingsState((prev) => ({ ...prev, open: false }));
          setExtraFocusTick((n) => n + 1);
        }}
        onHostUpdated={(updated) => {
          setSshHosts((prev) => prev.map((h) => (h.id === updated.id ? updated : h)));
        }}
        onHostAdded={(created) => {
          setSshHosts((prev) => [...prev.filter((h) => h.id !== created.id), created]);
          setSshSettingsState({ open: true, mode: "edit", hostId: created.id });
        }}
        onHostRemoved={(hostId) => {
          setSshHosts((prev) => prev.filter((h) => h.id !== hostId));
          setSshSettingsState({ open: false, mode: "edit", hostId: null });
          setExtraFocusTick((n) => n + 1);
        }}
        onRefreshHosts={refreshSshHosts}
        onOpenTerminal={async (hostId) => {
          await handleOpenSshTerminal(hostId);
          setSshSettingsState((prev) => ({ ...prev, open: false }));
        }}
        onSelectSession={(sessionId) => {
          setAccountsViewOpen(false);
          setInboxOpen(false);
          setOverviewOpen(false);
          setSettingsViewOpen(false);
          setExtensionsViewOpen(false);
          setUsageViewOpen(false);
          setRecurringViewOpen(false);
          setSeenAt((prev) => markSeen(sessionId, Date.now(), prev));
          setLayout((prev) => openSessionTab(prev, sessionId));
        }}
        remoteData={
          sshSettingsState.hostId
            ? remoteHostsData.get(sshSettingsState.hostId) ?? null
            : null
        }
        onOpenRemoteInstall={(hostId) => {
          setSshSettingsState((prev) => ({ ...prev, open: false }));
          void probeAndConnectRemoteHost(hostId, true);
        }}
      />

      <SshRemoteInstallDialog
        open={remoteInstallPrompt !== null}
        host={remoteInstallPrompt ? sshHostsById.get(remoteInstallPrompt.hostId) ?? null : null}
        probe={remoteInstallPrompt?.probe ?? null}
        busy={remoteInstallPrompt?.busy ?? false}
        error={remoteInstallPrompt?.error ?? null}
        onClose={() => {
          if (remoteInstallPrompt) {
            sshOnlyDismissedRef.current.add(remoteInstallPrompt.hostId);
          }
          setRemoteInstallPrompt(null);
        }}
        onOnlySshTerminal={() => {
          if (!remoteInstallPrompt) return;
          const hostId = remoteInstallPrompt.hostId;
          sshOnlyDismissedRef.current.add(hostId);
          setRemoteInstallPrompt(null);
          void handleOpenSshTerminal(hostId);
        }}
        onInstallOrUpdate={() => {
          if (!remoteInstallPrompt) return;
          const hostId = remoteInstallPrompt.hostId;
          setRemoteInstallPrompt((prev) => (prev ? { ...prev, busy: true, error: null } : null));
          void (async () => {
            try {
              await api.sshRemoteInstall(hostId);
              await api.sshRemoteConnect(hostId);
              await refreshRemoteHostData(hostId);
              sshOnlyDismissedRef.current.delete(hostId);
              setRemoteInstallPrompt(null);
            } catch (err) {
              setRemoteInstallPrompt((prev) =>
                prev
                  ? {
                      ...prev,
                      busy: false,
                      error: sshErrorMessage(err, "instalar pas en el servidor"),
                    }
                  : null,
              );
            }
          })();
        }}
      />

      <SshPromptDialog
        prompt={sshPrompts[0] ?? null}
        host={sshPrompts[0] ? sshHostsById.get(sshPrompts[0].host) ?? null : null}
        onAnswer={handleAnswerSshPrompt}
      />

    </div>
  );
}
