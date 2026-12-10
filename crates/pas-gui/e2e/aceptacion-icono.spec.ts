// Aceptación 2026-12-07: rediseño etapa 4, Tarea 10 (mockup 2026-12-07-icono-a-eleccion.html). Escrita por el orquestador; no se cambia para que pase.
//  - Ajustes › Apariencia tiene la tarjeta [data-testid="app-icon-card"] con el ícono grande [data-testid="app-icon-big"],
//    5 chicos [data-testid="app-icon-mini"] (data-variant dorado…oro) y el botón "Personalizado…" [data-testid="app-icon-custom"].
//  - [data-testid="app-icon-next"] cambia el nombre [data-testid="app-icon-name"] a "Medianoche"; durante el cambio el grande tiene .is-swapping
//    con transform scale(0.9); después vuelve a none.
//  - Se aplica de verdad: en el XDG_DATA_HOME de la prueba queda icons/hicolor/512x512/apps/pas.png igual a la variante medianoche,
//    y config.toml guarda app_icon = "medianoche"; al reabrir sigue elegido Medianoche.
//  - Click en un chico elige esa variante (aria-pressed="true").
//  (El error de archivo inválido se cubre en appIcon.test.ts y src-tauri/tests/app_icon.rs: el diálogo nativo de archivos no se maneja desde webdriver.)
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { E2EContext, REPO_ROOT } from "./helpers";

type B = WebdriverIO.Browser;

async function openApariencia(b: B) {
  await b.$('.pas-sidebar button[aria-label="Ajustes"]').click();
  await b.$(".pas-set-nav-item").waitForDisplayed({ timeout: 5_000 });
  for (const it of await b.$$(".pas-set-nav-item")) if ((await it.getText()).trim() === "Apariencia") { await it.click(); break; }
  await b.$('[data-testid="app-icon-card"]').waitForDisplayed({ timeout: 5_000 });
}

describe("Ícono a elección", () => {
  it("elige, anima, aplica y recuerda", async () => {
    const ctx = new E2EContext();
    try {
      await ctx.startPasd();
      let b = await ctx.openApp();
      await openApariencia(b);

      expect(await b.$('[data-testid="app-icon-big"]').isDisplayed()).toBe(true);
      const minis = await b.$$('[data-testid="app-icon-mini"]');
      const ids: (string | null)[] = [];
      for (const m of minis) ids.push(await m.getAttribute("data-variant"));
      expect(ids).toEqual(["dorado", "medianoche", "azul", "papel", "oro"]);
      expect(await b.$('[data-testid="app-icon-custom"]').isDisplayed()).toBe(true);
      expect((await b.$('[data-testid="app-icon-name"]').getText()).trim()).toBe("Dorado");

      await b.$('[data-testid="app-icon-next"]').click();
      const during = await b.execute(() => {
        const el = document.querySelector('[data-testid="app-icon-big"]')!;
        return { swapping: el.classList.contains("is-swapping"), t: getComputedStyle(el).transform };
      });
      expect(during.swapping).toBe(true);
      await b.waitUntil(async () => (await b.$('[data-testid="app-icon-name"]').getText()).trim() === "Medianoche", { timeout: 2_000, timeoutMsg: "no cambió a Medianoche" });
      await b.waitUntil(
        async () => (await b.execute(() => getComputedStyle(document.querySelector('[data-testid="app-icon-big"]')!).transform)) === "none",
        { timeout: 2_000, timeoutMsg: "el ícono grande no volvió a su tamaño" },
      );

      const installed = path.join(ctx.xdgDataHome, "icons/hicolor/512x512/apps/pas.png");
      const variant = path.join(REPO_ROOT, "crates/pas-gui/src-tauri/icons/variants/medianoche.png");
      await b.waitUntil(async () => fs.existsSync(installed), { timeout: 5_000, timeoutMsg: "no se instaló el ícono en hicolor" });
      expect(fs.readFileSync(installed).equals(fs.readFileSync(variant))).toBe(true);
      const cfg = fs.readFileSync(path.join(ctx.xdgConfigHome, "pas/config.toml"), "utf8");
      expect(cfg).toMatch(/app_icon\s*=\s*"medianoche"/);

      await b.$('[data-testid="app-icon-mini"][data-variant="oro"]').click();
      await b.waitUntil(async () => (await b.$('[data-testid="app-icon-mini"][data-variant="oro"]').getAttribute("aria-pressed")) === "true", { timeout: 2_000 });
      await b.$('[data-testid="app-icon-mini"][data-variant="medianoche"]').click();
      await b.waitUntil(async () => (await b.$('[data-testid="app-icon-name"]').getText()).trim() === "Medianoche", { timeout: 2_000 });

      await b.deleteSession();
      b = await ctx.openApp();
      await openApariencia(b);
      expect((await b.$('[data-testid="app-icon-name"]').getText()).trim()).toBe("Medianoche");
    } finally {
      await ctx.cleanup();
    }
  }, 150_000);
});
