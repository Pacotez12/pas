// Aceptación 2026-12-08 (reporte del usuario con capturas de las 23:45). Escrita por el orquestador; no se cambia para que pase.
//  1. Íconos pixelados en la barra lateral: ningún logo o ícono de la barra lateral, pestañas o cabecera usa `filter` (grayscale,
//     blur, etc.): WebKitGTK los rasteriza y se ven pixelados. Lo atenuado va con opacity o color, nunca con filter.
//  2. (Terminal restaurada "pequeña, letras raras": lo investiga quien implementa con capturas; no se mide acá.)
//  3. Paleta (Ctrl+K): "la barra de búsqueda está notoriamente mal puesta". El campo no tiene borde ni anillo propio (el contenedor
//     de la paleta ya enmarca), empieza después del ícono de la lupa (≥ 6 px), queda centrado verticalmente con la lupa (±2 px)
//     y dentro de la paleta con al menos 8 px a cada lado.
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, readTextContent, waitForPaneText } from "./helpers";

type B = WebdriverIO.Browser;

const filters = (b: B) =>
  b.execute(() => {
    const out: string[] = [];
    const roots = [document.querySelector(".pas-sidebar"), ...Array.from(document.querySelectorAll(".pas-pane-header, [role='tablist'], .pas-tabs"))].filter(Boolean) as Element[];
    for (const root of roots) for (const el of [root, ...Array.from(root.querySelectorAll("*"))] as HTMLElement[]) {
      const f = getComputedStyle(el).filter;
      if (f && f !== "none" && el.getBoundingClientRect().width > 0) out.push(`${el.tagName.toLowerCase()}.${el.className?.toString().slice(0, 40)} filter=${f}`);
    }
    return Array.from(new Set(out));
  }) as Promise<string[]>;

describe("Reporte 23:45: pixelados, terminal restaurada y paleta", () => {
  it("sin filtros, misma letra en la restaurada y buscador de la paleta bien puesto", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("reinicio");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1600, 1000);
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b, { command: "/bin/sh -c 'echo historial-uno; echo historial-dos; exec sleep 120'" });
      await answerTrustIfAsked(b);
      await waitForPaneText(b, 0, "historial-dos");
      const problems: string[] = [];

      // 3. Paleta.
      await b.keys(["Control", "k"]);
      const pal = b.$(".pas-pal");
      await pal.waitForDisplayed({ timeout: 5_000 });
      await b.pause(300);
      const p = (await b.execute(() => {
        const pal = document.querySelector(".pas-pal")!.getBoundingClientRect();
        const ico = document.querySelector(".pas-pal-q-wrap svg, .pas-pal-search-ico")!.getBoundingClientRect();
        const inp = document.querySelector(".pas-pal input") as HTMLInputElement;
        const r = inp.getBoundingClientRect();
        const cs = getComputedStyle(inp);
        const bw = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderLeftWidth);
        const visibleBorder = bw > 0 && cs.borderTopStyle !== "none" && !/rgba\(.*,\s*0\)|transparent/.test(cs.borderTopColor);
        return { pal: { l: pal.left, r: pal.right }, ico: { r: ico.right, cy: (ico.top + ico.bottom) / 2 }, inp: { l: r.left, r: r.right, cy: (r.top + r.bottom) / 2 },
          focused: document.activeElement === inp, outline: cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0, shadow: cs.boxShadow !== "none", border: visibleBorder };
      })) as { pal: { l: number; r: number }; ico: { r: number; cy: number }; inp: { l: number; r: number; cy: number }; focused: boolean; outline: boolean; shadow: boolean; border: boolean };
      if (!p.focused) problems.push("paleta: el campo no tiene el foco al abrir");
      if (p.outline || p.shadow || p.border) problems.push(`paleta: el campo tiene borde/anillo propio (outline=${p.outline} shadow=${p.shadow} border=${p.border})`);
      if (p.inp.l < p.ico.r + 6) problems.push(`paleta: el campo empieza encima de la lupa (${Math.round(p.inp.l)} < ${Math.round(p.ico.r + 6)})`);
      if (Math.abs(p.inp.cy - p.ico.cy) > 2) problems.push(`paleta: campo y lupa desalineados ${Math.round(p.inp.cy - p.ico.cy)} px`);
      if (p.inp.l < p.pal.l + 8 || p.inp.r > p.pal.r - 8) problems.push("paleta: el campo toca o se sale del borde de la paleta");
      await b.keys("Escape");

      // 2 y 1. Reinicio -> interrumpida.
      await b.pause(6_000);
      await ctx.killPasd();
      await ctx.startPasd();
      await b.waitUntil(async () => (await readTextContent(b, ".pas-sidebar")).includes("Interrumpidas"), { timeout: 20_000 });
      await b.pause(500);
      await (await b.$(".pas-sidebar [data-session-id]")).click();
      await b.$('[data-testid="interrupted-band"]').waitForDisplayed({ timeout: 5_000 });
      await waitForPaneText(b, 0, "historial-uno");
      for (const w of [1600, 960]) {
        await b.setWindowSize(w, 1000);
        await b.pause(300);
        problems.push(...(await filters(b)).map((f) => `${w}px filtro: ${f}`));
      }
      expect(problems, "\n" + problems.join("\n")).toEqual([]);
    } finally {
      await ctx.cleanup();
    }
  }, 180_000);
});
