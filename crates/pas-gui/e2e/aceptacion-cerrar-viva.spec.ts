// Aceptación 2026-12-08 (captura del usuario: "No se pudo cerrar la sesión: La sesión sigue corriendo. Cerrala primero con
// Ctrl+C o matala." al tocar la X de una sesión de Claude abierta y quieta).
// Escrita por el orquestador; no se cambia para que pase.
// Contrato: la X de una sesión cuyo programa sigue vivo pide confirmación en vez de fallar.
//  - Aparece un diálogo (role="dialog" o "alertdialog") que nombra la sesión y dice que el programa se va a terminar,
//    con un botón "Cerrar sesión" y otro "Cancelar".
//  - "Cancelar" (o Escape) no cierra nada: la sesión sigue en la barra.
//  - "Cerrar sesión" termina el programa y saca la sesión de la barra, sin aviso de error.
//  - Una sesión cuyo programa ya terminó se sigue cerrando sin preguntar (eso ya existe).
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, waitForPaneText } from "./helpers";

type B = WebdriverIO.Browser;
const filas = async (b: B) => (await b.execute(() => new Set(Array.from(document.querySelectorAll(".pas-sidebar [data-session-id]")).map((e) => e.getAttribute("data-session-id"))).size)) as number;
const textoDialogo = async (b: B) => (await b.execute(() => Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')).map((e) => e.textContent ?? "").join(" | "))) as string;
async function boton(b: B, scope: string, texto: string) {
  // El diálogo puede estar todavía entrando (animación de 160 ms): reintentar unos segundos.
  const fin = Date.now() + 5_000;
  do {
    for (const el of await b.$$(`${scope} button`)) {
      if (!(await el.isDisplayed())) continue;
      if (((await b.execute((e: HTMLElement) => (e.textContent ?? "").trim(), el)) as string) === texto) return el;
    }
    await b.pause(200);
  } while (Date.now() < fin);
  throw new Error(`no está el botón "${texto}"`);
}
async function tocarX(b: B) {
  const fila = await b.$(".pas-sidebar [data-session-id]");
  await fila.moveTo();
  const x = await fila.$(`button[aria-label="Cerrar"], button[aria-label="Cerrar sesión"]`);
  await x.click();
}

describe("Cerrar una sesión viva desde la barra", () => {
  it("pide confirmación, Cancelar no cierra y Cerrar sesión la termina sin error", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("Pockt");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1280, 800);
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b, { command: "/bin/sh -c 'echo viva; exec sleep 300'" });
      await answerTrustIfAsked(b);
      await waitForPaneText(b, 0, "viva");
      expect(await filas(b)).toBe(1);

      await tocarX(b);
      await b.waitUntil(async () => (await textoDialogo(b)).length > 0, { timeout: 5_000, timeoutMsg: "la X de una sesión viva no pidió confirmación" });
      const t = await textoDialogo(b);
      expect(t).toMatch(/termin/i);
      await (await boton(b, '[role="dialog"], [role="alertdialog"]', "Cancelar")).click();
      await b.pause(500);
      expect(await filas(b), "Cancelar cerró la sesión").toBe(1);

      await tocarX(b);
      await b.waitUntil(async () => (await textoDialogo(b)).length > 0, { timeout: 5_000 });
      await (await boton(b, '[role="dialog"], [role="alertdialog"]', "Cerrar sesión")).click();
      await b.waitUntil(async () => (await filas(b)) === 0, { timeout: 10_000, timeoutMsg: "Cerrar sesión no sacó la sesión de la barra" });
      const err = (await b.execute(() => document.body.textContent ?? "")) as string;
      expect(err).not.toContain("No se pudo cerrar");
    } finally {
      await ctx.cleanup();
    }
  });
});
