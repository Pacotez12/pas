// Aceptación 2026-12-07 (reporte del usuario con capturas): "el mensaje de error se superpone sobre la barra de desplazamiento"
// y "los botones [de la fila de la barra lateral] se superponen" sobre el nombre de la sesión.
// Escrita por el orquestador; no se cambia para que pase.
//  1. Barra lateral: al pasar el mouse por una fila de sesión con título largo, los botones de la fila quedan dentro de la
//     fila (no se salen arriba/abajo) y no tapan el texto del título (el título se corta con … antes de los botones).
//  2. Aviso de error (.pas-error-bar): no tapa ninguna barra de desplazamiento visible, ni la barra de estado de abajo,
//     ni los botones de la franja de sesión interrumpida, y queda dentro de la ventana.
//  3. "Abrir de nuevo" de una interrumpida cuya carpeta ya no existe avisa con un error claro que contiene "ya no existe"
//     (hoy no avisa nada).
import fs from "node:fs";
import net from "node:net";
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, readTextContent, waitForPaneText } from "./helpers";

type B = WebdriverIO.Browser;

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

const rowProblems = (b: B, id: string) =>
  b.execute((id: string) => {
    const out: string[] = [];
    const wrap = document.querySelector(`.pas-sidebar [data-session-id="${id}"]`)?.closest(".pas-st-row-wrap") as HTMLElement | null;
    if (!wrap) return [`no encuentro la fila ${id}`];
    const wr = wrap.getBoundingClientRect();
    const title = wrap.querySelector(".pas-st-title") as HTMLElement | null;
    if (!title) return ["fila sin título"];
    const tr = title.getBoundingClientRect();
    const buttons = Array.from(wrap.querySelectorAll("button")).filter((el) => {
      if (el.contains(title) || el === title) return false;
      const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && Number(cs.opacity) > 0.05;
    });
    if (!buttons.length) out.push("al pasar el mouse no aparecen los botones de la fila");
    for (const el of buttons) {
      const r = el.getBoundingClientRect();
      const name = (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 30);
      if (r.top < wr.top - 0.5 || r.bottom > wr.bottom + 0.5) out.push(`botón "${name}" se sale de la fila (${Math.round(r.top)}-${Math.round(r.bottom)} vs ${Math.round(wr.top)}-${Math.round(wr.bottom)})`);
      const ix = Math.min(tr.right, r.right) - Math.max(tr.left, r.left);
      const iy = Math.min(tr.bottom, r.bottom) - Math.max(tr.top, r.top);
      if (ix > 1 && iy > 1) out.push(`botón "${name}" tapa el título (${Math.round(ix)} px)`);
    }
    if (title.scrollWidth > title.clientWidth + 1 && getComputedStyle(title).textOverflow !== "ellipsis") out.push("el título largo no se corta con …");
    return out;
  }, id) as Promise<string[]>;

const toastProblems = (b: B) =>
  b.execute(() => {
    const out: string[] = [];
    const t = document.querySelector(".pas-error-bar") as HTMLElement | null;
    if (!t) return ["no apareció el aviso de error"];
    const r = t.getBoundingClientRect();
    const hit = (o: DOMRect | { left: number; right: number; top: number; bottom: number }) =>
      Math.min(r.right, o.right) - Math.max(r.left, o.left) > 1 && Math.min(r.bottom, o.bottom) - Math.max(r.top, o.top) > 1;
    if (r.left < 0 || r.top < 0 || r.right > window.innerWidth + 0.5 || r.bottom > window.innerHeight + 0.5) out.push("el aviso se sale de la ventana");
    for (const el of Array.from(document.querySelectorAll("*")) as HTMLElement[]) {
      if (t.contains(el) || el.contains(t)) continue;
      const cs = getComputedStyle(el);
      if (!/(auto|scroll)/.test(cs.overflowY) || el.scrollHeight <= el.clientHeight + 1 || el.clientHeight < 40) continue;
      const er = el.getBoundingClientRect();
      if (er.width === 0 || cs.visibility === "hidden") continue;
      const sbw = Math.max(el.offsetWidth - el.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth), 8);
      const strip = { left: er.right - sbw - 2, right: er.right, top: er.top, bottom: er.bottom };
      if (hit(strip)) out.push(`el aviso tapa la barra de desplazamiento de ${el.className.toString().slice(0, 40) || el.tagName}`);
    }
    for (const sel of [".pas-statusbar", "[data-testid='status-bar']", "[data-testid='interrupted-band'] button"]) {
      for (const el of Array.from(document.querySelectorAll(sel))) {
        const er = (el as HTMLElement).getBoundingClientRect();
        if (er.width && hit(er)) out.push(`el aviso tapa ${sel}`);
      }
    }
    return out;
  }) as Promise<string[]>;

describe("Reporte del usuario: cosas encimadas", () => {
  it("botones de la fila de la barra lateral y aviso de error", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("pockt");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1920, 1080);
      await addProjectViaUi(b, repo);
      const lines = "for i in $(seq 1 300); do echo linea-$i; done";
      await openFakeAgentSessionViaUi(b, { command: `/bin/sh -c '${lines}; echo historial-fin; exec sleep 120'` });
      await answerTrustIfAsked(b);
      await waitForPaneText(b, 0, "historial-fin");
      const id = (await b.$(".pas-pane").getAttribute("data-session-id"))!;
      await rpc(ctx.socketPath, "session.rename", { id, title: "App personal de gastos con un nombre bastante largo-2-2-2" });
      await b.pause(500);

      const problems: string[] = [];
      for (const w of [1280, 1920]) {
        await b.setWindowSize(w, 1000);
        await b.pause(300);
        await b.$(`.pas-sidebar [data-session-id="${id}"]`).moveTo();
        await b.pause(300);
        problems.push(...(await rowProblems(b, id)).map((p) => `${w}px fila: ${p}`));
      }

      // Aviso de error real: sesión interrumpida cuya carpeta ya no existe -> "Abrir de nuevo" falla.
      await b.pause(6_000);
      await ctx.killPasd();
      await ctx.startPasd();
      await b.waitUntil(async () => (await readTextContent(b, ".pas-sidebar")).includes("Interrumpidas"), { timeout: 20_000 });
      fs.renameSync(repo, repo + "-movido");
      await b.$(".pas-sidebar [data-session-id]").click();
      const band = b.$('[data-testid="interrupted-band"]');
      await band.waitForDisplayed({ timeout: 5_000 });
      for (const x of await band.$$("button")) if ((await x.getText()).includes("Abrir de nuevo")) { await x.click(); break; }
      await b.$(".pas-error-bar").waitForDisplayed({ timeout: 10_000, timeoutMsg: "reabrir en una carpeta que no existe tiene que avisar" });
      expect(await readTextContent(b, ".pas-error-bar")).toContain("ya no existe");
      for (const w of [1280, 1920]) {
        await b.setWindowSize(w, 1000);
        await b.pause(400);
        problems.push(...(await toastProblems(b)).map((p) => `${w}px aviso: ${p}`));
      }
      expect(problems, "\n" + problems.join("\n")).toEqual([]);
    } finally {
      await ctx.cleanup();
    }
  }, 180_000);
});
