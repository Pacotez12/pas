// Aceptación 2026-12-08 (spec rumbo Linear §2, captura del usuario 10:27): en la vista "Proyecto" las filas
// tienen que ser las mismas que en "Estado": 28 px, un renglón, sin subtítulo, título centrado con los íconos,
// hora a la derecha y columnas alineadas entre filas. Escrita por el orquestador; no se cambia para que pase.
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, waitForPaneText, setSidebarMode } from "./helpers";

describe("Rumbo Linear: filas en vista Proyecto", () => {
  it("misma fila densa y alineada que en Estado", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("pockt");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1280, 800);
      await addProjectViaUi(b, repo);
      for (let i = 0; i < 2; i++) { await openFakeAgentSessionViaUi(b, {}); await answerTrustIfAsked(b); }
      await waitForPaneText(b, 0, "fake-agent listo");
      await setSidebarMode(b, "project");
      await b.pause(400);
      // Con el puntero encima, una fila muestra sus acciones en lugar de la hora (mockup barra-linear): medir sin hover.
      await b.$(".pas-main, main, .pas-workspace").moveTo().catch(() => undefined);
      await b.pause(300);
      const rows = (await b.execute(() => {
        const out: { h: number; sub: boolean; titleMid: number; iconMids: number[]; timeRight: number | null; titleLeft: number }[] = [];
        for (const r of Array.from(document.querySelectorAll(".pas-sidebar button[data-session-id], .pas-sidebar .pas-ses"))) {
          const rr = r.getBoundingClientRect(); if (!rr.height) continue;
          const t = r.querySelector(".pas-srow-title") as HTMLElement | null; if (!t) continue;
          const tr = t.getBoundingClientRect();
          const icons = Array.from(r.querySelectorAll("svg")).map((s) => s.getBoundingClientRect()).filter((x) => x.height > 0 && x.left < tr.left);
          const time = r.querySelector(".pas-st-time") as HTMLElement | null;
          out.push({ h: Math.round(rr.height), sub: Boolean(r.querySelector("small, .pas-ses-meta, .pas-br")), titleMid: tr.top + tr.height / 2, iconMids: icons.map((x) => x.top + x.height / 2), timeRight: time ? time.getBoundingClientRect().right : null, titleLeft: Math.round(tr.left) });
        }
        return out;
      })) as { h: number; sub: boolean; titleMid: number; iconMids: number[]; timeRight: number | null; titleLeft: number }[];
      expect(rows.length, "no encuentro las filas de sesión en la vista Proyecto").toBe(2);
      const problems: string[] = [];
      rows.forEach((r, i) => {
        // 30 px desde la legibilidad a 1× (2026-12-13).
        if (r.h !== 30) problems.push(`fila ${i}: alto ${r.h}, se espera 30`);
        if (r.sub) problems.push(`fila ${i}: tiene subtítulo`);
        if (r.timeRight === null) problems.push(`fila ${i}: falta la hora`);
        for (const m of r.iconMids) if (Math.abs(m - r.titleMid) > 1.5) problems.push(`fila ${i}: título desalineado ${Math.round(r.titleMid - m)} px con un ícono`);
      });
      if (rows[0].titleLeft !== rows[1].titleLeft) problems.push("los títulos no arrancan en la misma columna");
      if (rows[0].timeRight !== null && rows[1].timeRight !== null && Math.abs(rows[0].timeRight - rows[1].timeRight) > 0.5) problems.push("las horas no terminan en la misma columna");
      expect(problems, "\n" + problems.join("\n")).toEqual([]);
    } finally { await ctx.cleanup(); }
  });
});
