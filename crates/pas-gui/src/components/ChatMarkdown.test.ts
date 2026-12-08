// Aceptación 2026-12-07: el chat de pas entiende Markdown (mockup 2026-12-07-chat-split-franja.html, sección 1).
// Escrita por el orquestador; no se cambia para que pase.
//
// Contrato de interfaz:
//  - `ChatMarkdown` (src/components/ChatMarkdown.tsx), props:
//      { text: string; onOpenFile(rawPath, line?); onOpenUrl(url); highlights?: ItemHighlightRange[]; currentHitIndex?: number }
//  - GFM: negrita, cursiva, listas anidadas, títulos, código en línea, tablas, links, tachado.
//  - Bloque de código: <pre data-lang="<lenguaje>"> con botón data-testid="md-copy" ("Copiar") y resaltado (clases hljs-*).
//  - HTML crudo del agente NUNCA se interpreta (se muestra como texto).
//  - Rutas de archivo y URLs sueltas en el texto siguen siendo clicables como hoy (button.pas-lnkp).
//  - Buscar en el chat: los rangos vienen en offsets del texto CRUDO y se marcan donde caen en el texto renderizado
//    (<mark class="pas-find-hit">), aunque estén dentro de negrita o listas.
//  - ChatPane usa ChatMarkdown para el texto del agente (.pas-chat-ai).
import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatMarkdown } from "./ChatMarkdown";

const noop = () => {};
const md = (text: string, extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(ChatMarkdown, { text, onOpenFile: noop, onOpenUrl: noop, ...extra }));

describe("ChatMarkdown", () => {
  it("negrita, cursiva, tachado y código en línea", () => {
    const html = md("**Dónde quedamos** (rama `father`), _rápido_ y ~~viejo~~");
    expect(html).toContain("<strong>Dónde quedamos</strong>");
    expect(html).toMatch(/<code[^>]*>father<\/code>/);
    expect(html).toContain("<em>rápido</em>");
    expect(html).toContain("<del>viejo</del>");
    expect(html).not.toContain("**");
  });

  it("listas anidadas, numeradas y títulos", () => {
    const html = md("### Plan\n\n- **Etapas 0 y 1:**\n  - la prueba técnica;\n  - el ingreso;\n\n1. primero\n2. segundo");
    expect(html).toMatch(/<h3[^>]*>Plan<\/h3>/);
    expect(html).toMatch(/<ul[^>]*>\s*<li[^>]*>[\s\S]*<ul[^>]*>\s*<li[^>]*>la prueba técnica;/);
    expect(html).toMatch(/<ol[^>]*>\s*<li[^>]*>primero<\/li>/);
  });

  it("tablas GFM", () => {
    const html = md("| Etapa | Tests |\n|---|---|\n| 2.5 | 857 |");
    expect(html).toContain("<table");
    expect(html).toMatch(/<th[^>]*>Etapa<\/th>/);
    expect(html).toMatch(/<td[^>]*>857<\/td>/);
  });

  it("bloque de código con lenguaje, resaltado y botón Copiar", () => {
    const html = md("```bash\nexport URL=\"http://x\" # nota\n```");
    expect(html).toMatch(/<pre[^>]*data-lang="bash"/);
    expect(html).toMatch(/data-testid="md-copy"[^>]*>[\s\S]*Copiar/);
    expect(html).toMatch(/class="[^"]*hljs-/);
  });

  it("no interpreta HTML crudo del agente", () => {
    const html = md("hola <script>alert(1)</script> <b>x</b> <img src=x onerror=alert(1)>");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<b>x</b>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
  });

  it("links Markdown y rutas sueltas siguen siendo clicables", () => {
    const html = md("Mirá [el servidor](https://example.com/a) y src/App.tsx:12 por favor");
    expect(html).toMatch(/<a[^>]*href="https:\/\/example\.com\/a"[^>]*>el servidor<\/a>/);
    expect(html).toMatch(/<button[^>]*class="pas-lnkp"[^>]*>src\/App\.tsx:12<\/button>/);
  });

  it("buscar marca coincidencias dentro de negrita usando offsets del texto crudo", () => {
    // "**hola** mundo hola": la primera "hola" está en 2..6, la segunda en 15..19.
    const html = md("**hola** mundo hola", {
      highlights: [
        { start: 2, end: 6, hitIndex: 0 },
        { start: 15, end: 19, hitIndex: 1 },
      ],
      currentHitIndex: 1,
    });
    expect(html).toMatch(/<strong>[^<]*<mark class="pas-find-hit"[^>]*data-hit-index="0"[^>]*>hola<\/mark>/);
    expect(html).toMatch(/<mark class="pas-find-hit is-current"[^>]*data-hit-index="1"[^>]*>hola<\/mark>/);
  });

  it("ChatPane usa ChatMarkdown para el texto del agente", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "ChatPane.tsx"), "utf8");
    const aiBlock = src.slice(src.indexOf('pas-chat-ai'), src.indexOf('pas-chat-ai') + 600);
    expect(aiBlock).toContain("<ChatMarkdown");
  });
});
