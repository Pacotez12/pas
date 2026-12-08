// Aceptación 2026-12-07 (terminal nivel Ghostty). Escrita por el orquestador; no se cambia para que pase.
import { describe, expect, it } from "vitest";
import { buildTerminalOptions, type TerminalThemeTokens } from "./terminalOptions";

const ansi = Array.from({ length: 16 }, (_, i) => `#0000${i.toString(16).padStart(2, "0")}`);
const dark: TerminalThemeTokens = {
  background: "#050916", foreground: "#c8c8d2", cursor: "#9fb3c8", cursorAccent: "#050916",
  selectionBackground: "rgba(1,2,3,0.2)", ansi,
};
const light: TerminalThemeTokens = { ...dark, background: "#fcfbf8", foreground: "#1f2430" };

describe("buildTerminalOptions", () => {
  it("sin configuración usa valores tipo Ghostty", () => {
    const o = buildTerminalOptions(dark, null, { restored: false });
    expect(o.fontFamily?.startsWith('"IBM Plex Mono"')).toBe(true);
    expect(o.fontSize).toBe(14);
    expect(o.lineHeight).toBe(1.15);
    expect(o.cursorStyle).toBe("bar");
    expect(o.cursorBlink).toBe(true);
    expect(o.fontWeight).toBe("400");
    expect(o.fontWeightBold).toBe("600");
    expect(o.allowProposedApi).toBe(true); // lo pide el addon de Unicode 11
    expect(o.disableStdin).toBe(false);
  });

  it("la configuración del usuario manda", () => {
    const o = buildTerminalOptions(dark, { font_family: "Fira Code", font_size: 16, line_height: 1.3, cursor_style: "block", cursor_blink: false }, { restored: false });
    expect(o.fontFamily?.startsWith('"Fira Code"')).toBe(true);
    expect(o.fontSize).toBe(16);
    expect(o.lineHeight).toBe(1.3);
    expect(o.cursorStyle).toBe("block");
    expect(o.cursorBlink).toBe(false);
  });

  it("los 16 colores ANSI salen del tema y la paleta importada los pisa", () => {
    const o = buildTerminalOptions(dark, null, { restored: false });
    expect(o.theme?.black).toBe(ansi[0]);
    expect(o.theme?.red).toBe(ansi[1]);
    expect(o.theme?.brightBlack).toBe(ansi[8]);
    expect(o.theme?.brightWhite).toBe(ansi[15]);
    expect(o.theme?.background).toBe(dark.background);
    const p = buildTerminalOptions(dark, { palette: { ansi: { 1: "#123456", 15: "#fefefe" }, background: "#111111" } }, { restored: false });
    expect(p.theme?.red).toBe("#123456");
    expect(p.theme?.brightWhite).toBe("#fefefe");
    expect(p.theme?.green).toBe(ansi[2]);
    expect(p.theme?.background).toBe("#111111");
  });

  it("sobre fondo claro exige contraste mínimo; sobre oscuro no toca los colores", () => {
    expect(buildTerminalOptions(light, null, { restored: false }).minimumContrastRatio).toBe(4.5);
    expect(buildTerminalOptions(dark, null, { restored: false }).minimumContrastRatio).toBe(1);
    const fondoClaroImportado = buildTerminalOptions(dark, { palette: { background: "#ffffff" } }, { restored: false });
    expect(fondoClaroImportado.minimumContrastRatio).toBe(4.5);
  });

  it("una copia restaurada no acepta escritura", () => {
    expect(buildTerminalOptions(dark, null, { restored: true }).disableStdin).toBe(true);
  });
});
