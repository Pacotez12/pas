import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ContextMenu, clampMenuPosition, nextEnabledMenuIndex, firstEnabledMenuIndex, lastEnabledMenuIndex, type ContextMenuEntry } from "./ContextMenu";
import {
  TERMINAL_MODE_RESET_SEQUENCE,
  buildTerminalContextMenuEntries,
  clearTerminalSession,
  extractTerminalContextLines,
  formatTerminalContext,
  terminalCursorClientPoint,
  terminalShortcutAction,
} from "../state/terminalContextMenu";
import { es } from "../i18n/es";

function makeBuffer(lines: string[]) {
  return {
    length: lines.length,
    getLine(index: number) {
      const text = lines[index];
      if (text === undefined) return undefined;
      return {
        translateToString(trimRight?: boolean) {
          return trimRight ? text.replace(/\s+$/u, "") : text;
        },
      };
    },
  };
}

describe("menú contextual de la terminal · Copiar contexto", () => {
  it("toma las últimas 200 líneas, quita líneas vacías al final y formatea con proyecto y carpeta", () => {
    const raw = Array.from({ length: 240 }, (_, i) => `linea ${i + 1}`);
    raw.push("", "   ", "\t");
    const lines = extractTerminalContextLines(makeBuffer(raw), 200);

    expect(lines).toHaveLength(200);
    expect(lines[0]).toBe("linea 41");
    expect(lines[199]).toBe("linea 240");

    const text = formatTerminalContext({
      title: "Parser Itaú",
      project: "pockt",
      folder: "~/Proyectos/pockt",
      lines,
    });

    const outLines = text.split("\n");
    expect(outLines[0]).toBe('Terminal "Parser Itaú" · pockt · ~/Proyectos/pockt');
    expect(outLines[1]).toBe("```");
    expect(outLines[2]).toBe("linea 41");
    expect(outLines[201]).toBe("linea 240");
    expect(outLines[202]).toBe("```");
  });

  it("toma todas las líneas disponibles cuando hay menos de 200 y conserva vacías intermedias", () => {
    const raw = ["$ git status", "", "M src/main.rs", "", ""];
    const lines = extractTerminalContextLines(makeBuffer(raw), 200);

    expect(lines).toEqual(["$ git status", "", "M src/main.rs"]);
  });

  it("omite proyecto o carpeta cuando faltan", () => {
    expect(
      formatTerminalContext({
        title: "bash",
        project: "",
        folder: "/tmp/demo",
        lines: ["ok"],
      }),
    ).toBe('Terminal "bash" · /tmp/demo\n```\nok\n```');

    expect(
      formatTerminalContext({
        title: "bash",
        project: null,
        folder: "",
        lines: ["ok"],
      }),
    ).toBe('Terminal "bash"\n```\nok\n```');
  });

  it("formatea el aviso con N real y singular para 1 línea", () => {
    expect(es.terminalMenu.copiedContextToast(200)).toBe(
      "Copiadas las últimas 200 líneas, listas para pegarle a un agente.",
    );
    expect(es.terminalMenu.copiedContextToast(1)).toBe(
      "Copiada la última línea, lista para pegarle a un agente.",
    );
  });
});

describe("menú contextual de la terminal · ítems, orden y estado de Copiar", () => {
  it("la acción Limpiar pantalla llama al RPC de pasd y después limpia xterm", async () => {
    const onClear = vi.fn(async () => {});
    const clearTerminal = vi.fn();
    await clearTerminalSession({ clearScrollback: onClear, clearTerminal, focus: vi.fn() });
    expect(onClear).toHaveBeenCalledOnce();
    expect(clearTerminal).toHaveBeenCalledOnce();
  });

  it("renderiza los 7 ítems con sus separadores y deshabilita Copiar cuando no hay selección", () => {
    const entries = buildTerminalContextMenuEntries({
      hasSelection: false,
      onCopy: vi.fn(),
      onPaste: vi.fn(),
      onSelectAll: vi.fn(),
      onCopyContext: vi.fn(),
      onFind: vi.fn(),
      onClear: vi.fn(),
      onReset: vi.fn(),
    });

    const html = renderToStaticMarkup(
      createElement(ContextMenu, {
        anchor: { x: 100, y: 80 },
        entries,
        ariaLabel: es.terminalMenu.ariaLabel,
        onClose: vi.fn(),
      }),
    );

    const labels = [...html.matchAll(/role="menuitem"[^>]*>[\s\S]*?<span>([^<]+)<\/span>/g)].map(
      (m) => m[1],
    );
    expect(labels).toEqual([
      "Copiar",
      "Pegar",
      "Seleccionar todo",
      "Copiar contexto",
      "Buscar",
      "Limpiar pantalla",
      "Reiniciar terminal",
    ]);

    const seps = html.match(/class="pas-menu-sep"/g) ?? [];
    expect(seps).toHaveLength(2);

    const buttons = html.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
    const copyBtn = buttons.find((b) => b.includes("<span>Copiar</span>")) ?? "";
    expect(copyBtn).toContain("disabled");
    expect(copyBtn).toContain("Ctrl+Shift+C");

    const pasteBtn = buttons.find((b) => b.includes("<span>Pegar</span>")) ?? "";
    expect(pasteBtn).not.toContain("disabled");
    expect(pasteBtn).toContain("Ctrl+Shift+V");

    const findBtn = buttons.find((b) => b.includes("<span>Buscar</span>")) ?? "";
    expect(findBtn).toContain("Ctrl+F");
  });

  it("habilita Copiar cuando hay selección", () => {
    const entries = buildTerminalContextMenuEntries({
      hasSelection: true,
      onCopy: vi.fn(),
      onPaste: vi.fn(),
      onSelectAll: vi.fn(),
      onCopyContext: vi.fn(),
      onFind: vi.fn(),
      onClear: vi.fn(),
      onReset: vi.fn(),
    });

    const html = renderToStaticMarkup(
      createElement(ContextMenu, {
        anchor: { x: 100, y: 80 },
        entries,
        ariaLabel: es.terminalMenu.ariaLabel,
        onClose: vi.fn(),
      }),
    );

    const buttons = html.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
    const copyBtn = buttons.find((b) => b.includes("<span>Copiar</span>")) ?? "";
    expect(copyBtn).not.toContain("disabled");
  });
});

describe("menú contextual de la terminal · secuencia de Reiniciar terminal", () => {
  it("apaga mouse tracking, bracketed paste, application cursor keys, kitty keyboard y modifyOtherKeys sin limpiar pantalla", () => {
    for (const seq of [
      "\x1b[?1000l",
      "\x1b[?1002l",
      "\x1b[?1003l",
      "\x1b[?1006l",
      "\x1b[?1015l",
      "\x1b[?2004l",
      "\x1b[?1l",
      "\x1b[>4;0m",
    ]) {
      expect(TERMINAL_MODE_RESET_SEQUENCE).toContain(seq);
    }

    const kittyPops = TERMINAL_MODE_RESET_SEQUENCE.match(/\x1b\[<u/g) ?? [];
    expect(kittyPops.length).toBeGreaterThanOrEqual(4);

    expect(TERMINAL_MODE_RESET_SEQUENCE).not.toContain("\x1b[2J");
    expect(TERMINAL_MODE_RESET_SEQUENCE).not.toContain("\x1b[3J");
    expect(TERMINAL_MODE_RESET_SEQUENCE).not.toContain("\x1bc");
  });
});

describe("menú contextual de la terminal · posicionamiento y navegación con teclado", () => {
  it("corre el menú hacia adentro cerca de los bordes usando el tamaño real", () => {
    expect(
      clampMenuPosition(
        { x: 1240, y: 760 },
        { width: 250, height: 240 },
        { width: 1280, height: 800 },
      ),
    ).toEqual({ left: 1022, top: 552 });

    expect(
      clampMenuPosition(
        { x: 2, y: 1 },
        { width: 250, height: 240 },
        { width: 1280, height: 800 },
      ),
    ).toEqual({ left: 8, top: 8 });

    expect(
      clampMenuPosition(
        { x: 200, y: 150 },
        { width: 250, height: 240 },
        { width: 1280, height: 800 },
      ),
    ).toEqual({ left: 200, top: 150 });
  });

  it("calcula el punto en pantalla del cursor de texto para Shift+F10 y tecla Menú", () => {
    const pt = terminalCursorClientPoint(
      { buffer: { active: { cursorX: 10, cursorY: 4 } }, cols: 80, rows: 24 },
      { left: 100, top: 50, width: 800, height: 480 },
    );
    expect(pt).toEqual({ x: 205, y: 150 });
  });

  it("saltea ítems deshabilitados y separadores al recorrer con flechas", () => {
    const entries: ContextMenuEntry[] = [
      { kind: "item", id: "copy", label: "Copiar", disabled: true, onSelect: vi.fn() },
      { kind: "item", id: "paste", label: "Pegar", onSelect: vi.fn() },
      { kind: "separator" },
      { kind: "item", id: "find", label: "Buscar", onSelect: vi.fn() },
    ];

    expect(firstEnabledMenuIndex(entries)).toBe(1);
    expect(lastEnabledMenuIndex(entries)).toBe(3);
    expect(nextEnabledMenuIndex(entries, -1, 1)).toBe(1);
    expect(nextEnabledMenuIndex(entries, -1, -1)).toBe(3);
    expect(nextEnabledMenuIndex(entries, 1, 1)).toBe(3);
    expect(nextEnabledMenuIndex(entries, 3, 1)).toBe(1);
    expect(nextEnabledMenuIndex(entries, 1, -1)).toBe(3);
  });

  it("reconoce Shift+F10, tecla Menú, Ctrl+Shift+C/V y Ctrl+F sin capturar Ctrl+C", () => {
    const base = { type: "keydown", altKey: false, metaKey: false };
    expect(terminalShortcutAction({ ...base, ctrlKey: true, shiftKey: true, key: "C" })).toBe("copy");
    expect(terminalShortcutAction({ ...base, ctrlKey: true, shiftKey: true, key: "V" })).toBe("paste");
    expect(terminalShortcutAction({ ...base, ctrlKey: true, shiftKey: false, key: "f" })).toBe("find");
    expect(terminalShortcutAction({ ...base, ctrlKey: false, shiftKey: true, key: "F10" })).toBe("context-menu");
    expect(terminalShortcutAction({ ...base, ctrlKey: false, shiftKey: false, key: "ContextMenu" })).toBe("context-menu");
    expect(terminalShortcutAction({ ...base, ctrlKey: true, shiftKey: false, key: "c" })).toBeNull();
  });
});

describe("TerminalPane · Ctrl+F usa FindBar y no window.prompt", () => {
  it("reemplaza window.prompt por FindBar en TerminalPane.tsx", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "TerminalPane.tsx"), "utf8");
    expect(src).not.toContain("window.prompt");
    expect(src).toContain("<FindBar");
    expect(src).toContain("TERMINAL_MODE_RESET_SEQUENCE");
  });
});
