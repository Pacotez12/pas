// Aceptación 2026-12-07: rediseño etapa 3, Tarea 7 (animaciones 1, 3, 5 y 12). Escrita por el orquestador; no se cambia para que pase.
//  1 Aviso (.pas-banner / .pas-error-bar): transición con transform, 0.25s.
//  3 Diálogo: entra desde scale(.97)+opacity en 140–180 ms (2026-12-13; antes 0.3s). Al cerrar se va al instante (2026-12-07, decisión del orquestador: la salida animada dejaba
//    dos diálogos encimados cuando uno abre otro, p. ej. Nueva sesión → Confianza). Escape: ninguna .pas-dialog-card en el próximo frame.
//  5 Panel nuevo al dividir: transitionProperty "opacity".
// 12 Menú: abre sin transición (transitionDuration 0s en estado abierto).
// (pas no tiene toasts propios; la 9 queda sin pieza hasta que exista una.)
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi } from "./helpers";

describe("Rediseño · etapa 3 · tarea 7", () => {
  it("aviso, diálogo, panel nuevo y menú", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("piezas");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1400, 900);
      await addProjectViaUi(b, repo);

      const aviso = await b.execute(() =>
        [".pas-banner", ".pas-error-bar"].map((cls) => {
          const el = document.createElement("div");
          el.className = cls.slice(1);
          document.body.appendChild(el);
          const cs = getComputedStyle(el);
          const r = { prop: cs.transitionProperty, dur: cs.transitionDuration };
          el.remove();
          return r;
        }),
      );
      for (const a of aviso) {
        expect(a.prop).toMatch(/transform/);
        expect(a.dur).toMatch(/0\.25s/);
      }

      await b.$(".pas-new-btn").click();
      await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 5_000 });
      const entra = await b.execute(() => {
        const cs = getComputedStyle(document.querySelector(".pas-dialog-card")!);
        return { prop: cs.transitionProperty + " " + cs.animationName, dur: cs.transitionDuration + " " + cs.animationDuration };
      });
      expect(entra.prop).toMatch(/transform|pas-/);
      // 2026-12-13 (cola-noche tarea 7): diálogos y menús comparten la entrada de 140–180 ms con --ease-pas (antes 0.3s).
      expect(entra.dur.split(/[ ,]+/).some((d) => { const v = parseFloat(d); return v >= 0.14 && v <= 0.18; })).toBe(true);
      await b.keys(["Escape"]);
      const quedan = await b.execute(() => new Promise<number>((r) => requestAnimationFrame(() => r(document.querySelectorAll(".pas-dialog-card").length))));
      expect(quedan).toBe(0);

      await openFakeAgentSessionViaUi(b);
      await answerTrustIfAsked(b);

      await b.$(".pas-pane .pas-pane-header").click({ button: "right" });
      await b.$(".pas-chat-head-menu").waitForDisplayed({ timeout: 3_000 });
      const menuDur = await b.execute(() => getComputedStyle(document.querySelector(".pas-chat-head-menu")!).transitionDuration);
      // 2026-12-08 rumbo Linear §5: los menús entran en 150 ms desde su origen (lo verifica aceptacion-linear-movimiento).
      expect(menuDur.split(",").some((d) => Math.abs(parseFloat(d) - 0.15) < 0.011)).toBe(true);
      await b.keys(["Escape"]);

      await openFakeAgentSessionViaUi(b, { splitRightFromPane: 0 });
      await answerTrustIfAsked(b);
      await b.waitUntil(async () => (await b.$$(".pas-pane")).length === 2, { timeout: 10_000, timeoutMsg: "no se dividió" });
      const nuevo = await b.execute(() => {
        const panes = document.querySelectorAll(".pas-pane");
        return getComputedStyle(panes[panes.length - 1]).transitionProperty;
      });
      expect(nuevo).toBe("opacity");
    } finally {
      await ctx.cleanup();
    }
  }, 180_000);
});
