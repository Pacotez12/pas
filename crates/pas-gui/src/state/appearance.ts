import type {
  AppearanceDensity,
  AppearanceFontSize,
  AppearanceSettings,
  AppearanceTheme,
  TerminalScheme,
} from "../api/pas";
import { generateTheme, THEME_PRESETS, type ThemeParams } from "./themeGen";

export const APPEARANCE_CHANGED_EVENT = "pas:appearance-changed";
export const DEFAULT_ACCENT = "#5e8bff";

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  theme: "noche",
  follow_system: false,
  accent: DEFAULT_ACCENT,
  font_size: "normal",
  density: "comoda",
  app_icon: "dorado",
  terminal_scheme: "app",
  quota_style: "anillos",
  quota_window: "justa",
  quota_warn_percent: 80,
  quota_show_collapsed: true,
  quota_show_status_bar: false,
};

export const FONT_SIZE_PX: Record<AppearanceFontSize, number> = {
  chica: 14,
  normal: 16,
  grande: 18,
};

export interface ThemeOptionMeta {
  id: AppearanceTheme;
  preview: {
    bg: string;
    side: string;
    mu: string;
    acc: string;
  };
}

export const THEME_OPTIONS: readonly ThemeOptionMeta[] = [
  {
    id: "noche",
    preview: { bg: "#08090c", side: "#0c0d11", mu: "#8f949f", acc: DEFAULT_ACCENT },
  },
  {
    id: "grafito",
    preview: { bg: "#141416", side: "#1c1c1f", mu: "#a1a1aa", acc: "#e7b04a" },
  },
  {
    id: "claro",
    preview: { bg: "#f6f4ee", side: "#eeeae0", mu: "#736f68", acc: "#2f5fd0" },
  },
  {
    id: "alto-contraste",
    preview: { bg: "#000000", side: "#0a0a0a", mu: "#ffffff", acc: "#ffd166" },
  },
  {
    id: "personalizado",
    preview: { bg: "#11141c", side: "#181d29", mu: "#9aa4b8", acc: "#7ca2ff" },
  },
] as const;

export const ACCENT_OPTIONS: readonly { color: string; nameKey: "amber" | "blue" | "green" | "pink" }[] = [
  { color: DEFAULT_ACCENT, nameKey: "blue" },
  { color: "#e7b04a", nameKey: "amber" },
  { color: "#62d6a0", nameKey: "green" },
  { color: "#f28bb3", nameKey: "pink" },
] as const;

export const FONT_SIZE_OPTIONS: readonly AppearanceFontSize[] = ["chica", "normal", "grande"];
export const DENSITY_OPTIONS: readonly AppearanceDensity[] = ["compacta", "comoda"];
export const TERMINAL_SCHEME_OPTIONS: readonly TerminalScheme[] = ["app", "claro", "oscuro"];

const DEFAULT_TERMINAL_ANSI = ["#262626", "#d97a7a", "#8fc79a", "#d6a35c", "#9fb3c8", "#b8a9d4", "#8fc7c0", "#c8c8c8", "#707070", "#e89494", "#a6d9b0", "#e6b979", "#b8c9da", "#cbbfe3", "#a6d9d2", "#f0f0f0"];

function parseHexRgb(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function relativeLuminance(r: number, g: number, b: number): number {
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

export function accentInkFor(hex: string): string {
  const rgb = parseHexRgb(hex);
  if (!rgb) return "#1d1200";
  const lum = relativeLuminance(rgb[0], rgb[1], rgb[2]);
  if (lum < 0.28) return "#ffffff";
  return hex.toLowerCase() === "#e7b04a" ? "#1d1200" : "#0a1228";
}

export function accentTintFor(hex: string): string {
  const rgb = parseHexRgb(hex);
  if (!rgb) return "rgba(231, 176, 74, 0.14)";
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.14)`;
}

export function resolveEffectiveTheme(
  settings: AppearanceSettings,
  systemPrefersDark: boolean,
): AppearanceTheme {
  if (settings.follow_system) {
    return systemPrefersDark ? "noche" : "claro";
  }
  return settings.theme;
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function subscribeSystemColorScheme(onChange: (prefersDark: boolean) => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mql = window.matchMedia("(prefers-color-scheme: dark)");
  const listener = (ev: MediaQueryListEvent) => onChange(ev.matches);
  if (typeof mql.addEventListener === "function") {
    mql.addEventListener("change", listener);
    return () => mql.removeEventListener("change", listener);
  }
  mql.addListener(listener);
  return () => mql.removeListener(listener);
}

let transitionGen = 0;

export interface ApplyAppearanceOptions {
  doc?: Document;
  systemPrefersDark?: boolean;
  scheduleFrame?: (cb: FrameRequestCallback) => number;
  onApplied?: (effectiveTheme: AppearanceTheme) => void;
}

export function applyAppearance(
  settings: AppearanceSettings,
  options: ApplyAppearanceOptions = {},
): AppearanceTheme {
  const doc = options.doc ?? (typeof document !== "undefined" ? document : undefined);
  const prefersDark = options.systemPrefersDark ?? getSystemPrefersDark();
  const effectiveTheme = resolveEffectiveTheme(settings, prefersDark);

  if (doc?.documentElement) {
    const root = doc.documentElement;
    const raf =
      options.scheduleFrame ??
      (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
        ? (cb: FrameRequestCallback) => window.requestAnimationFrame(cb)
        : undefined);

    const gen = ++transitionGen;
    root.classList.add("theme-transition-disabled");

    root.dataset.theme = effectiveTheme;
    root.dataset.themeMode =
      effectiveTheme === "claro" || (effectiveTheme === "personalizado" && settings.custom_theme?.mode === "light")
        ? "light"
        : "dark";
    root.dataset.density = settings.density;
    if (settings.terminal_scheme === "claro" || settings.terminal_scheme === "oscuro") {
      root.dataset.termScheme = settings.terminal_scheme;
    } else {
      delete root.dataset.termScheme;
    }
    if (settings.theme === "personalizado" && settings.custom_theme) {
      for (const [token, value] of Object.entries(generateTheme(settings.custom_theme))) {
        root.style.setProperty(`--${token}`, value);
      }
    } else if (settings.accent === DEFAULT_ACCENT) {
      for (const token of ["bg", "side", "surf", "surf2", "surf3", "line", "line-strong", "tx", "tx-strong", "mu", "faint", "acc", "acc-tint"]) root.style.removeProperty(`--${token}`);
      root.style.removeProperty("--acc");
      root.style.removeProperty("--acc-ink");
      root.style.removeProperty("--acc-tint");
    } else {
      root.style.setProperty("--acc", settings.accent);
      root.style.setProperty("--acc-ink", accentInkFor(settings.accent));
      root.style.setProperty("--acc-tint", accentTintFor(settings.accent));
    }
    const px = FONT_SIZE_PX[settings.font_size] ?? FONT_SIZE_PX.normal;
    root.style.fontSize = `${px}px`;

    if (raf) {
      raf(() => {
        raf(() => {
          if (gen === transitionGen) {
            root.classList.remove("theme-transition-disabled");
          }
        });
      });
    } else {
      root.classList.remove("theme-transition-disabled");
    }
  }

  options.onApplied?.(effectiveTheme);
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(
      new CustomEvent(APPEARANCE_CHANGED_EVENT, {
        detail: { settings, effectiveTheme },
      }),
    );
  }
  return effectiveTheme;
}

export function defaultCustomTheme(): ThemeParams { return { ...THEME_PRESETS.noche }; }

export function readTerminalThemeTokens(options?: {
  backgroundToken?: "--bg" | "--term-bg";
}): {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  ansi: string[];
} {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return {
      background: "#050916",
      foreground: "#c8c8d2",
      cursor: "#c8c8d2",
      cursorAccent: "#050916",
      selectionBackground: "rgba(242, 207, 120, 0.22)",
      ansi: [...DEFAULT_TERMINAL_ANSI],
    };
  }
  const style = window.getComputedStyle(document.documentElement);
  const termScheme = document.documentElement.dataset.termScheme;
  const hasIndependentScheme = termScheme === "claro" || termScheme === "oscuro";
  const bgToken = hasIndependentScheme ? "--term-bg" : (options?.backgroundToken ?? "--term-bg");
  const bg =
    style.getPropertyValue(bgToken).trim() ||
    style.getPropertyValue("--term-bg").trim() ||
    style.getPropertyValue("--bg").trim() ||
    "#050916";
  const fg = style.getPropertyValue("--term-fg").trim() || style.getPropertyValue("--tx").trim() || "#c8c8d2";
  const sel = style.getPropertyValue("--term-sel").trim() || "rgba(242, 207, 120, 0.22)";
  return {
    background: bg,
    foreground: fg,
    cursor: fg,
    cursorAccent: bg,
    selectionBackground: sel,
    ansi: Array.from({ length: 16 }, (_, index) => style.getPropertyValue(`--term-ansi-${index}`).trim() || DEFAULT_TERMINAL_ANSI[index]),
  };
}
