import { createElement } from "react";
import {
  ArrowCounterClockwise,
  ClipboardText,
  Copy,
  Eraser,
  MagnifyingGlass,
  SelectionAll,
  TextAa,
} from "@phosphor-icons/react";
import type { ContextMenuEntry } from "../components/ContextMenu";
import { es } from "../i18n/es";

export const TERMINAL_MODE_RESET_SEQUENCE =
  "\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1015l" +
  "\x1b[?2004l" +
  "\x1b[?1l" +
  "\x1b[<u".repeat(8) +
  "\x1b[>4;0m";

export interface TerminalBufferLineLike {
  translateToString(trimRight?: boolean): string;
}

export interface TerminalBufferLike {
  length: number;
  getLine(index: number): TerminalBufferLineLike | undefined;
}

export async function clearTerminalSession({
  clearScrollback,
  clearTerminal,
  focus,
}: {
  clearScrollback: () => Promise<void>;
  clearTerminal: () => void;
  focus: () => void;
}): Promise<void> {
  clearTerminal();
  focus();
  await clearScrollback();
}

export function extractTerminalContextLines(
  buffer: TerminalBufferLike,
  maxLines = 200,
): string[] {
  const lines: string[] = [];
  for (let i = 0; i < buffer.length; i += 1) {
    const line = buffer.getLine(i);
    if (line) {
      lines.push(line.translateToString(true));
    }
  }
  while (lines.length > 0 && lines[lines.length - 1].trim().length === 0) {
    lines.pop();
  }
  if (maxLines <= 0) return [];
  return lines.slice(-maxLines);
}

export function formatTerminalContext({
  title,
  project,
  folder,
  lines,
}: {
  title: string;
  project?: string | null;
  folder?: string | null;
  lines: readonly string[];
}): string {
  const parts = [`Terminal "${title}"`];
  const cleanProject = project?.trim();
  const cleanFolder = folder?.trim();
  if (cleanProject) parts.push(cleanProject);
  if (cleanFolder) parts.push(cleanFolder);
  return [parts.join(" · "), "```", ...lines, "```"].join("\n");
}

export function terminalCursorClientPoint(
  term: {
    buffer: { active: { cursorX: number; cursorY: number } };
    cols: number;
    rows: number;
  },
  rect: { left: number; top: number; width: number; height: number },
): { x: number; y: number } {
  const cols = Math.max(1, term.cols);
  const rows = Math.max(1, term.rows);
  const cellWidth = rect.width / cols;
  const cellHeight = rect.height / rows;
  return {
    x: rect.left + (term.buffer.active.cursorX + 0.5) * cellWidth,
    y: rect.top + (term.buffer.active.cursorY + 1) * cellHeight,
  };
}

export type TerminalShortcutAction = "copy" | "paste" | "find" | "context-menu";

export function terminalShortcutAction(ev: {
  type: string;
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}): TerminalShortcutAction | null {
  if (ev.type !== "keydown") return null;
  if (ev.ctrlKey && ev.shiftKey && !ev.altKey && !ev.metaKey) {
    const key = ev.key.toLowerCase();
    if (key === "c") return "copy";
    if (key === "v") return "paste";
  }
  if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey) {
    if (ev.key.toLowerCase() === "f") return "find";
  }
  if (!ev.ctrlKey && !ev.altKey && !ev.metaKey) {
    if ((ev.shiftKey && ev.key === "F10") || ev.key === "ContextMenu") {
      return "context-menu";
    }
  }
  return null;
}

export function buildTerminalContextMenuEntries({
  hasSelection,
  onCopy,
  onPaste,
  onSelectAll,
  onCopyContext,
  onFind,
  onClear,
  onReset,
}: {
  hasSelection: boolean;
  onCopy: () => void;
  onPaste: () => void;
  onSelectAll: () => void;
  onCopyContext: () => void;
  onFind: () => void;
  onClear: () => void;
  onReset: () => void;
}): ContextMenuEntry[] {
  const icon = (Icon: typeof Copy) =>
    createElement(Icon, { size: 16, className: "pas-menu-ico", "aria-hidden": true });

  return [
    {
      kind: "item",
      id: "copy",
      label: es.terminalMenu.copy,
      icon: icon(Copy),
      shortcut: es.terminalMenu.copyShortcut,
      disabled: !hasSelection,
      onSelect: onCopy,
    },
    {
      kind: "item",
      id: "paste",
      label: es.terminalMenu.paste,
      icon: icon(ClipboardText),
      shortcut: es.terminalMenu.pasteShortcut,
      onSelect: onPaste,
    },
    {
      kind: "item",
      id: "select-all",
      label: es.terminalMenu.selectAll,
      icon: icon(SelectionAll),
      onSelect: onSelectAll,
    },
    { kind: "separator" },
    {
      kind: "item",
      id: "copy-context",
      label: es.terminalMenu.copyContext,
      icon: icon(TextAa),
      onSelect: onCopyContext,
    },
    {
      kind: "item",
      id: "find",
      label: es.terminalMenu.find,
      icon: icon(MagnifyingGlass),
      shortcut: es.terminalMenu.findShortcut,
      onSelect: onFind,
    },
    { kind: "separator" },
    {
      kind: "item",
      id: "clear",
      label: es.terminalMenu.clearScreen,
      icon: icon(Eraser),
      onSelect: onClear,
    },
    {
      kind: "item",
      id: "reset",
      label: es.terminalMenu.resetTerminal,
      icon: icon(ArrowCounterClockwise),
      onSelect: onReset,
    },
  ];
}
