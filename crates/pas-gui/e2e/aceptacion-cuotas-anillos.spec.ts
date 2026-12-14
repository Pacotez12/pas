// Aceptación de cuotas: el estilo por defecto usa una columna de anillos en el borde.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { auditOverflow } from "./auditoria-desbordes";
import { E2EContext, setQuotaStyle } from "./helpers";

type B = WebdriverIO.Browser;

function rpc(socket: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socket);
    let buf = "";
    c.on("data", (data) => {
      buf += data.toString();
      if (!buf.includes("\n")) return;
      c.end();
      const response = JSON.parse(buf.split("\n")[0]);
      response.error ? reject(new Error(response.error.message)) : resolve(response.result);
    });
    c.on("error", reject);
    c.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n");
  });
}

describe("Cuotas · anillos en el borde", () => {
  it("muestra el rail por defecto y vuelve al pie con La más justa", async () => {
    const ctx = new E2EContext();
    try {
      const accountDir = path.join(ctx.homeDir, "perfil-prueba");
      fs.mkdirSync(accountDir, { recursive: true });
      ctx.createFakeAgentAlias("claude");
      await ctx.startPasd();
      const account = await rpc(ctx.socketPath, "account.add", {
        agent: "claude",
        name: "Cuenta de prueba",
        config_dir: accountDir,
      });
      const now = Math.floor(Date.now() / 1000);
      await rpc(ctx.socketPath, "quota.report", {
        agent: "claude",
        account_id: account.id,
        payload: {
          rate_limits: {
            five_hour: { used_percentage: 42, resets_at: now + 3_600 },
            seven_day: { used_percentage: 21, resets_at: now + 86_400 },
          },
        },
      });

      const b = await ctx.openApp();
      for (const width of [760, 1920]) {
        await b.setWindowSize(width, 900);
        const rail = b.$('.pas-qedge[aria-label="Cuotas de cuentas"]');
        await rail.waitForDisplayed({ timeout: 10_000 });
        expect(await rail.$$(".pas-qedge-ring-btn")).toHaveLength(1);
        // el contenido no queda tapado por el riel: ningún hijo de .pas-main pasa su borde izquierdo
        const [contentRight, railLeft] = (await b.execute(() => {
          const kids = Array.from(document.querySelectorAll(".pas-main > *"));
          const right = Math.max(...kids.map((k) => k.getBoundingClientRect().right));
          return [right, document.querySelector(".pas-qedge")!.getBoundingClientRect().left];
        })) as [number, number];
        expect(contentRight).toBeLessThanOrEqual(railLeft + 0.5);
        const ring = rail.$(".pas-qedge-ring-btn");
        const pop = b.$('.pas-qedge-pop[role="dialog"]');
        // tras cambiar el tamaño de la ventana el primer hover a veces no llega: se repite hasta que abre
        await b.waitUntil(async () => { await ring.moveTo(); return pop.isDisplayed().catch(() => false); }, { timeout: 6_000, interval: 500, timeoutMsg: "el popover de cuota no abrió con hover" });
        const popText = String(await b.execute(() => document.querySelector(".pas-qedge-pop")?.textContent ?? ""));
        expect(popText).toContain("Sesión de 5 h");
        expect(popText).toContain("7 días");
        expect(popText).toContain("Actualizar");
        await b.keys(["Escape"]);
        await b.waitUntil(async () => !(await pop.isDisplayed().catch(() => false)), { timeout: 3_000 });
        expect(await auditOverflow(b)).toEqual([]);
      }

      // 2026-12-13: flota encima, se arrastra por el borde y se pliega en una pestaña.
      const rail = b.$('.pas-qedge[aria-label="Cuotas de cuentas"]');
      const antes = (await rail.getLocation()).y;
      await b.action("pointer").move({ origin: rail, y: -30 }).down().move({ origin: "pointer", y: -150, duration: 200 }).up().perform();
      await b.waitUntil(async () => (await rail.getLocation()).y < antes - 100, { timeout: 3_000 });
      await rail.$('button[aria-label="Ocultar cuotas"]').click();
      await b.$('.pas-qedge.is-collapsed button[aria-label="Mostrar cuotas"]').waitForDisplayed({ timeout: 3_000 });
      expect(await b.$$(".pas-qedge-ring-btn")).toHaveLength(0);
      await b.$('button[aria-label="Mostrar cuotas"]').click();
      await b.$(".pas-qedge-ring-btn").waitForDisplayed({ timeout: 3_000 });

      await setQuotaStyle(b, "justa");
      expect(await b.$('.pas-qedge[aria-label="Cuotas de cuentas"]').isExisting()).toBe(false);
      await b.$('[data-testid="quota-list"]').waitForDisplayed({ timeout: 5_000 });
      const quotaText = await b.$('[data-testid="quota-list"]').getText();
      // "La más justa" muestra solo la ventana más ajustada de cada cuenta.
      expect(quotaText).toMatch(/\d+ ?%\s*(5 h|7 d)/);
    } finally {
      await ctx.cleanup();
    }
  });
});
