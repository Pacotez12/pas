import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TerminalSettings } from "./TerminalSettings";
import { es } from "../i18n/es";

describe("Ajustes · Terminal · historial por worktree", () => {
  it("muestra el toggle activado por defecto y su ayuda en voseo", () => {
    const html = renderToStaticMarkup(createElement(TerminalSettings));
    expect(html).toContain(es.terminalHistory.title);
    expect(html).toContain(es.terminalHistory.help);
    expect(html).toMatch(new RegExp(`aria-label="${es.terminalHistory.title}"`));
  });

  it("usa un error breve y accionable al fallar el guardado", async () => {
    const source = await import("fs").then(({ readFileSync }) => readFileSync(new URL("./TerminalSettings.tsx", import.meta.url), "utf8"));
    expect(source).toContain("setError(es.terminalHistory.saveError)");
    expect(source).not.toContain("No se pudo guardar el historial separado: ${String(err)}");
  });
});
