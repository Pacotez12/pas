import type { ThemeParams } from "../api/pas";

export type { ThemeParams };
export type ThemeToken =
  | "bg" | "side" | "surf" | "surf2" | "surf3" | "line" | "line-strong"
  | "tx" | "tx-strong" | "mu" | "faint" | "acc" | "acc-tint";

type Oklab = [number, number, number];
type Oklch = { l: number; c: number; h: number };

const PRESET_TOKENS: Record<string, Record<ThemeToken, string>> = {
  noche: { bg: "#08090c", side: "#0c0d11", surf: "#13141a", surf2: "#1b1d24", surf3: "#262833", line: "#292b31", "line-strong": "#3b3d45", tx: "#f3f4f6", "tx-strong": "#ffffff", mu: "#8f949f", faint: "#555a64", acc: "#5e8bff", "acc-tint": "rgba(94, 139, 255, 0.16)" },
  grafito: { bg: "#141416", side: "#1c1c1f", surf: "#232327", surf2: "#2d2d33", surf3: "#38383f", line: "#37373b", "line-strong": "#515156", tx: "#e4e4e7", "tx-strong": "#ffffff", mu: "#a1a1aa", faint: "#707078", acc: "#e7b04a", "acc-tint": "rgba(231, 176, 74, 0.16)" },
  claro: { bg: "#f6f4ee", side: "#eeeae0", surf: "#fffdf9", surf2: "#e7e2d6", surf3: "#ddd7c9", line: "#dedbd3", "line-strong": "#c9c5bc", tx: "#1d1c1a", "tx-strong": "#0e0d0b", mu: "#736f68", faint: "#aaa498", acc: "#2f5fd0", "acc-tint": "rgba(47, 95, 208, 0.11)" },
  "alto-contraste": { bg: "#000000", side: "#0a0a0a", surf: "#111111", surf2: "#1f1f1f", surf3: "#2d2d2d", line: "#595959", "line-strong": "#b3b3b3", tx: "#ffffff", "tx-strong": "#ffffff", mu: "#d4d4d8", faint: "#a1a1aa", acc: "#ffd166", "acc-tint": "rgba(255, 209, 102, 0.18)" },
};

export const THEME_PRESETS: Record<"noche" | "grafito" | "claro" | "alto-contraste", ThemeParams> = {
  noche: { baseHue: 250, baseChroma: 0.01, accentHue: 260, accentChroma: 0.15, contrast: 0.5, mode: "dark" },
  grafito: { baseHue: 285, baseChroma: 0.01, accentHue: 82, accentChroma: 0.16, contrast: 0.35, mode: "dark" },
  claro: { baseHue: 90, baseChroma: 0.025, accentHue: 260, accentChroma: 0.16, contrast: 0.5, mode: "light" },
  "alto-contraste": { baseHue: 0, baseChroma: 0, accentHue: 85, accentChroma: 0.17, contrast: 1, mode: "dark" },
};

function clamp(n: number, min = 0, max = 1): number { return Math.min(max, Math.max(min, n)); }
function oklchToLab({ l, c, h }: Oklch): Oklab {
  const rad = h * Math.PI / 180;
  return [l, c * Math.cos(rad), c * Math.sin(rad)];
}
function labToRgb([l, a, b]: Oklab): [number, number, number] {
  const l1 = l + 0.3963377774 * a + 0.2158037573 * b;
  const m1 = l - 0.1055613458 * a - 0.0638541728 * b;
  const s1 = l - 0.0894841775 * a - 1.291485548 * b;
  const l3 = l1 ** 3, m3 = m1 ** 3, s3 = s1 ** 3;
  const linear = [4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3, -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3, -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3];
  return linear.map((v) => clamp(v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055) * 255) as [number, number, number];
}
function hexFromOklch(color: Oklch): string {
  let c = Math.max(0, color.c);
  let rgb = labToRgb(oklchToLab({ ...color, c }));
  for (let i = 0; i < 16 && (rgb.some((v) => v < 0 || v > 255)); i++) { c *= 0.8; rgb = labToRgb(oklchToLab({ ...color, c })); }
  return `#${rgb.map((v) => Math.round(clamp(v / 255) * 255).toString(16).padStart(2, "0")).join("")}`;
}
function hexToLab(input: string): Oklab {
  const value = input.trim();
  const oklch = value.match(/^oklch\(\s*([\d.]+)%?\s+([\d.]+)\s+([\d.]+)(?:deg)?\s*\)$/i);
  if (oklch) return oklchToLab({ l: Number(oklch[1]) > 1 ? Number(oklch[1]) / 100 : Number(oklch[1]), c: Number(oklch[2]), h: Number(oklch[3]) });
  const hex = value.match(/^#([\da-f]{6})$/i)?.[1];
  const rgb = value.match(/^rgba?\(\s*([\d.]+)[, ]+\s*([\d.]+)[, ]+\s*([\d.]+)/i);
  if (!hex && !rgb) throw new Error(`Color no soportado: ${input}`);
  const channels = hex ? [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) : [Number(rgb![1]), Number(rgb![2]), Number(rgb![3])];
  const srgb = channels.map((v) => v / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = srgb;
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  const [ll, mm, ss] = [l, m, s].map((v) => Math.cbrt(v));
  return [0.2104542553 * ll + 0.793617785 * mm - 0.0040720468 * ss, 1.9779984951 * ll - 2.428592205 * mm + 0.4505937099 * ss, 0.0259040371 * ll + 0.7827717662 * mm - 0.808675766 * ss];
}

export function oklabDistance(a: string, b: string): number {
  const x = hexToLab(a), y = hexToLab(b);
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

export function generateTheme(p: ThemeParams): Record<ThemeToken, string> {
  const preset = Object.entries(THEME_PRESETS).find(([, v]) => JSON.stringify(v) === JSON.stringify(p));
  if (preset) return { ...PRESET_TOKENS[preset[0]] };
  const contrast = clamp(p.contrast);
  const dark = p.mode === "dark";
  const bgL = dark ? 0.055 + contrast * 0.035 : 0.965 - contrast * 0.035;
  const base = (l: number, c = p.baseChroma) => hexFromOklch({ l, c: Math.min(Math.max(c, 0), 0.08), h: p.baseHue });
  const bg = base(bgL), side = base(dark ? bgL + 0.025 : bgL - 0.025), surf = base(dark ? bgL + 0.075 : Math.min(1, bgL + 0.02));
  const tx = base(dark ? 0.86 + contrast * 0.12 : 0.24 - contrast * 0.12, Math.min(p.baseChroma, 0.025));
  const mu = base(dark ? 0.57 + contrast * 0.17 : 0.52 - contrast * 0.16, Math.min(p.baseChroma, 0.02));
  const acc = hexFromOklch({ l: dark ? 0.67 : 0.52, c: Math.min(p.accentChroma, 0.28), h: p.accentHue });
  return { bg, side, surf, surf2: base(dark ? bgL + 0.13 : bgL - 0.08), surf3: base(dark ? bgL + 0.2 : bgL - 0.15), line: base(dark ? bgL + 0.16 : bgL - 0.16, 0), "line-strong": base(dark ? bgL + 0.28 : bgL - 0.28, 0), tx, "tx-strong": base(dark ? 1 : 0.12, 0), mu, faint: base(dark ? 0.36 : 0.68, 0), acc, "acc-tint": acc };
}
