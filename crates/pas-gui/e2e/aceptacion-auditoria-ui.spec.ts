// Aceptación 2026-12-07: auditoría de interfaz, puntos 2 a 9 (auditoria-ui-0040.html).
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, readTextContent, waitForPaneText } from "./helpers";

type B = WebdriverIO.Browser;
async function rect(b: B, sel: string) {
  return b.execute((s: string) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; }, sel);
}
async function nav(b: B, label: string) {
  for (const i of await b.$$(".pas-nav-item")) if ((await i.getText()).includes(label)) { await i.click(); return; }
  throw new Error(`no hay ${label} en la barra lateral`);
}

describe("auditoría de interfaz", () => {
  it("puntos 2 a 9", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("audit");
      ctx.createFakeAcpAdapterAlias("claude-agent-acp", [{ type: "text", chunks: ["Listo."] }]);
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1600, 1000);
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b);
      await waitForPaneText(b, 0, "fake-agent listo");

      // 3. Logo: una sesión de terminal con otro programa no muestra el logo de Claude.
      const logo = b.$('.pas-chat-head [data-testid="session-agent-logo"]');
      await logo.waitForExist({ timeout: 5_000, timeoutMsg: "falta data-testid=session-agent-logo en el encabezado" });
      expect(await logo.getAttribute("data-agent")).toBe("command");

      // 8. Barra lateral: sin flechita suelta al final del subtítulo.
      const sub = await readTextContent(b, ".pas-sidebar [data-session-id]");
      expect(sub.trim()).not.toMatch(/[›>]\s*$/);

      // Abrir un chat.
      await b.$(".pas-new-btn").click();
      await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
      for (const r of await b.$$('.pas-dialog-card [aria-labelledby="ns-open-as-label"] button[role="radio"]')) if ((await r.getText()).trim() === "Chat") { await r.click(); break; }
      await b.$('.pas-dialog-card button[type="submit"]').click();
      await answerTrustIfAsked(b);
      await b.$(".pas-chat-pane").waitForDisplayed({ timeout: 10_000 });
      const ta = await b.$(".pas-chat-ta"); await ta.click(); await ta.setValue("hola"); await b.keys([""]);
      await b.waitUntil(async () => (await readTextContent(b, ".pas-chat-feed")).includes("Listo."), { timeout: 15_000 });
      expect(await b.$('.pas-chat-pane .pas-chat-head [data-testid="session-agent-logo"]').getAttribute("data-agent")).toBe("claude");

      // 2. Enviar dentro del cuadro de texto, sin superponerse con otro botón.
      const comp = await rect(b, ".pas-chat-composer");
      const send = await rect(b, ".pas-chat-send");
      expect(comp && send).toBeTruthy();
      expect(send!.l).toBeGreaterThanOrEqual(comp!.l);
      expect(send!.r).toBeLessThanOrEqual(comp!.r + 0.5);
      expect(send!.t).toBeGreaterThanOrEqual(comp!.t);
      expect(send!.b).toBeLessThanOrEqual(comp!.b + 0.5);
      const overlap = await b.execute(() => {
        const s = document.querySelector(".pas-chat-send")!.getBoundingClientRect();
        return Array.from(document.querySelectorAll(".pas-chat-pane button")).filter((e) => !e.classList.contains("pas-chat-send") && !e.contains(document.querySelector(".pas-chat-send")) && !document.querySelector(".pas-chat-send")!.contains(e)).some((e) => {
          const r = e.getBoundingClientRect(); if (!r.width || !r.height) return false;
          return r.left < s.right - 1 && r.right > s.left + 1 && r.top < s.bottom - 1 && r.bottom > s.top + 1;
        });
      });
      expect(overlap).toBe(false);

      // 4. "Programados" no aparece si no hay nada programado.
      expect(/Programados/.test(await readTextContent(b, ".pas-chat-pane"))).toBe(false);

      // 6. "Skills y MCP" no queda marcado al volver a una sesión.
      await nav(b, "Skills y MCP");
      await b.$(".pas-ext-view").waitForDisplayed({ timeout: 5_000 });
      await (await b.$$(".pas-sidebar [data-session-id]"))[0].click();
      await b.$(".pas-ext-view").waitForDisplayed({ reverse: true, timeout: 5_000 });
      expect(await b.$('[data-testid="sidebar-extensions-nav"]').getAttribute("class")).not.toMatch(/is-active/);
      // Tampoco queda resaltado por el foco del clic (mismo fondo que un ítem inactivo).
      const bgs = await b.execute(() => {
        const items = Array.from(document.querySelectorAll(".pas-sidebar .pas-nav-item")) as HTMLElement[];
        const ext = document.querySelector('[data-testid="sidebar-extensions-nav"]') as HTMLElement;
        const plain = items.find((e) => /^\s*Uso/.test(e.textContent ?? ""))!; // 2026-12-08: Buscar dejó de ser ítem de la barra
        return [getComputedStyle(ext).backgroundColor, getComputedStyle(plain).backgroundColor];
      });
      expect(bgs[0]).toBe(bgs[1]);

      // 7. Todos: títulos de columna alineados, columnas vacías con texto, Inactivas debajo de las tres.
      await nav(b, "Todos");
      await b.$(".pas-ov").waitForDisplayed({ timeout: 5_000 });
      const tops = await b.execute(() => Array.from(document.querySelectorAll(".pas-ov-colh")).map((e) => Math.round(e.getBoundingClientRect().top)));
      expect(tops.length).toBe(3);
      expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
      for (const id of ["needs", "working"]) {
        const col = await b.execute((i: string) => { const c = Array.from(document.querySelectorAll(".pas-ov-col")).find((e) => /necesita|Trabajando/i.test(e.textContent ?? "") && (i === "needs" ? /necesita/i : /Trabajando/).test(e.querySelector(".pas-ov-colh")?.textContent ?? "")); return c?.textContent ?? ""; }, id);
        expect(col).toContain("Nada acá");
      }
      // Desde 2026-12-13 la banda "Inactivas" solo aparece si hay inactivas; si está, se alinea con las columnas.
      const inact = await rect(b, ".pas-ov-inactive");
      const cols = await b.execute(() => Array.from(document.querySelectorAll(".pas-ov-col")).map((e) => { const r = e.getBoundingClientRect(); return { l: r.left, r: r.right }; }));
      if (inact) {
        expect(Math.abs(inact.l - Math.min(...cols.map((c) => c.l)))).toBeLessThanOrEqual(1);
        expect(Math.abs(inact.r - Math.max(...cols.map((c) => c.r)))).toBeLessThanOrEqual(1);
      }

      // 9. Cuentas sin casilla nativa.
      await nav(b, "Cuentas");
      await b.waitUntil(async () => (await readTextContent(b, "main, .pas-main, body")).includes("Ordenar por agente"), { timeout: 5_000 });
      expect((await b.$$('input[type="checkbox"]')).length).toBe(0);

      // 5. Ventana angosta: el encabezado de sesión (el del chat, visible) entra completo.
      // WebKitGTK: getText de la fila vuelve vacío; se busca por textContent y se hace click real.
      for (const it of await b.$$(".pas-sidebar button.pas-st-row")) if (/claude/i.test(String(await b.execute((e: HTMLElement) => e.textContent, it)))) { await it.click(); break; }
      await b.$(".pas-chat-pane").waitForDisplayed({ timeout: 5_000 });
      await b.setWindowSize(820, 900);
      await new Promise((r) => setTimeout(r, 500));
      const head = await rect(b, ".pas-chat-pane .pas-chat-head");
      const pane = await rect(b, ".pas-chat-pane");
      expect(head!.r).toBeLessThanOrEqual(pane!.r + 0.5);
      const acc = await rect(b, '.pas-chat-pane [data-testid="git-account"]');
      expect(acc, "el botón de cuenta de git desapareció").toBeTruthy();
      // Desde la cabecera mínima (2026-12-07) la cuenta vive en la franja al pie: tiene que quedar dentro del panel.
      expect(acc!.r).toBeLessThanOrEqual(pane!.r + 0.5);
      expect(acc!.w).toBeGreaterThan(0);
    } finally { await ctx.cleanup(); }
  });
});
