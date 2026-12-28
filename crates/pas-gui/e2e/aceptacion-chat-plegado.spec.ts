// Aceptación 2026-12-27: al terminar un turno su proceso se pliega bajo "Trabajó durante X" y se despliega con un clic.
import path from "node:path";
import { describe, expect, it } from "vitest";
import { E2EContext } from "./helpers";
import { abrirChat, rectDeTexto, type B } from "./_chat-linear-comun";

const SHOTS = process.env.PAS_E2E_SHOTS;
const RENGLON = '[data-testid="turn-work-toggle"]';
const PASOS = Array.from({ length: 30 }, (_, i) => ({ type: "tool", title: `paso ${i + 1} listo`, name: "execute", status: "completed" }));
const shot = async (b: B, n: string) => { if (SHOTS) await b.saveScreenshot(path.join(SHOTS, `plegado-${n}.png`)); };
const abierto = (b: B) => b.$(RENGLON).getAttribute("aria-expanded");
const hilo = (b: B) => b.execute(() => {
  const f = document.querySelector(".pas-chat-feed")!;
  return { top: f.scrollTop, resto: f.scrollHeight - f.scrollTop - f.clientHeight, desborda: f.scrollWidth > f.clientWidth + 1 };
}) as Promise<{ top: number; resto: number; desborda: boolean }>;
const enPantalla = (b: B, sel: string) => b.execute((s: string) => {
  const f = document.querySelector(".pas-chat-feed")!.getBoundingClientRect();
  const r = document.querySelector(s)?.getBoundingClientRect();
  return Boolean(r && r.top >= f.top - 1 && r.bottom <= f.bottom + 1);
}, sel) as Promise<boolean>;

describe("Chat · plegado del turno", () => {
  it("se pliega al terminar, se despliega sin perder el lugar, la búsqueda lo abre y al reabrir la app vuelve plegado", async () => {
    const ctx = new E2EContext();
    try {
      let b = await abrirChat(ctx, [
        { type: "thought", text: "Primero reviso todo." },
        { type: "text", text: "Voy paso por paso." },
        ...PASOS,
        { type: "sleep", ms: 2500 },
        { type: "text", text: "Quedó terminado." },
      ]);
      await b.waitUntil(async () => (await rectDeTexto(b, "paso 30 listo")) !== null, { timeout: 20_000, timeoutMsg: "no se ven los pasos mientras trabaja" });
      expect(await b.$(RENGLON).isExisting(), "se pliega antes de terminar").toBe(false);

      await b.$(RENGLON).waitForDisplayed({ timeout: 15_000 });
      expect(await abierto(b)).toBe("false");
      expect(await b.$(RENGLON).getText()).toMatch(/^Trabajó durante \d+ s$/);
      expect(await rectDeTexto(b, "Quedó terminado."), "la respuesta tiene que quedar a la vista").not.toBeNull();
      expect(await rectDeTexto(b, "paso 30 listo")).toBeNull();
      expect(await rectDeTexto(b, "Voy paso por paso.")).toBeNull();
      await shot(b, "cerrado");

      // Desplegar deja el renglón donde estaba, aunque el contenido no entre en pantalla.
      const antes = (await rectDeTexto(b, "Trabajó durante"))!.t;
      await b.$(RENGLON).click();
      await b.waitUntil(async () => (await rectDeTexto(b, "Voy paso por paso.")) !== null, { timeout: 3_000 });
      await b.pause(400);
      expect(Math.abs((await rectDeTexto(b, "Trabajó durante"))!.t - antes), "el renglón se movió al desplegar").toBeLessThanOrEqual(2);
      expect((await hilo(b)).resto, "la prueba necesita que el contenido no entre").toBeGreaterThan(100);
      await b.setWindowSize(760, 800);
      await b.pause(300);
      expect((await hilo(b)).desborda).toBe(false);
      await shot(b, "abierto-760");
      await b.setWindowSize(1280, 800);
      await b.pause(300);
      await shot(b, "abierto");
      await b.$(RENGLON).click();
      await b.waitUntil(async () => (await abierto(b)) === "false", { timeout: 3_000 });

      // Buscar algo plegado lo abre y llega; cerrar la búsqueda no lo pliega.
      await b.keys(["Control", "f"]);
      await b.$(".pas-find-bar input").setValue("paso 17 listo");
      await b.waitUntil(() => enPantalla(b, "mark.pas-find-hit.is-current"), { timeout: 5_000, timeoutMsg: "la búsqueda no llega a lo plegado" });
      await b.$(RENGLON).click();
      await b.pause(300);
      expect(await abierto(b), "con la búsqueda abierta el renglón no pliega").toBe("false");
      await b.$(RENGLON).click();
      await b.$(".pas-find-bar input").click();
      await b.keys(["Escape"]);
      await b.$(".pas-find-bar").waitForExist({ reverse: true, timeout: 3_000 });
      expect(await abierto(b), "cerrar la búsqueda pliega lo que se estaba mirando").toBe("true");

      await ctx.closeApp();
      b = await ctx.openApp();
      await b.$(RENGLON).waitForDisplayed({ timeout: 15_000 });
      expect(await abierto(b)).toBe("false");
      expect(await rectDeTexto(b, "Quedó terminado.")).not.toBeNull();
    } finally {
      await ctx.cleanup();
    }
  }, 120_000);

  it("si estás leyendo más arriba cuando termina, no se pliega ni se mueve", async () => {
    const ctx = new E2EContext();
    try {
      const b = await abrirChat(ctx, [...PASOS, { type: "sleep", ms: 5000 }, { type: "text", text: "Quedó terminado." }]);
      await b.waitUntil(async () => (await rectDeTexto(b, "paso 30 listo")) !== null, { timeout: 20_000 });
      await b.pause(500); // que asiente el desplazamiento automático del último paso
      await b.execute(() => { document.querySelector(".pas-chat-feed")!.scrollTop = 40; });
      await b.pause(300);
      const lugar = await hilo(b);
      expect(lugar.top, "el hilo volvió solo al final").toBe(40);
      expect(lugar.resto, "la prueba necesita estar lejos del final").toBeGreaterThan(100);
      // Fila abierta por el usuario: tiene que seguir abierta al terminar.
      await b.execute(() => { (document.querySelector(".pas-chat-tool-head") as HTMLElement).click(); });
      await b.pause(200);
      const filasAbiertas = () => b.execute(() => document.querySelectorAll(".pas-chat-tool.is-expanded").length) as Promise<number>;
      expect(await filasAbiertas()).toBe(1);
      const paso = (await rectDeTexto(b, "paso 9 listo"))!.t;
      await b.$(RENGLON).waitForExist({ timeout: 15_000 });
      await b.pause(300);
      expect(await abierto(b)).toBe("true");
      expect(await filasAbiertas()).toBe(1);
      const salto = Math.abs((await rectDeTexto(b, "paso 9 listo"))!.t - paso);
      expect(salto, `lo que se leía se movió ${salto}px`).toBeLessThanOrEqual(2);
    } finally {
      await ctx.cleanup();
    }
  }, 120_000);
});
