// Aceptación 2026-12-07: sesión interrumpida en la GUI (mockup docs/superpowers/mockups/2026-12-07-sesion-interrumpida.html).
// Escrita por el orquestador; no se cambia para que pase.
//
// Contrato de interfaz:
//  - Después de que pasd se cae y vuelve, la GUI se reconecta sola y la sesión aparece en la barra lateral en el grupo
//    "Interrumpidas" con el subtítulo "pas se reinició".
//  - Al abrirla: encabezado con estado "Interrumpida", franja `[data-testid="interrupted-band"]` con el texto
//    "pas se reinició mientras esta sesión estaba abierta." y dos botones: "Cerrar" y "Seguir conversación"
//    (o "Abrir de nuevo" si no hay conversation_id). La terminal muestra el historial guardado y no acepta escritura.
//  - "Abrir de nuevo" crea la sesión nueva en la misma carpeta y la interrumpida desaparece.
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, readTextContent, waitForPaneText } from "./helpers";

describe("Sesión interrumpida", () => {
  it("vuelve después de un reinicio de pasd con su historial y se puede abrir de nuevo", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("reinicio");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1600, 1000);
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b, { command: "/bin/sh -c 'echo historial-uno; echo historial-dos; exec sleep 120'" });
      await answerTrustIfAsked(b);
      await waitForPaneText(b, 0, "historial-dos");
      await b.pause(6_000); // guardado periódico cada 5 s

      await ctx.killPasd();
      await ctx.startPasd();

      const row = b.$(".pas-sidebar [data-session-id]");
      await b.waitUntil(async () => (await readTextContent(b, ".pas-sidebar")).includes("Interrumpidas"), { timeout: 20_000, timeoutMsg: "la GUI no muestra el grupo Interrumpidas después del reinicio" });
      // 2026-12-08 rumbo Linear §2: sin subtítulo; el motivo queda en el title de la fila.
      expect(await readTextContent(b, ".pas-sidebar")).toContain("Interrumpidas");
      expect(String(await b.execute(() => document.querySelector(".pas-sidebar [data-session-id] .pas-srow-title")?.getAttribute("title") ?? ""))).toContain("pas se reinició");
      await row.click();

      const band = b.$('[data-testid="interrupted-band"]');
      await band.waitForDisplayed({ timeout: 5_000, timeoutMsg: "no aparece la franja de sesión interrumpida" });
      const bt = await band.getText();
      expect(bt).toContain("pas se reinició mientras esta sesión estaba abierta.");
      expect(bt).toContain("Cerrar");
      expect(bt).toContain("Abrir de nuevo");
      await waitForPaneText(b, 0, "historial-uno");
      // Desde la cabecera mínima (2026-12-07) el estado va en el title del punto, no escrito.
      expect(await b.$('[data-testid="pane-state"]').getAttribute("title")).toContain("Interrumpida");

      for (const x of await band.$$("button")) if ((await x.getText()).includes("Abrir de nuevo")) { await x.click(); break; }
      await answerTrustIfAsked(b);
      await waitForPaneText(b, 0, "historial-dos");
      await b.waitUntil(async () => !(await readTextContent(b, ".pas-sidebar")).includes("Interrumpidas"), { timeout: 5_000, timeoutMsg: "la interrumpida sigue en la barra lateral" });
    } finally { await ctx.cleanup(); }
  });
});
