// Aceptación 2026-12-06: tabla de Skills y MCP fiel al mockup aprobado
// (docs/superpowers/mockups/2026-12-05-skills-mcp.html): encabezado con logos, tildes en vez de
// estados en inglés, grupos, columnas alineadas y vista centrada sin el vacío de "Sin sesiones" debajo.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { E2EContext } from "./helpers";

function rpc(socket: string, method: string, params: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socket);
    let buf = "";
    c.on("data", (d) => {
      buf += d.toString();
      const line = buf.split("\n")[0];
      if (buf.includes("\n")) { c.end(); const r = JSON.parse(line); r.error ? reject(new Error(r.error.message)) : resolve(r.result); }
    });
    c.on("error", reject);
    c.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n");
  });
}

function skill(dir: string, name: string, desc: string) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${desc}\n---\n`);
}

describe("tabla de Skills y MCP", () => {
  it("se ve como el mockup aprobado", async () => {
    const ctx = new E2EContext();
    try {
      const h = ctx.homeDir;
      skill(path.join(h, ".agents/skills/compartida-uno"), "compartida-uno", "Skill compartida");
      fs.mkdirSync(path.join(h, ".claude/skills"), { recursive: true });
      fs.symlinkSync(path.join(h, ".agents/skills/compartida-uno"), path.join(h, ".claude/skills/compartida-uno"));
      skill(path.join(h, ".codex/skills/solo-codex"), "solo-codex", "Solo la tiene Codex");
      fs.writeFileSync(path.join(h, ".claude.json"), JSON.stringify({ mcpServers: {
        atlassian: { type: "http", url: "https://mcp.example.test/atlassian" },
        odoo: { command: "python", args: ["-m", "odoo_mcp"] },
      } }));
      await ctx.startPasd();
      await rpc(ctx.socketPath, "account.add", { agent: "claude", name: "Claude", config_dir: path.join(h, ".claude") });
      await rpc(ctx.socketPath, "account.add", { agent: "codex", name: "Codex", config_dir: path.join(h, ".codex") });
      const b = await ctx.openApp();

      await b.$('[data-testid="sidebar-extensions-nav"]').click();
      const view = b.$(".pas-ext-view");
      await view.waitForDisplayed({ timeout: 5_000 });
      await b.$('[data-testid="ext-row"][data-name="compartida-uno"]').waitForExist({ timeout: 10_000 });

      // La pantalla vacía de sesiones no se dibuja debajo.
      expect(await b.$(".pas-empty-main").isDisplayed()).toBe(false);

      // Encabezado: una columna por agente, con su logo, en orden Claude, Codex, agy.
      const heads = await b.$$('[data-testid="ext-agent-head"]');
      const agentsOrder: string[] = [];
      for (const e of heads) agentsOrder.push(await e.getAttribute("data-agent"));
      expect(agentsOrder).toEqual(["claude", "codex", "agy"]);
      for (const e of heads) expect(await e.$("img, svg").isExisting()).toBe(true);

      // Nada de estados internos en inglés.
      const text = await view.getText();
      for (const w of ["Has", "Missing", "Builtin", "Differs", "BrokenLink", "Plugin"]) expect(text).not.toMatch(new RegExp(`\\b${w}\\b`));

      // Grupos del mockup.
      expect(text).toContain("Compartidas");
      expect(text).toContain("Solo de un agente");

      // Celdas: tilde (svg) donde lo tiene, vacía donde no.
      const has = await b.$('[data-testid="ext-row"][data-name="compartida-uno"] [data-testid="ext-cell"][data-agent="claude"]');
      expect(await has.getAttribute("data-state")).toBe("has");
      expect(await has.$("svg").isExisting()).toBe(true);
      const missing = await b.$('[data-testid="ext-row"][data-name="compartida-uno"] [data-testid="ext-cell"][data-agent="codex"]');
      expect(await missing.getAttribute("data-state")).toBe("missing");
      expect((await missing.getText()).trim()).toBe("");

      // Con muchas skills la lista se puede recorrer hasta la última (bug 2026-12-06: 178 skills sin scroll).
      for (let i = 0; i < 60; i++) skill(path.join(h, `.agents/skills/zz-relleno-${String(i).padStart(2, "0")}`), `zz-relleno-${String(i).padStart(2, "0")}`, "Relleno");
      await b.$('[aria-label="Actualizar extensiones"]').click();
      const last = b.$('[data-testid="ext-row"][data-name="zz-relleno-59"]');
      await last.waitForExist({ timeout: 10_000 });
      await b.execute(() => { const el = document.querySelector('[data-testid="ext-row"][data-name="zz-relleno-59"]'); el?.scrollIntoView({ block: "end" }); });
      const r = await b.execute(() => { const el = document.querySelector('[data-testid="ext-row"][data-name="zz-relleno-59"]')!.getBoundingClientRect(); return { top: el.top, bottom: el.bottom, vh: window.innerHeight }; });
      expect(r.bottom).toBeLessThanOrEqual(r.vh + 1);
      expect(r.top).toBeGreaterThanOrEqual(0);

      // MCP: las columnas de agente quedan alineadas entre filas y separadas del nombre.
      for (const t of await b.$$(".pas-ext-tabs button")) if ((await t.getText()).startsWith("MCP")) { await t.click(); break; }
      await b.$('[data-testid="ext-row"][data-name="odoo"]').waitForExist({ timeout: 5_000 });
      const xs: number[] = [];
      for (const n of ["atlassian", "odoo"]) {
        const row = b.$(`[data-testid="ext-row"][data-name="${n}"]`);
        const cell = await row.$('[data-testid="ext-cell"][data-agent="claude"]');
        const name = await row.$("strong");
        const cx = (await cell.getLocation()).x;
        const nameRight = (await name.getLocation()).x + (await name.getSize()).width;
        expect(cx - nameRight).toBeGreaterThanOrEqual(12);
        expect(await cell.$("svg").isExisting()).toBe(true);
        xs.push(cx);
      }
      expect(Math.abs(xs[0] - xs[1])).toBeLessThanOrEqual(1);

      // Vista centrada en el área principal y con ancho estable (no depende de cuántas filas haya).
      const main = await b.$(".pas-ext-view").parentElement();
      const ml = (await main.getLocation()).x, mw = (await main.getSize()).width;
      const vl = (await view.getLocation()).x, vw = (await view.getSize()).width;
      const paddingRight = (await b.execute(() => parseFloat(getComputedStyle(document.querySelector('.pas-main')!).paddingRight))) as number;
      const visibleWidth = mw - paddingRight;
      expect(Math.abs(vl + vw / 2 - (ml + visibleWidth / 2))).toBeLessThanOrEqual(2);
      expect(vw).toBeGreaterThanOrEqual(Math.min(visibleWidth, 1180) - 2);
    } finally { await ctx.cleanup(); }
  });
});
