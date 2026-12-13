// Aceptación 2026-12-07: tarjeta de cuenta y anillos en la barra de estado.
// Mockups aprobados: docs/superpowers/mockups/2026-12-07-tarjeta-cuenta.html y 2026-12-07-anillos-lugar.html (opción A).
// Escrita por el orquestador; no se cambia para que pase.
//
// Contrato:
//  - Tarjeta `[data-testid="account-card"]`: nombre `[data-testid="account-name"]`, correo `[data-testid="account-email"]`
//    y ruta `[data-testid="account-path"]` son elementos distintos, cada uno en su propia línea (no pegados en una).
//  - El selector de colores no está visible hasta tocar `[data-testid="account-color-button"]`.
//  - El encabezado de Cuentas cuenta bien cuentas y agentes.
//  - «agy usa una sola cuenta» es texto, no un botón.
//  - A 820 px ninguna tarjeta se superpone con otra ni deja contenido fuera de su borde.
//  - Los anillos de cuota viven en la barra de estado (`[data-testid="status-bar"] [data-testid="quota-ring"]`), no en la barra lateral.
//    Al pasar el mouse, `[data-testid="quota-pop"]` con el nombre de la cuenta y su correo.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { E2EContext, setQuotaStyle } from "./helpers";

function rpc(socket: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socket); let buf = "";
    c.on("data", (d) => { buf += d.toString(); if (buf.includes("\n")) { c.end(); const r = JSON.parse(buf.split("\n")[0]); r.error ? reject(new Error(r.error.message)) : resolve(r.result); } });
    c.on("error", reject);
    c.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n");
  });
}
type R = { x: number; y: number; w: number; h: number };
async function rect(b: WebdriverIO.Browser, el: WebdriverIO.Element): Promise<R> {
  return (await b.execute((e: HTMLElement) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, el as unknown as HTMLElement)) as R;
}
const overlap = (a: R, c: R) => a.x < c.x + c.w - 1 && c.x < a.x + a.w - 1 && a.y < c.y + c.h - 1 && c.y < a.y + a.h - 1;

describe("Tarjeta de cuenta y anillos", () => {
  it("datos en líneas separadas, colores a pedido, 820 px sin superposiciones y anillos abajo", async () => {
    const ctx = new E2EContext();
    try {
      const t = path.join(ctx.homeDir, "perfil-t");
      const cx = path.join(ctx.homeDir, "codex-home");
      const ag = path.join(ctx.homeDir, "gemini-home");
      for (const d of [t, cx, ag]) fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(t, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "trabajo.tarjeta@ejemplo.com", organizationType: "claude_pro" } }));
      await ctx.startPasd();
      const tr = await rpc(ctx.socketPath, "account.add", { agent: "claude", name: "Trabajo", config_dir: t });
      await rpc(ctx.socketPath, "account.add", { agent: "codex", name: "Cx", config_dir: cx });
      await rpc(ctx.socketPath, "account.add", { agent: "agy", name: "Ag", config_dir: ag });
      const now = Math.floor(Date.now() / 1000);
      await rpc(ctx.socketPath, "quota.report", { agent: "claude", account_id: tr.id, payload: { rate_limits: {
        five_hour: { used_percentage: 61, resets_at: now + 3000 }, seven_day: { used_percentage: 20, resets_at: now + 86400 * 2 } } } });
      const b = await ctx.openApp();
      await b.setWindowSize(1600, 1000);
      await setQuotaStyle(b, "justa");

      // (2026-12-08 rumbo Linear §4) Cuota como logo + porcentaje al pie de la barra lateral; sin anillos.
      const ring = b.$(`.pas-sidebar [data-testid="quota-item"][data-account-id="${tr.id}"]`);
      await ring.waitForDisplayed({ timeout: 10_000, timeoutMsg: "la cuota no está al pie de la barra lateral" });
      expect(await b.$('[data-testid="quota-ring"]').isExisting()).toBe(false);
      await ring.moveTo();
      const pop = b.$('[data-testid="quota-pop"]');
      await pop.waitForDisplayed({ timeout: 3_000, timeoutMsg: "la cuota no muestra el detalle al pasar el mouse" });
      const popTxt = String(await b.execute(() => document.querySelector('[data-testid="quota-pop"]')?.textContent ?? ""));
      expect(popTxt).toContain("Trabajo");
      expect(popTxt).toContain("trabajo.tarjeta@ejemplo.com");

      // Cuentas.
      await b.$('[data-testid="sidebar-accounts-nav"]').click();
      await b.$(".pas-accounts-view").waitForDisplayed({ timeout: 5_000 });
      const head = String(await b.execute(() => document.querySelector(".pas-accounts-view")?.textContent ?? ""));
      expect(head).toMatch(/3 cuentas · 3 agentes/);

      const card = b.$(`[data-testid="account-card"][data-account-id="${tr.id}"]`);
      await card.waitForDisplayed({ timeout: 5_000 });
      const name = await rect(b, await card.$('[data-testid="account-name"]'));
      const mail = await rect(b, await card.$('[data-testid="account-email"]'));
      const dir = await rect(b, await card.$('[data-testid="account-path"]'));
      expect(mail.y).toBeGreaterThanOrEqual(name.y + name.h - 2);
      expect(dir.y).toBeGreaterThanOrEqual(mail.y + mail.h - 2);
      expect(String(await b.execute((e: HTMLElement) => e.textContent, (await card.$('[data-testid="account-email"]')) as unknown as HTMLElement))).toBe("trabajo.tarjeta@ejemplo.com");
      expect(await card.$('[data-testid="account-color"]').isDisplayed().catch(() => false)).toBe(false);

      // agy: aviso de una sola cuenta como texto.
      const btnLike = await b.execute(() => [...document.querySelectorAll(".pas-accounts-view button, .pas-accounts-view [role=button]")].some((e) => /una sola cuenta|varias cuentas/i.test(e.textContent ?? "")));
      expect(btnLike).toBe(false);

      // 820 px: nada se pisa ni se sale.
      await b.setWindowSize(820, 900);
      await b.pause(400);
      const cards = await b.$$('[data-testid="account-card"]');
      const rs: R[] = [];
      for (const c of cards) rs.push(await rect(b, c));
      for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) expect(overlap(rs[i], rs[j]), `tarjetas ${i} y ${j} se superponen`).toBe(false);
      const outside = await b.execute(() => {
        const bad: string[] = [];
        for (const c of document.querySelectorAll<HTMLElement>('[data-testid="account-card"]')) {
          const cr = c.getBoundingClientRect();
          for (const e of c.querySelectorAll<HTMLElement>("*")) {
            const r = e.getBoundingClientRect();
            if (r.width > 0 && r.height > 0 && (r.right > cr.right + 1 || r.left < cr.left - 1)) bad.push(`${e.tagName}.${e.className}`);
          }
        }
        return bad;
      });
      expect(outside, "contenido fuera de la tarjeta a 820 px").toEqual([]);
    } finally { await ctx.cleanup(); }
  });
});
