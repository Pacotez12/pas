// Aceptación 2026-12-07: P12 puertos en la GUI (spec docs/superpowers/specs/2026-12-05-pas-p12-puertos.md §4).
// Escrita por el orquestador; no se cambia para que pase.
import net from "node:net";
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi } from "./helpers";

function rpc(socket: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socket); let buf = "";
    c.on("data", (d) => { buf += d.toString(); if (buf.includes("\n")) { c.end(); const r = JSON.parse(buf.split("\n")[0]); r.error ? reject(new Error(r.error.message)) : resolve(r.result); } });
    c.on("error", reject);
    c.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n");
  });
}
function freeBase(): Promise<number> {
  // Un bloque libre al azar entre 43000 y 59000.
  return new Promise((res) => {
    const base = 43000 + Math.floor(Math.random() * 160) * 100;
    const s = net.createServer(); s.once("error", () => res(freeBase())); s.listen(base, "127.0.0.1", () => s.close(() => res(base)));
  });
}

describe("P12 puertos en la GUI", () => {
  it("pastilla del puerto en la sesión y tabla en Proyectos → Puertos", async () => {
    const ctx = new E2EContext();
    let server: net.Server | null = null;
    try {
      const repo = ctx.createGitRepo("web");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1600, 1000);
      await addProjectViaUi(b, repo);
      const projects = await rpc(ctx.socketPath, "project.list", {});
      const pid = projects.find((p: any) => p.path === repo).id;
      const base = await freeBase();
      await rpc(ctx.socketPath, "ports.set", { project_id: pid, base, size: 10 });

      // Sesión que abre un servidor en $PAS_PORT dentro de la carpeta del proyecto.
      await openFakeAgentSessionViaUi(b, { command: `/bin/sh -c 'exec python3 -m http.server "$PAS_PORT" --bind 127.0.0.1'` });
      await answerTrustIfAsked(b);

      const strip = b.$('[data-testid="ports-strip"]');
      await strip.waitForDisplayed({ timeout: 20_000, timeoutMsg: "no aparece la fila de puertos en la sesión" });
      await b.waitUntil(async () => (await strip.getText()).includes(`:${base}`), { timeout: 15_000, timeoutMsg: `no aparece :${base}` });
      expect(await strip.getText()).toMatch(/python/);

      // Proyectos → ⋯ → Puertos: la tabla muestra el bloque y lo que escucha.
      for (const x of await b.$$(".pas-sidebar button")) if ((await x.getText()).trim() === "Proyecto") { await x.click(); break; }
      const fam = (await b.$$(".pas-fam"))[0];
      await fam.click({ button: "right" });
      await b.$(".pas-menu").waitForDisplayed({ timeout: 3_000 });
      for (const it of await b.$$(".pas-menu .pas-menu-item")) if ((await it.getText()).includes("Puertos")) { await it.click(); break; }
      const tbl = b.$(".pas-ports-tbl");
      await tbl.waitForDisplayed({ timeout: 5_000, timeoutMsg: "no se abre la tabla de puertos" });
      await b.waitUntil(async () => (await tbl.getText()).includes(String(base)), { timeout: 10_000, timeoutMsg: "la tabla no muestra el bloque/puerto" });
      const t = await tbl.getText();
      expect(t).toContain(`${base}`);
      expect(t).toMatch(/python/);
    } finally { server?.close(); await ctx.cleanup(); }
  });
});
