import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GitBranch, UserCircle } from "@phosphor-icons/react";
import { describe, expect, it, vi } from "vitest";
import type { AccountInfo, GitIdentity, SessionInfo } from "../api/pas";
import {
  buildGitMismatchNotice,
  formatGitConfigSource,
  formatTerminalDimensions,
  GitAccount,
  resolveAgentLogoKind,
  resolvePaneHeaderMeta,
  formatSessionAccountLabel,
  terminalToChatLabel,
  formatPaneStateTitle,
  isPaneNarrow,
  PaneMoreActionsMenu,
  SessionPaneHeader,
} from "./SessionPaneHeader";

function makeSession(command: string[]): SessionInfo {
  return {
    id: "s1",
    title: "test",
    cwd: "/tmp/repo",
    command,
    state: { state: "idle" },
    created_at: 1_700_000_000,
    project_id: null,
    account_id: null,
    mode: "terminal",
    worktree: null,
  };
}

describe("SessionPaneHeader helpers", () => {
  it("formatea el title del estado con etiqueta y hora", () => {
    expect(formatPaneStateTitle("idle", 1_000, 61_000)).toBe("Quieto · 20:00");
    expect(formatPaneStateTitle("running", 1_000, 61_000)).toBe("Trabajando · 1m 00s");
  });

  it("considera angosto un panel de menos de 520 px", () => {
    expect(isPaneNarrow(519)).toBe(true);
    expect(isPaneNarrow(520)).toBe(false);
  });

  it("muestra el modelo junto a la cuenta cuando se conoce", () => {
    expect(formatSessionAccountLabel("Trabajo", "Opus 5.5")).toBe("Trabajo · Opus 5.5");
    expect(formatSessionAccountLabel("Trabajo", null)).toBe("Trabajo");
  });
  it("humaniza el origen de git config", () => {
    expect(formatGitConfigSource("file:.git/config user.name Usuario Prueba")).toBe(".git/config del repo");
    expect(formatGitConfigSource("file:/home/test/.gitconfig user.email prueba@example.test")).toBe("~/.gitconfig (global)");
    expect(formatGitConfigSource("file:/home/test/.config/git/cliente.inc user.email prueba@example.test")).toBe("/home/test/.config/git/cliente.inc");
  });
  it("arma el aviso de correo de commits con qué pasó y qué hacer", () => {
    expect(buildGitMismatchNotice("otra@example.test", "usuario-prueba")).toBe(
      "Tus commits salen como otra@example.test, pero la cuenta usuario-prueba no tiene ese correo. Revisá git config y agregá el correo a GitHub si corresponde.",
    );
  });
  it("formatTerminalDimensions usa el signo × entre columnas y filas y agrega agente/versión si existen", () => {
    expect(formatTerminalDimensions(130, 36)).toBe("Terminal 130×36");
    expect(formatTerminalDimensions(130, 36, "agy", "1.5.25")).toBe(
      "Terminal 130×36 · agy 1.5.25",
    );
    expect(formatTerminalDimensions(124, 34, "fake-agent")).toBe(
      "Terminal 124×34 · fake-agent",
    );
  });

  it("resolvePaneHeaderMeta combina proyecto y rama o cae al disponible", () => {
    expect(resolvePaneHeaderMeta("pas", "feat/nueva-ui")).toEqual({
      text: "pas · feat/nueva-ui",
      hasBranch: true,
    });
    expect(resolvePaneHeaderMeta("pas", null)).toEqual({
      text: "pas",
      hasBranch: false,
    });
    expect(resolvePaneHeaderMeta(undefined, "main")).toEqual({
      text: "main",
      hasBranch: true,
    });
    expect(resolvePaneHeaderMeta(undefined, null)).toEqual({
      text: "",
      hasBranch: false,
    });
  });

  it("resolveAgentLogoKind distingue claude/codex/agy (incluyendo ACP) y devuelve command para otros programas", () => {
    expect(resolveAgentLogoKind(makeSession(["/usr/bin/bash"]), undefined)).toBe("command");
    expect(resolveAgentLogoKind(makeSession(["/tmp/target/debug/fake-agent"]), undefined)).toBe("command");
    expect(resolveAgentLogoKind(makeSession(["/usr/local/bin/claude"]), undefined)).toBe("claude");
    expect(resolveAgentLogoKind(makeSession(["/tmp/bin/claude-agent-acp"]), undefined)).toBe("claude");
    expect(resolveAgentLogoKind(makeSession(["codex-acp"]), undefined)).toBe("codex");
    expect(resolveAgentLogoKind(makeSession(["/usr/bin/agy"]), undefined)).toBe("antigravity");
    const acc: AccountInfo = {
      id: "a1",
      agent: "agy",
      name: "Sistema",
      config_dir: "/tmp/agy",
      owned: false,
      created_at: 1,
      hooks_installed: true,
      identity: null,
      color: "#6f9bff",
    };
    expect(resolveAgentLogoKind(makeSession(["/usr/bin/bash"]), acc)).toBe("antigravity");
  });

  it("SessionPaneHeader expone data-testid=session-agent-logo y data-agent", () => {
    const html = renderToStaticMarkup(
      createElement(SessionPaneHeader, {
        agentLogo: "command",
        title: "shell",
        branch: "main",
        state: { state: "idle" },
        stateChangedAt: 1000,
        nowMs: 2000,
        waitingCount: 0,
        onContextMenu: () => {},
      }),
    );
    expect(html).toContain('data-testid="session-agent-logo"');
    expect(html).toContain('data-agent="command"');
  });

  it("expone el menú de más acciones para el encabezado angosto", () => {
    const html = renderToStaticMarkup(createElement(SessionPaneHeader, {
      agentLogo: "command", title: "shell", branch: "main", sessionId: "s1",
      state: { state: "idle" }, stateChangedAt: 1000, nowMs: 2000, waitingCount: 0,
      onContextMenu: () => {}, onOpenQuickTerminal: () => {}, onToggleChanges: () => {},
    }));
    expect(html).toContain('aria-label="Más acciones"');
    expect(html).toContain('data-testid="session-head-more"');
  });

  it("reserva el pase a chat sólo para Claude/Codex con conversación conocida", () => {
    const claude = renderToStaticMarkup(createElement(SessionPaneHeader, {
      agentLogo: "claude", title: "Claude", sessionId: "s1", sessionMode: "terminal",
      branch: null, state: { state: "idle" }, stateChangedAt: 1, nowMs: 2, waitingCount: 0,
      onContextMenu: () => {}, onConvertToChat: async () => {},
    }));
    const agy = renderToStaticMarkup(createElement(SessionPaneHeader, {
      agentLogo: "antigravity", title: "agy", sessionId: "s2", sessionMode: "terminal",
      branch: null, state: { state: "idle" }, stateChangedAt: 1, nowMs: 2, waitingCount: 0,
      onContextMenu: () => {}, onConvertToChat: async () => {},
    }));
    expect(claude).not.toContain('data-testid="pass-to-chat"');
    expect(agy).not.toContain('data-testid="pass-to-chat"');
  });

  it("expone el estado de espera mientras Claude está trabajando", () => {
    const html = renderToStaticMarkup(createElement(SessionPaneHeader, {
      agentLogo: "codex", title: "Codex", sessionId: "s1", sessionMode: "terminal",
      branch: null, state: { state: "running" }, stateChangedAt: 1, nowMs: 2, waitingCount: 0,
      onContextMenu: () => {}, onConvertToChat: async () => {},
    }));
    expect(html).not.toContain("Pasar a chat");
    expect(terminalToChatLabel(true)).toBe("Pasar cuando termine");
  });

  it("muestra la cantidad de archivos cambiados en el botón Cambios cuando es mayor a cero", () => {
    const withChanges = renderToStaticMarkup(createElement(SessionPaneHeader, {
      agentLogo: "claude", title: "Chat", sessionId: "s1", sessionMode: "chat",
      branch: null, state: { state: "idle" }, stateChangedAt: 1, nowMs: 2, waitingCount: 0,
      changesCount: 3,
      onContextMenu: () => {}, onToggleChanges: () => {},
    }));
    expect(withChanges).toContain("pas-header-changes-count");
    expect(withChanges).toMatch(/Cambios[\s\S]*>3</);

    const noChanges = renderToStaticMarkup(createElement(SessionPaneHeader, {
      agentLogo: "claude", title: "Chat", sessionId: "s1", sessionMode: "chat",
      branch: null, state: { state: "idle" }, stateChangedAt: 1, nowMs: 2, waitingCount: 0,
      changesCount: 0,
      onContextMenu: () => {}, onToggleChanges: () => {},
    }));
    expect(noChanges).not.toContain("pas-header-changes-count");
  });

  it("PaneMoreActionsMenu incluye dividir a la derecha, dividir abajo, renombrar y cerrar sesión con atajos", () => {
    const html = renderToStaticMarkup(createElement(PaneMoreActionsMenu, {
      onCloseMenu: vi.fn(),
      onOpenQuickTerminal: vi.fn(),
      onToggleChanges: vi.fn(),
      onSplit: vi.fn(),
      onRename: vi.fn(),
      onCloseSession: vi.fn(),
    }));
    expect(html).toContain("Terminal rápida");
    expect(html).toContain("Cambios");
    expect(html).toContain("Dividir a la derecha");
    expect(html).toContain("Ctrl+Shift+D");
    expect(html).toContain("Dividir abajo");
    expect(html).toContain("Ctrl+Shift+E");
    expect(html).toContain("Renombrar");
    expect(html).toContain("Cerrar sesión");
    expect(html).toContain("Ctrl+W");
  });

  it("el botón Más acciones es visible en ancho normal y los menús animan en 150 ms desde su origen", () => {
    const themeCss = fs.readFileSync(path.resolve(__dirname, "../theme.css"), "utf8");
    const moreBlock = themeCss.match(/\.pas-chat-head-more\s*\{[^}]*\}/)?.[0] ?? "";
    expect(moreBlock).not.toContain("display: none");

    const chatCss = fs.readFileSync(path.resolve(__dirname, "../chat.css"), "utf8");
    expect(chatCss).toContain("transform-origin: top right");
    expect(chatCss).toContain("150ms");
    expect(chatCss).toContain("prefers-reduced-motion: reduce");
  });

  it("usa un ícono de cuenta (no el ícono de rama) cuando dice sin cuenta de git", () => {
    const noAccount: GitIdentity = {
      host: "github.com",
      provider: "none",
      account: null,
      repo: null,
      commit_name: null,
      commit_email: null,
      source: null,
      mismatch: false,
      email_check: "not_checked",
    };
    const html = renderToStaticMarkup(
      createElement(GitAccount, {
        gitIdentity: noAccount,
        accountPinned: false,
        accountVisible: false,
        setAccountHover: vi.fn(),
        setAccountPinned: vi.fn(),
      }),
    );
    const branchPath = renderToStaticMarkup(createElement(GitBranch, { size: 16 })).match(/d="([^"]+)"/)?.[1] ?? "";
    const userPath = renderToStaticMarkup(createElement(UserCircle, { size: 14 })).match(/d="([^"]+)"/)?.[1] ?? "";

    expect(html).toContain("sin cuenta de git");
    expect(html).not.toContain(branchPath);
    expect(html).toContain(userPath);
  });

  it("deja proyecto · rama para el pie (cabecera mínima), acciones de 28px y alinea el padding horizontal con el pie", () => {
    const html = renderToStaticMarkup(
      createElement(SessionPaneHeader, {
        agentLogo: "claude",
        title: "Sesión de prueba",
        projectName: "pas",
        branch: "feat/ui",
        sessionId: "s1",
        state: { state: "running" },
        stateChangedAt: 1000,
        nowMs: 2000,
        waitingCount: 0,
        onContextMenu: () => {},
        onToggleChanges: () => {},
        onSplit: () => {},
      }),
    );

    expect(html).toContain('data-testid="pane-head-meta"');
    expect(html).toContain("pas · feat/ui");

    const chatCss = fs.readFileSync(path.resolve(__dirname, "../chat.css"), "utf8");
    const lastHeadBlock = chatCss.match(/\.pas-pane\s*>\s*\.pas-pane-header\.pas-chat-head,\s*\.pas-pane\s*>\s*\.pas-pane-header\.pas-chat-head\.is-compact[\s\S]*?\{[^}]*\}/)?.[0] ?? "";
    expect(lastHeadBlock).toContain("padding: 0 12px");

    const lastTitleBlock = chatCss.match(/^\.pas-chat-head-title\s*\{[^}]*\}/gm)?.pop() ?? "";
    expect(lastTitleBlock).toContain("font-size: 13px");
    expect(lastTitleBlock).toContain("font-weight: 500");
    expect(lastTitleBlock).toContain("color: var(--tx)");

    // Cabecera mínima (spec aceptacion-cabecera-minima): proyecto y rama se ven en la franja del pie, no en la cabecera.
    const lastMetaBlock = chatCss.match(/^\.pas-chat-head-meta[\s\S]*?\{[^}]*\}/gm)?.pop() ?? "";
    expect(lastMetaBlock).toContain("display: none");

    const lastFooterBlock = chatCss.match(/^\.pas-pane-footer\s*\{[^}]*\}/gm)?.pop() ?? "";
    expect(lastFooterBlock).toContain("padding: 0 12px");
    expect(lastFooterBlock).toContain("height: 26px");
  });

  it("la terminal ocupa el pane con padding interno de 12px y fondo del pane, sin recuadro con radio", () => {
    const themeCss = fs.readFileSync(path.resolve(__dirname, "../theme.css"), "utf8");
    const paneBlock = themeCss.match(/\.pas-terminal-pane\s*\{[^}]*\}/)?.[0] ?? "";
    expect(paneBlock).toContain("padding: 0");

    const hostBlock = themeCss.match(/\.pas-terminal-pane\s+\.pas-terminal-host\s*\{[^}]*\}/)?.[0] ?? "";
    expect(hostBlock).toContain("border-radius: 0");
    expect(hostBlock).toContain("padding: 12px");
    expect(hostBlock).toContain("background: var(--bg)");

    const viewportBlock = themeCss.match(/\.pas-terminal-pane\s+\.xterm-viewport\s*\{[^}]*\}/)?.[0] ?? "";
    expect(viewportBlock).toContain("background-color: var(--bg)");

    const terminalTsx = fs.readFileSync(path.resolve(__dirname, "TerminalPane.tsx"), "utf8");
    expect(terminalTsx).toContain('backgroundToken: "--bg"');
  });

  it("subtítulo del pane sin repetir el proyecto cuando el título ya lo incluye, y cabecera alineada con borde inferior 1px", () => {
    expect(resolvePaneHeaderMeta("tienda-web", "master", "fake-agent · tienda-web")).toEqual({
      text: "master",
      hasBranch: true,
    });
    expect(resolvePaneHeaderMeta("tienda-web", null, "fake-agent · tienda-web")).toEqual({
      text: "",
      hasBranch: false,
    });

    const html = renderToStaticMarkup(
      createElement(SessionPaneHeader, {
        agentLogo: "command",
        title: "fake-agent · tienda-web",
        projectName: "tienda-web",
        branch: "master",
        sessionId: "s1",
        state: { state: "idle" },
        stateChangedAt: 1000,
        nowMs: 2000,
        waitingCount: 0,
        onContextMenu: () => {},
      }),
    );
    const metaMatch = html.match(/data-testid="pane-head-meta"[^>]*>([^<]*)</)?.[1] ?? "";
    expect(metaMatch).toBe("master");
    expect(metaMatch).not.toContain("tienda-web");

    const chatCss = fs.readFileSync(path.resolve(__dirname, "../chat.css"), "utf8");
    const lastHeadBlock = chatCss.match(/\.pas-pane\s*>\s*\.pas-pane-header\.pas-chat-head,\s*\.pas-pane\s*>\s*\.pas-pane-header\.pas-chat-head\.is-compact[\s\S]*?\{[^}]*\}/)?.[0] ?? "";
    expect(lastHeadBlock).toContain("height: 40px"); // cabecera mínima: máximo 40px
    expect(lastHeadBlock).toContain("border-bottom: 1px solid var(--line)");
  });
});
