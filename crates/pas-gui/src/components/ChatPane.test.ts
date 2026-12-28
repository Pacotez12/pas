import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  canUndoTurnCheckpoint,
  formatAgentLabel,
  resolveFeedScrollAction,
  resumeAndSendChatPrompt,
  TaskCard,
  ToolRow,
} from "./ChatPane";
import { es } from "../i18n/es";

describe("etiqueta del agente en el composer", () => {
  it("prefiere el modelo conocido y conserva la cuenta", () => {
    const session = { command: ["claude"], model: "Opus 5.5" } as never;
    const account = { agent: "claude", name: "Trabajo" } as never;
    expect(formatAgentLabel(session, account)).toBe("Opus 5.5 · Trabajo");
  });
});

describe("retomar chat interrumpido al enviar", () => {
  it("retoma primero y entrega el mensaje a la sesión nueva sin enviarlo a la vieja", async () => {
    const calls: string[] = [];
    const onResumeInterrupted = vi.fn(async () => {
      calls.push("resume");
      return "new-session-id";
    });
    const sendPrompt = vi.fn(async (targetId: string, text: string) => {
      calls.push(`prompt:${targetId}:${text}`);
    });
    const onClearOldDraft = vi.fn(() => {
      calls.push("clear");
    });

    const ok = await resumeAndSendChatPrompt({
      text: "segundo mensaje",
      onResumeInterrupted,
      sendPrompt,
      onClearOldDraft,
    });

    expect(ok).toBe(true);
    expect(calls).toEqual([
      "resume",
      "clear",
      "prompt:new-session-id:segundo mensaje",
    ]);
  });

  it("no envía el mensaje ni limpia el borrador si falla retomar", async () => {
    const sendPrompt = vi.fn();
    const onClearOldDraft = vi.fn();

    const ok = await resumeAndSendChatPrompt({
      text: "segundo mensaje",
      onResumeInterrupted: async () => undefined,
      sendPrompt,
      onClearOldDraft,
    });

    expect(ok).toBe(false);
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(onClearOldDraft).not.toHaveBeenCalled();
    expect(es.chat.resumingConversation).toBe("Retomando la conversación…");
  });
});

describe("deshacer turno", () => {
  it("solo lo habilita para un checkpoint listo con archivos y turno terminado", () => {
    expect(canUndoTurnCheckpoint(undefined, false)).toBe(false);
    expect(canUndoTurnCheckpoint({ state: "ready", files: 0 } as never, false)).toBe(false);
    expect(canUndoTurnCheckpoint({ state: "ready", files: 1 } as never, true)).toBe(false);
    expect(canUndoTurnCheckpoint({ state: "ready", files: 1 } as never, false)).toBe(true);
  });
});

describe("fila de herramienta auto-revisada", () => {
  it("muestra Revisado por agy cuando autoReviewed es true y lo omite cuando no está", () => {
    const htmlAuto = renderToStaticMarkup(
      createElement(ToolRow, {
        item: {
          kind: "tool",
          key: "t-auto",
          id: "call_1",
          title: "Corrió ls",
          status: "completed",
          autoReviewed: true,
        },
        onOpenFile: vi.fn(),
        onOpenUrl: vi.fn(),
      }),
    );
    expect(htmlAuto).toContain("Revisado por agy");
    expect(htmlAuto).toContain("pas-chat-tool-reviewed");

    const htmlPlain = renderToStaticMarkup(
      createElement(ToolRow, {
        item: {
          kind: "tool",
          key: "t-plain",
          id: "call_2",
          title: "Editó hola.txt",
          status: "completed",
        },
        onOpenFile: vi.fn(),
        onOpenUrl: vi.fn(),
      }),
    );
    expect(htmlPlain).not.toContain("Revisado por agy");
    expect(htmlPlain).not.toContain("pas-chat-tool-reviewed");
  });
});

describe("item 1 · auto-scroll ante permiso pendiente y padding del feed", () => {
  it("hace scroll al fondo cuando llega un permiso pendiente nuevo aunque no estuviera anclado abajo", () => {
    expect(
      resolveFeedScrollAction({
        wasPinned: false,
        timelineChanged: true,
        handoffsChanged: false,
        becameVisible: false,
        newPendingPermissionId: "perm-1",
      }),
    ).toEqual({ shouldScroll: true, nextPinned: true });

    expect(
      resolveFeedScrollAction({
        wasPinned: true,
        timelineChanged: true,
        handoffsChanged: false,
        becameVisible: false,
        newPendingPermissionId: null,
      }),
    ).toEqual({ shouldScroll: true, nextPinned: true });

    expect(
      resolveFeedScrollAction({
        wasPinned: false,
        timelineChanged: true,
        handoffsChanged: false,
        becameVisible: false,
        newPendingPermissionId: null,
      }),
    ).toEqual({ shouldScroll: false, nextPinned: false });

    expect(
      resolveFeedScrollAction({
        wasPinned: true,
        timelineChanged: false,
        handoffsChanged: false,
        becameVisible: true,
        newPendingPermissionId: null,
      }),
    ).toEqual({ shouldScroll: true, nextPinned: true });
  });

  it("mantiene .pas-chat-feed sobre el compositor y con padding inferior para no tapar la última tarjeta", () => {
    const chatCss = fs.readFileSync(path.resolve(__dirname, "../chat.css"), "utf8");
    const chatPane = fs.readFileSync(path.resolve(__dirname, "ChatPane.tsx"), "utf8");

    const feedBlock = chatCss.match(/\.pas-chat-pane\s+\.pas-chat-feed\s*\{[^}]*\}/)?.[0] ?? "";
    expect(feedBlock).toMatch(/padding:\s*\d+px\s+\d+px\s+(\d+)px/);
    const padBottom = Number(feedBlock.match(/padding:\s*\d+px\s+\d+px\s+(\d+)px/)?.[1] ?? 0);
    expect(padBottom).toBeGreaterThanOrEqual(16);

    // El compositor vive en flujo flex:none debajo de .pas-chat-feed-wrap (flex:1) y se observa resize.
    const compBlock = chatCss.match(/\.pas-chat-pane\s+\.pas-chat-composer\s*\{[^}]*\}/)?.[0] ?? "";
    expect(compBlock).toContain("flex: none");
    expect(chatPane).toContain("ResizeObserver");
  });
});

describe("item 2 · título de permiso con color 'te necesita' y contraste AA en todos los temas", () => {
  function luminance(hex: string): number {
    const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
    if (!m) throw new Error(`Hex inválido: ${hex}`);
    const n = Number.parseInt(m[1], 16);
    const lin = (c: number) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  }

  function contrastRatio(a: string, b: string): number {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  }

  function themeTokens(themeCss: string, selector: string): Record<string, string> {
    const idx = themeCss.indexOf(selector);
    const open = themeCss.indexOf("{", idx);
    const close = themeCss.indexOf("\n}", open);
    const body = themeCss.slice(open + 1, close);
    const out: Record<string, string> = {};
    for (const m of body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
    return out;
  }

  it("usa var(--need) sin naranja lavado (#f3d2ad) ni rosa fijo (#e28aa9) y alcanza >= 4.5:1 sobre --bg y --surf", () => {
    const themeCss = fs.readFileSync(path.resolve(__dirname, "../theme.css"), "utf8");
    const chatCss = fs.readFileSync(path.resolve(__dirname, "../chat.css"), "utf8");

    expect(themeCss).not.toContain("#f3d2ad");
    expect(chatCss).not.toContain("#e28aa9");
    expect(chatCss).toMatch(/\.pas-chat-perm-title\s*\{[^}]*color:\s*var\(--need\)/s);
    expect(chatCss).toMatch(/\.pas-perm-hand\s*\{[^}]*color:\s*var\(--need\)/s);

    const root = themeTokens(themeCss, ":root {");
    const themes = {
      noche: root,
      grafito: { ...root, ...themeTokens(themeCss, ':root[data-theme="grafito"]') },
      claro: { ...root, ...themeTokens(themeCss, ':root[data-theme="claro"]') },
      "alto-contraste": { ...root, ...themeTokens(themeCss, ':root[data-theme="alto-contraste"]') },
    };

    for (const [name, tok] of Object.entries(themes)) {
      expect(contrastRatio(tok.need, tok.bg), `${name} --need sobre --bg`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(tok.need, tok.surf), `${name} --need sobre --surf`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("item 4 · herramientas consecutivas agrupadas en lista compacta de 28px", () => {
  it("agrupa herramientas consecutivas en un solo contenedor con borde y deja el diff como su propia fila", () => {
    const html = renderToStaticMarkup(
      createElement(TaskCard, {
        turn: {
          index: 1,
          items: [
            { kind: "tool", key: "t1", id: "call_1", title: "Leer lib/categorias.dart", status: "completed" },
            { kind: "tool", key: "t2", id: "call_2", title: "Buscar usos de Categoria", status: "completed" },
            { kind: "diff", key: "d1", path: "lib/categorias.dart", unified: "@@\n-a\n+b\n+c\n", additions: 2, deletions: 1 },
          ],
          tools: [
            { kind: "tool", key: "t1", id: "call_1", title: "Leer lib/categorias.dart", status: "completed" },
            { kind: "tool", key: "t2", id: "call_2", title: "Buscar usos de Categoria", status: "completed" },
          ],
          diffs: [
            { kind: "diff", key: "d1", path: "lib/categorias.dart", unified: "@@\n-a\n+b\n+c\n", additions: 2, deletions: 1 },
          ],
          text: [],
          visuals: [],
          errors: [],
          permissions: [],
        },
        isTurnRunning: false,
        turnClock: "4 s",
        workOpen: true,
        onOpenFile: vi.fn(),
        onOpenUrl: vi.fn(),
      }),
    );

    const groups = html.match(/class="pas-chat-tools-group"/g) ?? [];
    expect(groups).toHaveLength(1);
    const plainText = html.replace(/<[^>]+>/g, "");
    expect(plainText).toContain("Leer lib/categorias.dart");
    expect(plainText).toContain("Buscar usos de Categoria");
    expect(html).toContain("pas-chat-tool-status");
    expect(html).toContain("pas-chat-file-row");
    // El diff no está dentro de pas-chat-tools-group
    const groupStart = html.indexOf('class="pas-chat-tools-group"');
    const fileRowStart = html.indexOf('class="pas-chat-file-row"');
    expect(fileRowStart).toBeGreaterThan(groupStart);
    const betweenText = html.slice(groupStart, fileRowStart).replace(/<[^>]+>/g, "");
    expect(betweenText).toContain("Leer lib/categorias.dart");
    expect(betweenText).toContain("Buscar usos de Categoria");

    // Cada fila tiene ícono de herramienta y estado a la derecha
    expect(html).toMatch(/class="pas-chat-tool-icon"/);
    expect(html).toContain(`>${es.chat.toolStatus.completed}<`);

    const chatCss = fs.readFileSync(path.resolve(__dirname, "../chat.css"), "utf8");
    expect(chatCss).toMatch(/\.pas-chat-tools-group\s*\{[^}]*border:\s*1px solid var\(--line\)[^}]*border-radius:\s*8px/s);
    expect(chatCss).toMatch(/\.pas-chat-pane\s+\.pas-chat-tool,\s*\.pas-chat-pane\s+\.pas-chat-file-row\s*\{[^}]*min-height:\s*28px/s);
    expect(chatCss).toMatch(/\.pas-chat-pane\s+\.pas-chat-tools-group\s+\.pas-chat-tool\s*\{[^}]*border:\s*0/s);
    expect(chatCss).toMatch(/\.pas-chat-pane\s+\.pas-chat-tools-group\s+\.pas-chat-tool\s*\+\s*\.pas-chat-tool\s*\{[^}]*border-top:\s*1px solid var\(--line\)/s);
  });
});
