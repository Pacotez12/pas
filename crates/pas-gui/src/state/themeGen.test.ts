// Aceptación rumbo Linear · Tarea 1 (spec docs/superpowers/specs/2026-12-08-pas-rumbo-linear.md §1). Escrita por el orquestador; no se cambia para que pase.
// Contrato de src/state/themeGen.ts:
//   type ThemeParams = { baseHue: number; baseChroma: number; accentHue: number; accentChroma: number; contrast: number /* 0..1 */; mode: "dark" | "light" }
//   type ThemeToken = "bg" | "side" | "surf" | "surf2" | "surf3" | "line" | "line-strong" | "tx" | "tx-strong" | "mu" | "faint" | "acc" | "acc-tint"
//   generateTheme(p: ThemeParams): Record<ThemeToken, string>   (colores CSS válidos: #rrggbb, rgb(), rgba() u oklch())
//   THEME_PRESETS: Record<"noche" | "grafito" | "claro" | "alto-contraste", ThemeParams>
//   oklabDistance(a: string, b: string): number   (distancia euclídea en OKLab; acepta #hex y rgb/rgba/oklch)
// Los 4 temas existentes NO cambian (condición del usuario): theme.css sigue mandando; el motor da la misma familia.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { THEME_OPTIONS } from "./appearance";
import { THEME_PRESETS, generateTheme, oklabDistance } from "./themeGen";

const css = readFileSync(new URL("../theme.css", import.meta.url), "utf8");

function block(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  expect(start, `no está ${selector} en theme.css`).toBeGreaterThanOrEqual(0);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("\n}", start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const ROOT = block(":root {");
const THEMES = {
  noche: ROOT,
  grafito: { ...ROOT, ...block(':root[data-theme="grafito"]') },
  claro: { ...ROOT, ...block(':root[data-theme="claro"]') },
  "alto-contraste": { ...ROOT, ...block(':root[data-theme="alto-contraste"]') },
} as const;

function lum(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`se esperaba #rrggbb para medir contraste: ${hex}`);
  const n = Number.parseInt(m[1], 16);
  const f = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f((n >> 16) & 255) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255);
}
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

describe("oklabDistance", () => {
  it("cero consigo mismo, simétrica y grande entre blanco y negro", () => {
    expect(oklabDistance("#5e8bff", "#5e8bff")).toBeCloseTo(0, 6);
    expect(oklabDistance("#08090c", "#f6f4ee")).toBeCloseTo(oklabDistance("#f6f4ee", "#08090c"), 6);
    expect(oklabDistance("#000000", "#ffffff")).toBeGreaterThan(0.9);
  });
});

describe("los 4 temas como presets del motor", () => {
  for (const id of ["noche", "grafito", "claro", "alto-contraste"] as const) {
    it(`${id}: misma familia que theme.css`, () => {
      const gen = generateTheme(THEME_PRESETS[id]);
      const real = THEMES[id];
      for (const t of ["bg", "side", "surf", "surf2", "tx", "mu"] as const) {
        const d = oklabDistance(gen[t], real[t]);
        expect(d, `${id} --${t}: motor ${gen[t]} vs theme.css ${real[t]} (distancia ${d.toFixed(3)})`).toBeLessThanOrEqual(0.04);
      }
      const acc = THEME_OPTIONS.find((o) => o.id === id)!.preview.acc;
      expect(oklabDistance(gen.acc, acc), `${id} --acc: motor ${gen.acc} vs ${acc}`).toBeLessThanOrEqual(0.02);
      expect(THEME_PRESETS[id].mode).toBe(id === "claro" ? "light" : "dark");
    });
  }
});

describe("contraste garantizado", () => {
  it("texto ≥ 4,5:1 sobre fondo y superficie en todo el rango, oscuro y claro", () => {
    for (const mode of ["dark", "light"] as const)
      for (const contrast of [0, 0.25, 0.5, 0.75, 1])
        for (const baseHue of [0, 90, 250])
          for (const baseChroma of [0, 0.02, 0.05]) {
            const g = generateTheme({ baseHue, baseChroma, accentHue: 260, accentChroma: 0.15, contrast, mode });
            const hex = (s: string) => { if (!/^#[0-9a-f]{6}$/i.test(s)) throw new Error(`bg/surf/tx/mu tienen que ser #rrggbb: ${s}`); return s; };
            const ctx = `${mode} contraste ${contrast} tono ${baseHue} croma ${baseChroma}`;
            expect(ratio(hex(g.tx), hex(g.bg)), `tx/bg ${ctx}`).toBeGreaterThanOrEqual(4.5);
            expect(ratio(hex(g.tx), hex(g.surf)), `tx/surf ${ctx}`).toBeGreaterThanOrEqual(4.5);
            expect(ratio(hex(g.mu), hex(g.bg)), `mu/bg ${ctx}`).toBeGreaterThanOrEqual(3);
          }
  });

  it("oscuro da fondo oscuro, claro da fondo claro, y más contraste separa más texto y fondo", () => {
    const base = { baseHue: 250, baseChroma: 0.01, accentHue: 260, accentChroma: 0.15 };
    expect(lum(generateTheme({ ...base, contrast: 0.5, mode: "dark" }).bg)).toBeLessThan(0.05);
    expect(lum(generateTheme({ ...base, contrast: 0.5, mode: "light" }).bg)).toBeGreaterThan(0.8);
    const lo = generateTheme({ ...base, contrast: 0, mode: "dark" });
    const hi = generateTheme({ ...base, contrast: 1, mode: "dark" });
    expect(ratio(hi.tx, hi.bg)).toBeGreaterThan(ratio(lo.tx, lo.bg));
  });
});
