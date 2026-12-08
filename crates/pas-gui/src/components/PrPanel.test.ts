import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { PrPanel } from "./PrPanel";

it("la acción para mandar el error es la única acción principal", () => {
  const html = renderToStaticMarkup(createElement(PrPanel, {
    snapshot: { state: { number: 54, url: "https://github.com/o/r/pull/54", state: "open", draft: false, unresolved_comments: 1, checks: [{name: "tests", state: "failed" as const}] }, comments: [{id: 7, path: "a.rs", line: 18, body: "Falta algo"}], sent: [] },
    onFailure: async () => {}, onComment: async () => {},
  }));
  expect(html.match(/pas-pr-primary/g)).toHaveLength(1);
  expect(html).toContain("Mandarle el error");
  expect(html).toContain("Mandar el comentario");
});
