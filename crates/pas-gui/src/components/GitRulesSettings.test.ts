import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { GitRulesSettings } from "./GitRulesSettings";

it("permite configurar reglas de mensajes y rutas sin ejemplos activos", () => {
  const html = renderToStaticMarkup(createElement(GitRulesSettings));
  expect(html).toContain("Reglas de commits");
  expect(html).toContain("Mensajes");
  expect(html).toContain("Rutas");
});
