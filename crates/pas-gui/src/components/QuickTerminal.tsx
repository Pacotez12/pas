import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { ArrowLineDown, Minus, Plus, X } from "@phosphor-icons/react";
import { api, decodeBase64Bytes, encodeUtf8Base64, type QuickInfo, type SessionInfo } from "../api/pas";
import {
  clampBounds,
  loadQuickTerminalSettings,
  placeLabel,
  quickTerminalMode,
  saveQuickTerminalSettings,
} from "../state/quickTerminal";
import {
  APPEARANCE_CHANGED_EVENT,
  readTerminalThemeTokens,
} from "../state/appearance";
import { createResizeScheduler } from "../state/resizeScheduler";
import { buildTerminalOptions } from "../state/terminalOptions";
import { es } from "../i18n/es";
import { InterruptedSessionBand } from "./InterruptedSessionBand";

interface QuickTerminalProps {
  session: SessionInfo;
  quickList: QuickInfo[];
  title: string;
  path: string;
  onHide: () => void;
  onClose: () => Promise<void>;
  onNew: () => Promise<void>;
  onSelect: (sessionId: string) => void;
  onExited?: () => void;
}

export function QuickTerminal({
  session,
  quickList,
  title,
  path,
  onHide,
  onClose,
  onNew,
  onSelect,
}: QuickTerminalProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const dragRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [settings, setSettings] = useState(() => {
    const loaded = loadQuickTerminalSettings();
    if (loaded.bounds.x === 0 && loaded.bounds.y === 0 && typeof window !== "undefined") {
      return {
        ...loaded,
        bounds: {
          ...loaded.bounds,
          x: Math.max(18, window.innerWidth - loaded.bounds.width - 18),
          y: Math.max(18, window.innerHeight - loaded.bounds.height - 18),
        },
      };
    }
    return loaded;
  });

  useEffect(() => {
    saveQuickTerminalSettings(settings);
  }, [settings]);

  useEffect(() => {
    const onResize = () => {
      setSettings((current) => ({
        ...current,
        bounds: clampBounds(current.bounds, {
          width: window.innerWidth,
          height: window.innerHeight,
        }),
      }));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    const panel = hostRef.current?.parentElement;
    if (!panel || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (quickTerminalMode(window.innerWidth) !== "floating") return;
      const rect = panel.getBoundingClientRect();
      setSettings((current) => ({
        ...current,
        bounds: clampBounds({ ...current.bounds, width: rect.width, height: rect.height }, {
          width: window.innerWidth,
          height: window.innerHeight,
        }),
      }));
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);

  function startDrag(event: ReactPointerEvent<HTMLElement>) {
    if ((event.target as HTMLElement).closest("button")) return;
    dragRef.current = {
      x: event.clientX,
      y: event.clientY,
      left: settings.bounds.x,
      top: settings.bounds.y,
    };
    const move = (moveEvent: PointerEvent) => {
      if (!dragRef.current) return;
      setSettings((current) => ({
        ...current,
        bounds: clampBounds({
          ...current.bounds,
          x: dragRef.current!.left + moveEvent.clientX - dragRef.current!.x,
          y: dragRef.current!.top + moveEvent.clientY - dragRef.current!.y,
        }, { width: window.innerWidth, height: window.innerHeight }),
      }));
    };
    const stop = () => {
      dragRef.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop, { once: true });
  }

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const tokenTheme = readTerminalThemeTokens();
    const term = new Terminal(buildTerminalOptions(tokenTheme, null, { restored: Boolean(session.restored) }));
    const unicode11 = new Unicode11Addon();
    term.loadAddon(unicode11);
    term.unicode.activeVersion = "11";
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    fit.fit();
    termRef.current = term;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => term.focus());

    const onData = term.onData((data) => {
      void api.sessionInput(session.id, encodeUtf8Base64(data));
    });
    let disposeOutput: (() => void) | undefined;
    void api.sessionSnapshot(session.id).then((snapshot) => {
      term.write(decodeBase64Bytes(snapshot.data_b64));
      void api.subscribe(session.id);
    }).catch(() => {
      term.write("\r\nLa terminal terminó. Abrí otra para continuar.\r\n");
    });
    void api.onOutput((event) => {
      if (event.id === session.id) term.write(decodeBase64Bytes(event.data_b64));
    }).then((unlisten) => { disposeOutput = unlisten; });

    const resizeScheduler = createResizeScheduler({
      fit: () => { try { fit.fit(); } catch { return null; } return { cols: term.cols, rows: term.rows }; },
      send: (cols, rows) => void api.sessionResize(session.id, cols, rows).catch(() => {}),
      delayMs: 50,
    });
    const resize = () => resizeScheduler.schedule();
    const syncTheme = () => {
      const tokenTheme = readTerminalThemeTokens();
      Object.assign(term.options, buildTerminalOptions(tokenTheme, null, { restored: Boolean(session.restored) }));
    };
    window.addEventListener(APPEARANCE_CHANGED_EVENT, syncTheme);
    window.addEventListener("resize", resize);
    return () => {
      disposeOutput?.();
      onData.dispose();
      window.removeEventListener(APPEARANCE_CHANGED_EVENT, syncTheme);
      window.removeEventListener("resize", resize);
      resizeScheduler.dispose();
      void api.unsubscribe(session.id);
      term.dispose();
      termRef.current = null;
      previousFocusRef.current?.focus();
    };
  }, [session.id, session.restored]);

  const current = quickList.find((item) => item.session_id === session.id);
  const place = current?.place ?? session.place ?? {
    project_id: session.project_id ?? "",
    worktree_id: session.worktree?.id ?? null,
    index: session.worktree?.place_index ?? 0,
  };

  return (
    <section
      className={`pas-quick-terminal is-${settings.mode === "floating" && quickTerminalMode(window.innerWidth) === "floating" ? "floating" : "docked"}`}
      style={settings.mode === "floating" && quickTerminalMode(window.innerWidth) === "floating" ? {
        left: settings.bounds.x,
        top: settings.bounds.y,
        width: settings.bounds.width,
        height: settings.bounds.height,
        right: "auto",
        bottom: "auto",
      } : undefined}
      aria-label={`Terminal rápida de ${placeLabel(place)}`}
    >
      <header className="pas-quick-terminal-header" onPointerDown={startDrag}>
        <span className="pas-place-badge">{placeLabel(place, current?.ordinal ?? 1)}</span>
        <strong>Terminal de &quot;{title}&quot;</strong>
        <span className="pas-quick-terminal-path">{path}</span>
        <button type="button" className="pas-icon-button" aria-label={settings.mode === "floating" ? "Acoplar abajo" : "Volver a ventana flotante"} title={settings.mode === "floating" ? "Acoplar abajo" : "Volver a ventana flotante"} onClick={() => setSettings((current) => ({ ...current, mode: current.mode === "floating" ? "docked" : "floating" }))}>
          <ArrowLineDown size={16} />
        </button>
        <button type="button" className="pas-icon-button" aria-label="Esconder terminal rápida" onClick={onHide}>
          <Minus size={16} />
        </button>
        <button type="button" className="pas-icon-button" aria-label="Cerrar terminal rápida" onClick={() => void onClose()}>
          <X size={16} />
        </button>
      </header>
      <div className="pas-quick-terminal-tabs" role="tablist" aria-label="Terminales rápidas de esta carpeta">
        {quickList.filter((item) => item.place.project_id === place.project_id && item.place.worktree_id === place.worktree_id).map((item) => (
          <button key={item.session_id} type="button" role="tab" aria-selected={item.session_id === session.id} className={item.session_id === session.id ? "is-active" : ""} onClick={() => onSelect(item.session_id)}>
            <span className={item.has_child ? "pas-quick-dot is-running" : "pas-quick-dot"} />
            {placeLabel(item.place, item.ordinal)}
          </button>
        ))}
        <button type="button" className="pas-quick-tab-add" onClick={() => void onNew()}>
          <Plus size={16} /> Otra en esta carpeta
        </button>
      </div>
      <div ref={hostRef} className="pas-quick-terminal-screen">
        {session.restored && (
          <InterruptedSessionBand
            historyTruncated={session.history_truncated}
            actionLabel={es.pane.openAgain}
            onAction={() => void onNew()}
          />
        )}
        {current?.state?.state === "exited" && (
          <div className="pas-quick-terminal-ended">
            La terminal terminó. <button type="button" onClick={() => void onNew()}>Abrir otra</button>
          </div>
        )}
      </div>
    </section>
  );
}
