// Aceptación 2026-12-08 (captura del usuario: "la barra de búsqueda está mal ahí", Skills y MCP).
// Escrita por el orquestador; no se cambia para que pase.
// Contrato: un campo de texto que vive dentro de un contenedor con borde (buscadores con lupa) no dibuja su propio
// fondo, borde ni sombra: el campo es el contenedor. Se mide en Skills y MCP, Ajustes (buscador de atajos) y la paleta.
import { describe, expect, it } from "vitest";
import { E2EContext } from "./helpers";

type B = WebdriverIO.Browser;
const nested = (b: B, where: string) => b.execute((where: string) => {
  const out: string[] = [];
  for (const inp of Array.from(document.querySelectorAll('input:not([type="checkbox"]):not([type="radio"]):not([type="range"])')) as HTMLElement[]) {
    const r = inp.getBoundingClientRect(); if (!r.width || !r.height) continue;
    let p = inp.parentElement, boxed = false;
    for (let i = 0; i < 2 && p; i++, p = p.parentElement) {
      const cs = getComputedStyle(p); const pr = p.getBoundingClientRect();
      if (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== "none" && pr.height < r.height + 30) { boxed = true; break; }
    }
    if (!boxed) continue;
    const cs = getComputedStyle(inp);
    const bg = cs.backgroundColor;
    if (!/rgba\([^)]*,\s*0\)|transparent/.test(bg)) out.push(`${where}: "${inp.getAttribute("placeholder") ?? inp.getAttribute("aria-label")}" tiene fondo propio ${bg}`);
    if (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== "none") out.push(`${where}: "${inp.getAttribute("placeholder") ?? ""}" tiene borde propio`);
    if (cs.boxShadow && cs.boxShadow !== "none") out.push(`${where}: "${inp.getAttribute("placeholder") ?? ""}" tiene sombra propia`);
  }
  return out;
}, where) as Promise<string[]>;

describe("Campo dentro de campo", () => {
  it("los buscadores con lupa no dibujan un segundo campo adentro", async () => {
    const ctx = new E2EContext();
    try {
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1440, 900);
      const problems: string[] = [];
      for (const it of await b.$$(".pas-sidebar .pas-nav-item")) if (String(await b.execute((e: HTMLElement) => e.textContent ?? "", it)).trim().startsWith("Skills y MCP")) { await it.click(); break; }
      await b.pause(500);
      problems.push(...(await nested(b, "Skills y MCP")));
      const q = b.$('[aria-label="Buscar skill o servidor"]'); await q.click(); await b.pause(200);
      problems.push(...(await nested(b, "Skills y MCP con foco")));
      await b.$('.pas-sidebar button[aria-label="Ajustes"]').click();
      await b.$(".pas-set-nav").waitForDisplayed({ timeout: 5_000 });
      for (const it of await b.$$(".pas-set-nav-item")) if (String(await b.execute((e: HTMLElement) => (e.textContent ?? "").trim(), it)) === "Atajos") { await it.click(); break; }
      await b.pause(400);
      problems.push(...(await nested(b, "Ajustes Atajos")));
      await b.keys(["Escape"]);
      await b.keys(["Control", "k"]); await b.pause(400);
      problems.push(...(await nested(b, "Paleta")));
      expect(problems, "\n" + problems.join("\n")).toEqual([]);
    } finally { await ctx.cleanup(); }
  });
});
