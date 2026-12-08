// Aceptación 2026-12-07: rediseño etapa 3, Tarea 6 (movimiento reducido). Escrita por el orquestador; no se cambia para que pase.
//  - main.tsx llama installReducedMotion(): con la clase .pas-reduced-motion en <html> (tauri-driver no emula la media query,
//    así que el test la fuerza), ningún .pas-btn, .pas-menu, .pas-dialog-card ni .pas-banner visible anima transform ni filter.
//  - Sin la clase, el botón primario apretado sí escala (press scale(.96) 150 ms con --ease-pas).
//  - :root define --ease-pas y --ease-shape con los valores del spec.
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi } from "./helpers";

type B = WebdriverIO.Browser;

const moving = (b: B) =>
  b.execute(() =>
    [".pas-btn", ".pas-menu", ".pas-dialog-card", ".pas-banner"].flatMap((sel) =>
      Array.from(document.querySelectorAll(sel)).flatMap((el) => {
        const cs = getComputedStyle(el);
        const props = cs.transitionProperty.split(",").map((p) => p.trim());
        const durs = cs.transitionDuration.split(",").map((d) => parseFloat(d));
        const bad = props.filter((p, i) => (p === "all" || p === "transform" || p === "filter") && (durs[i % durs.length] ?? 0) > 0);
        return bad.length ? [`${sel}: ${bad.join(",")}`] : [];
      }),
    ),
  ) as Promise<string[]>;

describe("Rediseño · etapa 3 · tarea 6", () => {
  it("movimiento reducido apaga transform y filter; tokens de curva", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("movimiento");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await addProjectViaUi(b, repo);

      const ease = await b.execute(() => {
        const cs = getComputedStyle(document.documentElement);
        return [cs.getPropertyValue("--ease-pas").replace(/\s/g, ""), cs.getPropertyValue("--ease-shape").replace(/\s/g, "")];
      });
      expect(ease).toEqual(["cubic-bezier(.32,.72,0,1)", "cubic-bezier(.2,0,0,1)"]);

      await b.$(".pas-new-btn").click();
      await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 5_000 });
      const primary = ".pas-dialog-actions .pas-btn.is-primary";
      const press = await b.execute((sel: string) => {
        const cs = getComputedStyle(document.querySelector(sel)!);
        return { prop: cs.transitionProperty, dur: cs.transitionDuration };
      }, primary);
      expect(press.prop).toMatch(/transform/);
      expect(press.dur).toMatch(/0\.15s/);

      await b.execute(() => document.documentElement.classList.add("pas-reduced-motion"));
      await b.pause(50);
      expect(await moving(b)).toEqual([]);
    } finally {
      await ctx.cleanup();
    }
  }, 120_000);
});
