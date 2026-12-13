// Aceptación 2026-12-07: rediseño, etapa 2 (spec docs/superpowers/specs/2026-12-07-pas-diseno.md → Componentes).
// Escrita por el orquestador; no se cambia para que pase.
//
// Tarea 3 · botones, teclas, campos, switches y tarjetas (sobre la app real, tema Medianoche):
//  - .pas-btn.is-primary: radio 6px, peso 500. (2026-12-08: reemplazado por las reglas Linear aprobadas por el usuario:
//    sin píldoras, sin degradados; antes pedía radio ≥ 999px, degradado y luz interior.)
//  - .pas-btn sin modificador (secundario): neutro, sin el color de acento (antes --acc2).
//  - Input con foco: box-shadow que incluye el color de --acc.
//  - kbd dentro de un botón: radio 4px.
//  - Tarjeta del diálogo (.pas-dialog-card): radio 12px (escala 6/8/12 desde 2026-12-13).
//  - Switch (role=switch) de Ajustes: 34×20.
import { describe, expect, it } from "vitest";
import { E2EContext } from "./helpers";

type B = WebdriverIO.Browser;

const style = (b: B, sel: string, props: string[]) =>
  b.execute(
    (s: string, ps: string[]) => {
      const el = document.querySelector(s) as HTMLElement | null;
      if (!el) return null;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return { ...Object.fromEntries(ps.map((p) => [p, cs.getPropertyValue(p)])), w: r.width, h: r.height };
    },
    sel,
    props,
  ) as Promise<Record<string, string | number> | null>;

const resolveColor = (b: B, v: string) =>
  b.execute((n: string) => {
    const p = document.createElement("div");
    p.style.color = `var(${n})`;
    document.body.appendChild(p);
    const c = getComputedStyle(p).color;
    p.remove();
    return c;
  }, v) as Promise<string>;

describe("Rediseño · etapa 2 · tarea 3", () => {
  it("botones cápsula con relieve, teclas, campos, switch y tarjetas", async () => {
    const ctx = new E2EContext();
    try {
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1400, 900);

      // 2026-12-08 (mockup barra-linear): Nueva sesión es un ícono y el atajo va en el tooltip; ya no hay tecla en la barra.

      await b.$(".pas-new-btn").click();
      await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });

      const card = await style(b, ".pas-dialog-card", ["border-radius"]);
      expect(card!["border-radius"]).toBe("12px"); // 2026-12-13 escala de radios 6/8/12 (antes 16)

      const primary = await style(b, ".pas-dialog-actions .pas-btn.is-primary", ["border-radius", "background-image", "box-shadow", "font-weight"]);
      expect(parseFloat(String(primary!["border-radius"]))).toBe(6);
      expect(String(primary!["background-image"])).not.toContain("gradient");
      expect(primary!["font-weight"]).toBe("500");

      const secondary = await style(b, ".pas-dialog-actions .pas-btn:not(.is-primary)", ["color"]);
      expect(secondary!.color).not.toBe(await resolveColor(b, "--acc2"));

      const input = await b.$(".pas-dialog-card input[type='text'], .pas-dialog-card input:not([type])");
      await input.click();
      const focused = await style(b, ".pas-dialog-card input:focus", ["box-shadow"]);
      const acc = (await resolveColor(b, "--acc")).replace(/\s+/g, "");
      expect(String(focused!["box-shadow"]).replace(/\s+/g, "")).toContain(acc.replace(/\)$/, ""));

      await b.keys(["Escape"]);
      await b.$('.pas-sidebar button[aria-label="Ajustes"]').click();
      await b.$(".pas-set-nav").waitForDisplayed({ timeout: 5_000 });
      const sw = await style(b, "[role='switch']", []);
      expect(sw, "no hay switch en Ajustes").not.toBeNull();
      expect(Math.round(Number(sw!.w))).toBe(34);
      expect(Math.round(Number(sw!.h))).toBe(20);
    } finally {
      await ctx.cleanup();
    }
  }, 120_000);
});
