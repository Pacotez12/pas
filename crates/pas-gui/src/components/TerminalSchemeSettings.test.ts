import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { es } from "../i18n/es";
import { DEFAULT_APPEARANCE } from "../state/appearance";
import { AppearanceSettings } from "./AppearanceSettings";

describe("Ajustes · Apariencia · Terminal independiente", () => {
  it("muestra la fila Terminal con las tres opciones y el texto de ayuda en i18n", () => {
    const appCopy = es.appearance as Record<string, unknown>;
    expect(appCopy.terminalSchemeTitle).toBe("Terminal");
    expect(appCopy.terminalSchemeDesc).toBe("Cambia solo los colores de las terminales.");
    expect(appCopy.terminalSchemes).toEqual({
      app: "Como la app",
      claro: "Clara",
      oscuro: "Oscura",
    });

    const html = renderToStaticMarkup(createElement(AppearanceSettings));
    expect(html).toContain("Terminal");
    expect(html).toContain("Cambia solo los colores de las terminales.");
    expect(html).toContain("Como la app");
    expect(html).toContain("Clara");
    expect(html).toContain("Oscura");
    expect(html).toMatch(/role="radiogroup"[^>]*aria-label="Terminal"/);
    expect(html).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>Como la app/);

    const darkHtml = renderToStaticMarkup(
      createElement(AppearanceSettings, {
        initialSettings: { ...DEFAULT_APPEARANCE, terminal_scheme: "oscuro" } as typeof DEFAULT_APPEARANCE,
      }),
    );
    expect(darkHtml).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>Oscura/);
  });

  it("QuickTerminal actualiza toda la paleta (incluidos ANSI) con buildTerminalOptions al recibir cambio de apariencia", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "QuickTerminal.tsx"), "utf8");
    const syncBody = src.match(/const syncTheme = \(\) => \{([\s\S]*?)\};/)?.[1] ?? "";
    expect(syncBody).toContain("readTerminalThemeTokens()");
    expect(syncBody).toContain("buildTerminalOptions(");
  });
});
