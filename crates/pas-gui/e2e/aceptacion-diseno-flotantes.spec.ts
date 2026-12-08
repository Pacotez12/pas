// Aceptación 2026-12-07: rediseño etapa 2, Tarea 5 (flotantes, diálogos, avisos y vacíos).
// Spec docs/superpowers/specs/2026-12-07-pas-diseno.md → Componentes; mockup estados-flotantes.
// Escrita por el orquestador; no se cambia para que pase.
//
//  - Paleta Ctrl+K (.pas-pal) y menú contextual (.pas-menu): backdrop-filter con blur, radio entre 12 y 14px.
//  - Ítem activo de la paleta (.pas-pal-it.is-active): neutro, sin degradado (cambiado 2026-12-08, rumbo Linear).
//  - Fondo del diálogo (.pas-dialog-backdrop): backdrop-filter blur(3px).
//  - Título del diálogo (#new-session-title): Inter, peso 600, nunca la serif.
//  (pas hoy no tiene toasts propios: el aviso de la mini lista .pas-mini-notice usa radio 13–14px si se muestra.)
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi } from "./helpers";

type B = WebdriverIO.Browser;

const look = (b: B, sel: string) =>
  b.execute((s: string) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const cs = getComputedStyle(el);
    return {
      blur: cs.getPropertyValue("backdrop-filter") || cs.getPropertyValue("-webkit-backdrop-filter"),
      radius: parseFloat(cs.borderTopLeftRadius),
      bg: cs.backgroundImage,
      font: cs.fontFamily,
      weight: cs.fontWeight,
    };
  }, sel) as Promise<{ blur: string; radius: number; bg: string; font: string; weight: string } | null>;

describe("Rediseño · etapa 2 · tarea 5", () => {
  it("paleta, menús y diálogos de vidrio", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("flotantes");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1400, 900);
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b);
      await answerTrustIfAsked(b);

      await b.$("body").click();
      await b.keys(["Control", "k"]);
      await b.$(".pas-pal").waitForDisplayed({ timeout: 3_000 });
      const pal = await look(b, ".pas-pal");
      expect(pal!.blur).toContain("blur");
      expect(pal!.radius).toBeGreaterThanOrEqual(12);
      expect(pal!.radius).toBeLessThanOrEqual(14);
      await b.waitUntil(async () => b.$(".pas-pal-it.is-active").isExisting(), { timeout: 3_000, timeoutMsg: "la paleta no marca un ítem activo" });
      expect((await look(b, ".pas-pal-it.is-active"))!.bg, "2026-12-08 rumbo Linear: ítem activo neutro, sin degradado").not.toContain("linear-gradient");
      await b.keys(["Escape"]);

      await b.$(".pas-pane .pas-pane-header").click({ button: "right" });
      await b.$(".pas-menu").waitForDisplayed({ timeout: 3_000 });
      const menu = await look(b, ".pas-menu");
      expect(menu!.blur).toContain("blur");
      expect(menu!.radius).toBeGreaterThanOrEqual(12);
      expect(menu!.radius).toBeLessThanOrEqual(14);
      await b.keys(["Escape"]);

      await b.$(".pas-new-btn").click();
      await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 5_000 });
      expect((await look(b, ".pas-dialog-backdrop"))!.blur).toContain("blur(3px)");
      const title = await look(b, "#new-session-title");
      expect(title!.font).toContain("Inter");
      expect(title!.font).not.toContain("Hedvig");
      expect(title!.weight).toBe("600");
    } finally {
      await ctx.cleanup();
    }
  }, 150_000);
});
