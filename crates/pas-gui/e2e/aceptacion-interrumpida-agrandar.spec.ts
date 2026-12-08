// Aceptación 2026-12-07: la copia de una interrumpida se recorta al ancho (sin partir líneas).
// Si la ventana se agranda después, lo que antes no entraba tiene que aparecer.
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, readTextContent, waitForPaneText } from "./helpers";

describe("Interrumpida al agrandar la ventana", () => {
  it.each(["agrandar", "maximizar"] as const)("muestra el final de una línea larga que antes no entraba (%s)", async (modo) => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("agrandar");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1100, 1000); // más angosta que la línea: la terminal la parte
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b, { command: "/bin/sh -c 'sleep 1; printf \"%0110d FIN-LARGA\\n\" 7; echo LISTO; exec sleep 120'" });
      await answerTrustIfAsked(b);
      await waitForPaneText(b, 0, "FIN-LARGA");
      await b.pause(6_000); // guardado periódico cada 5 s

      await ctx.killPasd();
      await b.setWindowSize(820, 900);
      await ctx.startPasd();
      await b.refresh(); // como abrir pas de nuevo: el panel monta la copia guardada
      await b.waitUntil(async () => (await readTextContent(b, ".pas-sidebar")).includes("Interrumpidas"), { timeout: 20_000, timeoutMsg: "no aparece la interrumpida" });
      await b.$(".pas-sidebar [data-session-id]").click();
      expect(await waitForPaneText(b, 0, "LISTO")).not.toContain("FIN-LARGA");

      if (modo === "maximizar") await b.maximizeWindow(); // como el usuario: botón maximizar / pantalla completa
      else await b.setWindowSize(1900, 1000);
      // Entera y en una sola fila: la parte que la terminal había partido se vuelve a unir.
      const wide = await waitForPaneText(b, 0, "FIN-LARGA", 10_000);
      expect(wide).toContain(`${"0".repeat(109)}7 FIN-LARGA`);
    } finally { await ctx.cleanup(); }
  }, 180_000);
});
