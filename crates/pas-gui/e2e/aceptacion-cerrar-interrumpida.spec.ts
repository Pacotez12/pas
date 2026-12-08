// Aceptación 2026-12-08 (captura del usuario): cerrar una sesión interrumpida desde la X de la fila mostraba
// "No se pudo cerrar la sesión: No hay ninguna sesión llamada …" y se llevaba también la otra sesión.
// Escrita por el orquestador; no se cambia para que pase.
// Contrato: con dos interrumpidas, la X de una la cierra sin aviso de error y la otra sigue en la barra lateral,
// en las dos vistas (Estado y Proyecto), también con doble click en la X.
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, readTextContent, waitForPaneText } from "./helpers";

const errorText = (b: WebdriverIO.Browser) => b.execute(() => Array.from(document.querySelectorAll('[role="alert"], .pas-toast, .pas-error-banner')).map((e) => e.textContent ?? "").join(" | ")) as Promise<string>;

describe("Cerrar interrumpida", () => {
  for (const [view, clicks] of [["Estado", 1], ["Proyecto", 1], ["Proyecto", 2]] as const) {
    it(`la X de la fila cierra solo esa sesión y sin error (vista ${view}, ${clicks} click)`, async () => {
      const ctx = new E2EContext();
      try {
        const repo = ctx.createGitRepo("pockt");
        await ctx.startPasd();
        const b = await ctx.openApp();
        await b.setWindowSize(1600, 1000);
        await addProjectViaUi(b, repo);
        for (const tag of ["uno", "dos"]) {
          await openFakeAgentSessionViaUi(b, { command: `/bin/sh -c 'echo listo-${tag}; exec sleep 120'` });
          await answerTrustIfAsked(b);
        }
        await b.pause(6_000);
        await ctx.killPasd();
        await ctx.startPasd();
        await b.waitUntil(async () => (await b.$$('.pas-sidebar [data-session-id][data-state="interrupted"], .pas-sidebar .is-interrupted')).length >= 2, { timeout: 20_000, timeoutMsg: "no aparecen las dos interrumpidas" });
        for (const seg of await b.$$(".pas-sb-seg button")) if ((await b.execute((e: HTMLElement) => e.textContent ?? "", seg)).trim() === view) { await seg.click(); break; }
        await b.pause(300);
        const ids = (await b.execute(() => Array.from(new Set(Array.from(document.querySelectorAll(".pas-sidebar [data-session-id]")).map((e) => e.getAttribute("data-session-id"))))) as string[]);
        expect(ids.length).toBe(2);
        const row = b.$(`.pas-sidebar [data-session-id="${ids[0]}"]`);
        await row.moveTo();
        const x = b.$(`.pas-sidebar [data-session-id="${ids[0]}"] [aria-label="Cerrar"]`);
        await x.waitForDisplayed({ timeout: 3_000 });
        if (clicks === 2) await x.doubleClick(); else await x.click();
        await b.waitUntil(async () => !(await b.$(`.pas-sidebar [data-session-id="${ids[0]}"]`).isExisting()), { timeout: 5_000, timeoutMsg: "la sesión no se cerró" });
        await b.pause(1_500);
        expect(await errorText(b), "aviso de error al cerrar").not.toMatch(/No se pudo cerrar|No hay ninguna sesión/);
        expect(await b.$(`.pas-sidebar [data-session-id="${ids[1]}"]`).isExisting(), "se cerró también la otra sesión").toBe(true);
        expect(await readTextContent(b, ".pas-sidebar")).toMatch(/Sesiones\s*·\s*1/);
      } finally { await ctx.cleanup(); }
    });
  }
});
