// Aceptación rumbo Linear · Tarea 5 (spec docs/superpowers/specs/2026-12-08-pas-rumbo-linear.md §5, Emil). Escrita por el orquestador; no se cambia para que pase.
// Contrato:
//  1. Paleta Ctrl+K: aparece al instante — ni `.pas-pal` ni su fondo tienen animación ni transición de opacity/transform
//     (animationName none y transitionDuration 0s en ambos), y está en opacity 1 justo después de abrir.
//  2. Menú contextual del encabezado del panel (`.pas-chat-head-menu`): entra con transición de 150 ms (±10) en opacity y
//     transform, y transform-origin no centrado (sale del punto del clic/disparador: distinto de "50% 50%").
//  3. El ícono de estado "trabajando" gira (animationName ≠ none) y con `html.pas-reduced-motion` no gira.
import net from "node:net";
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, waitForPaneText } from "./helpers";

function rpc(socketPath: string, method: string, params: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const s = net.createConnection(socketPath);
    let buf = "";
    s.on("connect", () => s.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n"));
    s.on("data", (d) => { buf += d.toString(); const i = buf.indexOf("\n"); if (i >= 0) { s.end(); const r = JSON.parse(buf.slice(0, i)); r.error ? reject(new Error(r.error.message)) : resolve(r.result); } });
    s.on("error", reject);
  });
}

describe("Rumbo Linear: movimiento", () => {
  it("paleta sin animación, menú 150 ms desde su origen, ícono que gira salvo con movimiento reducido", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("pockt");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1440, 900);
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b, {});
      await answerTrustIfAsked(b);
      await waitForPaneText(b, 0, "fake-agent listo");
      const problems: string[] = [];

      // 1. Paleta.
      await b.keys(["Control", "k"]);
      const pal = (await b.execute(() => new Promise((res) => requestAnimationFrame(() => {
        const els = [document.querySelector(".pas-pal"), document.querySelector(".pas-pal")?.parentElement].filter(Boolean) as HTMLElement[];
        res(els.map((e) => { const cs = getComputedStyle(e); return { cls: e.className.toString().slice(0, 40), an: cs.animationName, td: cs.transitionDuration, tp: cs.transitionProperty, op: cs.opacity }; }));
      })))) as { cls: string; an: string; td: string; tp: string; op: string }[];
      if (!pal.length) problems.push("no se abrió la paleta");
      for (const p of pal) {
        if (p.an !== "none") problems.push(`paleta (${p.cls}): animación ${p.an}`);
        const moves = p.td.split(",").some((d) => parseFloat(d) > 0) && /all|opacity|transform|scale|translate/.test(p.tp);
        if (moves) problems.push(`paleta (${p.cls}): transición ${p.tp} ${p.td}`);
        if (p.op !== "1") problems.push(`paleta (${p.cls}): opacity ${p.op} al abrir`);
      }
      await b.keys("Escape");

      // 2. Menú contextual del panel.
      await b.$(".pas-pane .pas-pane-header").click({ button: "right" });
      const menu = b.$(".pas-chat-head-menu");
      await menu.waitForExist({ timeout: 3_000, timeoutMsg: "no se abre el menú del panel" });
      const mm = (await b.execute(() => { const cs = getComputedStyle(document.querySelector(".pas-chat-head-menu")!); return { td: cs.transitionDuration, tp: cs.transitionProperty, to: cs.transformOrigin, an: cs.animationName, ad: cs.animationDuration }; })) as { td: string; tp: string; to: string; an: string; ad: string };
      const durs = (mm.an !== "none" ? mm.ad : mm.td).split(",").map((d) => parseFloat(d) * (d.includes("ms") ? 1 : 1000));
      if (!durs.some((d) => Math.abs(d - 150) <= 10)) problems.push(`menú: duración ${mm.an !== "none" ? mm.ad : mm.td}, se esperaba 150 ms`);
      if (mm.an === "none" && !/all|opacity/.test(mm.tp)) problems.push(`menú: no transiciona opacity (${mm.tp})`);
      const box = (await b.execute(() => { const r = document.querySelector(".pas-chat-head-menu")!.getBoundingClientRect(); return [r.width, r.height]; })) as number[];
      const [ox, oy] = mm.to.split(" ").map(parseFloat);
      if (Math.abs(ox - box[0] / 2) < 1 && Math.abs(oy - box[1] / 2) < 1) problems.push(`menú: transform-origin centrado (${mm.to})`);
      await b.keys("Escape");

      // 3. Ícono de trabajando.
      const id = (await b.$(".pas-pane").getAttribute("data-session-id"))!;
      await rpc(ctx.socketPath, "session.hook", { id, agent: "claude", event: "UserPromptSubmit", conversation_id: "c1" });
      const ico = `.pas-sidebar [data-session-id="${id}"] [data-testid='state-icon'][data-state='running'], .pas-sidebar [data-session-id="${id}"][data-testid='state-icon'][data-state='running']`;
      await b.$(ico).waitForExist({ timeout: 5_000, timeoutMsg: "no aparece el ícono de trabajando" });
      const spin = (await b.execute((s: string) => getComputedStyle(document.querySelector(s)!).animationName, ico)) as string;
      if (spin === "none") problems.push("el ícono de trabajando no gira");
      await b.execute(() => document.documentElement.classList.add("pas-reduced-motion"));
      await b.pause(50);
      const still = (await b.execute((s: string) => getComputedStyle(document.querySelector(s)!).animationName, ico)) as string;
      if (still !== "none") problems.push(`con movimiento reducido el ícono sigue girando (${still})`);

      expect(problems, "\n" + problems.join("\n")).toEqual([]);
    } finally { await ctx.cleanup(); }
  }, 180_000);
});
