import type { ITerminalOptions } from "@xterm/xterm";
import type { TerminalCfg } from "../api/pas";

export interface TerminalThemeTokens {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  ansi: readonly string[];
}

const ANSI_NAMES = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;

function luminance(color: string): number {
  const match = /^#([\da-f]{6})$/i.exec(color.trim());
  if (!match) return 0;
  const channels = [0, 2, 4].map((offset) => Number.parseInt(match[1].slice(offset, offset + 2), 16) / 255);
  const linear = channels.map((channel) => channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function effectiveBackground(tokens: TerminalThemeTokens, cfg: TerminalCfg | null): string {
  return cfg?.palette?.background ?? tokens.background;
}

export function buildTerminalOptions(
  tokens: TerminalThemeTokens,
  cfg: TerminalCfg | null,
  { restored }: { restored: boolean },
): ITerminalOptions {
  const palette = cfg?.palette;
  const theme: ITerminalOptions["theme"] = {
    background: effectiveBackground(tokens, cfg),
    foreground: palette?.foreground ?? tokens.foreground,
    cursor: palette?.cursor ?? tokens.cursor,
    cursorAccent: palette?.background ?? tokens.cursorAccent,
    selectionBackground: palette?.selection_background ?? tokens.selectionBackground,
  };
  ANSI_NAMES.forEach((name, index) => {
    theme[name] = palette?.ansi?.[index] ?? tokens.ansi[index];
  });
  const fontFamily = cfg?.font_family ? `${JSON.stringify(cfg.font_family)}, "JetBrains Mono", ui-monospace, monospace` : '"IBM Plex Mono", "JetBrains Mono", ui-monospace, monospace';
  return {
    disableStdin: restored,
    fontFamily,
    fontSize: cfg?.font_size ?? 14,
    lineHeight: cfg?.line_height ?? 1.15,
    fontWeight: "400",
    fontWeightBold: "600",
    cursorStyle: cfg?.cursor_style ?? "bar",
    cursorBlink: cfg?.cursor_blink ?? true,
    scrollback: cfg?.scrollback ?? 5000,
    allowProposedApi: true,
    minimumContrastRatio: luminance(effectiveBackground(tokens, cfg)) > 0.5 ? 4.5 : 1,
    theme,
  };
}
