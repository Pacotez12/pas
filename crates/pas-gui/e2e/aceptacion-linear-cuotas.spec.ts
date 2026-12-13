// Aceptación rumbo Linear · Tarea 4 (spec docs/superpowers/specs/2026-12-08-pas-rumbo-linear.md §4). Escrita por el orquestador; no se cambia para que pase.
// Reemplaza a aceptacion-anillos.spec.ts (anillos retirados por la spec aprobada 2026-12-08).
// Contrato:
//  - Al pie de la barra lateral (dentro de `.pas-sidebar`, debajo de la lista de sesiones) `[data-testid="quota-list"]`.
//  - Un `[data-testid="quota-item"][data-account-id=<id>]` por cuenta: logo del agente (img/svg) + porcentaje "NN %"
//    (el mayor entre 5 h y semana) o "—" sin datos. Una línea por ítem, alto ≤ 24 px.
//  - Sin anillos: ningún `circle` con stroke-dasharray en la barra lateral ni en la barra de estado.
//  - Color del número: neutro (gris de texto) < 80 %, rosa (--need) 80-99 %, rojo (--err) 100 %. Ningún otro color.
//  - Se conservan: tarjeta al pasar el mouse `[role="tooltip"][data-testid="quota-pop"]` con "<Agente> · <nombre>",
//    correo, plan, "Sesión de 5 h · N % usado", "Semana · N % usado"; y clic abre Cuentas.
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

describe("Rumbo Linear: cuotas como texto", () => {
  it("logo y porcentaje al pie de la barra lateral, sin anillos, color solo en el número", async () => {
    const ctx = new E2EContext();
    try {
      const dirs = ["perfil-t", "perfil-p", "perfil-l", "codex-home"].map((d) => path.join(ctx.homeDir, d));
      for (const d of dirs) fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(dirs[0], ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "trabajo.e2e@ejemplo.com", organizationType: "claude_pro" } }));
      fs.writeFileSync(path.join(dirs[1], ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "personal.e2e@ejemplo.com", organizationType: "claude_max" } }));
      await ctx.startPasd();
      const tr = await rpc(ctx.socketPath, "account.add", { agent: "claude", name: "Trabajo", config_dir: dirs[0] });
      const pe = await rpc(ctx.socketPath, "account.add", { agent: "claude", name: "Personal", config_dir: dirs[1] });
      const ll = await rpc(ctx.socketPath, "account.add", { agent: "claude", name: "Llena", config_dir: dirs[2] });
      const co = await rpc(ctx.socketPath, "account.add", { agent: "codex", name: "Cx", config_dir: dirs[3] });
      const now = Math.floor(Date.now() / 1000);
      const rep = (id: string, five: number, week: number) => rpc(ctx.socketPath, "quota.report", { agent: "claude", account_id: id, payload: { rate_limits: {
        five_hour: { used_percentage: five, resets_at: now + 3000 }, seven_day: { used_percentage: week, resets_at: now + 86400 } } } });
      await rep(tr.id, 73, 41);
      await rep(pe.id, 92, 20);
      await rep(ll.id, 100, 60);
      const b = await ctx.openApp();
      await b.setWindowSize(1440, 900);
      await setQuotaStyle(b, "justa");

      const list = b.$('.pas-sidebar [data-testid="quota-list"]');
      await list.waitForDisplayed({ timeout: 10_000, timeoutMsg: "no aparece la lista de cuotas al pie de la barra lateral" });
      const items = await list.$$('[data-testid="quota-item"]');
      expect(items.length).toBe(4);

      const problems: string[] = [];
      const info = (await b.execute(() => {
        const color = (v: string) => { const s = document.createElement("span"); s.style.color = `var(${v})`; document.body.appendChild(s); const c = getComputedStyle(s).color; s.remove(); return c; };
        const sessions = document.querySelector(".pas-sidebar [data-session-id], .pas-sidebar .pas-sb-seg")?.getBoundingClientRect().bottom ?? 0;
        const listTop = document.querySelector('[data-testid="quota-list"]')!.getBoundingClientRect().top;
        const rings = Array.from(document.querySelectorAll(".pas-sidebar circle, .pas-statusbar circle, [data-testid='status-bar'] circle")).filter((c) => getComputedStyle(c).strokeDasharray !== "none").length;
        const items = Array.from(document.querySelectorAll('[data-testid="quota-item"]')).map((e) => {
          const r = e.getBoundingClientRect();
          const pct = Array.from(e.querySelectorAll("*")).find((x) => /^(\d+ %|—)$/.test((x.textContent ?? "").trim()) && x.children.length === 0) as HTMLElement | undefined;
          return { id: e.getAttribute("data-account-id"), h: r.height, text: (e as HTMLElement).innerText, logo: !!e.querySelector("img, svg"), pct: pct?.textContent?.trim() ?? null, pctColor: pct ? getComputedStyle(pct).color : null };
        });
        return { need: color("--need"), err: color("--err"), mu: color("--mu"), tx: color("--tx"), sessions, listTop, rings, items };
      })) as { need: string; err: string; mu: string; tx: string; sessions: number; listTop: number; rings: number; items: { id: string; h: number; text: string; logo: boolean; pct: string | null; pctColor: string | null }[] };

      if (info.rings > 0) problems.push(`quedan ${info.rings} anillos (circle con stroke-dasharray)`);
      if (!(info.listTop >= info.sessions)) problems.push("la lista de cuotas no está debajo de las sesiones");
      const want: Record<string, { pct: string; color: "neutral" | "need" | "err" }> = {
        [tr.id]: { pct: "73 %", color: "neutral" }, [pe.id]: { pct: "92 %", color: "need" }, [ll.id]: { pct: "100 %", color: "err" }, [co.id]: { pct: "—", color: "neutral" },
      };
      for (const it of info.items) {
        const w = want[it.id ?? ""];
        if (!w) { problems.push(`ítem de cuenta desconocida ${it.id}`); continue; }
        if (!it.logo) problems.push(`${it.id}: sin logo`);
        if (it.h > 24) problems.push(`${it.id}: mide ${it.h} px de alto (más de una línea)`);
        if (it.pct !== w.pct) problems.push(`${it.id}: muestra ${it.pct ?? "nada"} en vez de ${w.pct}`);
        const c = it.pctColor;
        if (w.color === "need" && c !== info.need) problems.push(`${it.id}: ${w.pct} tendría que ir en rosa, va en ${c}`);
        if (w.color === "err" && c !== info.err) problems.push(`${it.id}: 100 % tendría que ir en rojo, va en ${c}`);
        if (w.color === "neutral" && c !== info.mu && c !== info.tx) problems.push(`${it.id}: ${w.pct} tendría que ir en gris de texto, va en ${c}`);
      }
      expect(problems, "\n" + problems.join("\n")).toEqual([]);

      // Tarjeta al pasar el mouse y clic a Cuentas.
      const it0 = list.$(`[data-testid="quota-item"][data-account-id="${tr.id}"]`);
      await it0.moveTo();
      const pop = b.$('[data-testid="quota-pop"]');
      await pop.waitForDisplayed({ timeout: 3_000, timeoutMsg: "no se abre la tarjeta al pasar el mouse" });
      expect(await pop.getAttribute("role")).toBe("tooltip");
      // 2026-12-08 captura del usuario: la tarjeta se cortaba por la izquierda y salía además el tooltip nativo.
      const fit = (await b.execute(() => {
        const p = document.querySelector('[data-testid="quota-pop"]')!.getBoundingClientRect();
        const sb = document.querySelector(".pas-sidebar")!.getBoundingClientRect();
        const kids = Array.from(document.querySelectorAll('[data-testid="quota-pop"] *')).filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== "visible").length;
        return { l: p.left, r: p.right, sl: sb.left, sr: sb.right, kids, title: document.querySelector('[data-testid="quota-item"]')!.getAttribute("title") };
      })) as { l: number; r: number; sl: number; sr: number; kids: number; title: string | null };
      expect(fit.l, "la tarjeta se sale por la izquierda").toBeGreaterThanOrEqual(fit.sl);
      expect(fit.r, "la tarjeta se sale de la barra lateral").toBeLessThanOrEqual(fit.sr);
      expect(fit.kids, "texto cortado dentro de la tarjeta").toBe(0);
      expect(fit.title, "tooltip nativo duplicado").toBeNull();
      // WebKitGTK: getText vuelve vacío dentro de un <button>; se lee textContent.
      const txt = String(await b.execute(() => document.querySelector('[data-testid="quota-pop"]')?.textContent ?? ""));
      for (const s of ["Trabajo", "trabajo.e2e@ejemplo.com", "Pro", "Sesión de 5 h · 73 % usado", "Semana · 41 % usado"]) expect(txt).toContain(s);
      await it0.click();
      await b.$(".pas-accounts-view").waitForDisplayed({ timeout: 5_000, timeoutMsg: "clic en la cuota no abre Cuentas" });
    } finally { await ctx.cleanup(); }
  });
});
