// Aceptación 2026-12-07: P16 §5, Todos → "Fuera de pas" (mockup docs/superpowers/mockups/2026-12-05-detalles.html).
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { auditOverflow } from "./auditoria-desbordes";
import { describe, expect, it } from "vitest";
import { E2EContext, waitForPaneText } from "./helpers";

function rpc(socket: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socket); let buf = "";
    c.on("data", (d) => { buf += d.toString(); if (buf.includes("\n")) { c.end(); const r = JSON.parse(buf.split("\n")[0]); r.error ? reject(new Error(r.error.message)) : resolve(r.result); } });
    c.on("error", reject);
    c.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n");
  });
}
const enc = (p: string) => p.replace(/[^A-Za-z0-9]/g, "-");

describe("Fuera de pas", () => {
  it("muestra la conversación de afuera y «Seguir en pas» la abre en su carpeta", async () => {
    const ctx = new E2EContext();
    try {
      const cwd = ctx.createGitRepo("pockt-afuera");
      const cfg = path.join(ctx.homeDir, ".claude");
      const dir = path.join(cfg, "projects", enc(cwd));
      fs.mkdirSync(dir, { recursive: true });
      const f = path.join(dir, "conv-e2e-1.jsonl");
      fs.writeFileSync(f, [
        { type: "user", sessionId: "conv-e2e-1", cwd, message: { role: "user", content: "arreglá el formulario" } },
        { type: "ai-title", aiTitle: "Formulario de gastos", sessionId: "conv-e2e-1" },
        { type: "assistant", sessionId: "conv-e2e-1", cwd, message: { role: "assistant", content: [{ type: "text", text: "Listo, validé el monto." }] } },
      ].map((l) => JSON.stringify(l)).join("\n") + "\n");
      const old = new Date(Date.now() - 10 * 60_000); fs.utimesSync(f, old, old);
      ctx.createFakeAgentAlias("claude");
      await ctx.startPasd();
      await rpc(ctx.socketPath, "account.add", { agent: "claude", name: "Trabajo", config_dir: cfg });
      const b = await ctx.openApp();

      for (const i of await b.$$(".pas-nav-item")) if ((await i.getText()).includes("Todos")) { await i.click(); break; }
      await b.$(".pas-ov").waitForDisplayed({ timeout: 5_000 });
      const sec = b.$('[data-testid="outside-conversations"]');
      await sec.waitForDisplayed({ timeout: 10_000, timeoutMsg: "no aparece la sección Fuera de pas en Todos" });
      expect(await sec.getText()).toContain("Fuera de pas");
      const row = sec.$('[data-testid="outside-row"][data-id="conv-e2e-1"]');
      await row.waitForDisplayed({ timeout: 10_000 });
      const t = await row.getText();
      expect(t).toContain("Formulario de gastos");
      expect(t).toContain("Listo, validé el monto.");
      expect(await row.$("img, svg").isExisting()).toBe(true);
      await row.click();
      const btn = row.$("button=Seguir en pas");
      await btn.waitForDisplayed({ timeout: 5_000 });
      await btn.click();
      // 2026-12-13: antes de adoptar se confirma en un diálogo con agente, cuenta y carpeta.
      const dialog = b.$('[role="dialog"][aria-labelledby="adopt-conv-title"]');
      await dialog.waitForDisplayed({ timeout: 5_000 });
      // getText depende de la opacidad y el diálogo entra con animación: leer el contenido.
      const dialogText = String(await b.execute(() => document.querySelector(".pas-adopt-dialog")?.textContent ?? ""));
      expect(dialogText).toContain("Formulario de gastos");
      expect(dialogText).toContain("Trabajo");
      expect(await auditOverflow(b, '[role="dialog"]')).toEqual([]);
      await dialog.$("button.is-primary").click();
      await waitForPaneText(b, 0, "fake-agent listo");
      const sessions = await rpc(ctx.socketPath, "session.list", {});
      const s = sessions.find((x: any) => (x.command as string[]).includes("conv-e2e-1"));
      expect(s, "no se creó la sesión con --resume conv-e2e-1").toBeTruthy();
      expect(s.cwd).toBe(cwd);
    } finally { await ctx.cleanup(); }
  });
});
