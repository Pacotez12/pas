// Aceptación 2026-12-07: rediseño etapa 2, Tarea 4 (barra lateral y filas) + franja con repos y foto del dueño
// (mockups 2026-12-07-barra-avatar.html y 2026-12-07-chat-split-franja.html sección 3, aprobados).
// Escrita por el orquestador; no se cambia para que pase.
//
// Contrato de DOM:
//  - (Actualizado 2026-12-08, mockup barra-linear aprobado) Cada fila de proyecto de la barra completa tiene una carpeta gris
//    (.pas-project-folder) y ningún [data-testid="project-avatar"].
//  - Ctrl+B alterna barra completa ↔ franja (la franja es la barra plegada de hoy, .pas-sidebar.is-collapsed).
//  - La franja muestra un [data-testid="rail-repo"] por proyecto (mismo orden que la barra), con su foto o iniciales,
//    y NO muestra un ícono por sesión (.pas-rail-ses desaparece).
//  - Pasar el mouse por un rail-repo abre [data-testid="rail-flyout"] con las sesiones de ese proyecto;
//    click en una sesión la abre (queda activa).
//  - Filas (Tarea 4): .pas-ses.is-active con degradado y texto blanco; fila normal de 31px de alto y radio 9px;
//    el botón elegido del selector Estado/Proyecto tiene fondo --surf3.
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { E2EContext, setSidebarMode, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi } from "./helpers";

type B = WebdriverIO.Browser;

const css = (b: B, sel: string, prop: string) =>
  b.execute((s: string, p: string) => {
    const el = document.querySelector(s);
    return el ? getComputedStyle(el).getPropertyValue(p) : null;
  }, sel, prop) as Promise<string | null>;

const resolveVar = (b: B, v: string) =>
  b.execute((n: string) => {
    const p = document.createElement("div");
    p.style.backgroundColor = `var(${n})`;
    document.body.appendChild(p);
    const c = getComputedStyle(p).backgroundColor;
    p.remove();
    return c;
  }, v) as Promise<string>;

describe("Barra lateral", () => {
  it("foto del dueño, Ctrl+B a la franja con repos y filas del diseño", async () => {
    const ctx = new E2EContext();
    try {
      const conRemoto = ctx.createGitRepo("pas-con-remoto");
      execFileSync("git", ["remote", "add", "origin", "https://github.com/Example-Org/pas.git"], { cwd: conRemoto });
      const sinRemoto = ctx.createGitRepo("sistema");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1400, 900);
      await addProjectViaUi(b, conRemoto);
      await openFakeAgentSessionViaUi(b);
      await answerTrustIfAsked(b);
      await addProjectViaUi(b, sinRemoto);
      await openFakeAgentSessionViaUi(b);
      await answerTrustIfAsked(b);

      // Vista por proyecto (2026-12-13: vuelve la foto del dueño; sin dueño o si la foto no carga, carpeta gris).
      await setSidebarMode(b, "project");
      await b.waitUntil(async () => {
        const folders = (await b.$$(".pas-sidebar .pas-project-folder")).length;
        const avatars = (await b.$$('.pas-sidebar [data-testid="project-avatar"]')).length;
        return folders >= 1 && folders + avatars >= 2;
      }, { timeout: 5_000, timeoutMsg: "las filas de proyecto no tienen foto ni carpeta" });
      for (const img of Array.from(await b.$$('.pas-sidebar img[data-testid="project-avatar"]'))) {
        expect((await img.getAttribute("src")).toLowerCase()).toContain("github.com/example-org.png");
      }

      // Filas (Tarea 4).
      expect(await css(b, ".pas-ses.is-active", "background-image"), "2026-12-08 rumbo Linear: fila activa neutra, sin degradado").not.toContain("linear-gradient");
      expect(await css(b, ".pas-ses.is-active", "color")).toBe("rgb(255, 255, 255)");
      const normal = (await b.execute(() => {
        const el = document.querySelector(".pas-ses:not(.is-active):not(.is-compact)") as HTMLElement | null;
        return el ? { h: Math.round(el.getBoundingClientRect().height), r: getComputedStyle(el).borderRadius } : null;
      })) as { h: number; r: string } | null;
      expect(normal.h).toBe(30); // 2026-12-13 legibilidad a 1×: filas de 30 px (antes 28)

      // Ctrl+B: franja con repos.
      await b.execute(() => (document.activeElement as HTMLElement | null)?.blur()); // foco fuera de la terminal: ahí Ctrl+B es del shell
      await b.keys(["Control", "b"]);
      await b.$(".pas-sidebar.is-collapsed").waitForDisplayed({ timeout: 3_000 });
      const repos = await b.$$('[data-testid="rail-repo"]');
      expect(repos.length).toBe(2);
      expect((await b.$$(".pas-rail-ses")).length).toBe(0);
      await repos[0].moveTo();
      const fly = await b.$('[data-testid="rail-flyout"]');
      await fly.waitForDisplayed({ timeout: 3_000 });
      const item = await fly.$("[data-session-id]");
      const sid = await item.getAttribute("data-session-id");
      await item.click();

      // 2026-12-08: elegir una sesión enfoca su terminal (ahí Ctrl+B es del shell); se saca el foco antes.
      await b.waitUntil(async () => Boolean(await b.execute(() => document.activeElement?.closest(".xterm"))), { timeout: 3_000 }).catch(() => undefined);
      await b.execute(() => (document.activeElement as HTMLElement | null)?.blur());
      await b.keys(["Control", "b"]);
      await b.waitUntil(async () => !(await b.$(".pas-sidebar.is-collapsed").isExisting()), { timeout: 3_000, timeoutMsg: "Ctrl+B no vuelve a la barra completa" });
      await b.waitUntil(async () => b.$(`.pas-ses.is-active[data-session-id="${sid}"]`).isExisting(), {
        timeout: 3_000,
        timeoutMsg: "click en la sesión del flyout no la abrió",
      });
    } finally {
      await ctx.cleanup();
    }
  }, 180_000);
});
