import { useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { SearchAddon } from "@xterm/addon-search";
import { Terminal, type ILink, type ILinkProvider } from "@xterm/xterm";
import {
  ClockCounterClockwise,
  Code,
  Columns,
  FolderOpen,
  PencilSimple,
  Rows,
  X,
} from "@phosphor-icons/react";
import { QuotaOutBanner } from "./QuotaOutBanner";
import { SetupProgress } from "./SetupProgress";
import {
  api,
  type AccountInfo,
  decodeBase64Bytes,
  encodeUtf8Base64,
  type DiffScope,
  type OpenExistsResult,
  type OpenTarget,
  type ProjectInfo,
  type SessionInfo,
  type TerminalCfg,
  type WorktreeInfo,
  type WorktreeStatus,
} from "../api/pas";
import { es } from "../i18n/es";
import type { PlacePortsSnapshot } from "../state/ports";
import { PortsStrip } from "./PortsStrip";
import { resolveSessionBranch } from "../state/chat";
import {
  APPEARANCE_CHANGED_EVENT,
  readTerminalThemeTokens,
} from "../state/appearance";
import type { SplitDir } from "../state/layout";
import { findPathMatchesInLine } from "../state/pathDetect";
import { createResizeScheduler } from "../state/resizeScheduler";
import { sessionChangedAtMs, sessionDisplayTitle } from "../state/sidebar";
import { buildTerminalOptions } from "../state/terminalOptions";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { ChangesView } from "./ChangesView";
import { CheckpointPanel } from "./CheckpointPanel";
import {
  formatTerminalDimensions,
  pathBaseName,
  resolveAgentLogoKind,
  SessionPaneHeader,
  usePaneHeaderContext,
} from "./SessionPaneHeader";
import { SessionStateIndicator, sessionHasWorked } from "./SessionStateIndicator";
import { ReconnectStrip } from "./ReconnectStrip";
import {
  WorktreeExitedStrip,
  type WorktreeStripBusy,
} from "./WorktreeExitedStrip";
import { AgentLogo } from "./AgentLogo";
import type { SshHostView } from "../state/ssh";

interface TerminalPaneProps {
  account?: AccountInfo;
  accounts?: AccountInfo[];
  sessionId: string;
  session: SessionInfo | undefined;
  worktreeStatus: WorktreeStatus | null;
  placePorts?: PlacePortsSnapshot | null;
  isFocused: boolean;
  isVisible: boolean;
  focusTick: number;
  onFocus: () => void;
  onSplit: (dir: SplitDir) => void;
  onMoveToNewTab?: () => void;
  onClose: () => void;
  onOpenPath: (path: string, target: OpenTarget, line?: number | null) => void;
  onOpenUrl: (url: string) => void;
  onCopyPath: (path: string) => void;
  onRemoveExited: () => Promise<void>;
  onReopen: () => Promise<void>;
  onResumeInterrupted?: (accountId?: string) => Promise<void>;
  onOpenAccounts?: () => void;
  onCloseInterrupted?: () => Promise<void>;
  onRemoveWorktree: (worktree: WorktreeInfo) => Promise<void>;
  onMergeAndRemoveWorktree: (worktree: WorktreeInfo) => Promise<void>;
  onOpenQuickTerminal?: () => void;
  terminalSettings?: TerminalCfg;
  onRenameSession?: (id: string, title: string) => Promise<void>;
  onConvertToChat?: () => Promise<void>;
  allSessions?: readonly SessionInfo[];
  projects?: readonly ProjectInfo[];
  onSwitchToSession?: (targetSessionId: string) => void;
  onSchedule?: (at: number | undefined) => void;
  sshHost?: SshHostView;
  onConnectSshHost?: (hostId: string) => void;
  onDisconnectSshHost?: (hostId: string) => void;
  onOpenSshTerminal?: (hostId: string) => Promise<void>;
  onOpenSshHostSettings?: (hostId: string) => void;
}

function isPasShortcut(ev: KeyboardEvent): boolean {
  if (ev.type !== "keydown") return false;
  if (ev.ctrlKey && ev.shiftKey && !ev.altKey && !ev.metaKey) {
    const key = ev.key.toLowerCase();
    if (key === "t" || key === "d" || key === "e" || key === "w" || key === "o") {
      return true;
    }
  }
  if (ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey) {
    const key = ev.key.toLowerCase();
    if (key === "k" || ev.key === "PageUp" || ev.key === "PageDown") {
      return true;
    }
  }
  return false;
}

function agentName(session: SessionInfo | undefined): string {
  if (!session) return "sesión";
  const first = session.command[0];
  if (first) {
    const parts = first.split("/");
    return parts[parts.length - 1] || session.title;
  }
  return session.title;
}

function ResumeAccountPicker({
  session,
  accounts,
  selected,
  onSelect,
  onCancel,
  onContinue,
  onOpenAccounts,
}: {
  session: SessionInfo | undefined;
  accounts: AccountInfo[];
  selected: string | null;
  onSelect: (id: string) => void;
  onCancel: () => void;
  onContinue: () => void;
  onOpenAccounts?: () => void;
}) {
  const command = session?.command[0]?.split("/").pop() ?? "";
  const agent = command.includes("claude") ? "claude" : command.includes("codex") ? "codex" : "agy";
  const choices = accounts.filter((account) => account.agent === agent && account.id !== session?.account_id);
  return (
    <div className="pas-resume-account-picker" data-testid="resume-account-picker">
      <b>La cuenta con la que corría esta sesión ya no está. ¿Con cuál seguimos?</b>
      {choices.length === 0 ? (
        <>
          <span>No tenés otra cuenta de {agent}. Agregá una en Cuentas.</span>
          <button type="button" className="pas-btn pas-btn-sm" onClick={onOpenAccounts}>Abrir Cuentas</button>
        </>
      ) : (
        <>
          <div className="pas-resume-account-options">
            {choices.map((account) => (
              <button type="button" key={account.id} className={`pas-resume-account${selected === account.id ? " is-selected" : ""}`} onClick={() => onSelect(account.id)}>
                <AgentLogo agent={account.agent === "claude" ? "claude" : account.agent === "codex" ? "codex" : "antigravity"} size={18} />
                <span><b>{account.name}</b><small>{account.identity?.email ?? account.config_dir}</small></span>
              </button>
            ))}
          </div>
          <div className="pas-resume-account-actions">
            <button type="button" className="pas-btn pas-btn-sm" onClick={onCancel}>Cancelar</button>
            <button type="button" className="pas-btn pas-btn-sm is-primary" disabled={!selected} onClick={onContinue}>Seguir</button>
          </div>
        </>
      )}
    </div>
  );
}

export function TerminalPane({
  account,
  accounts = [],
  sessionId,
  session,
  worktreeStatus,
  placePorts,
  isFocused,
  isVisible,
  focusTick,
  onFocus,
  onSplit,
  onMoveToNewTab,
  onClose,
  onOpenPath,
  onOpenUrl,
  onCopyPath: _onCopyPath,
  onRemoveExited,
  onReopen,
  onResumeInterrupted,
  onOpenAccounts,
  onCloseInterrupted,
  onRemoveWorktree,
  onMergeAndRemoveWorktree,
  onOpenQuickTerminal,
  terminalSettings,
  onRenameSession,
  onConvertToChat,
  allSessions = [],
  projects = [],
  onSwitchToSession,
  onSchedule,
  sshHost,
  onConnectSshHost,
  onDisconnectSshHost,
  onOpenSshTerminal,
  onOpenSshHostSettings,
}: TerminalPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const restoredRef = useRef(false);
  restoredRef.current = Boolean(session?.restored);
  const fitRef = useRef<FitAddon | null>(null);
  const sessionCwdRef = useRef<string>(session?.worktree?.path ?? session?.cwd ?? "");
  const onOpenPathRef = useRef(onOpenPath);
  const onOpenUrlRef = useRef(onOpenUrl);
  const ctrlHeldRef = useRef(false);
  const existsCacheRef = useRef<Map<string, Promise<OpenExistsResult>>>(new Map());
  const [linkTip, setLinkTip] = useState<{
    text: string;
    x: number;
    y: number;
  } | null>(null);
  const [dims, setDims] = useState<{ cols: number; rows: number }>({
    cols: 120,
    rows: 40,
  });
  const [busyAction, setBusyAction] = useState<
    "closing" | WorktreeStripBusy
  >(null);
  const [headerMenu, setHeaderMenu] = useState<{ left: number; top: number } | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [cpPanelOpen, setCpPanelOpen] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false);
  const [changesScope, setChangesScope] = useState<DiffScope>({
    kind: "uncommitted",
  });
  const [changesTurnLabel, setChangesTurnLabel] = useState<string | undefined>(
    undefined,
  );
  const [accountPickerOpen, setAccountPickerOpen] = useState(false);
  const [accountChoice, setAccountChoice] = useState<string | null>(null);

  const sessionFolder = session?.worktree?.path ?? session?.cwd ?? "";
  sessionCwdRef.current = sessionFolder;
  onOpenPathRef.current = onOpenPath;
  onOpenUrlRef.current = onOpenUrl;

  const stateKind = session?.state.state ?? "idle";
  const isRunning = stateKind === "running" || stateKind === "waiting";
  const { projectName, waitingCount, nowMs } = usePaneHeaderContext(
    session?.project_id,
    isRunning,
  );
  const resolvedProject =
    projectName || (session?.cwd ? pathBaseName(session.cwd) : "");
  const sessionBranch = resolveSessionBranch(session);
  const stateChangedAt = session ? sessionChangedAtMs(session) : nowMs;

  const isExited = stateKind === "exited";
  const isInterrupted = stateKind === "interrupted";
  const exitedCode = session?.state.state === "exited" ? session.state.code : null;
  const activeWorktree =
    session?.worktree && session.worktree.state !== "removed"
      ? session.worktree
      : null;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const tokenTheme = readTerminalThemeTokens({ backgroundToken: "--bg" });
    const term = new Terminal(buildTerminalOptions(tokenTheme, terminalSettings ?? null, { restored: Boolean(session?.restored) }));
    const unicode11 = new Unicode11Addon();
    term.loadAddon(unicode11);
    term.unicode.activeVersion = "11";

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    const searchAddon = new SearchAddon();
    term.loadAddon(searchAddon);
    term.attachCustomKeyEventHandler((event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        const query = window.prompt("Buscar en la terminal", "");
        if (query) searchAddon.findNext(query, { incremental: true });
        return false;
      }
      if (event.key === "F3") {
        event.preventDefault();
        searchAddon.findNext("");
        return false;
      }
      return true;
    });

    const onKeyDownCtrl = (e: KeyboardEvent) => {
      if (e.key === "Control") ctrlHeldRef.current = true;
    };
    const onKeyUpCtrl = (e: KeyboardEvent) => {
      if (e.key === "Control") {
        ctrlHeldRef.current = false;
        setLinkTip(null);
      }
    };
    const onWindowBlur = () => {
      ctrlHeldRef.current = false;
      setLinkTip(null);
    };
    const onHostMouseMove = (e: MouseEvent) => {
      ctrlHeldRef.current = e.ctrlKey;
      if (!e.ctrlKey) {
        setLinkTip((prev) => (prev ? null : prev));
      }
    };
    window.addEventListener("keydown", onKeyDownCtrl);
    window.addEventListener("keyup", onKeyUpCtrl);
    window.addEventListener("blur", onWindowBlur);
    host.addEventListener("mousemove", onHostMouseMove, true);

    const dynamicCtrlDecorations = () => ({
      get pointerCursor() {
        return ctrlHeldRef.current;
      },
      get underline() {
        return ctrlHeldRef.current;
      },
    });

    // Load WebLinksAddon wrapping its link provider so URLs underline only with Ctrl
    // and open via tauri-plugin-opener on Ctrl+click.
    const origRegisterLinkProvider = term.registerLinkProvider.bind(term);
    term.registerLinkProvider = (provider: ILinkProvider) =>
      origRegisterLinkProvider({
        provideLinks(bufferLineNumber, callback) {
          provider.provideLinks(bufferLineNumber, (links) => {
            if (!links || links.length === 0) {
              callback(links);
              return;
            }
            callback(
              links.map((link) => ({
                ...link,
                decorations: dynamicCtrlDecorations(),
                hover(event, text) {
                  ctrlHeldRef.current = event.ctrlKey || ctrlHeldRef.current;
                  if (ctrlHeldRef.current) {
                    setLinkTip({
                      text: es.pane.terminalUrlHint,
                      x: event.clientX,
                      y: Math.max(8, event.clientY - 30),
                    });
                  }
                  link.hover?.(event, text);
                },
                leave(event, text) {
                  setLinkTip(null);
                  link.leave?.(event, text);
                },
              })),
            );
          });
        },
      });
    const webLinksAddon = new WebLinksAddon((event, uri) => {
      if (!event.ctrlKey) return;
      onOpenUrlRef.current(uri);
    });
    term.loadAddon(webLinksAddon);
    term.registerLinkProvider = origRegisterLinkProvider;

    const checkExistsCached = (cwd: string, candidatePath: string) => {
      const key = `${cwd}\0${candidatePath}`;
      const existing = existsCacheRef.current.get(key);
      if (existing) return existing;
      const promise = api
        .openExists(cwd, candidatePath)
        .catch(() => ({ exists: false, resolved: null, is_dir: false }));
      if (existsCacheRef.current.size > 500) {
        existsCacheRef.current.clear();
      }
      existsCacheRef.current.set(key, promise);
      return promise;
    };

    const filePathLinkDisposable = term.registerLinkProvider({
      provideLinks(bufferLineNumber, callback) {
        const lineObj = term.buffer.active.getLine(bufferLineNumber - 1);
        if (!lineObj) {
          callback(undefined);
          return;
        }
        const lineText = lineObj.translateToString(false);
        const matches = findPathMatchesInLine(lineText);
        if (matches.length === 0) {
          callback(undefined);
          return;
        }
        const cwd = sessionCwdRef.current;
        if (!cwd) {
          callback(undefined);
          return;
        }
        void Promise.all(
          matches.map(async (m) => {
            const res = await checkExistsCached(cwd, m.path);
            return { match: m, res };
          }),
        ).then((checked) => {
          const links: ILink[] = [];
          for (const { match, res } of checked) {
            if (!res.exists || !res.resolved) continue;
            const resolvedPath = res.resolved;
            links.push({
              range: {
                start: { x: match.start + 1, y: bufferLineNumber },
                end: { x: match.end, y: bufferLineNumber },
              },
              text: match.raw,
              decorations: dynamicCtrlDecorations(),
              hover(event) {
                ctrlHeldRef.current = event.ctrlKey || ctrlHeldRef.current;
                if (ctrlHeldRef.current) {
                  setLinkTip({
                    text: es.pane.terminalLinkHint,
                    x: event.clientX,
                    y: Math.max(8, event.clientY - 30),
                  });
                }
              },
              leave() {
                setLinkTip(null);
              },
              activate(event) {
                if (!event.ctrlKey) return;
                onOpenPathRef.current(resolvedPath, "editor", match.line ?? null);
              },
            });
          }
          callback(links.length > 0 ? links : undefined);
        });
      },
    });

    term.open(host);

    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => {
        webgl.dispose();
      });
      term.loadAddon(webgl);
    } catch {
      // Fallback automático al renderer DOM de xterm.
    }

    term.attachCustomKeyEventHandler((ev) => !isPasShortcut(ev));

    termRef.current = term;
    fitRef.current = fitAddon;

    const hostWithReader = host as HTMLDivElement & {
      __pasReadBuffer?: () => string;
    };
    hostWithReader.__pasReadBuffer = () => {
      const buf = term.buffer.active;
      const lines: string[] = [];
      for (let i = 0; i < buf.length; i += 1) {
        const line = buf.getLine(i);
        if (line) lines.push(line.translateToString(true));
      }
      return lines.join("\n");
    };

    let inputChain = Promise.resolve();
    const dataDisposable = term.onData((data) => {
      if (session?.restored) return;
      const encoded = encodeUtf8Base64(data);
      inputChain = inputChain
        .then(() => api.sessionInput(sessionId, encoded))
        .catch(() => {});
    });

    let disposed = false;
    let ready = false;
    const resizeScheduler = createResizeScheduler({
      fit: () => {
        try { fitAddon.fit(); } catch { return null; }
        return { cols: term.cols, rows: term.rows };
      },
      send: (cols, rows) => {
      setDims((prev) =>
        prev.cols === cols && prev.rows === rows ? prev : { cols, rows },
      );
        void api.sessionResize(sessionId, cols, rows).catch(() => {});
      },
      delayMs: 50,
    });
    // Restored snapshots are written immediately after xterm opens. Refit once
    // the configured mono font has finished loading so their cell metrics match
    // a live terminal instead of briefly using fallback-font dimensions.
    void document.fonts?.ready.then(() => {
      if (!disposed) resizeScheduler.schedule();
    });

    const loadSnapshot = async () => {
      try {
        const snap = await api.sessionSnapshot(sessionId);
        if (!disposed && snap.data_b64) {
          term.reset();
          term.write(decodeBase64Bytes(snap.data_b64));
        }
      } catch {
        // Sesión recién creada o desconectada.
      }
    };

    // La copia de una interrumpida se escribe sin salto de línea: lo que no entraba se descartó.
    // Cualquier cambio de tamaño (fit desde donde sea) la vuelve a escribir entera.
    const resizeDisposable = term.onResize(() => {
      if (ready && restoredRef.current) void loadSnapshot();
    });

    const observer = new ResizeObserver(() => {
      resizeScheduler.schedule();
    });
    observer.observe(host);
    resizeScheduler.schedule();

    let unlistenOutput: (() => void) | null = null;
    let unlistenSnapshot: (() => void) | null = null;

    void (async () => {
      unlistenOutput = await api.onOutput((ev) => {
        if (disposed || !ready || ev.id !== sessionId) return;
        term.write(decodeBase64Bytes(ev.data_b64));
      });
      unlistenSnapshot = await api.onSnapshot((ev) => {
        if (disposed || ev.id !== sessionId) return;
        term.reset();
        term.write(decodeBase64Bytes(ev.data_b64));
      });

      if (disposed) return;

      try {
        await api.subscribe(sessionId);
      } catch {
        // Si pasd está reconectando, Bridge re-suscribirá al volver.
      }

      if (disposed) return;

      await loadSnapshot();

      ready = true;
    })();

    return () => {
      disposed = true;
      resizeScheduler.dispose();
      observer.disconnect();
      resizeDisposable.dispose();
      dataDisposable.dispose();
      filePathLinkDisposable.dispose();
      window.removeEventListener("keydown", onKeyDownCtrl);
      window.removeEventListener("keyup", onKeyUpCtrl);
      window.removeEventListener("blur", onWindowBlur);
      host.removeEventListener("mousemove", onHostMouseMove, true);
      unlistenOutput?.();
      unlistenSnapshot?.();
      void api.unsubscribe(sessionId).catch(() => {});
      delete hostWithReader.__pasReadBuffer;
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [sessionId]);

  useEffect(() => {
    if (!isVisible) return;
    const fit = fitRef.current;
    const term = termRef.current;
    if (!fit || !term) return;
    const frame = window.requestAnimationFrame(() => {
      try {
        fit.fit();
        setDims({ cols: term.cols, rows: term.rows });
        if (isFocused) {
          term.focus();
        }
      } catch {
        // Contenedor todavía sin dimensiones.
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isVisible, isFocused, focusTick]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    Object.assign(term.options, buildTerminalOptions(readTerminalThemeTokens({ backgroundToken: "--bg" }), terminalSettings ?? null, { restored: Boolean(session?.restored) }));
    const resizeScheduler = createResizeScheduler({
      fit: () => { try { fitRef.current?.fit(); } catch { return null; } return { cols: term.cols, rows: term.rows }; },
      send: (cols, rows) => void api.sessionResize(sessionId, cols, rows).catch(() => {}),
      delayMs: 50,
    });
    resizeScheduler.schedule();
    return () => resizeScheduler.dispose();
  }, [terminalSettings, session?.restored, sessionId]);

  useEffect(() => {
    const syncTheme = () => {
      const term = termRef.current;
      if (!term) return;
      const tokenTheme = readTerminalThemeTokens({ backgroundToken: "--bg" });
      Object.assign(term.options, buildTerminalOptions(tokenTheme, terminalSettings ?? null, { restored: Boolean(session?.restored) }));
    };
    window.addEventListener(APPEARANCE_CHANGED_EVENT, syncTheme);
    return () => window.removeEventListener(APPEARANCE_CHANGED_EVENT, syncTheme);
  }, [terminalSettings, session?.restored]);

  useEffect(() => {
    if (!headerMenu) return;
    const close = () => setHeaderMenu(null);
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [headerMenu]);

  function openHeaderMenuAt(x: number, y: number) {
    const menuWidth = 270;
    const menuHeight = 250;
    const left = Math.max(8, Math.min(x, window.innerWidth - menuWidth - 8));
    const top = Math.max(8, Math.min(y, window.innerHeight - menuHeight - 8));
    setHeaderMenu({ left, top });
  }

  return (
    <div
      className={`pas-pane pas-terminal-pane${isFocused ? " is-focused" : ""}`}
      data-session-id={sessionId}
      data-cols={dims.cols}
      data-rows={dims.rows}
      onMouseDown={(e) => {
        onFocus();
        if (e.button === 0) {
          termRef.current?.focus();
        }
      }}
    >
      {session?.quota_out && <QuotaOutBanner onSchedule={() => onSchedule?.(undefined)} />}
      <SessionPaneHeader
        account={account}
        model={session?.model}
        sessionId={sessionId}
        sessionMode="terminal"
        agentLogo={resolveAgentLogoKind(session, undefined)}
        title={sessionDisplayTitle(session?.title || agentName(session))}
        projectName={resolvedProject || undefined}
        branch={sessionBranch}
        state={session?.state}
        hasWorked={session ? sessionHasWorked(session) : false}
        stateChangedAt={stateChangedAt}
        nowMs={nowMs}
        waitingCount={waitingCount}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          openHeaderMenuAt(e.clientX, e.clientY);
        }}
        onKeyDown={(e) => {
          if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
            e.preventDefault();
            const rect = e.currentTarget.getBoundingClientRect();
            openHeaderMenuAt(rect.left + 16, rect.bottom + 4);
          }
        }}
        onOpenQuickTerminal={onOpenQuickTerminal}
        changesOpen={changesOpen}
        onToggleChanges={() => {
          setChangesScope({ kind: "uncommitted" });
          setChangesTurnLabel(undefined);
          setChangesOpen((v) => !v);
        }}
        compact={allSessions.length < 2}
        editingTitle={editingTitle}
        onStartRename={() => setEditingTitle(true)}
        onCancelRename={() => setEditingTitle(false)}
        onCommitRename={(nextTitle) => {
          setEditingTitle(false);
          if (onRenameSession) {
            void onRenameSession(sessionId, nextTitle);
          } else {
            void api.renameSession(sessionId, nextTitle);
          }
        }}
        onConvertToChat={onConvertToChat}
      />
      {isInterrupted && (
        <div className="pas-interrupted-band" data-testid="interrupted-band" role="status">
          <div className="pas-interrupted-copy">
            <b>{es.pane.interruptedMessage}</b>
            <span>{es.pane.interruptedDetail}{session?.history_truncated ? " Historial recortado." : ""}</span>
          </div>
          <button type="button" className="pas-btn pas-btn-sm is-ghost" onClick={() => void onCloseInterrupted?.()}>
            {es.pane.closeExited}
          </button>
          <button type="button" className="pas-btn pas-btn-sm is-primary" onClick={() => void Promise.resolve(onResumeInterrupted?.()).catch((err) => {
            if (String(err).includes("-32010") || String(err).includes("ya no está")) setAccountPickerOpen(true);
          })}>
            {session?.conversation_id ? es.pane.continueConversation : es.pane.openAgain}
          </button>
          {accountPickerOpen && (
            <ResumeAccountPicker
              session={session}
              accounts={accounts}
              selected={accountChoice}
              onSelect={setAccountChoice}
              onCancel={() => setAccountPickerOpen(false)}
              onContinue={() => {
                if (!accountChoice) return;
                void onResumeInterrupted?.(accountChoice).then(() => setAccountPickerOpen(false));
              }}
              onOpenAccounts={onOpenAccounts}
            />
          )}
        </div>
      )}
      <PortsStrip
        listening={placePorts?.listening ?? []}
        block={placePorts?.block ?? null}
        onOpenUrl={onOpenUrl}
        onFillComposer={(text) => {
          void api.sessionInput(sessionId, encodeUtf8Base64(text));
          termRef.current?.focus();
        }}
      />
      {sshHost && (
        <ReconnectStrip
          host={sshHost}
          onRetryNow={() => onConnectSshHost?.(sshHost.id)}
          onDisconnect={() => onDisconnectSshHost?.(sshHost.id)}
          onOpenSettings={onOpenSshHostSettings ? () => onOpenSshHostSettings(sshHost.id) : undefined}
        />
      )}
      {headerMenu && (
        <div
          className="pas-menu pas-chat-head-menu"
          role="menu"
          style={{ left: headerMenu.left, top: headerMenu.top }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {sessionFolder && (
            <>
              <button
                type="button"
                role="menuitem"
                className="pas-menu-item"
                onClick={() => {
                  setHeaderMenu(null);
                  onOpenPath(sessionFolder, "files");
                }}
              >
                <FolderOpen size={16} aria-hidden="true" />
                <span>{es.pane.openFolder}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="pas-menu-item"
                onClick={() => {
                  setHeaderMenu(null);
                  onOpenPath(sessionFolder, "editor");
                }}
              >
                <Code size={16} aria-hidden="true" />
                <span>{es.contextMenu.openInEditor}</span>
                <span className="pas-menu-shortcut">Alt+E</span>
              </button>
              <div className="pas-menu-sep" />
            </>
          )}
          <button type="button" role="menuitem" className="pas-menu-item" onClick={() => { setHeaderMenu(null); onSchedule?.(undefined); }}>
            <ClockCounterClockwise size={16} aria-hidden="true" />
            <span>Programar…</span>
            <span className="pas-menu-shortcut">Ctrl+Shift+E</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="pas-menu-item"
            onClick={() => {
              setHeaderMenu(null);
              onMoveToNewTab?.();
            }}
          >
            <span>{es.dock.moveToNewTab}</span>
          </button>
          <div className="pas-menu-sep" />
          <button
            type="button"
            role="menuitem"
            className="pas-menu-item"
            onClick={() => {
              setHeaderMenu(null);
              onSplit("row");
            }}
          >
            <Columns size={16} aria-hidden="true" />
            <span>{es.pane.splitRight}</span>
            <span className="pas-menu-shortcut">{es.pane.splitRightShortcut}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="pas-menu-item"
            onClick={() => {
              setHeaderMenu(null);
              onSplit("col");
            }}
          >
            <Rows size={16} aria-hidden="true" />
            <span>{es.pane.splitDown}</span>
            <span className="pas-menu-shortcut">{es.pane.splitDownShortcut}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="pas-menu-item"
            onClick={() => {
              setHeaderMenu(null);
              setEditingTitle(true);
            }}
          >
            <PencilSimple size={16} aria-hidden="true" />
            <span>{es.pane.rename}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="pas-menu-item"
            onClick={() => {
              setHeaderMenu(null);
              setCpPanelOpen((v) => !v);
            }}
          >
            <ClockCounterClockwise size={16} aria-hidden="true" />
            <span>Puntos de restauración</span>
          </button>
          <div className="pas-menu-sep" />
          <button
            type="button"
            role="menuitem"
            className="pas-menu-item"
            onClick={() => {
              setHeaderMenu(null);
              onClose();
            }}
          >
            <X size={16} aria-hidden="true" />
            <span>{es.pane.closeSession}</span>
            <span className="pas-menu-shortcut">{es.pane.closeSessionShortcut}</span>
          </button>
          <div className="pas-menu-sep" />
          <div className="pas-menu-info">
            {formatTerminalDimensions(dims.cols, dims.rows, agentName(session))}
          </div>
        </div>
      )}
      {changesOpen ? (
        <ChangesView
          sessionId={sessionId}
          initialScope={changesScope}
          turnLabel={changesTurnLabel}
          sessions={allSessions}
          projects={projects}
          onFocusSession={(targetId) => {
            onSwitchToSession?.(targetId);
          }}
        />
      ) : (
        <div className="pas-term-body-wrap">
        {session?.setup &&
          (!session.setup.finished ||
            session.setup.error_message ||
            session.setup.failed_message ||
            session.setup.trust_required) &&
          (session.setup.waiting_for_agent ||
            session.setup.error_message ||
            session.setup.failed_message ||
            session.setup.trust_required) && (
            <SetupProgress
              sessionId={sessionId}
              projectId={session.project_id}
              setup={session.setup}
            />
          )}
        <div
          ref={hostRef}
          className={`pas-terminal-host${isExited ? " is-exited" : ""}`}
          style={{
            ...(terminalSettings?.padding_x != null
              ? {
                  paddingLeft: terminalSettings.padding_x,
                  paddingRight: terminalSettings.padding_x,
                }
              : {}),
            ...(session?.setup &&
            (!session.setup.finished ||
              session.setup.error_message ||
              session.setup.failed_message ||
              session.setup.trust_required) &&
            (session.setup.waiting_for_agent ||
              session.setup.error_message ||
              session.setup.failed_message ||
              session.setup.trust_required)
              ? { display: "none" }
              : {}),
          }}
        />
        {cpPanelOpen && (
          <CheckpointPanel
            sessionId={sessionId}
            hasHooks={Boolean(session?.account_id)}
            onClose={() => setCpPanelOpen(false)}
            onOpenDiff={(seq, label) => {
              setCpPanelOpen(false);
              setChangesScope({ kind: "turn", seq });
              setChangesTurnLabel(label);
              setChangesOpen(true);
            }}
          />
        )}
      </div>
      )}
      {linkTip && (
        <div
          className="pas-term-tip"
          style={{ left: linkTip.x + 8, top: linkTip.y }}
          aria-hidden="true"
        >
          {linkTip.text}
        </div>
      )}
      {isExited && activeWorktree ? (
        <WorktreeExitedStrip
          worktree={activeWorktree}
          status={worktreeStatus}
          busyAction={busyAction === "closing" ? "leaving" : busyAction}
          onReopen={() => {
            setBusyAction("reopening");
            void onReopen().finally(() => setBusyAction(null));
          }}
          onLeave={() => {
            setBusyAction("leaving");
            void onRemoveExited().finally(() => setBusyAction(null));
          }}
          onRemoveOnly={() => {
            setBusyAction("removing");
            void onRemoveWorktree(activeWorktree).finally(() =>
              setBusyAction(null),
            );
          }}
          onMergeAndRemove={() => {
            setBusyAction("merging");
            void onMergeAndRemoveWorktree(activeWorktree).finally(() =>
              setBusyAction(null),
            );
          }}
        />
      ) : isExited ? (
        <div
          className="pas-pane-exited-bar"
          role="status"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <SessionStateIndicator session={session} />
          <span className="pas-pane-exited-msg">
            {es.pane.exitedMessage(exitedCode)}
          </span>
          <span className="pas-spacer" />
          <button
            type="button"
            className="pas-btn pas-btn-sm"
            disabled={busyAction !== null}
            onClick={(e) => {
              e.stopPropagation();
              setBusyAction("closing");
              void onRemoveExited().finally(() => setBusyAction(null));
            }}
          >
            {es.pane.closeExited}
          </button>
          <button
            type="button"
            className="pas-btn pas-btn-sm is-primary"
            disabled={busyAction !== null}
            onClick={(e) => {
              e.stopPropagation();
              setBusyAction("reopening");
              if (sshHost) {
                if (sshHost.state.state === "connected" && onOpenSshTerminal) {
                  void onOpenSshTerminal(sshHost.id).finally(() => setBusyAction(null));
                } else if (onConnectSshHost) {
                  onConnectSshHost(sshHost.id);
                  setBusyAction(null);
                } else {
                  setBusyAction(null);
                }
              } else {
                void onReopen().finally(() => setBusyAction(null));
              }
            }}
          >
            {sshHost
              ? sshHost.state.state === "connected"
                ? "Abrir otra terminal"
                : "Reconectar"
              : busyAction === "reopening"
                ? es.pane.reopening
                : es.pane.reopen}
          </button>
        </div>
      ) : null}
    </div>
  );
}
