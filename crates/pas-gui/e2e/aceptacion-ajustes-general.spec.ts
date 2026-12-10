// Aceptación 2026-12-07: Ajustes · General (mockup aprobado ajustes-general-2325.html) y engranaje que abre Ajustes.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { E2EContext } from "./helpers";

describe("Ajustes · General", () => {
  it("el engranaje abre General; los cambios se guardan en config.toml sin perder lo demás", async () => {
    const ctx = new E2EContext();
    try {
      const cfg = path.join(ctx.xdgConfigHome, "pas", "config.toml");
      fs.writeFileSync(cfg, "# nota del usuario\n[waiting_patterns]\nclaude = [\"Do you want\"]\n");
      await ctx.startPasd();
      const b = await ctx.openApp();

      await b.$('.pas-sidebar button[aria-label="Ajustes"]').click();
      const general = b.$('[data-testid="settings-general"]');
      await general.waitForDisplayed({ timeout: 5_000, timeoutMsg: "el engranaje no abrió Ajustes · General" });
      expect(await b.$(".pas-set-nav-item.is-active").getText()).toContain("General");
      expect(await b.$(".pas-acc-view, .pas-accounts-view").isExisting()).toBe(false);

      // Nav: General, Git, Terminal, Agentes, Atajos; todas con ícono.
      const labels: string[] = [];
      for (const it of await b.$$(".pas-set-nav-item")) {
        labels.push((await it.getText()).trim());
        expect(await it.$("svg").isExisting()).toBe(true);
      }
      expect(labels).toEqual(["General", "Apariencia", "Git", "Terminal", "Agentes", "Atajos", "Acerca de pas"]); // Apariencia aprobada 2026-12-07

      // Grupos del mockup.
      const text = await general.getText();
      for (const t of ["Avisos", "Archivos y proyectos", "Sesiones", "Abrir el archivo"]) expect(text).toContain(t);
      expect(text).toContain(cfg);

      // Valores por defecto.
      expect(await b.$("#general-quota").getValue()).toBe("80");
      expect(await b.$("#general-morning").getValue()).toBe("08:30");
      expect(await b.$("#general-depth").getValue()).toBe("2");
      expect(await b.$("#general-notifications").getAttribute("aria-checked")).toBe("true");

      // Cambiar cuota y hora, se guarda solo.
      await b.$("#general-quota").setValue("70");
      await b.keys(["Tab"]);
      // El campo de hora nativo depende del idioma (12/24 h) al tipear: se pone el valor como lo haría el selector.
      await b.execute(() => {
        const el = document.querySelector("#general-morning") as HTMLInputElement;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "07:45");
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        el.dispatchEvent(new FocusEvent("blur"));
      });
      await b.$("#general-notifications").click();
      await b.waitUntil(() => {
        const t = fs.readFileSync(cfg, "utf8");
        return /quota_warn_percent\s*=\s*70/.test(t) && /scheduled_morning\s*=\s*"07:45"/.test(t) && /notifications\s*=\s*false/.test(t);
      }, { timeout: 5_000, timeoutMsg: "config.toml no se actualizó" });
      const saved = fs.readFileSync(cfg, "utf8");
      expect(saved).toContain("# nota del usuario");
      expect(saved).toContain("Do you want");

      // Valor inválido: error visible en español, no se guarda.
      await b.$("#general-quota").setValue("150");
      await b.keys(["Tab"]);
      await b.waitUntil(async () => /entre 0 y 100/.test(await general.getText()), { timeout: 5_000, timeoutMsg: "no mostró el error de cuota" });
      expect(fs.readFileSync(cfg, "utf8")).toMatch(/quota_warn_percent\s*=\s*70/);
    } finally { await ctx.cleanup(); }
  });
});
