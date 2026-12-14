// Aceptación 2026-12-07: traspasos en el chat (mockup docs/superpowers/mockups/2026-12-07-traspasos.html).
// Escrita por el orquestador; no se cambia para que pase.
//
// Contrato de interfaz:
//  - En el chat de una sesión, cada sesión hija (session.create con parent_id = esa sesión) aparece como fila
//    `[data-testid="handoff-row"][data-session-id=<hija>]` en el orden del tiempo, con:
//    logo real del agente de la hija (img/svg), "Traspasado a <Agente>", la cuenta si tiene, el principio del pedido
//    (el título de la hija o su primer mensaje, recortado con «…»), el estado en vivo y la hora.
//  - Al terminar la hija, la fila dice "terminó · <duración>".
//  - Botón "Abrir" que activa la pestaña de la hija (la abre si no estaba).
import net from "node:net";
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked } from "./helpers";

function rpc(socket: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socket); let buf = "";
    c.on("data", (d) => { buf += d.toString(); if (buf.includes("\n")) { c.end(); const r = JSON.parse(buf.split("\n")[0]); r.error ? reject(new Error(r.error.message)) : resolve(r.result); } });
    c.on("error", reject);
    c.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n");
  });
}

describe("Traspasos en el chat", () => {
  it("muestra la sesión hija con logo, pedido, estado en vivo y Abrir", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("traspaso");
      ctx.createFakeAcpAdapterAlias("claude-agent-acp", [{ type: "text", chunks: ["Lo reparto."] }]);
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1600, 1000);
      await addProjectViaUi(b, repo);

      await b.$(".pas-new-btn").click();
      await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
      for (const r of await b.$$('.pas-dialog-card [aria-labelledby="ns-open-as-label"] button[role="radio"]')) if ((await r.getText()).trim() === "Chat") { await r.click(); break; }
      await b.$('.pas-dialog-card button[type="submit"]').click();
      await answerTrustIfAsked(b);
      const ta = (await b.$$(".pas-chat-ta"))[0];
      await ta.waitForDisplayed({ timeout: 10_000 });
      await ta.click(); await ta.setValue("repartí el trabajo"); await b.keys(["Enter"]);

      const sessions = await rpc(ctx.socketPath, "session.list", {});
      const parent = sessions[0].id;
      const pedido = "Implementá Ajustes Apariencia y temas según el mockup aprobado con tarjetas de vista previa";
      const agDir = `${ctx.homeDir}/gemini-ag`;
      (await import("node:fs")).mkdirSync(agDir, { recursive: true });
      const ag = await rpc(ctx.socketPath, "account.add", { agent: "agy", name: "Ag", config_dir: agDir });
      // El agente de la hija sale de su cuenta (account_id), no del comando.
      const child = await rpc(ctx.socketPath, "session.create", {
        command: ["/bin/sh", "-c", "echo trabajando; sleep 3; exit 0"], cwd: repo, title: pedido, parent_id: parent, account_id: ag.id,
      });

      const row = b.$(`[data-testid="handoff-row"][data-session-id="${child.id}"]`);
      await row.waitForDisplayed({ timeout: 10_000, timeoutMsg: "no aparece la fila de traspaso en el chat del padre" });
      const t = await row.getText();
      expect(t).toContain("Traspasado a agy");
      expect(t).toContain("Ag");
      expect(t).toMatch(/Implementá Ajustes Apariencia/);
      expect(t).toMatch(/\d\d:\d\d/);
      expect(t).toContain("Abrir");
      expect(await row.$("img, svg").isExisting()).toBe(true);
      await b.waitUntil(async () => /terminó · /.test(await row.getText()), { timeout: 15_000, timeoutMsg: "la fila no pasa a 'terminó · <duración>'" });

      for (const x of await row.$$("button")) if ((await x.getText()).includes("Abrir")) { await x.click(); break; }
      await b.waitUntil(async () => {
        // textContent: WebKitWebDriver devuelve "" en getText() de títulos recortados con elipsis.
        const txt = await b.execute(() => document.querySelector(".pas-tab.is-active, [role='tab'][aria-selected='true']")?.textContent ?? "");
        return String(txt).includes("Implementá");
      }, { timeout: 5_000, timeoutMsg: "Abrir no activa la pestaña de la hija" });
    } finally { await ctx.cleanup(); }
  });
});
