// Aceptación 2026-12-07 (P15, spec docs/superpowers/specs/2026-12-05-pas-p15-buscar-chat.md §2 y §3,
// mockup docs/superpowers/mockups/2026-12-05-buscar-chat.html).
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, readTextContent } from "./helpers";

async function openChat(b: WebdriverIO.Browser) {
  await b.$(".pas-new-btn").click();
  await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
  for (const r of await b.$$('.pas-dialog-card [aria-labelledby="ns-open-as-label"] button[role="radio"]')) {
    if ((await r.getText()).trim() === "Chat") { await r.click(); break; }
  }
  await b.$('.pas-dialog-card button[type="submit"]').click();
  await answerTrustIfAsked(b);
  await b.$(".pas-chat-pane").waitForDisplayed({ timeout: 10_000 });
}

async function send(b: WebdriverIO.Browser, text: string, waitFor: string) {
  const ta = await b.$(".pas-chat-ta");
  await ta.click();
  await ta.setValue(text);
  await b.keys([""]);
  await b.waitUntil(async () => (await readTextContent(b, ".pas-chat-feed")).includes(waitFor), { timeout: 15_000, interval: 100 });
}

describe("P15 buscar en el chat", () => {
  it("Ctrl+F: sin mayúsculas ni acentos, filtros, resaltado, riel y sin resultados", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("p15");
      ctx.createFakeAcpAdapterAlias("claude-agent-acp", [
        { type: "text", chunks: ["Revisé la Zona Horaria ", "del servidor."] },
      ]);
      await ctx.startPasd();
      const b = await ctx.openApp();
      await addProjectViaUi(b, repo);
      await openChat(b);
      await send(b, "mirá la zona horária del cron", "del servidor.");

      await b.$(".pas-chat-feed").click();
      await b.keys(["Control", "f"]);
      const bar = b.$('.pas-find-bar[role="search"]');
      await bar.waitForDisplayed({ timeout: 5_000 });
      await bar.$("input").setValue("zona horaria");
      const count = bar.$(".pas-find-count");
      await b.waitUntil(async () => (await count.getText()).trim() === "1 de 2", { timeout: 5_000, timeoutMsg: "esperaba «1 de 2» (usuario + agente, sin acentos ni mayúsculas)" });

      // Resaltado: todas las coincidencias y la actual distinta.
      expect((await b.$$("mark.pas-find-hit")).length).toBe(2);
      expect((await b.$$("mark.pas-find-hit.is-current")).length).toBe(1);
      // Riel con una marca por coincidencia.
      expect((await b.$$(".pas-find-rail button")).length).toBe(2);

      // Filtros Todo | Vos | <agente> | Herramientas.
      const filters: string[] = [];
      for (const f of await bar.$$('[role="radio"]')) filters.push((await f.getText()).trim());
      expect(filters).toEqual(["Todo", "Vos", "Claude", "Herramientas"]);
      for (const f of await bar.$$('[role="radio"]')) if ((await f.getText()).trim() === "Vos") { await f.click(); break; }
      await b.waitUntil(async () => (await count.getText()).trim() === "1 de 1", { timeout: 5_000, timeoutMsg: "filtro Vos debería dejar 1" });

      // Enter / Shift+Enter navegan (con Todo).
      for (const f of await bar.$$('[role="radio"]')) if ((await f.getText()).trim() === "Todo") { await f.click(); break; }
      await b.waitUntil(async () => (await count.getText()).trim() === "1 de 2", { timeout: 5_000 });
      await bar.$("input").click();
      await b.keys([""]);
      await b.waitUntil(async () => (await count.getText()).trim() === "2 de 2", { timeout: 5_000, timeoutMsg: "Enter debería ir a la siguiente" });

      // Sin resultados.
      await bar.$("input").setValue("inexistente");
      await b.waitUntil(async () => (await count.getText()).trim() === "0 de 0", { timeout: 5_000 });
      expect(await bar.getText()).toContain("No aparece «inexistente» en esta sesión.");

      // Esc cierra.
      await b.keys(["Escape"]);
      await bar.waitForDisplayed({ reverse: true, timeout: 5_000 });
    } finally { await ctx.cleanup(); }
  });

  it("Ctrl+K: «zona horar» aparece en «En conversaciones» y Enter abre la sesión en esa coincidencia", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("p15g");
      ctx.createFakeAcpAdapterAlias("claude-agent-acp", [{ type: "text", chunks: ["Listo."] }]);
      await ctx.startPasd();
      const b = await ctx.openApp();
      await addProjectViaUi(b, repo);
      await openChat(b);
      await send(b, "acordate de la Zona Horaria de Asunción", "Listo.");

      // Ir a Todos para que la sesión no esté a la vista.
      for (const item of await b.$$(".pas-nav-item")) if ((await item.getText()).includes("Todos")) { await item.click(); break; }
      await b.$(".pas-ov").waitForDisplayed({ timeout: 5_000 });

      await b.keys(["Control", "k"]);
      const q = b.$(".pas-pal-q");
      await q.waitForDisplayed({ timeout: 5_000 });
      await q.setValue("zona horar");
      const list = b.$(".pas-pal-list");
      await b.waitUntil(async () => {
        const t = await list.getText();
        return t.includes("En conversaciones") && /Zona Horaria de Asunción/.test(t);
      }, { timeout: 10_000, timeoutMsg: "no apareció la sección En conversaciones con el fragmento" });

      // Elegir la fila de conversación y abrir.
      const hit = b.$('.pas-pal-list [data-section="conversations"]');
      await hit.click();
      await b.$(".pas-chat-pane").waitForDisplayed({ timeout: 5_000 });
      const bar = b.$('.pas-find-bar[role="search"]');
      await bar.waitForDisplayed({ timeout: 5_000, timeoutMsg: "abrir desde Ctrl+K debería dejar Ctrl+F puesto en la coincidencia" });
      expect(await bar.$("input").getValue()).toBe("zona horar");
      expect((await b.$$("mark.pas-find-hit.is-current")).length).toBe(1);
    } finally { await ctx.cleanup(); }
  });
});
