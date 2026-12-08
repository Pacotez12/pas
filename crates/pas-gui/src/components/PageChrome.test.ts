import { createElement } from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PageHeader, PasEmpty, SettingsHeader } from "./PageChrome";

describe("PageChrome", () => {
  it("uses the page title metrics for settings headings too", () => {
    const css = readFileSync(resolve(__dirname, "pageChrome.css"), "utf8");

    expect(css).toContain(".pas-set-col h2");
    expect(css).toContain("font-size: 22px");
    expect(css).toContain("font-weight: 600 !important");
    expect(css).toContain("line-height: 26px");
  });

  it("renders a shared page header with centered actions", () => {
    const html = renderToStaticMarkup(
      createElement(PageHeader, {
        title: "Uso",
        summary: "Hoy",
        actions: createElement("button", { type: "button", onClick: vi.fn() }, "Actualizar"),
      }),
    );

    expect(html).toContain('class="pas-page-head"');
    expect(html).toContain('class="pas-page-head-actions"');
    expect(html).toContain("<h1>Uso</h1>");
    expect(html).toContain("Hoy");
  });

  it("renders settings titles in the same fixed title row", () => {
    const html = renderToStaticMarkup(createElement(SettingsHeader, { title: "General", summary: "Se guarda solo." }));

    expect(html).toContain('class="pas-settings-head"');
    expect(html).toContain("<h2>General</h2>");
    expect(html).toContain("Se guarda solo.");
  });

  it("renders an unboxed empty state with one icon, text and optional secondary action", () => {
    const html = renderToStaticMarkup(
      createElement(
        PasEmpty,
        { icon: createElement("svg", { "aria-hidden": true }), action: createElement("button", null, "Nueva tarea"), children: "Todavía no hay tareas." },
      ),
    );

    expect(html).toContain('class="pas-empty"');
    expect(html).toContain("Todavía no hay tareas.");
    expect(html).toContain("Nueva tarea");
    expect(html).not.toContain('is-primary');
  });
});
