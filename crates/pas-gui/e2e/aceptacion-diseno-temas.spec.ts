// Aceptación 2026-12-07: rediseño, etapa 1 (temas Medianoche/Papel, Inter, Hedvig en tres momentos).
// Spec: docs/superpowers/specs/2026-12-07-pas-diseno.md. Escrita por el orquestador; no se cambia para que pase.
//
// Contrato de interfaz:
//  - Tema por defecto "noche" = Medianoche (fondo #08090c); "claro" = Papel (fondo #f6f4ee).
//  - Acento por defecto azul: #5e8bff en Medianoche, #2f5fd0 en Papel (el tema manda si el acento es el por defecto).
//  - Tarjetas de tema con nombres visibles "Medianoche" y "Papel".
//  - Interfaz en Inter Variable (empaquetada), serif Hedvig Letters Serif solo con clase .pas-serif.
//  - Bienvenida (sin pestañas): `.pas-empty-main h2.pas-serif` 34px con el saludo según la hora.
//  - Todos: `[data-testid="ov-counts"]` con tres `.pas-serif` de 64px: te necesitan, trabajando, terminaron hoy.
//  - Ajustes › "Acerca de pas" (`[data-testid="settings-about"]`): logo, "pas" en .pas-serif 46px y la versión.
import { describe, expect, it } from "vitest";
import { E2EContext } from "./helpers";

type B = WebdriverIO.Browser;
const bodyBg = (b: B) => b.execute(() => getComputedStyle(document.body).backgroundColor) as Promise<string>;
const cssVar = (b: B, name: string) =>
  b.execute((n) => {
    const probe = document.createElement("div");
    probe.style.color = `var(${n})`;
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  }, name) as Promise<string>;

async function openSettings(b: B, label: string) {
  await b.$('.pas-sidebar button[aria-label="Ajustes"]').click();
  await b.$(".pas-set-nav").waitForDisplayed({ timeout: 5_000 });
  for (const it of await b.$$(".pas-set-nav-item")) if ((await it.getText()).trim() === label) { await it.click(); return; }
  throw new Error(`no existe la sección de Ajustes "${label}"`);
}

describe("Rediseño · etapa 1", () => {
  it("Medianoche por defecto, Papel como claro, acento azul de cada tema", async () => {
    const ctx = new E2EContext();
    try {
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1600, 1000);
      expect(await bodyBg(b)).toBe("rgb(8, 9, 12)");
      expect(await cssVar(b, "--acc")).toBe("rgb(94, 139, 255)");

      await openSettings(b, "Apariencia");
      await b.$('[data-testid="settings-appearance"]').waitForDisplayed({ timeout: 5_000 });
      expect((await b.$('[data-testid="theme-card"][data-theme="noche"]').getText())).toContain("Medianoche");
      expect((await b.$('[data-testid="theme-card"][data-theme="claro"]').getText())).toContain("Papel");
      await b.$('[data-testid="theme-card"][data-theme="claro"]').click();
      await b.waitUntil(async () => (await bodyBg(b)) === "rgb(246, 244, 238)", { timeout: 3_000, timeoutMsg: "Papel no pone el fondo #f6f4ee" });
      expect(await cssVar(b, "--acc")).toBe("rgb(47, 95, 208)");
    } finally { await ctx.cleanup(); }
  }, 120_000);

  it("Inter en la interfaz y Hedvig solo en bienvenida, Todos y Acerca de pas", async () => {
    const ctx = new E2EContext();
    try {
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1600, 1000);
      await b.execute(() => document.fonts.ready.then(() => true));
      expect(await b.execute(() => getComputedStyle(document.body).fontFamily)).toMatch(/^"?Inter Variable/);
      expect(await b.execute(() => document.fonts.check('16px "Inter Variable"'))).toBe(true);
      expect(await b.execute(() => document.fonts.check('34px "Hedvig Letters Serif"'))).toBe(true);

      // Bienvenida: saludo según la hora, en serif 34px.
      const h2 = b.$(".pas-empty-main h2");
      await h2.waitForDisplayed({ timeout: 5_000 });
      const hour = (await b.execute(() => new Date().getHours())) as number;
      const expected = hour >= 5 && hour < 12 ? "Buen día." : hour >= 12 && hour < 20 ? "Buenas tardes." : "Buenas noches.";
      expect((await h2.getText()).trim()).toBe(expected);
      expect(await h2.getAttribute("class")).toContain("pas-serif");
      expect(await b.execute(() => getComputedStyle(document.querySelector(".pas-empty-main h2")!).fontSize)).toBe("34px");
      expect(await b.execute(() => getComputedStyle(document.querySelector(".pas-empty-main h2")!).fontFamily)).toMatch(/Hedvig Letters Serif/);

      // Lo de trabajo nunca en serif.
      const nonSerif = (await b.execute(() =>
        [...document.querySelectorAll(".pas-btn, .pas-nav-item, .pas-empty-main p, .pas-sidebar *")]
          .filter((el) => /Hedvig/.test(getComputedStyle(el).fontFamily)).length)) as number;
      expect(nonSerif, "botones, navegación o barra lateral usan la serif").toBe(0);

      // Todos: tres números grandes en serif.
      for (const it of await b.$$(".pas-nav-item")) if ((await it.getText()).trim() === "Todos") { await it.click(); break; }
      const counts = b.$('[data-testid="ov-counts"]');
      await counts.waitForDisplayed({ timeout: 5_000 });
      const nums = (await b.execute(() =>
        [...document.querySelectorAll('[data-testid="ov-counts"] .pas-serif')].map((el) => ({ t: el.textContent!.trim(), fs: getComputedStyle(el).fontSize })))) as { t: string; fs: string }[];
      expect(nums.length).toBe(3);
      for (const n of nums) { expect(n.t).toMatch(/^\d+$/); expect(n.fs).toBe("64px"); }
      const labels = (await counts.getText()).replace(/\s+/g, " ");
      expect(labels.indexOf("te necesitan")).toBeGreaterThanOrEqual(0);
      expect(labels.indexOf("te necesitan")).toBeLessThan(labels.indexOf("trabajando"));
      expect(labels.indexOf("trabajando")).toBeLessThan(labels.indexOf("terminaron hoy"));

      // Acerca de pas.
      await openSettings(b, "Acerca de pas");
      const about = b.$('[data-testid="settings-about"]');
      await about.waitForDisplayed({ timeout: 5_000 });
      expect(await about.$("img").isExisting()).toBe(true);
      const word = (await b.execute(() => {
        const el = [...document.querySelectorAll('[data-testid="settings-about"] .pas-serif')].find((e) => e.textContent!.trim() === "pas");
        return el ? getComputedStyle(el).fontSize : null;
      })) as string | null;
      expect(word, "falta \"pas\" en serif").toBe("46px");
      expect(await about.getText()).toMatch(/\d+\.\d+\.\d+/);

      // Diálogos siguen en Inter: el título del diálogo de nueva sesión no usa la serif.
      await b.keys(["Control", "Shift", "t"]);
      const dlg = b.$(".pas-dialog-card");
      await dlg.waitForDisplayed({ timeout: 5_000 });
      expect(await b.execute(() => [...document.querySelectorAll(".pas-dialog-card *")].some((el) => /Hedvig/.test(getComputedStyle(el).fontFamily)))).toBe(false);
    } finally { await ctx.cleanup(); }
  }, 120_000);
});
