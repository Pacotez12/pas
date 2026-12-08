// Aceptación 2026-12-08 (captura del usuario: "Estado / Proyecto", texto mal centrado). Escrita por el orquestador.
// Contrato: en el selector Estado/Proyecto de la barra lateral, en los dos modos, el texto del botón activo queda centrado
// en la marca (.pas-sb-seg-ind) con ±1 px horizontal y vertical, y la marca no deja afuera texto.
import { describe, expect, it } from "vitest";
import { E2EContext } from "./helpers";

describe("Selector Estado/Proyecto", () => {
  it("texto centrado en la marca en los dos modos", async () => {
    const ctx = new E2EContext();
    try {
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1280, 800);
      const problems: string[] = [];
      for (const mode of ["Estado", "Proyecto", "Estado"]) {
        for (const btn of await b.$$(".pas-sb-seg-btn")) if (String(await b.execute((e: HTMLElement) => (e.textContent ?? "").trim(), btn)) === mode) { await btn.click(); break; }
        await b.pause(450);
        const m = (await b.execute(() => {
          const ind = document.querySelector(".pas-sb-seg-ind")!.getBoundingClientRect();
          const btn = document.querySelector(".pas-sb-seg-btn.is-active") as HTMLElement;
          const range = document.createRange(); range.selectNodeContents(btn);
          const t = range.getBoundingClientRect();
          return { dx: (t.left + t.right) / 2 - (ind.left + ind.right) / 2, dy: (t.top + t.bottom) / 2 - (ind.top + ind.bottom) / 2, inside: t.left >= ind.left - 0.5 && t.right <= ind.right + 0.5 };
        })) as { dx: number; dy: number; inside: boolean };
        if (Math.abs(m.dx) > 1) problems.push(`${mode}: texto corrido ${m.dx.toFixed(1)} px en horizontal`);
        if (Math.abs(m.dy) > 1) problems.push(`${mode}: texto corrido ${m.dy.toFixed(1)} px en vertical`);
        if (!m.inside) problems.push(`${mode}: el texto se sale de la marca`);
      }
      expect(problems, "\n" + problems.join("\n")).toEqual([]);
    } finally { await ctx.cleanup(); }
  });
});
