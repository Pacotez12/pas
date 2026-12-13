import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACCENT_OPTIONS,
  DEFAULT_ACCENT,
  DEFAULT_APPEARANCE,
  THEME_OPTIONS,
  FONT_SIZE_PX,
  accentInkFor,
  accentTintFor,
  applyAppearance,
  readTerminalThemeTokens,
  resolveEffectiveTheme,
} from "./appearance";

function createFakeDoc() {
  const classes = new Set<string>();
  const styles = new Map<string, string>();
  const dataset: Record<string, string> = {};
  const root = {
    dataset,
    classList: {
      add: (c: string) => classes.add(c),
      remove: (c: string) => classes.delete(c),
      contains: (c: string) => classes.has(c),
    },
    style: {
      fontSize: "",
      setProperty: (k: string, v: string) => styles.set(k, v),
      getPropertyValue: (k: string) => styles.get(k) ?? "",
      removeProperty: (k: string) => { const v = styles.get(k) ?? ""; styles.delete(k); return v; },
    },
  };
  return {
    documentElement: root,
    classes,
    styles,
    dataset,
  };
}

describe("appearance state and theme engine", () => {
  it("resolves theme directly when follow_system is false", () => {
    expect(
      resolveEffectiveTheme({ ...DEFAULT_APPEARANCE, theme: "grafito", follow_system: false }, false),
    ).toBe("grafito");
    expect(
      resolveEffectiveTheme(
        { ...DEFAULT_APPEARANCE, theme: "alto-contraste", follow_system: false },
        true,
      ),
    ).toBe("alto-contraste");
  });

  it("resolves noche or claro from system preference when follow_system is true", () => {
    expect(
      resolveEffectiveTheme({ ...DEFAULT_APPEARANCE, theme: "grafito", follow_system: true }, true),
    ).toBe("noche");
    expect(
      resolveEffectiveTheme({ ...DEFAULT_APPEARANCE, theme: "noche", follow_system: true }, false),
    ).toBe("claro");
  });

  it("picks high-contrast ink and translucent tint for accent colors", () => {
    expect(accentInkFor("#e7b04a")).toBe("#1d1200");
    expect(accentInkFor("#6f9bff")).toBe("#0a1228");
    expect(accentInkFor("#1a2b6d")).toBe("#ffffff");
    expect(accentTintFor("#6f9bff")).toBe("rgba(111, 155, 255, 0.14)");
  });

  it("applies theme, density, accent, fontSize and disables transitions for 2 frames", () => {
    const fake = createFakeDoc();
    const rafQueue: FrameRequestCallback[] = [];
    const scheduleFrame = (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    const onChanged = vi.fn();

    const effective = applyAppearance(
      {
        theme: "claro",
        follow_system: false,
        accent: "#6f9bff",
        font_size: "grande",
        density: "compacta",
        app_icon: "dorado",
      },
      {
        doc: fake as unknown as Document,
        systemPrefersDark: true,
        scheduleFrame,
        onApplied: onChanged,
      },
    );

    expect(effective).toBe("claro");
    expect(fake.dataset.theme).toBe("claro");
    expect(fake.dataset.density).toBe("compacta");
    expect(fake.documentElement.style.fontSize).toBe(`${FONT_SIZE_PX.grande}px`);
    expect(fake.styles.get("--acc")).toBe("#6f9bff");
    expect(fake.styles.get("--acc-tint")).toBe("rgba(111, 155, 255, 0.14)");
    expect(fake.classes.has("theme-transition-disabled")).toBe(true);
    expect(onChanged).toHaveBeenCalledTimes(1);

    // Frame 1: still disabled
    rafQueue.shift()!(16);
    expect(fake.classes.has("theme-transition-disabled")).toBe(true);
    // Frame 2: re-enabled
    rafQueue.shift()!(32);
    expect(fake.classes.has("theme-transition-disabled")).toBe(false);
  });
});

// Aceptación 2026-12-07 (rediseño, etapa 1). Escrita por el orquestador; no se cambia para que pase.
describe("acento azul por defecto", () => {
  it("el acento por defecto es azul y es la primera opción; el dorado sigue disponible", () => {
    expect(DEFAULT_ACCENT).toBe("#5e8bff");
    expect(DEFAULT_APPEARANCE.accent).toBe(DEFAULT_ACCENT);
    expect(ACCENT_OPTIONS[0].color).toBe("#5e8bff");
    expect(ACCENT_OPTIONS.map((o) => o.color)).toContain("#e7b04a");
  });

  it("con el acento por defecto manda el tema: no deja --acc inline (Papel usa su propio azul)", () => {
    const fake = createFakeDoc();
    fake.styles.set("--acc", "#e7b04a");
    fake.styles.set("--acc-ink", "#1d1200");
    fake.styles.set("--acc-tint", "rgba(231, 176, 74, 0.14)");
    applyAppearance({ ...DEFAULT_APPEARANCE, theme: "claro" }, { doc: fake as unknown as Document, systemPrefersDark: true, scheduleFrame: () => 0 });
    expect(fake.documentElement.style.getPropertyValue("--acc")).toBe("");
    expect(fake.documentElement.style.getPropertyValue("--acc-ink")).toBe("");
    expect(fake.documentElement.style.getPropertyValue("--acc-tint")).toBe("");
  });

  it("un acento elegido por el usuario (el dorado de antes) se sigue respetando", () => {
    const fake = createFakeDoc();
    applyAppearance({ ...DEFAULT_APPEARANCE, accent: "#e7b04a" }, { doc: fake as unknown as Document, systemPrefersDark: true, scheduleFrame: () => 0 });
    expect(fake.styles.get("--acc")).toBe("#e7b04a");
    expect(fake.styles.get("--acc-ink")).toBe("#1d1200");
  });

  it("las vistas previas de los temas muestran Medianoche y Papel", () => {
    const noche = THEME_OPTIONS.find((t) => t.id === "noche")!;
    const claro = THEME_OPTIONS.find((t) => t.id === "claro")!;
    expect(noche.preview).toMatchObject({ bg: "#08090c", side: "#0c0d11", acc: "#5e8bff" });
    expect(claro.preview).toMatchObject({ bg: "#f6f4ee", side: "#eeeae0", acc: "#2f5fd0" });
  });
});

function computeRootCssVars(css: string, dataset: Record<string, string>): Record<string, string> {
  const attrToDatasetKey = (attr: string) =>
    attr.replace(/^data-/, "").replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());

  const matches: Array<{ specificity: number; order: number; body: string }> = [];
  let order = 0;
  for (const match of css.matchAll(/(?:^|\n)(:root(?:\[data-[a-z-]+="[^"]+"\])*)\s*\{([^}]*)\}/g)) {
    const selector = match[1];
    const body = match[2];
    const attrs = [...selector.matchAll(/\[data-([a-z-]+)="([^"]+)"\]/g)];
    const allMatch = attrs.every(([, name, val]) => dataset[attrToDatasetKey(`data-${name}`)] === val);
    if (allMatch) {
      matches.push({ specificity: 1 + attrs.length, order: order++, body });
    }
  }
  matches.sort((a, b) => a.specificity - b.specificity || a.order - b.order);

  const vars: Record<string, string> = {};
  for (const rule of matches) {
    for (const decl of rule.body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
      vars[decl[1]] = decl[2].trim();
    }
  }
  return vars;
}

describe("tema de la terminal independiente (data-term-scheme)", () => {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;

  afterEach(() => {
    globalThis.window = origWindow;
    globalThis.document = origDocument;
  });

  it("pone data-term-scheme en <html> para claro/oscuro y lo quita para app", () => {
    const fake = createFakeDoc();
    applyAppearance(
      { ...DEFAULT_APPEARANCE, terminal_scheme: "oscuro" } as typeof DEFAULT_APPEARANCE,
      { doc: fake as unknown as Document, systemPrefersDark: false, scheduleFrame: () => 0 },
    );
    expect(fake.dataset.termScheme).toBe("oscuro");

    applyAppearance(
      { ...DEFAULT_APPEARANCE, terminal_scheme: "claro" } as typeof DEFAULT_APPEARANCE,
      { doc: fake as unknown as Document, systemPrefersDark: true, scheduleFrame: () => 0 },
    );
    expect(fake.dataset.termScheme).toBe("claro");

    applyAppearance(
      { ...DEFAULT_APPEARANCE, terminal_scheme: "app" } as typeof DEFAULT_APPEARANCE,
      { doc: fake as unknown as Document, systemPrefersDark: true, scheduleFrame: () => 0 },
    );
    expect("termScheme" in fake.dataset).toBe(false);
  });

  it("readTerminalThemeTokens devuelve los colores reales de Medianoche con app en Papel + terminal oscura, y viceversa", () => {
    const themeCss = fs.readFileSync(path.resolve(__dirname, "../theme.css"), "utf8");
    const fake = createFakeDoc();

    globalThis.document = fake as unknown as Document;
    globalThis.window = {
      getComputedStyle: () => ({
        getPropertyValue: (prop: string) => computeRootCssVars(themeCss, fake.dataset)[prop] ?? "",
      }),
    } as unknown as Window & typeof globalThis;

    applyAppearance(
      { ...DEFAULT_APPEARANCE, theme: "claro", terminal_scheme: "oscuro" } as typeof DEFAULT_APPEARANCE,
      { doc: fake as unknown as Document, systemPrefersDark: false, scheduleFrame: () => 0 },
    );
    expect(readTerminalThemeTokens()).toMatchObject({
      background: "#060709",
      foreground: "#c8c8d2",
      selectionBackground: "rgba(242, 207, 120, 0.22)",
    });
    expect(readTerminalThemeTokens({ backgroundToken: "--bg" })).toMatchObject({
      background: "#060709",
      foreground: "#c8c8d2",
    });
    expect(readTerminalThemeTokens().ansi[1]).toBe("#d97a7a");

    applyAppearance(
      { ...DEFAULT_APPEARANCE, theme: "alto-contraste", terminal_scheme: "claro" } as typeof DEFAULT_APPEARANCE,
      { doc: fake as unknown as Document, systemPrefersDark: true, scheduleFrame: () => 0 },
    );
    expect(readTerminalThemeTokens({ backgroundToken: "--bg" })).toMatchObject({
      background: "#fbf9f4",
      foreground: "#1d1c1a",
      selectionBackground: "rgba(183, 121, 31, 0.2)",
    });
    expect(readTerminalThemeTokens().ansi[1]).toBe("#b3364a");

    applyAppearance(
      { ...DEFAULT_APPEARANCE, theme: "claro", terminal_scheme: "app" } as typeof DEFAULT_APPEARANCE,
      { doc: fake as unknown as Document, systemPrefersDark: false, scheduleFrame: () => 0 },
    );
    expect("termScheme" in fake.dataset).toBe(false);
    expect(readTerminalThemeTokens({ backgroundToken: "--bg" }).background).toBe("#f6f4ee");
    expect(readTerminalThemeTokens().background).toBe("#fbf9f4");
  });
});
