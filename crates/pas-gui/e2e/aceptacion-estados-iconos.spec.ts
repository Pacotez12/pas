// Aceptación 2026-12-07: estados con íconos y modo por agente (mockup APROBADO docs/superpowers/mockups/2026-12-07-estados-iconos.html).
// Escrita por el orquestador; no se cambia para que pase.
// Contrato:
//  - Ícono de estado `[data-testid="state-icon"][data-state=<s>]` (un <svg> phosphor), s ∈ running | waiting | done | failed | interrupted.
//    running = gira, color del acento; waiting = mano, rosa; done = check, verde suave; failed = advertencia, rojo (exited con código ≠ 0);
//    interrupted = pausa, gris. Sesión que nunca trabajó: sin ícono.
//    Aparece en: fila de la barra lateral, cabecera del panel (dentro de [data-testid="pane-state"]) y pestaña.
//  - En barra lateral, pestañas y cabecera NO hay puntitos de color (.pas-dot u otro elemento redondo chico con fondo de color)
//    ni píldoras (elemento con texto, radio ≥ 9 px y fondo de color con alfa > 0.08).
//  - Fila de la barra lateral: logo del agente + ícono chico de modo `[data-testid="mode-icon"][data-mode="chat"|"terminal"]`.
//  - Ajustes → Agentes: `[data-testid="agent-open-mode"][data-agent=claude|codex|agy]` control segmentado con botones
//    role="radio" "Chat" y "Terminal" (aria-checked). Se guarda y Nueva sesión preselecciona ese modo al elegir el agente
//    (las tarjetas de agente .pas-ag-card llevan data-agent=claude|codex|agy).
import net from "node:net";
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, waitForPaneText } from "./helpers";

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

const rgb = (c: string) => (c.match(/[\d.]+/g) || []).slice(0, 3).map(Number);

const iconInfo = (b: B, id: string) =>
  b.execute((id: string) => {
    const where: Record<string, Element | null> = {
      barra: document.querySelector(`.pas-sidebar [data-session-id="${id}"]`)?.closest(".pas-st-row-wrap") ?? null,
      cabecera: document.querySelector(`.pas-pane[data-session-id="${id}"] [data-testid="pane-state"]`),
      pestaña: Array.from(document.querySelectorAll("[role='tab'], .pas-tab")).find((t) => t.querySelector(`[data-session-id="${id}"]`) || t.getAttribute("data-session-id") === id) ?? null,
    };
    const out: Record<string, { state: string | null; color: string; svg: boolean } | null> = {};
    for (const [k, el] of Object.entries(where)) {
      const ic = el?.querySelector("[data-testid='state-icon']") as HTMLElement | null;
      out[k] = ic ? { state: ic.getAttribute("data-state"), color: getComputedStyle(ic).color, svg: !!(ic.tagName.toLowerCase() === "svg" || ic.querySelector("svg")) } : null;
    }
    return out;
  }, id) as Promise<Record<string, { state: string | null; color: string; svg: boolean } | null>>;

const noDotsNoPills = (b: B) =>
  b.execute(() => {
    const out: string[] = [];
    const roots = [document.querySelector(".pas-sidebar"), ...Array.from(document.querySelectorAll(".pas-pane-header")), ...Array.from(document.querySelectorAll("[role='tablist'], .pas-tabs"))].filter(Boolean) as HTMLElement[];
    for (const root of roots) for (const el of Array.from(root.querySelectorAll("*")) as HTMLElement[]) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || Number(cs.opacity) < 0.05) continue;
      const bg = cs.backgroundColor;
      const a = bg === "transparent" ? 0 : Number(bg.match(/rgba?\(([^)]+)\)/)?.[1].split(",")[3] ?? "1");
      const rad = parseFloat(cs.borderTopLeftRadius);
      const [R, G, B2] = (bg.match(/[\d.]+/g) || []).map(Number);
      const colorful = Math.max(R, G, B2) - Math.min(R, G, B2) > 40;
      if (el.classList.contains("pas-dot") || (r.width <= 10 && r.height <= 10 && rad >= r.width / 2 - 0.5 && a > 0.3 && colorful))
        out.push(`puntito de color: ${el.className.toString().slice(0, 50)}`);
      const text = (el.innerText || "").trim();
      if (text && el.children.length <= 2 && rad >= 9 && a > 0.08 && colorful && r.height < 30 && !el.closest("[aria-selected='true'], .is-active, button.is-primary, .pas-new-btn"))
        out.push(`píldora: "${text.slice(0, 20)}" (${el.className.toString().slice(0, 40)})`);
    }
    return Array.from(new Set(out));
  }) as Promise<string[]>;

describe("Estados con íconos y modo por agente", () => {
  it("íconos por estado, sin puntitos ni píldoras, y modo por agente", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("pockt");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1600, 1000);
      await addProjectViaUi(b, repo);
      const problems: string[] = [];

      // Dos sesiones en pestañas distintas: con una sola pestaña la barra de pestañas no se muestra (diseño), y acá se mira el ícono en la pestaña.
      await openFakeAgentSessionViaUi(b, {});
      await answerTrustIfAsked(b);
      await waitForPaneText(b, 0, "fake-agent listo");
      await openFakeAgentSessionViaUi(b, {});
      await answerTrustIfAsked(b);
      await b.$(".pas-tab.is-active").waitForExist({ timeout: 10_000 });
      const id = (await b.$(".pas-tab.is-active").getAttribute("data-session-id"))!;
      await b.pause(2_000);
      const accent = rgb(await b.execute(() => getComputedStyle(document.documentElement).getPropertyValue("--acc").trim() || getComputedStyle(document.documentElement).getPropertyValue("--accent").trim()) as string);

      const check = async (event: string | null, want: string, color: (c: number[]) => boolean, colorName: string) => {
        if (event) await rpc(ctx.socketPath, "session.hook", { id, agent: "claude", event, conversation_id: "conv-1" });
        await b.pause(800);
        const info = await iconInfo(b, id);
        for (const [k, v] of Object.entries(info)) {
          if (!v) { problems.push(`${want}: falta el ícono en ${k}`); continue; }
          if (v.state !== want) problems.push(`${want}: ${k} dice data-state=${v.state}`);
          if (!v.svg) problems.push(`${want}: ${k} no es un ícono svg`);
          if (!color(rgb(v.color))) problems.push(`${want}: ${k} color ${v.color}, se esperaba ${colorName}`);
        }
      };
      const near = (a: number[], b2: number[]) => a.length === 3 && b2.length === 3 && a.every((x, i) => Math.abs(x - b2[i]) < 40);
      await check("UserPromptSubmit", "running", (c) => accent.length !== 3 || near(c, accent), "el acento");
      await check("PermissionRequest", "waiting", ([r, g, bb]) => r > 180 && r > g + 40 && r > bb, "rosa");
      await check("Stop", "done", ([r, g, bb]) => g > r && g > bb, "verde");
      problems.push(...(await noDotsNoPills(b)).map((p) => `1600px: ${p}`));

      // Falló: salida con código distinto de 0.
      const before = (await b.execute(() => Array.from(document.querySelectorAll(".pas-pane")).map((p) => p.getAttribute("data-session-id")))) as (string | null)[];
      await openFakeAgentSessionViaUi(b, { command: "/bin/sh -c 'echo arranco; sleep 1; exit 3'", splitRightFromPane: Math.max(0, before.indexOf(id)) });
      await answerTrustIfAsked(b);
      await b.pause(3_000);
      const failedId = await b.execute((before: (string | null)[]) => Array.from(document.querySelectorAll(".pas-pane")).map((p) => p.getAttribute("data-session-id")).find((x) => !before.includes(x)) ?? null, before) as string | null;
      if (failedId) {
        const info = await iconInfo(b, failedId);
        const bar = info["barra"];
        if (!bar || bar.state !== "failed") problems.push(`failed: la barra dice ${bar?.state ?? "sin ícono"}`);
        else { const [r, g, bb] = rgb(bar.color); if (!(r > 180 && g < 140 && bb < 140)) problems.push(`failed: color ${bar.color}, se esperaba rojo`); }
      } else problems.push("no se abrió el segundo panel");
      problems.push(...(await noDotsNoPills(b)).map((p) => `2 paneles: ${p}`));

      // Ícono de modo en la fila.
      const mode = await b.execute((id: string) => document.querySelector(`.pas-sidebar [data-session-id="${id}"]`)?.closest(".pas-st-row-wrap")?.querySelector("[data-testid='mode-icon']")?.getAttribute("data-mode") ?? null, id);
      if (mode !== "terminal") problems.push(`ícono de modo de la fila: ${mode}`);

      // Ajustes → Agentes: modo por agente, y Nueva sesión lo respeta.
      await b.$('.pas-sidebar button[aria-label="Ajustes"]').click();
      for (const t of await b.$$("button, [role='tab']")) if ((await t.getText()).trim() === "Agentes") { await t.click(); break; }
      const ctl = b.$('[data-testid="agent-open-mode"][data-agent="agy"]');
      await ctl.waitForDisplayed({ timeout: 5_000, timeoutMsg: "Ajustes → Agentes no tiene el modo por agente" });
      for (const a of ["claude", "codex", "agy"]) if (!(await b.$(`[data-testid="agent-open-mode"][data-agent="${a}"]`).isExisting())) problems.push(`falta el modo de ${a}`);
      for (const r of await ctl.$$("[role='radio']")) if ((await r.getText()).trim() === "Chat") { await r.click(); break; }
      await b.pause(300);
      for (const r of await ctl.$$("[role='radio']")) if ((await r.getText()).trim() === "Chat" && (await r.getAttribute("aria-checked")) !== "true") problems.push("agy: Chat no quedó elegido");
      await b.keys("Escape");
      await b.$(".pas-new-btn").click();
      await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 5_000 });
      const agentCombo = b.$('.pas-dialog-card button[role="combobox"][aria-label="Agente"]');
      await agentCombo.waitForDisplayed({ timeout: 5_000 });
      await agentCombo.click();
      const agyChoice = await b.$$('.pas-dialog-card [role="listbox"][aria-label="Agente"] button[role="option"][data-agent="agy"]');
      if (agyChoice.length) {
        await agyChoice[0].click();
        await b.pause(200);
        let checked = "";
        for (const r of await b.$$('.pas-dialog-card [aria-labelledby="ns-open-as-label"] [role="radio"]')) {
          if ((await r.getAttribute("aria-checked")) === "true") {
            checked = String(await b.execute((e: HTMLElement) => (e.textContent ?? "").trim(), r));
          }
        }
        if (checked !== "Chat") problems.push(`Nueva sesión con agy preselecciona "${checked}", se esperaba Chat`);
      } else problems.push("Nueva sesión no deja elegir agy");
      expect(problems, "\n" + problems.join("\n")).toEqual([]);
    } finally {
      await ctx.cleanup();
    }
  }, 180_000);
});
