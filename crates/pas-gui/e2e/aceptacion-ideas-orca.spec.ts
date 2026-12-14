// Aceptación 2026-12-07: ideas de Orca 1 y 2 (mockup docs/superpowers/mockups/ideas-orca-0115 → copia en scratch).
// Escrita por el orquestador; no se cambia para que pase.
//
// Contrato de interfaz:
//  1. Barra de estado `[data-testid="status-bar"]` al pie de la ventana, de 28 px o menos, siempre visible.
//     Muestra "N te necesita(n)" (botón que salta a la próxima sesión que espera, igual que Ctrl+J) y "N trabajando".
//     Desde 2026-12-07 (mockup anillos-lugar, opción A) los anillos de cuota viven a la derecha de esta barra;
//     el botón "te necesita" no lleva porcentajes.
//  2. Barra lateral:
//     - "Filas compactas" (menuitemcheckbox del menú "Agrupar sesiones", desde 2026-12-08) pasa a una línea las filas que no piden nada
//       (sin subtítulo). Las que te necesitan siguen con subtítulo.
//     - Al pasar el mouse por una fila aparecen botones con aria-label "Más acciones" y "Cerrar" (desde 2026-12-08, mockup barra-linear; Renombrar y Silenciar están en el menú), superpuestos:
//       el título no se mueve.
//     - Botón `[data-testid="sidebar-collapse"]` que pliega la barra a una columna de logos con punto de estado
//       (ancho ≤ 72 px) y la vuelve a abrir. Se recuerda al reabrir la app.
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, waitForPaneText } from "./helpers";

type B = WebdriverIO.Browser;
async function rect(b: B, sel: string) {
  return b.execute((s: string) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; }, sel);
}

describe("ideas de Orca 1 y 2", () => {
  it("barra de estado, filas compactas, acciones al pasar el mouse y barra plegable", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("ideas");
      ctx.createFakeAcpAdapterAlias("claude-agent-acp", [
        { type: "permission", title: "Claude quiere correr un comando", detail: "flutter test", after_allow: "Listo." },
      ]);
      await ctx.startPasd();
      let b = await ctx.openApp();
      await b.setWindowSize(1600, 1000);
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b);
      await answerTrustIfAsked(b);
      await waitForPaneText(b, 0, "fake-agent listo");

      // Una sesión de chat que pide permiso -> "te necesita".
      await b.$(".pas-new-btn").click();
      await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
      for (const r of await b.$$('.pas-dialog-card [aria-labelledby="ns-open-as-label"] button[role="radio"]')) if ((await r.getText()).trim() === "Chat") { await r.click(); break; }
      await b.$('.pas-dialog-card button[type="submit"]').click();
      await answerTrustIfAsked(b);
      const ta = (await b.$$(".pas-chat-ta"))[0];
      await ta.waitForDisplayed({ timeout: 10_000 });
      await ta.click(); await ta.setValue("corré los tests"); await b.keys(["Enter"]);
      await b.waitUntil(async () => (await b.$$(".pas-chat-perm")).length > 0, { timeout: 15_000 });

      // 1. Barra de estado.
      const bar = b.$('[data-testid="status-bar"]');
      await bar.waitForDisplayed({ timeout: 5_000, timeoutMsg: "no hay barra de estado" });
      const br = (await rect(b, '[data-testid="status-bar"]'))!;
      const vh = await b.execute(() => window.innerHeight) as number;
      expect(br.h).toBeLessThanOrEqual(28);
      expect(Math.abs(br.b - vh)).toBeLessThanOrEqual(1);
      await b.waitUntil(async () => /1 te necesita/.test(await bar.getText()), { timeout: 5_000, timeoutMsg: "la barra no dice '1 te necesita'" });
      for (const x of await bar.$$("button")) if ((await x.getText()).includes("te necesita")) expect(await x.getText()).not.toMatch(/%/);
      // Ir a la primera pestaña y usar la barra para volver a la que espera.
      await b.keys(["Control", "1"]);
      for (const x of await bar.$$("button")) if ((await x.getText()).includes("te necesita")) { await x.click(); break; }
      await b.waitUntil(async () => {
        for (const p of await b.$$(".pas-chat-perm")) if (await p.isDisplayed()) return true;
        return false;
      }, { timeout: 3_000, timeoutMsg: "el botón no salta a la sesión que espera" });

      // 2a. Filas compactas.
      // Desde 2026-12-08 (mockup barra-linear) "Filas compactas" está en el menú "Agrupar sesiones".
      await b.$('.pas-sidebar button[aria-label="Agrupar sesiones"]').click();
      await b.$("[role=menu]").waitForDisplayed({ timeout: 3_000 });
      let compactChecked: string | null = null;
      for (const it of await b.$$("[role=menu] [role=menuitemcheckbox]")) if (String(await b.execute((e: HTMLElement) => e.innerText.trim(), it as unknown as HTMLElement)) === "Filas compactas") { await it.click(); await b.pause(200); compactChecked = "clicked"; break; }
      expect(compactChecked, "falta Filas compactas en el menú").not.toBeNull();
      await b.keys("Escape");
      await b.pause(300);
      const subs = await b.execute(() => Array.from(document.querySelectorAll(".pas-sidebar [data-session-id]")).map((r) => ({
        needs: /te necesita|permiso/i.test(r.textContent ?? "") || r.querySelector(".is-need, [data-state='waiting']") !== null,
        h: r.getBoundingClientRect().height }))) as { needs: boolean; h: number }[];
      const quiet = subs.filter((s) => !s.needs);
      expect(quiet.length).toBeGreaterThan(0);
      for (const q of quiet) expect(q.h, "fila compacta de más de una línea").toBeLessThanOrEqual(34);

      // 2b. Acciones al pasar el mouse sin mover el título.
      const rowSel = ".pas-sidebar [data-session-id]";
      const titleBefore = await b.execute((s: string) => { const t = document.querySelector(s)!.querySelector("b, strong, .pas-srow-title, span"); return t ? t.getBoundingClientRect().left : -1; }, rowSel) as number;
      // El menú "Agrupar sesiones" cierra con el puntero encima de una fila: sacarlo antes, si no WebKit no registra el hover.
      await b.$(".pas-main, main, .pas-workspace").moveTo().catch(() => undefined);
      await b.$(rowSel).moveTo();
      for (const lbl of ["Más acciones", "Cerrar"]) {
        await b.$(`${rowSel} [aria-label="${lbl}"]`).waitForDisplayed({ timeout: 2_000, timeoutMsg: `no aparece ${lbl} al pasar el mouse` });
      }
      const titleAfter = await b.execute((s: string) => { const t = document.querySelector(s)!.querySelector("b, strong, .pas-srow-title, span"); return t ? t.getBoundingClientRect().left : -1; }, rowSel) as number;
      expect(titleAfter).toBe(titleBefore);
      // 2b'. (auditoría 2026-12-07, ítem 27) Los botones no tapan texto a medias: el título visible termina antes
      //      del primer botón y se corta con «…»; los botones miden lo mismo y están alineados; sin tooltip nativo (title).
      const acts = await b.execute((s: string) => {
        const row = document.querySelector(s)!;
        const t = row.querySelector(".pas-srow-title") as HTMLElement;
        const btns = ["Más acciones", "Cerrar"].map((l) => row.querySelector(`[aria-label="${l}"]`) as HTMLElement);
        const tr = t.getBoundingClientRect();
        const rs = btns.map((x) => x.getBoundingClientRect());
        return {
          titleRight: tr.right, firstBtnLeft: Math.min(...rs.map((r) => r.left)),
          ellipsis: getComputedStyle(t).textOverflow, overflow: getComputedStyle(t).overflow,
          sizes: rs.map((r) => [Math.round(r.width), Math.round(r.height)]), tops: rs.map((r) => Math.round(r.top)),
          titles: btns.map((x) => x.getAttribute("title")),
        };
      }, rowSel) as { titleRight: number; firstBtnLeft: number; ellipsis: string; overflow: string; sizes: number[][]; tops: number[]; titles: (string | null)[] };
      expect(acts.titleRight, "el título queda debajo de los botones").toBeLessThanOrEqual(acts.firstBtnLeft + 1);
      expect(acts.ellipsis).toBe("ellipsis");
      expect(acts.overflow).toBe("hidden");
      expect(new Set(acts.sizes.map((x) => x.join("x"))).size, "botones de tamaños distintos").toBe(1);
      expect(new Set(acts.tops).size, "botones desalineados").toBe(1);
      expect(acts.titles.every((x) => !x), "los botones usan tooltip nativo (title)").toBe(true);

      // 2c. Plegar.
      await b.$('[data-testid="sidebar-collapse"]').click();
      await b.waitUntil(async () => ((await rect(b, ".pas-sidebar"))!.w <= 72), { timeout: 3_000, timeoutMsg: "la barra no se pliega a ≤ 72 px" });
      // 2026-12-07: el usuario pidió que la franja plegada muestre repos, no sesiones (detalle en aceptacion-barra-lateral).
      expect((await b.$$('.pas-sidebar [data-testid="rail-repo"]')).length).toBeGreaterThanOrEqual(1);
      expect(await b.$(".pas-sidebar .pas-rail-ses").isExisting()).toBe(false);
      await b.deleteSession();
      b = await ctx.openApp();
      await b.waitUntil(async () => { const r = await rect(b, ".pas-sidebar"); return r !== null && r.w <= 72; }, { timeout: 10_000, timeoutMsg: "no recuerda la barra plegada" });
      await b.$('[data-testid="sidebar-collapse"]').click();
      await b.waitUntil(async () => ((await rect(b, ".pas-sidebar"))!.w >= 200), { timeout: 3_000, timeoutMsg: "no se vuelve a abrir" });
    } finally { await ctx.cleanup(); }
  });
});
