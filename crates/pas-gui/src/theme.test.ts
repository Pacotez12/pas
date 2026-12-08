import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const statSafe = (p: string) => { try { return statSync(p).isFile(); } catch { return false; } };

const guiRoot = resolve(__dirname, "..");
const srcRoot = resolve(guiRoot, "src");

function collectSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      files.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx|css)$/.test(entry)) {
      files.push(full);
    }
  }
  return files;
}

describe("theme tokens and local assets", () => {
  const indexHtml = readFileSync(join(guiRoot, "index.html"), "utf8");
  const themeCss = readFileSync(join(srcRoot, "theme.css"), "utf8");

  it("does not reference Google Fonts in index.html or theme.css", () => {
    expect(indexHtml).not.toMatch(/googleapis|gstatic/i);
    expect(themeCss).not.toMatch(/googleapis|gstatic/i);
  });

  // Aceptación 2026-12-07 (rediseño, etapa 1): Medianoche / Papel, Inter y Hedvig.
  // Escrita por el orquestador; no se cambia para que pase.
  const typoPath = join(srcRoot, "typography.css");
  const allCss = themeCss + "\n" + (statSafe(typoPath) ? readFileSync(typoPath, "utf8") : "");
  const block = (sel: RegExp) => {
    const m = sel.exec(themeCss);
    if (!m) return "";
    const start = m.index;
    return themeCss.slice(start, themeCss.indexOf("}", start));
  };

  it("Medianoche es el tema por defecto (:root) con acento azul", () => {
    const root = block(/^:root\s*\{/m);
    expect(root).toMatch(/--bg:\s*#08090c\b/i);
    expect(root).toMatch(/--side:\s*#0c0d11\b/i);
    expect(root).toMatch(/--surf:\s*#13141a\b/i);
    expect(root).toMatch(/--surf2:\s*#1b1d24\b/i);
    expect(root).toMatch(/--surf3:\s*#262833\b/i);
    expect(root).toMatch(/--acc:\s*#5e8bff\b/i);
    expect(root).toMatch(/--need:\s*#f28bb3\b/i);
    expect(root).toMatch(/--ok:\s*#7fd6a4\b/i);
    expect(root).toMatch(/--err:\s*#ff7a8a\b/i);
    expect(root).toMatch(/--term-bg:\s*#060709\b/i);
  });

  it("Papel es el tema claro", () => {
    const claro = block(/:root\[data-theme="claro"\]\s*\{/);
    expect(claro).toMatch(/--bg:\s*#f6f4ee\b/i);
    expect(claro).toMatch(/--surf:\s*#fffdf9\b/i);
    expect(claro).toMatch(/--acc:\s*#2f5fd0\b/i);
    expect(claro).toMatch(/--term-bg:\s*#fbf9f4\b/i);
  });

  it("los tokens nuevos existen en los cuatro temas", () => {
    const blocks = [block(/^:root\s*\{/m), block(/:root\[data-theme="grafito"\]\s*\{/), block(/:root\[data-theme="claro"\]\s*\{/), block(/:root\[data-theme="alto-contraste"\]\s*\{/)];
    for (const b of blocks) {
      for (const tok of ["--surf3", "--hi", "--faint", "--sh"]) expect(b, tok).toMatch(new RegExp(`${tok}:`));
    }
    expect(allCss).toMatch(/--acc2:\s*color-mix\(in srgb,\s*var\(--acc\)\s*78%,\s*(white|#fff(fff)?)\)/i);
  });

  it("tipografía: Inter para la interfaz, Hedvig solo como serif de momentos, Plex en la terminal", () => {
    expect(allCss).toMatch(/--font-sans:\s*"Inter Variable"/);
    expect(allCss).toMatch(/--font-serif:\s*"Hedvig Letters Serif"/);
    expect(allCss).toMatch(/--font-mono:\s*"IBM Plex Mono"/);
    expect(allCss).not.toMatch(/Manrope/);
    expect(allCss).toMatch(/\.pas-serif\s*\{[^}]*font-family:\s*var\(--font-serif\)/);
  });

  it("has zero imports of lucide-react in src/", () => {
    const offenders = collectSourceFiles(srcRoot)
      .filter((file) => !file.endsWith(".test.ts"))
      .filter((file) => /from\s+["']lucide-react["']/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("usa radios de control, no radios de píldora", () => {
    const css = collectSourceFiles(srcRoot)
      .filter((file) => file.endsWith(".css"))
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");
    expect(css).not.toContain("--radius-pill");
    expect(css).not.toMatch(/\.pas-btn[^{]*\{[^}]*border-radius:\s*(?:999px|var\(--radius-pill\))/s);
    expect(css).not.toMatch(/\.pas-ov-btn[^{]*\{[^}]*border-radius:\s*999px/s);
    expect(css).not.toMatch(/\.setup-btn[^{]*\{[^}]*border-radius:\s*999px/s);
    expect(css).not.toMatch(/\.usage-segment[^{]*\{[^}]*border-radius:\s*999px/s);
    expect(css).not.toMatch(/\.usage-filters select\s*\{[^}]*border-radius:\s*999px/s);
  });
});
