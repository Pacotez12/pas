// Aceptación rumbo Linear · Tarea 2 (spec docs/superpowers/specs/2026-12-08-pas-rumbo-linear.md §2, mockup 2026-12-08-rumbo-linear.html).
// Escrita por el orquestador; no se cambia para que pase.
// Contrato:
//  1. Cada fila de sesión `.pas-sidebar .pas-ses` mide 28 px ±1 de alto y tiene un solo renglón: no hay subtítulo visible
//     (`.pas-st-sub`, `.pas-ses-meta` ausentes o de alto 0), tampoco en las que te necesitan.
//  2. Columnas exactas: entre filas del mismo nivel, el borde izquierdo del título (`.pas-st-title`) y el borde derecho
//     de la hora (`.pas-st-time`, la última) coinciden (±0,5 px).
//  3. Fila activa y fila con hover: fondo neutro (sin tono de acento: diferencia entre canales R,G,B ≤ 24) y sin
//     box-shadow ni borde de color de acento.
//  4. Grupos por estado arriba y, debajo del último, una sección "Proyectos" con una fila por proyecto (nombre + cantidad).
//  5. Título largo: se corta con «…» y los íconos de la fila no se mueven (mismo x que en una fila de título corto).
import net from "node:net";
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi } from "./helpers";

function rpc(socketPath: string, method: string, params: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const s = net.createConnection(socketPath);
    let buf = "";
    s.on("connect", () => s.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n"));
    s.on("data", (d) => {
      buf += d.toString();
      const i = buf.indexOf("\n");
      if (i >= 0) { s.end(); const r = JSON.parse(buf.slice(0, i)); r.error ? reject(new Error(r.error.message)) : resolve(r.result); }
    });
    s.on("error", reject);
  });
}

describe("Rumbo Linear: barra lateral densa", () => {
  it("filas de 28 px de un renglón, columnas exactas, activo neutro y Proyectos abajo", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("pockt");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1600, 1000);
      await addProjectViaUi(b, repo);
      for (let i = 0; i < 3; i++) { await openFakeAgentSessionViaUi(b, {}); await answerTrustIfAsked(b); }
      await b.pause(1_500);
      const ids = (await b.execute(() => Array.from(new Set(Array.from(document.querySelectorAll(".pas-sidebar [data-session-id]")).map((e) => e.getAttribute("data-session-id")!))))) as string[];
      expect(ids.length).toBeGreaterThanOrEqual(3);
      await rpc(ctx.socketPath, "session.hook", { id: ids[0], agent: "claude", event: "PermissionRequest", conversation_id: "c1" });
      await rpc(ctx.socketPath, "session.hook", { id: ids[1], agent: "claude", event: "UserPromptSubmit", conversation_id: "c2" });
      await rpc(ctx.socketPath, "session.rename", { id: ids[2], title: "Un título larguísimo para ver que se corta con puntos suspensivos y no empuja los íconos" });
      await b.pause(1_200);
      const problems: string[] = [];

      const m = (await b.execute(() => {
        const rows = (Array.from(document.querySelectorAll(".pas-sidebar .pas-ses")) as HTMLElement[]).filter((r) => r.getBoundingClientRect().height > 0);
        return rows.map((r) => {
          const rr = r.getBoundingClientRect();
          const title = r.closest(".pas-st-row-wrap, [data-session-id]")!.querySelector(".pas-st-title") as HTMLElement | null;
          const times = Array.from(r.closest(".pas-st-row-wrap, [data-session-id]")!.querySelectorAll(".pas-st-time")) as HTMLElement[];
          const sub = r.querySelector(".pas-st-sub, .pas-ses-meta") as HTMLElement | null;
          const icons = (Array.from(r.querySelectorAll("svg, img")) as Element[]).map((e) => Math.round(e.getBoundingClientRect().left * 2) / 2);
          return {
            id: r.closest("[data-session-id]")?.getAttribute("data-session-id") ?? "",
            h: rr.height, sub: sub ? sub.getBoundingClientRect().height : 0,
            tl: title ? title.getBoundingClientRect().left : null,
            tEll: title ? getComputedStyle(title).textOverflow : "", tOver: title ? title.scrollWidth > title.clientWidth : false,
            tr: times.length ? times[times.length - 1].getBoundingClientRect().right : null,
            child: r.classList.contains("is-child"), icons,
          };
        });
      })) as { id: string; h: number; sub: number; tl: number | null; tEll: string; tOver: boolean; tr: number | null; child: boolean; icons: number[] }[];

      // 1. Alto y un renglón.
      for (const r of m) {
        // 30 px desde la legibilidad a 1× (2026-12-13).
        if (Math.abs(r.h - 30) > 1) problems.push(`fila ${r.id.slice(0, 8)} mide ${r.h} px (se esperaba 30)`);
        if (r.sub > 0) problems.push(`fila ${r.id.slice(0, 8)} tiene subtítulo visible`);
      }
      // 2. Columnas.
      const top = m.filter((r) => !r.child);
      const tls = top.map((r) => r.tl).filter((x): x is number => x !== null);
      const trs = top.map((r) => r.tr).filter((x): x is number => x !== null);
      if (tls.length && Math.max(...tls) - Math.min(...tls) > 0.5) problems.push(`títulos desalineados: ${tls.join(", ")}`);
      if (trs.length && Math.max(...trs) - Math.min(...trs) > 0.5) problems.push(`horas desalineadas: ${trs.join(", ")}`);
      // 5. Título largo.
      const long = m.find((r) => r.id === ids[2]);
      if (!long) problems.push("no encuentro la fila del título largo");
      else {
        if (!long.tOver || long.tEll !== "ellipsis") problems.push(`el título largo no se corta con «…» (overflow=${long.tOver}, text-overflow=${long.tEll})`);
        const short = m.find((r) => r.id !== ids[2] && !r.child && r.icons.length === long.icons.length);
        if (short && JSON.stringify(short.icons.slice(-2)) !== JSON.stringify(long.icons.slice(-2))) problems.push(`los íconos de la derecha se mueven con el título largo: ${short.icons} vs ${long.icons}`);
      }

      // 3. Activo y hover neutros.
      const neutral = async (sel: string, what: string) => {
        const st = (await b.execute((sel: string) => {
          const e = document.querySelector(sel) as HTMLElement | null;
          if (!e) return null;
          const cs = getComputedStyle(e);
          return { bg: cs.backgroundColor, bgi: cs.backgroundImage, sh: cs.boxShadow, bc: cs.borderLeftColor, bw: cs.borderLeftWidth };
        }, sel)) as { bg: string; bgi: string; sh: string; bc: string; bw: string } | null;
        if (!st) { problems.push(`${what}: no encuentro ${sel}`); return; }
        const c = (st.bg.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
        if (c.length === 3 && Math.max(...c) - Math.min(...c) > 24) problems.push(`${what}: fondo con tono de color ${st.bg}`);
        if (st.bgi !== "none") problems.push(`${what}: fondo con imagen/degradado ${st.bgi}`);
        if (st.sh !== "none") problems.push(`${what}: box-shadow ${st.sh}`);
        if (parseFloat(st.bw) > 0) { const bc = (st.bc.match(/[\d.]+/g) || []).slice(0, 3).map(Number); if (bc.length === 3 && Math.max(...bc) - Math.min(...bc) > 24) problems.push(`${what}: borde de color ${st.bc}`); }
      };
      await b.$(`.pas-sidebar [data-session-id="${ids[1]}"]`).click();
      await b.pause(300);
      await neutral(".pas-sidebar .pas-ses.is-active", "fila activa");
      await b.$(`.pas-sidebar [data-session-id="${ids[2]}"]`).moveTo();
      await b.pause(300);
      await neutral(`.pas-sidebar [data-session-id="${ids[2]}"].pas-ses, .pas-sidebar [data-session-id="${ids[2]}"] .pas-ses`, "fila con hover");

      // 4. Estados arriba, Proyectos abajo.
      const order = (await b.execute(() => {
        const side = document.querySelector(".pas-sidebar")!;
        const heads = Array.from(side.querySelectorAll("*")).filter((e) => e.children.length === 0 || e.childElementCount <= 2)
          .map((e) => ({ t: (e.textContent ?? "").trim(), y: e.getBoundingClientRect().top, h: e.getBoundingClientRect().height }))
          .filter((x) => x.h > 0 && /^(Te necesita[n]?|Trabajando|Proyectos)(\s*\d+)?$/.test(x.t));
        const projRow = Array.from(side.querySelectorAll("*")).find((e) => /^(?:[A-Z]{1,2})?pockt\s*\d+$/.test((e.textContent ?? "").trim()) && e.getBoundingClientRect().height > 0);
        return { heads, proj: projRow ? projRow.getBoundingClientRect().top : null };
      })) as { heads: { t: string; y: number }[]; proj: number | null };
      const yOf = (re: RegExp) => order.heads.filter((h) => re.test(h.t)).map((h) => h.y)[0];
      const need = yOf(/^Te necesita/), work = yOf(/^Trabajando/), proj = yOf(/^Proyectos/);
      if (need === undefined) problems.push("falta el grupo Te necesitan");
      if (work === undefined) problems.push("falta el grupo Trabajando");
      if (proj === undefined) problems.push("falta la sección Proyectos");
      if (need !== undefined && proj !== undefined && !(need < proj)) problems.push("Proyectos no está debajo de los grupos por estado");
      if (work !== undefined && proj !== undefined && !(work < proj)) problems.push("Proyectos no está debajo de Trabajando");
      if (order.proj === null) problems.push("la sección Proyectos no tiene la fila 'pockt N'");

      expect(problems, "\n" + problems.join("\n")).toEqual([]);
    } finally { await ctx.cleanup(); }
  }, 180_000);
});
