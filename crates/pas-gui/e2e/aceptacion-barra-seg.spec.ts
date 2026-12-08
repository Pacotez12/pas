// Regresión 2026-12-07: la fila "Sesiones · N / Estado / Proyecto / filas compactas" de la barra lateral
// heredaba estilos de otro `.pas-seg` y el botón de filas compactas quedaba cortado contra el borde.
import { describe, expect, it } from "vitest";
import { E2EContext } from "./helpers";

describe("Barra lateral · fila Sesiones", () => {
  it("la fila entra completa en la barra a cualquier ancho de ventana", async () => {
    const ctx = new E2EContext();
    try {
      await ctx.startPasd();
      const b = await ctx.openApp();
      for (const [w, h] of [[760, 700], [1280, 800], [1920, 1080]] as const) {
        await b.setWindowSize(w, h);
        await b.$('[data-testid="sidebar-compact"]').waitForDisplayed({ timeout: 5_000 });
        const r = (await b.execute(() => {
          const side = document.querySelector(".pas-sidebar")!.getBoundingClientRect();
          const row = document.querySelector(".pas-sb-seg") as HTMLElement;
          const btn = document.querySelector('[data-testid="sidebar-compact"]')!.getBoundingClientRect();
          const pad = parseFloat(getComputedStyle(document.querySelector(".pas-sidebar")!).paddingRight) || 0;
          return { sideRight: side.right - pad, btnRight: btn.right, btnW: btn.width, rowOver: row.scrollWidth - row.clientWidth };
        })) as { sideRight: number; btnRight: number; btnW: number; rowOver: number };
        expect(r.rowOver, `ancho ${w}`).toBeLessThanOrEqual(0);
        expect(r.btnW, `ancho ${w}`).toBeGreaterThanOrEqual(22);
        expect(r.btnRight, `ancho ${w}`).toBeLessThanOrEqual(r.sideRight + 0.5);
        if (process.env.PAS_SHOT_DIR) await b.saveScreenshot(`${process.env.PAS_SHOT_DIR}/barra-${w}.png`);
      }
    } finally {
      await ctx.cleanup();
    }
  }, 120_000);
});
