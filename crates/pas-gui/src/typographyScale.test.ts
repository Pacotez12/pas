import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applyAppearance, DEFAULT_APPEARANCE } from "./state/appearance";

const srcRoot = path.resolve(__dirname);

function collectFiles(dir: string, re: RegExp): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return collectFiles(full, re);
    return re.test(entry.name) && !entry.name.includes(".test.") ? [full] : [];
  });
}

function readCss(rel: string): string {
  return fs.readFileSync(path.join(srcRoot, rel), "utf8");
}

function blockBody(css: string, selector: string): string {
  const idx = css.indexOf(selector);
  if (idx < 0) return "";
  const open = css.indexOf("{", idx);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  return "";
}

function parseTokens(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/--([a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    out[m[1]] = m[2].trim();
  }
  return out;
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`Se esperaba #rrggbb: ${hex}`);
  const n = Number.parseInt(m[1], 16);
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const ALLOWED_11PX_SELECTORS = [
  "kbd",
  ".pas-kbd",
  ".pas-fam-cnt",
  ".pas-menu-shortcut",
  ".pas-menu-kbd",
  ".pas-pal-n",
  ".pas-cp-n",
  ".pas-sb-kbd",
  ".pas-rail-cnt",
  ".pas-rail-quota",
  ".pas-sb-ring-pct",
  ".pas-acc-rg em",
  ".pas-qp-ring",
  ".pas-composer-menu-kbd",
  ".rec-ring-val",
  ".rec-week-now span",
];

function isAllowedSmallSelector(selector: string): boolean {
  const parts = selector
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 && parts.every((part) => ALLOWED_11PX_SELECTORS.some((ok) => part === ok || part.endsWith(` ${ok}`) || part.endsWith(`>${ok}`)));
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

describe("escala tipográfica, pesos, contraste y barra lateral (1× WebKitGTK)", () => {
  const themeCss = readCss("theme.css");
  const sidebarCss = readCss("sidebar.css");
  const cssFiles = collectFiles(srcRoot, /\.css$/).sort();
  const tsxFiles = collectFiles(srcRoot, /\.tsx$/).sort();

  it("define tokens --fs-xs/sm/base/lg en theme.css y los usa en las hojas CSS", () => {
    const rootTokens = parseTokens(blockBody(themeCss, ":root {"));
    expect(rootTokens["fs-xs"]).toBe("11px");
    expect(rootTokens["fs-sm"]).toBe("12px");
    expect(rootTokens["fs-base"]).toBe("13px");
    expect(rootTokens["fs-lg"]).toBeTruthy();

    const allCss = cssFiles.map((f) => fs.readFileSync(f, "utf8")).join("\n");
    expect(allCss).toContain("var(--fs-xs)");
    expect(allCss).toContain("var(--fs-sm)");
    expect(allCss).toContain("var(--fs-base)");
  });

  it("no deja texto de interfaz por debajo de 12px fuera de kbd y contadores, ni ningún tamaño menor a 11px", () => {
    const sub11Hits: string[] = [];
    const illegal11Hits: string[] = [];

    for (const file of cssFiles) {
      const rel = path.relative(srcRoot, file);
      const clean = stripComments(fs.readFileSync(file, "utf8"));
      for (const block of clean.matchAll(/([^{}@]+)\{([^{}]+)\}/g)) {
        const selector = block[1].replace(/\s+/g, " ").trim();
        const body = block[2];
        for (const m of body.matchAll(/(?:font-size\s*:\s*|font\s*:\s*(?:[a-z0-9-]+\s+)*?)(\d+(?:\.\d+)?)px\b/gi)) {
          const px = Number(m[1]);
          if (px < 11) {
            sub11Hits.push(`${rel} [${selector}]: ${px}px`);
          } else if (px < 12 && !isAllowedSmallSelector(selector)) {
            illegal11Hits.push(`${rel} [${selector}]: ${px}px`);
          }
        }
        if (/font-size\s*:\s*var\(--fs-xs\)/.test(body) || /font\s*:[^;]*var\(--fs-xs\)/.test(body)) {
          if (!isAllowedSmallSelector(selector)) {
            illegal11Hits.push(`${rel} [${selector}]: var(--fs-xs)`);
          }
        }
      }
    }

    for (const file of tsxFiles) {
      const rel = path.relative(srcRoot, file);
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, idx) => {
        const m = line.match(/fontSize\s*:\s*["'](\d+(?:\.\d+)?)px["']/);
        if (m && Number(m[1]) < 12) {
          illegal11Hits.push(`${rel}:${idx + 1}: ${m[1]}px`);
        }
      });
    }

    expect(sub11Hits).toEqual([]);
    expect(illegal11Hits).toEqual([]);
  });

  it("usa pesos 450/500 en temas oscuros y 400/500 en Papel sin aplastar con !important global", () => {
    expect(themeCss).not.toMatch(/\.pas-main\s*\*,\s*\.pas-sidebar\s*\*\s*\{\s*font-weight:\s*500\s*!important/);

    const rootTokens = parseTokens(blockBody(themeCss, ":root {"));
    const claroTokens = parseTokens(blockBody(themeCss, ':root[data-theme="claro"]'));
    expect(rootTokens["fw-body"]).toBe("450");
    expect(rootTokens["fw-label"]).toBe("500");
    expect(claroTokens["fw-body"]).toBe("400");
    expect(themeCss).toMatch(/:root\[data-theme="personalizado"\]\[data-theme-mode="light"\][^}]*--fw-body:\s*400/);

    const fakeDoc = {
      documentElement: {
        dataset: {} as Record<string, string>,
        classList: { add: () => {}, remove: () => {} },
        style: { fontSize: "", setProperty: () => {}, removeProperty: () => {} },
      },
    };
    applyAppearance(
      {
        ...DEFAULT_APPEARANCE,
        theme: "personalizado",
        custom_theme: { baseHue: 250, baseChroma: 0.01, accentHue: 260, accentChroma: 0.15, contrast: 0.5, mode: "light" },
      },
      { doc: fakeDoc as unknown as Document, scheduleFrame: () => 0 },
    );
    expect(fakeDoc.documentElement.dataset.themeMode).toBe("light");
  });

  it("--mu de Medianoche y Grafito alcanza al menos 4.5:1 sobre --bg y --side, con comentario de cálculo", () => {
    const rootTokens = parseTokens(blockBody(themeCss, ":root {"));
    const grafitoTokens = parseTokens(blockBody(themeCss, ':root[data-theme="grafito"]'));

    expect(contrastRatio(rootTokens.mu, rootTokens.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(rootTokens.mu, rootTokens.side)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(grafitoTokens.mu, grafitoTokens.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(grafitoTokens.mu, grafitoTokens.side)).toBeGreaterThanOrEqual(4.5);

    const rootMuLine = themeCss.split("\n").find((l) => l.includes("--mu:") && l.includes("#"));
    const grafitoStart = themeCss.indexOf(':root[data-theme="grafito"]');
    const grafitoMuLine = themeCss
      .slice(grafitoStart, themeCss.indexOf("\n}", grafitoStart))
      .split("\n")
      .find((l) => l.includes("--mu:"));

    expect(rootMuLine).toMatch(/\/\*.*:1.*\*\//);
    expect(grafitoMuLine).toMatch(/\/\*.*:1.*\*\//);
  });

  it("barra lateral: filas de 30px (Cómoda) y 26px (Compacta), íconos de 16px y separación de 8px", () => {
    expect(sidebarCss).toMatch(/\.pas-nav-item\s*\{[^}]*height:\s*30px[^}]*gap:\s*8px/s);
    expect(sidebarCss).toMatch(/\.pas-ses\s*\{[^}]*height:\s*30px[^}]*gap:\s*8px/s);
    expect(sidebarCss).toMatch(/\.pas-st-row,\s*\.pas-st-row\.pas-ses\s*\{[^}]*height:\s*30px[^}]*gap:\s*0\s+8px/s);
    expect(sidebarCss).toMatch(/\.pas-project-summary\s*\{[^}]*height:\s*30px/s);

    expect(sidebarCss).toMatch(/:root\[data-density="compacta"\]\s+\.pas-nav-item[^}]*height:\s*26px/s);
    expect(sidebarCss).toMatch(/:root\[data-density="compacta"\]\s+\.pas-ses[^}]*height:\s*26px/s);
    expect(sidebarCss).toMatch(/\.pas-st-row\.is-compact[\s\S]*?\{[^}]*height:\s*26px/s);

    expect(sidebarCss).toMatch(/\.pas-ses-logo\s*\{[^}]*width:\s*16px[^}]*height:\s*16px/s);
    expect(sidebarCss).toMatch(/\.pas-ses-logo\s*>\s*svg,\s*\.pas-ses-logo\s*>\s*img\s*\{[^}]*width:\s*16px[^}]*height:\s*16px/s);
  });

  it("evita recortes en columna de anillos, diálogos y menús entre 760 y 1920 px", () => {
    expect(themeCss).toMatch(/\.pas-menu\s*\{[^}]*min-width:\s*230px[^}]*width:\s*max-content[^}]*max-width:\s*calc\(100vw - 16px\)/s);
    expect(themeCss).toMatch(/\.pas-dialog-actions\s*\{[^}]*flex-wrap:\s*wrap/s);
    // una sola fila: el selector de cuenta se achica (min-width 0) en vez de bajar el botón principal
    expect(themeCss).toMatch(/\.pas-wt-open-footer-row\s*\{[^}]*flex-wrap:\s*nowrap/s);
    expect(themeCss).toMatch(/\.pas-wt-open-account\s*\{[^}]*min-width:\s*0/s);
    expect(themeCss).toMatch(/\.pas-qedge-pop-ft\s*\{[^}]*flex-wrap:\s*wrap/s);
  });
});
