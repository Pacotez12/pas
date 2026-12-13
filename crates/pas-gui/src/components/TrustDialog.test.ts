import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TrustDialog } from "./TrustDialog";

describe("diálogo de confianza", () => {
  it("usa un título corto con el agente y muestra la ruta en el cuerpo en mono con overflow-wrap: anywhere", () => {
    const project = "/tmp/ejemplo/proyecto-con-ruta-muy-larga-para-probar";
    const html = renderToStaticMarkup(
      createElement(TrustDialog, { project, agent: "agy", onChoice: vi.fn() }),
    );

    const title = html.match(/<h2[^>]*id="trust-title"[^>]*>([\s\S]*?)<\/h2>/)?.[1] ?? "";
    expect(title).toBe("¿Confiar en este proyecto para agy?");
    expect(title).not.toContain(project);

    const pathBlock = html.match(/<p[^>]*class="pas-trust-path"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? "";
    expect(pathBlock).toBe(project);

    expect(html).toContain("Así el agente no frena la primera vez con su pregunta de confianza");
    expect(html).toContain("Ahora no");
    expect(html).toContain("Marcar como confiable");

    const css = fs.readFileSync(path.resolve(__dirname, "../theme.css"), "utf8");
    const pathRule = css.match(/\.pas-trust-path\s*\{[^}]*\}/)?.[0] ?? "";
    expect(pathRule).toContain("var(--font-mono)");
    expect(pathRule).toContain("overflow-wrap: anywhere");
  });

  it("adapta el nombre del agente en el título para Claude y Codex", () => {
    const claudeHtml = renderToStaticMarkup(
      createElement(TrustDialog, { project: "/tmp/p", agent: "claude", onChoice: vi.fn() }),
    );
    const codexHtml = renderToStaticMarkup(
      createElement(TrustDialog, { project: "/tmp/p", agent: "codex", onChoice: vi.fn() }),
    );
    expect(claudeHtml).toContain("¿Confiar en este proyecto para Claude?");
    expect(codexHtml).toContain("¿Confiar en este proyecto para Codex?");
  });
});
