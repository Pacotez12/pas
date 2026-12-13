import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { generateTheme } from "./state/themeGen";

const srcRoot = path.resolve(__dirname);

function readSrc(rel: string): string {
  return fs.readFileSync(path.join(srcRoot, rel), "utf8");
}

function blockBody(css: string, selector: string): string {
  const rx = new RegExp(`(?:^|\\n)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{`);
  const match = rx.exec(css);
  if (!match) return "";
  const open = css.indexOf("{", match.index);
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

type Rgba = { r: number; g: number; b: number; a: number };

function parseColor(value: string, tokens: Record<string, string>, depth = 0): Rgba {
  if (depth > 8) throw new Error(`Demasiada recursión resolviendo color: ${value}`);
  const trimmed = value.trim();

  const varMatch = /^var\(\s*--([a-z0-9-]+)\s*\)$/i.exec(trimmed);
  if (varMatch) {
    const target = tokens[varMatch[1]];
    if (!target) throw new Error(`Token no definido: --${varMatch[1]}`);
    return parseColor(target, tokens, depth + 1);
  }

  const hexMatch = /^#([0-9a-f]{6})$/i.exec(trimmed);
  if (hexMatch) {
    const n = Number.parseInt(hexMatch[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }

  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(trimmed);
  if (rgbMatch) {
    return {
      r: Number(rgbMatch[1]),
      g: Number(rgbMatch[2]),
      b: Number(rgbMatch[3]),
      a: rgbMatch[4] === undefined ? 1 : Number(rgbMatch[4]),
    };
  }

  const mixMatch = /^color-mix\(\s*in\s+srgb\s*,\s*(.+)\)$/i.exec(trimmed);
  if (mixMatch) {
    // Split top-level comma between the two color-mix arguments
    const inner = mixMatch[1];
    let parens = 0;
    let splitAt = -1;
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] === "(") parens++;
      else if (inner[i] === ")") parens--;
      else if (inner[i] === "," && parens === 0) {
        splitAt = i;
        break;
      }
    }
    if (splitAt < 0) throw new Error(`color-mix inválido: ${trimmed}`);
    const parsePart = (part: string) => {
      const pctMatch = /^(.*?)\s+([\d.]+)%$/.exec(part.trim());
      if (pctMatch) return { expr: pctMatch[1].trim(), pct: Number(pctMatch[2]) / 100 };
      return { expr: part.trim(), pct: null as number | null };
    };
    const p1 = parsePart(inner.slice(0, splitAt));
    const p2 = parsePart(inner.slice(splitAt + 1));
    const w1 = p1.pct ?? (p2.pct !== null ? 1 - p2.pct : 0.5);
    const w2 = p2.pct ?? 1 - w1;
    const c1 = parseColor(p1.expr, tokens, depth + 1);
    const c2 = parseColor(p2.expr, tokens, depth + 1);
    return {
      r: c1.r * w1 + c2.r * w2,
      g: c1.g * w1 + c2.g * w2,
      b: c1.b * w1 + c2.b * w2,
      a: c1.a * w1 + c2.a * w2,
    };
  }

  throw new Error(`Color no soportado: ${value}`);
}

function compositeOver(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function luminance(c: Rgba): number {
  const lin = (channel: number) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

function contrastRatio(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function ruleBody(css: string, selector: string): string {
  const rx = new RegExp(`(?:^|\\n)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`, "gm");
  return [...css.matchAll(rx)].map((m) => m[1]).join("\n");
}

describe("campos de texto: tokens, contraste en temas oscuros y estilo unificado", () => {
  const themeCss = readSrc("theme.css");
  const chatCss = readSrc("chat.css");
  const extCss = readSrc("components/ext.css");
  const prCss = readSrc("components/pr.css");
  const setupCss = readSrc("setup.css");
  const usageCss = readSrc("components/usage/usage.css");
  const generalTsx = readSrc("components/GeneralSettings.tsx");

  const rootTokens = parseTokens(blockBody(themeCss, ":root"));
  const themeSelectors = {
    noche: ":root",
    grafito: ':root[data-theme="grafito"]',
    claro: ':root[data-theme="claro"]',
    "alto-contraste": ':root[data-theme="alto-contraste"]',
    personalizado: ':root[data-theme="personalizado"]',
    "personalizado-light": ':root[data-theme="personalizado"][data-theme-mode="light"]',
  } as const;

  it("define --field-bg y --field-line para los cinco temas en theme.css", () => {
    for (const [name, sel] of Object.entries(themeSelectors)) {
      const tokens = parseTokens(blockBody(themeCss, sel));
      expect(tokens["field-bg"], `${name} debe definir --field-bg`).toBeTruthy();
      expect(tokens["field-line"], `${name} debe definir --field-line`).toBeTruthy();
    }
  });

  it("borde de campo ≥ 1.5:1 contra el panel y texto ≥ 4.5:1 en Medianoche, Grafito y Alto contraste", () => {
    for (const name of ["noche", "grafito", "alto-contraste"] as const) {
      const tokens = { ...rootTokens, ...parseTokens(blockBody(themeCss, themeSelectors[name])) };
      expect(tokens["field-bg"], `${name} --field-bg`).toBeTruthy();
      expect(tokens["field-line"], `${name} --field-line`).toBeTruthy();

      const fieldBg = parseColor(tokens["field-bg"], tokens);
      const fieldLineRaw = parseColor(tokens["field-line"], tokens);
      const tx = parseColor(tokens.tx, tokens);
      const mu = parseColor(tokens.mu, tokens);

      for (const panelKey of ["surf", "side", "bg"] as const) {
        const panelBg = parseColor(tokens[panelKey], tokens);
        const renderedBorder = compositeOver(fieldLineRaw, panelBg);
        const borderContrast = contrastRatio(renderedBorder, panelBg);
        expect(borderContrast, `${name} --field-line sobre --${panelKey}`).toBeGreaterThanOrEqual(1.5);
      }

      const surfBg = parseColor(tokens.surf, tokens);
      expect(
        Math.abs(luminance(fieldBg) - luminance(surfBg)),
        `${name} --field-bg distinto de --surf`,
      ).toBeGreaterThan(0);

      expect(contrastRatio(tx, fieldBg), `${name} --tx sobre --field-bg`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(mu, fieldBg), `${name} --mu placeholder sobre --field-bg`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("borde de campo ≥ 1.5:1 y texto ≥ 4.5:1 en Personalizado oscuro en todo el rango", () => {
    const customTokens = parseTokens(blockBody(themeCss, themeSelectors.personalizado));
    expect(customTokens["field-bg"]).toBeTruthy();
    expect(customTokens["field-line"]).toBeTruthy();

    for (const contrast of [0, 0.25, 0.5, 0.75, 1]) {
      for (const baseHue of [0, 90, 250]) {
        for (const baseChroma of [0, 0.02, 0.05]) {
          const gen = generateTheme({ baseHue, baseChroma, accentHue: 260, accentChroma: 0.15, contrast, mode: "dark" });
          const tokens: Record<string, string> = { ...rootTokens, ...gen, ...customTokens };
          const fieldBg = parseColor(tokens["field-bg"], tokens);
          const fieldLineRaw = parseColor(tokens["field-line"], tokens);
          const tx = parseColor(tokens.tx, tokens);

          for (const panelKey of ["surf", "side", "bg"] as const) {
            const panelBg = parseColor(tokens[panelKey], tokens);
            const renderedBorder = compositeOver(fieldLineRaw, panelBg);
            expect(
              contrastRatio(renderedBorder, panelBg),
              `personalizado oscuro (${contrast}/${baseHue}/${baseChroma}) --field-line sobre --${panelKey}`,
            ).toBeGreaterThanOrEqual(1.5);
          }

          expect(
            contrastRatio(tx, fieldBg),
            `personalizado oscuro (${contrast}/${baseHue}/${baseChroma}) --tx sobre --field-bg`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it("Papel mantiene texto ≥ 4.5:1 sobre --field-bg y borde definido", () => {
    const tokens = { ...rootTokens, ...parseTokens(blockBody(themeCss, themeSelectors.claro)) };
    expect(tokens["field-bg"]).toBeTruthy();
    expect(tokens["field-line"]).toBeTruthy();
    const fieldBg = parseColor(tokens["field-bg"], tokens);
    const tx = parseColor(tokens.tx, tokens);
    expect(contrastRatio(tx, fieldBg)).toBeGreaterThanOrEqual(4.5);
  });

  it("todos los campos de la app usan --field-bg, --field-line, placeholder --mu y un solo anillo de foco", () => {
    // Base rule in theme.css
    const baseField = ruleBody(themeCss, ':where(input:not([type="checkbox"]):not([type="radio"]):not([type="range"]), textarea, select)');
    expect(baseField).toContain("var(--field-bg)");
    expect(baseField).toContain("var(--field-line)");

    // Shared classes across theme.css
    for (const sel of [
      ".pas-input,\n.pas-select-trigger",
      ".pas-set-control",
      ".pas-set-srch",
      ".pas-head-rename-input",
      ".pas-ports-in",
      ".pas-wt-branch-search",
      ".pas-wt-open-account",
      ".pas-ssh-secret-wrap",
      ".pas-account-email-input",
      ".pas-chat-ta",
    ]) {
      const body = ruleBody(themeCss, sel);
      expect(body, `${sel} usa --field-bg`).toContain("var(--field-bg)");
      expect(body, `${sel} usa --field-line`).toContain("var(--field-line)");
    }

    // Other stylesheets
    expect(extCss).toMatch(/\.pas-ext-search\s*\{[^}]*var\(--field-bg\)/);
    expect(extCss).toMatch(/\.pas-ext-search\s*\{[^}]*var\(--field-line\)/);
    expect(prCss).toMatch(/\.pas-pr-dialog\s+input:not\(\[type=checkbox\]\),\s*\.pas-pr-dialog\s+textarea\s*\{[^}]*var\(--field-bg\)/);
    expect(prCss).toMatch(/\.pas-pr-dialog\s+input:not\(\[type=checkbox\]\),\s*\.pas-pr-dialog\s+textarea\s*\{[^}]*var\(--field-line\)/);
    expect(chatCss).toMatch(/\.pas-note-ta\s*\{[^}]*var\(--field-bg\)/s);
    expect(chatCss).toMatch(/\.pas-note-ta\s*\{[^}]*var\(--field-line\)/s);
    expect(setupCss).toMatch(/\.setup-fc input\s*\{[^}]*var\(--field-bg\)/s);
    expect(setupCss).toMatch(/\.setup-fc input\s*\{[^}]*var\(--field-line\)/s);
    expect(usageCss).toMatch(/\.usage-filters select\s*\{[^}]*var\(--field-bg\)/);
    expect(usageCss).toMatch(/\.usage-filters select\s*\{[^}]*var\(--field-line\)/);

    // GeneralSettings uses unified field tokens instead of hardcoded var(--bg) / var(--line)
    expect(generalTsx).not.toContain('border: "1px solid var(--line)"');
    expect(generalTsx).not.toContain('background: "var(--bg)"');

    // No double focus ring or hardcoded amber focus
    expect(themeCss).not.toContain("rgba(231, 176, 74, 0.5)");
    expect(themeCss).not.toMatch(/button:focus-visible,\s*\ninput:focus-visible,\s*\nselect:focus-visible,\s*\ntextarea:focus-visible/);
  });
});
