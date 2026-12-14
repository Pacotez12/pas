// Aceptación 2026-12-07 (bug): chat interrumpido por un reinicio de pasd.
// Escrita por el orquestador; no se cambia para que pase.
//
// Reproduce: chat con un mensaje y su respuesta → se reinicia pasd → la sesión queda "interrumpida".
// Hoy: el chat aparece vacío ("Conversación lista") y al enviar sale
//   "No se pudo enviar el mensaje: La sesión … no es de tipo chat. Usá el método que corresponde a su modo.. Probá de nuevo."
// Esperado:
//  - Al abrir el chat interrumpido se ve la conversación guardada (mensaje del usuario y respuesta).
//  - Enviar un mensaje retoma la sesión sola (session.resume, mismo modo y conversación) y lo entrega;
//    no aparece ningún banner de error y el agente responde.
//  - Ningún mensaje de error visible tiene ".." (punto doble).
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked } from "./helpers";

type B = WebdriverIO.Browser;

async function chatText(b: B): Promise<string> {
  return (await b.execute(() => (document.querySelector(".pas-pane.is-focused, .pas-pane") as HTMLElement | null)?.innerText ?? "")) as string;
}

async function send(b: B, text: string) {
  const ta = await b.$(".pas-chat-ta");
  await ta.waitForDisplayed({ timeout: 10_000 });
  await ta.click();
  await ta.setValue(text);
  await b.keys(["Enter"]);
}

describe("Chat interrumpido", () => {
  it("muestra la conversación guardada y al enviar se retoma solo", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("chat-interrumpido");
      ctx.createFakeAcpAdapterAlias("claude-agent-acp", [{ type: "text", chunks: ["Respuesta ", "del agente"] }]);
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1400, 900);
      await addProjectViaUi(b, repo);

      await b.$(".pas-new-btn").click();
      await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
      for (const r of await b.$$('.pas-dialog-card [aria-labelledby="ns-open-as-label"] button[role="radio"]')) {
        if ((await r.getText()).trim() === "Chat") { await r.click(); break; }
      }
      await b.$('.pas-dialog-card button[type="submit"]').click();
      await answerTrustIfAsked(b);
      await send(b, "primer mensaje");
      await b.waitUntil(async () => (await chatText(b)).includes("Respuesta del agente"), { timeout: 15_000, timeoutMsg: "el agente no respondió al primer mensaje" });

      await ctx.killPasd();
      await ctx.startPasd();
      await b.refresh();
      await b.$(".pas-sidebar [data-session-id]").waitForDisplayed({ timeout: 15_000 });
      await b.$(".pas-sidebar [data-session-id]").click();

      await b.waitUntil(async () => {
        const t = await chatText(b);
        return t.includes("primer mensaje") && t.includes("Respuesta del agente");
      }, { timeout: 10_000, timeoutMsg: "el chat interrumpido no muestra la conversación guardada" });

      await send(b, "segundo mensaje");
      await b.waitUntil(async () => {
        const t = await chatText(b);
        return t.includes("segundo mensaje") && t.split("Respuesta del agente").length - 1 >= 2;
      }, { timeout: 20_000, timeoutMsg: "el segundo mensaje no llegó o el agente no respondió" });

      const banners = (await b.execute(() =>
        [...document.querySelectorAll('[role="alert"], .pas-banner, .pas-error-banner, .pas-chat-error')].map((e) => (e as HTMLElement).innerText),
      )) as string[];
      expect(banners.filter((t) => t.trim()), "no debería haber errores").toEqual([]);
      expect(await chatText(b)).not.toContain("no es de tipo chat");
    } finally {
      await ctx.cleanup();
    }
  }, 180_000);
});
