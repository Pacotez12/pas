// Aceptación 2026-12-07: arrastrar una pestaña sobre otro panel para dividir (mockup 2026-12-07-chat-split-franja.html, sección 2).
// Escrita por el orquestador; no se cambia para que pase.
//
// Contrato de DOM:
//  - El arrastre usa eventos de puntero (no HTML5 drag and drop), así WebDriver lo puede manejar.
//  - Arrastrar `.pas-tab` más de 6 px empieza el arrastre; sobre un `.pas-pane` aparece
//    `[data-testid="dock-zone"]` con `data-side="left|right|top|bottom"` según la mitad más cercana al puntero.
//  - Soltar llama a dockTab; la zona desaparece. Soltar fuera de un panel no cambia nada.
//  - Un click corto sobre la pestaña sigue seleccionándola (no arrastra).
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, openFakeAgentSessionViaUi } from "./helpers";

type B = WebdriverIO.Browser;

async function dragTabOntoPane(b: B, tabIndex: number, fx: number, fy: number, release = true) {
  const tab = (await b.$$(".pas-tab"))[tabIndex];
  const pane = await b.$(".pas-pane");
  const t = await b.execute((el: HTMLElement) => el.getBoundingClientRect().toJSON(), tab as unknown as HTMLElement);
  const p = await b.execute((el: HTMLElement) => el.getBoundingClientRect().toJSON(), pane as unknown as HTMLElement);
  const sx = Math.round(t.x + t.width / 2), sy = Math.round(t.y + t.height / 2);
  const ex = Math.round(p.x + p.width * fx), ey = Math.round(p.y + p.height * fy);
  const a = b.action("pointer", { parameters: { pointerType: "mouse" } })
    .move({ x: sx, y: sy, origin: "viewport" })
    .down({ button: 0 })
    .move({ x: sx + 10, y: sy + 10, origin: "viewport", duration: 100 })
    .move({ x: ex, y: ey, origin: "viewport", duration: 300 });
  if (release) await a.up({ button: 0 }).perform();
  else await a.perform(true);
}

describe("Arrastrar pestaña para dividir", () => {
  it("soltar a la derecha deja las dos sesiones lado a lado en una pestaña", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("repo-arrastre");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1400, 900);
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b);
      await openFakeAgentSessionViaUi(b);
      await b.waitUntil(async () => (await b.$$(".pas-tab")).length === 2, { timeout: 10_000 });

      // Click corto: selecciona, no arrastra.
      await (await b.$$(".pas-tab"))[0].click();
      expect(await (await b.$$(".pas-tab"))[0].getAttribute("aria-selected")).toBe("true");
      expect((await b.$$(".pas-tab")).length).toBe(2);

      // Arrastrando hacia la mitad derecha: aparece la zona "right".
      await dragTabOntoPane(b, 1, 0.85, 0.5, false);
      const zone = await b.$('[data-testid="dock-zone"]');
      await zone.waitForDisplayed({ timeout: 3_000 });
      expect(await zone.getAttribute("data-side")).toBe("right");
      await b.action("pointer", { parameters: { pointerType: "mouse" } }).up({ button: 0 }).perform();

      await b.waitUntil(async () => (await b.$$(".pas-split .pas-pane")).length === 2, {
        timeout: 5_000,
        timeoutMsg: "no quedaron dos paneles lado a lado",
      });
      expect((await b.$$(".pas-tab")).length).toBe(0); // con una sola pestaña la barra no se muestra
      expect(await b.$('[data-testid="dock-zone"]').isExisting()).toBe(false);
      const [l, r] = await b.$$(".pas-split .pas-pane");
      const lx = (await l.getLocation()).x, rx = (await r.getLocation()).x;
      expect(rx).toBeGreaterThan(lx);
    } finally {
      await ctx.cleanup();
    }
  }, 180_000);
});
