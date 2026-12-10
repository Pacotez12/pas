// Aceptación 2026-12-07: Ajustes · Apariencia y temas (mockup 2026-12-07-cuentas-temas.html, parte 3).
// Escrita por el orquestador; no se cambia para que pase.
//
// Contrato de interfaz:
//  - Ajustes tiene la sección "Apariencia" (segunda, después de General) con `[data-testid="settings-appearance"]`.
//  - 4 tarjetas `[data-testid="theme-card"][data-theme=noche|grafito|claro|alto-contraste]` con vista previa; la elegida
//    tiene aria-pressed="true". Elegir un tema pone `data-theme` en <html> al instante (sin recargar) y lo guarda.
//  - "Seguir al sistema" (role="switch"), acento `[data-testid="accent"][data-color]`, tamaño de letra y densidad
//    como controles segmentados (role="radio").
//  - Todo se guarda en config.toml [appearance] y se aplica al abrir la app.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { E2EContext } from "./helpers";

type B = WebdriverIO.Browser;
const lum = (rgb: string) => { const [r, g, bl] = rgb.match(/\d+/g)!.map(Number); return (0.2126 * r + 0.7152 * g + 0.0722 * bl) / 255; };
const bodyBg = (b: B) => b.execute(() => getComputedStyle(document.body).backgroundColor) as Promise<string>;
async function openAppearance(b: B) {
  await b.$('.pas-sidebar button[aria-label="Ajustes"]').click();
  await b.$(".pas-set-nav").waitForDisplayed({ timeout: 5_000 });
  const labels: string[] = [];
  for (const it of await b.$$(".pas-set-nav-item")) labels.push((await it.getText()).trim());
  expect(labels.slice(0, 2)).toEqual(["General", "Apariencia"]);
  for (const it of await b.$$(".pas-set-nav-item")) if ((await it.getText()).trim() === "Apariencia") { await it.click(); break; }
  await b.$('[data-testid="settings-appearance"]').waitForDisplayed({ timeout: 5_000 });
}

describe("Apariencia", () => {
  it("cambia de tema en vivo, guarda en config.toml y lo aplica al reabrir", async () => {
    const ctx = new E2EContext();
    try {
      const cfg = path.join(ctx.xdgConfigHome, "pas", "config.toml");
      fs.mkdirSync(path.dirname(cfg), { recursive: true });
      fs.writeFileSync(cfg, "# nota del usuario\n");
      await ctx.startPasd();
      let b = await ctx.openApp();
      await b.setWindowSize(1600, 1000);
      expect(lum(await bodyBg(b)), "el tema por defecto debe ser oscuro").toBeLessThan(0.2);

      await openAppearance(b);
      const cards = await b.$$('[data-testid="theme-card"]');
      const themes: string[] = [];
      for (const c of cards) themes.push((await c.getAttribute("data-theme"))!);
      // (2026-12-08 rumbo Linear §1) los 4 temas se mantienen y se suma "personalizado" al final.
      expect(themes).toEqual(["noche", "grafito", "claro", "alto-contraste", "personalizado"]);
      expect(await b.$('[data-testid="theme-card"][data-theme="noche"]').getAttribute("aria-pressed")).toBe("true");

      await b.$('[data-testid="theme-card"][data-theme="claro"]').click();
      await b.waitUntil(async () => (await b.execute(() => document.documentElement.dataset.theme)) === "claro", { timeout: 3_000, timeoutMsg: "<html data-theme> no cambia" });
      await b.waitUntil(async () => lum(await bodyBg(b)) > 0.8, { timeout: 3_000, timeoutMsg: "el tema claro no aclara el fondo" });
      // Texto legible en claro: el color del texto principal es oscuro.
      const fg = await b.execute(() => getComputedStyle(document.querySelector(".pas-set-view h1, .pas-set-view h2")!).color) as string;
      expect(lum(fg)).toBeLessThan(0.4);

      expect(await b.$('[role="switch"]').isExisting(), "falta 'Seguir al sistema'").toBe(true);
      const accents = await b.$$('[data-testid="accent"]');
      expect(accents.length).toBeGreaterThanOrEqual(4);
      await b.$('[data-testid="accent"][data-color="#e7b04a"]').click();
      for (const r of await b.$$('[role="radio"]')) if ((await r.getText()).trim() === "Grande") { await r.click(); break; }
      for (const r of await b.$$('[role="radio"]')) if ((await r.getText()).trim() === "Compacta") { await r.click(); break; }

      await b.waitUntil(async () => {
        const t = fs.readFileSync(cfg, "utf8");
        return t.includes("[appearance]") && /theme\s*=\s*"claro"/.test(t) && t.includes("#e7b04a") && /font_size\s*=\s*"grande"/.test(t) && /density\s*=\s*"compacta"/.test(t);
      }, { timeout: 5_000, timeoutMsg: "no se guardó [appearance] en config.toml" });
      expect(fs.readFileSync(cfg, "utf8")).toContain("# nota del usuario");
      const fsize = await b.execute(() => parseFloat(getComputedStyle(document.documentElement).fontSize)) as number;
      expect(fsize).toBeGreaterThan(16);

      // Reabrir: arranca claro.
      await b.deleteSession();
      b = await ctx.openApp();
      await b.waitUntil(async () => (await b.execute(() => document.documentElement.dataset.theme)) === "claro", { timeout: 5_000, timeoutMsg: "al reabrir no aplica el tema guardado" });
      expect(lum(await bodyBg(b))).toBeGreaterThan(0.8);

      // Alto contraste: fondo negro puro.
      await openAppearance(b);
      await b.$('[data-testid="theme-card"][data-theme="alto-contraste"]').click();
      await b.waitUntil(async () => (await bodyBg(b)) === "rgb(0, 0, 0)", { timeout: 3_000, timeoutMsg: "alto contraste no usa fondo negro" });
    } finally { await ctx.cleanup(); }
  });
});
