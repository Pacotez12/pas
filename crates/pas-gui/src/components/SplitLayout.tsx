import { Fragment, useRef } from "react";
import type {
  AccountInfo,
  AccountSwitchDone,
  AccountSwitchFailed,
  AccountSwitchPending,
  OpenTarget,
  ProjectInfo,
  Quota,
  SessionInfo,
  TerminalCfg,
  WorktreeInfo,
  WorktreeStatus,
} from "../api/pas";
import type { LayoutNode, SplitDir } from "../state/layout";
import type { ChatItem } from "../state/chat";
import type { PlacePortsSnapshot } from "../state/ports";
import type { SshHostView } from "../state/ssh";
import { ChatPane } from "./ChatPane";
import { TerminalPane } from "./TerminalPane";

interface SplitLayoutProps {
  node: LayoutNode;
  path?: number[];
  focusedSessionId: string;
  isVisible: boolean;
  focusTick: number;
  sessionsById: Map<string, SessionInfo>;
  accountsById: Map<string, AccountInfo>;
  worktreeStatusById: Map<string, WorktreeStatus>;
  onFocusSession: (sessionId: string) => void;
  onSplitSession: (sessionId: string, dir: SplitDir) => void;
  onNewSessionForProjectId?: (projectId: string | null) => void;
  onMoveToNewTab?: (sessionId: string) => void;
  onClosePane: (sessionId: string) => void;
  onOpenInTerminal: (session: SessionInfo, command: string[]) => Promise<void>;
  onOpenPath: (path: string, target: OpenTarget, line?: number | null) => void;
  onOpenUrl: (url: string) => void;
  onCopyPath: (path: string) => void;
  onRemoveExitedSession: (sessionId: string) => Promise<void>;
  onReopenSession: (sessionId: string) => Promise<string | undefined>;
  onResumeInterrupted?: (sessionId: string, accountId?: string) => Promise<string | undefined>;
  onOpenAccounts?: () => void;
  onCloseInterrupted?: (sessionId: string) => Promise<void>;
  onRemoveWorktree: (
    worktree: WorktreeInfo,
    exitedSessionId: string,
  ) => Promise<void>;
  onMergeAndRemoveWorktree: (
    worktree: WorktreeInfo,
    exitedSessionId: string,
  ) => Promise<void>;
  onResizeSplit: (path: number[], sizes: number[]) => void;
  onOpenQuickTerminal?: () => void;
  terminalSettings?: TerminalCfg;
  onRenameSession?: (id: string, title: string) => Promise<void>;
  onConvertToChat?: (id: string) => Promise<void>;
  terminalOriginChatIds?: ReadonlySet<string>;
  portsByProject?: Map<string, PlacePortsSnapshot[]>;
  allSessions?: readonly SessionInfo[];
  chatBySession?: ReadonlyMap<string, readonly ChatItem[]>;
  projects?: readonly ProjectInfo[];
  onSwitchToSession?: (targetSessionId: string) => void;
  pendingFind?: {
    sessionId: string;
    query: string;
    itemId: number;
    seq: number;
  } | null;
  onConsumePendingFind?: () => void;
  dockPreview?: { sessionId: string; side: "left" | "right" | "top" | "bottom" } | null;
  sshHostBySessionId?: ReadonlyMap<string, SshHostView>;
  onConnectSshHost?: (hostId: string) => void;
  onDisconnectSshHost?: (hostId: string) => void;
  onOpenSshTerminal?: (hostId: string) => Promise<void>;
  onOpenSshHostSettings?: (hostId: string) => void;
  quotasByAccountId?: ReadonlyMap<string, Quota | null>;
  autoSwitchAccount?: boolean;
  accountSwitchPendingBySession?: Record<string, AccountSwitchPending>;
  accountSwitchDoneBySession?: Record<string, AccountSwitchDone>;
  accountSwitchFailedBySession?: Record<string, AccountSwitchFailed>;
  switchingAccountIds?: ReadonlySet<string>;
  onSwitchAccount?: (sessionId: string, accountId: string) => void;
  onCancelAutoSwitch?: (sessionId: string) => void;
  onDismissAccountSwitchDone?: (sessionId: string) => void;
}

export function SplitLayout({
  node,
  path = [],
  focusedSessionId,
  isVisible,
  focusTick,
  sessionsById,
  accountsById,
  worktreeStatusById,
  onFocusSession,
  onSplitSession,
  onNewSessionForProjectId,
  onMoveToNewTab,
  onClosePane,
  onOpenInTerminal,
  onOpenPath,
  onOpenUrl,
  onCopyPath,
  onRemoveExitedSession,
  onReopenSession,
  onResumeInterrupted,
  onOpenAccounts,
  onCloseInterrupted,
  onRemoveWorktree,
  onMergeAndRemoveWorktree,
  onResizeSplit,
  onOpenQuickTerminal,
  terminalSettings,
  onRenameSession,
  onConvertToChat,
  terminalOriginChatIds,
  portsByProject,
  allSessions = [],
  chatBySession,
  projects = [],
  onSwitchToSession,
  pendingFind,
  onConsumePendingFind,
  dockPreview,
  sshHostBySessionId,
  onConnectSshHost,
  onDisconnectSshHost,
  onOpenSshTerminal,
  onOpenSshHostSettings,
  quotasByAccountId,
  autoSwitchAccount = false,
  accountSwitchPendingBySession,
  accountSwitchDoneBySession,
  accountSwitchFailedBySession,
  switchingAccountIds,
  onSwitchAccount,
  onCancelAutoSwitch,
  onDismissAccountSwitchDone,
}: SplitLayoutProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  if (node.kind === "pane") {
    const session = sessionsById.get(node.sessionId);
    const worktreeStatus = session?.worktree
      ? worktreeStatusById.get(session.worktree.id) ?? null
      : null;
    const placePorts =
      session?.project_id && portsByProject
        ? (portsByProject.get(session.project_id) ?? []).find(
            (p) => p.place.worktree_id === (session.worktree?.id ?? null),
          ) ?? null
        : null;
    if (session?.mode === "chat") {
      const account = session.account_id
        ? accountsById.get(session.account_id)
        : undefined;
      return (
        <div className="pas-dock-host">
          <ChatPane
          sessionId={node.sessionId}
          session={session}
          account={account}
          worktreeStatus={worktreeStatus}
          placePorts={placePorts}
          isFocused={node.sessionId === focusedSessionId}
          isVisible={isVisible}
          focusTick={focusTick}
          onFocus={() => onFocusSession(node.sessionId)}
          onSplit={(dir) => onSplitSession(node.sessionId, dir)}
          onNewSessionForProjectId={onNewSessionForProjectId}
          onMoveToNewTab={path.length > 0 ? () => onMoveToNewTab?.(node.sessionId) : undefined}
          onClose={() => onClosePane(node.sessionId)}
          onOpenInTerminal={onOpenInTerminal}
          onOpenPath={onOpenPath}
          onOpenUrl={onOpenUrl}
          onCopyPath={onCopyPath}
          onRemoveExited={() => onRemoveExitedSession(node.sessionId)}
          onReopen={async () => { await onReopenSession(node.sessionId); }}
          onResumeInterrupted={
            onResumeInterrupted
              ? () => onResumeInterrupted(node.sessionId)
              : undefined
          }
          onRemoveWorktree={(wt) => onRemoveWorktree(wt, node.sessionId)}
          onMergeAndRemoveWorktree={(wt) =>
            onMergeAndRemoveWorktree(wt, node.sessionId)
          }
          onOpenQuickTerminal={onOpenQuickTerminal}
          allSessions={allSessions}
          accountsById={accountsById}
          chatBySession={chatBySession}
          projects={projects}
          onSwitchToSession={onSwitchToSession ?? onFocusSession}
          pendingFind={pendingFind}
          onConsumePendingFind={onConsumePendingFind}
          fromTerminal={terminalOriginChatIds?.has(node.sessionId) ?? false}
          sshHost={sshHostBySessionId?.get(node.sessionId)}
          onConnectSshHost={onConnectSshHost}
          onDisconnectSshHost={onDisconnectSshHost}
          onOpenSshHostSettings={onOpenSshHostSettings}
          quotasByAccountId={quotasByAccountId}
          autoSwitchAccount={autoSwitchAccount}
          accountSwitchPending={accountSwitchPendingBySession?.[node.sessionId] ?? null}
          accountSwitchDone={accountSwitchDoneBySession?.[node.sessionId] ?? null}
          accountSwitchFailed={accountSwitchFailedBySession?.[node.sessionId] ?? null}
          switchingAccount={switchingAccountIds?.has(node.sessionId) ?? false}
          onSwitchAccount={onSwitchAccount ? (accountId) => onSwitchAccount(node.sessionId, accountId) : undefined}
          onCancelAutoSwitch={onCancelAutoSwitch ? () => onCancelAutoSwitch(node.sessionId) : undefined}
          onDismissAccountSwitchDone={onDismissAccountSwitchDone ? () => onDismissAccountSwitchDone(node.sessionId) : undefined}
          />
          {dockPreview?.sessionId === node.sessionId && (
            <div
              className={`pas-dock-zone is-${dockPreview.side}`}
              data-testid="dock-zone"
              data-side={dockPreview.side}
              aria-hidden="true"
            />
          )}
        </div>
      );
    }
    return (
      <div className="pas-dock-host">
        <TerminalPane
        account={session?.account_id ? accountsById.get(session.account_id) : undefined}
        accounts={Array.from(accountsById.values())}
        sessionId={node.sessionId}
        session={session}
        worktreeStatus={worktreeStatus}
        placePorts={placePorts}
        isFocused={node.sessionId === focusedSessionId}
        isVisible={isVisible}
        focusTick={focusTick}
        onFocus={() => onFocusSession(node.sessionId)}
        onSplit={(dir) => onSplitSession(node.sessionId, dir)}
        onMoveToNewTab={path.length > 0 ? () => onMoveToNewTab?.(node.sessionId) : undefined}
        onClose={() => onClosePane(node.sessionId)}
        onOpenPath={onOpenPath}
        onOpenUrl={onOpenUrl}
        onCopyPath={onCopyPath}
        onRemoveExited={() => onRemoveExitedSession(node.sessionId)}
        onReopen={async () => { await onReopenSession(node.sessionId); }}
        onResumeInterrupted={async (accountId) => { await onResumeInterrupted?.(node.sessionId, accountId); }}
        onOpenAccounts={onOpenAccounts}
        onCloseInterrupted={async () => { await onCloseInterrupted?.(node.sessionId); }}
        onRemoveWorktree={(wt) => onRemoveWorktree(wt, node.sessionId)}
        onMergeAndRemoveWorktree={(wt) =>
          onMergeAndRemoveWorktree(wt, node.sessionId)
        }
        onOpenQuickTerminal={onOpenQuickTerminal}
        terminalSettings={terminalSettings}
        allSessions={allSessions}
        projects={projects}
        onSwitchToSession={onSwitchToSession ?? onFocusSession}
        onRenameSession={onRenameSession}
        onConvertToChat={onConvertToChat ? () => onConvertToChat(node.sessionId) : undefined}
        sshHost={sshHostBySessionId?.get(node.sessionId)}
        onConnectSshHost={onConnectSshHost}
        onDisconnectSshHost={onDisconnectSshHost}
        onOpenSshTerminal={onOpenSshTerminal}
        onOpenSshHostSettings={onOpenSshHostSettings}
        quotasByAccountId={quotasByAccountId}
        autoSwitchAccount={autoSwitchAccount}
        accountSwitchPending={accountSwitchPendingBySession?.[node.sessionId] ?? null}
        accountSwitchDone={accountSwitchDoneBySession?.[node.sessionId] ?? null}
        accountSwitchFailed={accountSwitchFailedBySession?.[node.sessionId] ?? null}
        switchingAccount={switchingAccountIds?.has(node.sessionId) ?? false}
        onSwitchAccount={onSwitchAccount ? (accountId) => onSwitchAccount(node.sessionId, accountId) : undefined}
        onCancelAutoSwitch={onCancelAutoSwitch ? () => onCancelAutoSwitch(node.sessionId) : undefined}
        onDismissAccountSwitchDone={onDismissAccountSwitchDone ? () => onDismissAccountSwitchDone(node.sessionId) : undefined}
        />
        {dockPreview?.sessionId === node.sessionId && (
          <div
            className={`pas-dock-zone is-${dockPreview.side}`}
            data-testid="dock-zone"
            data-side={dockPreview.side}
            aria-hidden="true"
          />
        )}
      </div>
    );
  }

  function startDrag(dividerIdx: number, startEvent: React.PointerEvent<HTMLDivElement>) {
    if (node.kind !== "split") return;
    const container = containerRef.current;
    if (!container) return;

    startEvent.preventDefault();
    startEvent.currentTarget.setPointerCapture(startEvent.pointerId);

    const rect = container.getBoundingClientRect();
    const totalPx = node.dir === "row" ? rect.width : rect.height;
    if (totalPx <= 0) return;

    const startPos = node.dir === "row" ? startEvent.clientX : startEvent.clientY;
    const initialSizes = [...node.sizes];
    const leftInit = initialSizes[dividerIdx];
    const rightInit = initialSizes[dividerIdx + 1];
    const pairSum = leftInit + rightInit;

    const onMove = (ev: PointerEvent) => {
      const currentPos = node.dir === "row" ? ev.clientX : ev.clientY;
      const deltaPct = ((currentPos - startPos) / totalPx) * 100;
      const minPct = 15;
      const nextLeft = Math.max(minPct, Math.min(pairSum - minPct, leftInit + deltaPct));
      const nextRight = pairSum - nextLeft;
      const updated = [...initialSizes];
      updated[dividerIdx] = nextLeft;
      updated[dividerIdx + 1] = nextRight;
      onResizeSplit(path, updated);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  return (
    <div
      ref={containerRef}
      className={`pas-split ${node.dir === "row" ? "is-row" : "is-col"}`}
    >
      {node.children.map((child, idx) => {
        const size = node.sizes[idx] ?? 100 / node.children.length;
        return (
          <Fragment key={idx}>
            {idx > 0 && (
              <div
                className={`pas-split-divider ${node.dir === "row" ? "is-row" : "is-col"}`}
                onPointerDown={(e) => startDrag(idx - 1, e)}
              />
            )}
            <div
              className="pas-split-child"
              style={{ flex: `${size} 1 0%` }}
            >
              <SplitLayout
                node={child}
                path={[...path, idx]}
                focusedSessionId={focusedSessionId}
                isVisible={isVisible}
                focusTick={focusTick}
                sessionsById={sessionsById}
                accountsById={accountsById}
                worktreeStatusById={worktreeStatusById}
                onFocusSession={onFocusSession}
                onSplitSession={onSplitSession}
                onNewSessionForProjectId={onNewSessionForProjectId}
                onMoveToNewTab={onMoveToNewTab}
                onClosePane={onClosePane}
                onOpenInTerminal={onOpenInTerminal}
                onOpenPath={onOpenPath}
                onOpenUrl={onOpenUrl}
                onCopyPath={onCopyPath}
                onRemoveExitedSession={onRemoveExitedSession}
                onReopenSession={onReopenSession}
                onResumeInterrupted={onResumeInterrupted}
                onOpenAccounts={onOpenAccounts}
                onCloseInterrupted={onCloseInterrupted}
                onRemoveWorktree={onRemoveWorktree}
                onMergeAndRemoveWorktree={onMergeAndRemoveWorktree}
                onResizeSplit={onResizeSplit}
                onOpenQuickTerminal={onOpenQuickTerminal}
                terminalSettings={terminalSettings}
                onRenameSession={onRenameSession}
                onConvertToChat={onConvertToChat}
                terminalOriginChatIds={terminalOriginChatIds}
                portsByProject={portsByProject}
                allSessions={allSessions}
                chatBySession={chatBySession}
                projects={projects}
                onSwitchToSession={onSwitchToSession}
                pendingFind={pendingFind}
                onConsumePendingFind={onConsumePendingFind}
                dockPreview={dockPreview}
                sshHostBySessionId={sshHostBySessionId}
                onConnectSshHost={onConnectSshHost}
                onDisconnectSshHost={onDisconnectSshHost}
                onOpenSshTerminal={onOpenSshTerminal}
                onOpenSshHostSettings={onOpenSshHostSettings}
                quotasByAccountId={quotasByAccountId}
                autoSwitchAccount={autoSwitchAccount}
                accountSwitchPendingBySession={accountSwitchPendingBySession}
                accountSwitchDoneBySession={accountSwitchDoneBySession}
                accountSwitchFailedBySession={accountSwitchFailedBySession}
                switchingAccountIds={switchingAccountIds}
                onSwitchAccount={onSwitchAccount}
                onCancelAutoSwitch={onCancelAutoSwitch}
                onDismissAccountSwitchDone={onDismissAccountSwitchDone}
              />
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}
