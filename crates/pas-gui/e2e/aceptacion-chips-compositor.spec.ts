// Aceptación 2026-12-07: chips del compositor (mockup docs/superpowers/mockups/2026-12-07-chips-compositor.html, aprobado por el usuario).
// Escrita por el orquestador; no se cambia para que pase. fake-acp-agent ofrece modos y modelo (ver crates/pasd/tests/chat_modos_aceptacion.rs).
//  - [data-testid="chat-model-chip"] muestra "Opus 5.5"; al click abre [data-testid="chat-model-menu"] con "Opus 5.5" y "Sonnet 5.5"
//    (role="menuitemradio", aria-checked) y "Nueva sesión con otra cuenta…"; elegir Sonnet deja el chip en "Sonnet 5.5".
//  - [data-testid="chat-mode-chip"] muestra "Pide permiso" (data-mode="default"); su menú [data-testid="chat-mode-menu"] lista
//    Pide permiso, Acepta ediciones, Planifica, Permite todo; elegir Planifica deja chip "Planifica" y data-mode="plan".
//  - Shift+Tab en la caja de texto rota: Planifica → Pide permiso → Acepta ediciones.
//  - Los menús no se salen de la ventana a 760 px.
//  - "Nueva sesión con otra cuenta…" abre el diálogo de Nueva sesión.
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked } from "./helpers";

type B = WebdriverIO.Browser;
// WebKitGTK: getText() a veces devuelve "" dentro de botones; se lee textContent (con saltos entre bloques).
const txt = async (b: B, el: unknown) => String(await b.execute((e: HTMLElement) => (e.innerText || e.textContent || ""), el as HTMLElement));

async function pick(b: B, menu: string, text: string) {
  await b.$(menu).waitForDisplayed({ timeout: 3_000 });
  for (const it of await b.$$(`${menu} [role="menuitemradio"], ${menu} [role="menuitem"]`)) {
    if ((await txt(b, it)).includes(text)) { await it.click(); return; }
  }
  throw new Error(`no está "${text}" en ${menu}`);
}

const chip = async (b: B, id: string) => (await txt(b, await b.$(`[data-testid="${id}"]`))).trim();

describe("Chips del compositor", () => {
  it("modelo y modo de permisos", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("chips");
      ctx.createFakeAcpAdapterAlias("claude-agent-acp", []);
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1280, 900);
      await addProjectViaUi(b, repo);
      await b.$(".pas-new-btn").click();
      await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
      for (const r of await b.$$('.pas-dialog-card [aria-labelledby="ns-open-as-label"] button[role="radio"]')) if ((await txt(b, r)).trim() === "Chat") { await r.click(); break; }
      await b.$('.pas-dialog-card button[type="submit"]').click();
      await answerTrustIfAsked(b);
      await b.$(".pas-chat-ta").waitForDisplayed({ timeout: 15_000 });
      await b.waitUntil(async () => (await chip(b, "chat-model-chip")).includes("Opus 5.5"), { timeout: 10_000, timeoutMsg: "el chip no muestra el modelo del agente" });

      await b.$('[data-testid="chat-model-chip"]').click();
      const items = await b.$$('[data-testid="chat-model-menu"] .pas-composer-menu-opt[role="menuitemradio"]');
      const names: string[] = [];
      // El menú entra con 150 ms de animación: esperar a que el texto esté pintado (getText da "" mientras tanto).
      await b.waitUntil(async () => { names.length = 0; for (const it of items) names.push((await txt(b, it)).split("\n")[0].trim()); return names.every((n) => n.length > 0); }, { timeout: 3_000 });
      // Cada ítem trae nombre + descripción del agente; el nombre va primero.
      expect(names.length).toBe(2);
      expect(names[0].startsWith("Opus 5.5")).toBe(true);
      expect(names[1].startsWith("Sonnet 5.5")).toBe(true);
      expect(await items[0].getAttribute("aria-checked")).toBe("true");
      await pick(b, '[data-testid="chat-model-menu"]', "Sonnet 5.5");
      await b.waitUntil(async () => (await chip(b, "chat-model-chip")).includes("Sonnet 5.5"), { timeout: 5_000, timeoutMsg: "no cambió el modelo" });

      // Intensidad (thought_level del agente): arranca en Alta, se elige Baja y el chip la muestra.
      expect(await chip(b, "chat-model-chip")).toContain("Sonnet 5.5 · Alta");
      await b.$('[data-testid="chat-model-chip"]').click();
      const efforts: string[] = [];
      for (const it of await b.$$('[data-testid="chat-effort-options"] [role="menuitemradio"]')) efforts.push((await txt(b, it)).trim());
      expect(efforts).toEqual(["Baja", "Alta"]);
      await pick(b, '[data-testid="chat-effort-options"]', "Baja");
      await b.waitUntil(async () => (await chip(b, "chat-model-chip")).includes("Sonnet 5.5 · Baja"), { timeout: 5_000, timeoutMsg: "no cambió la intensidad" });

      expect(await chip(b, "chat-mode-chip")).toBe("Pide permiso");
      expect(await b.$('[data-testid="chat-mode-chip"]').getAttribute("data-mode")).toBe("default");
      await b.$('[data-testid="chat-mode-chip"]').click();
      const modes: string[] = [];
      for (const it of await b.$$('[data-testid="chat-mode-menu"] [role="menuitemradio"]')) modes.push((await txt(b, it)).split("\n")[0].trim());
      expect(modes.length).toBe(4);
      ["Pide permiso", "Acepta ediciones", "Planifica", "Permite todo"].forEach((m, i) => expect(modes[i].startsWith(m), `${modes[i]} ≠ ${m}`).toBe(true));
      await pick(b, '[data-testid="chat-mode-menu"]', "Planifica");
      await b.waitUntil(async () => (await b.$('[data-testid="chat-mode-chip"]').getAttribute("data-mode")) === "plan", { timeout: 5_000, timeoutMsg: "no cambió a Planifica" });
      expect(await chip(b, "chat-mode-chip")).toBe("Planifica");

      await b.$(".pas-chat-ta").click();
      await b.keys(["Shift", "Tab"]);
      await b.waitUntil(async () => (await b.$('[data-testid="chat-mode-chip"]').getAttribute("data-mode")) === "default", { timeout: 5_000, timeoutMsg: "Shift+Tab no rotó a Pide permiso" });
      await b.keys(["Shift", "Tab"]);
      await b.waitUntil(async () => (await b.$('[data-testid="chat-mode-chip"]').getAttribute("data-mode")) === "acceptEdits", { timeout: 5_000, timeoutMsg: "Shift+Tab no rotó a Acepta ediciones" });

      await b.setWindowSize(760, 900);
      for (const [c, m] of [["chat-model-chip", "chat-model-menu"], ["chat-mode-chip", "chat-mode-menu"]]) {
        await b.$(`[data-testid="${c}"]`).click();
        await b.$(`[data-testid="${m}"]`).waitForDisplayed({ timeout: 3_000 });
        const r = await b.execute((sel: string) => { const x = document.querySelector(sel)!.getBoundingClientRect(); return { l: x.left, r: x.right, t: x.top, w: window.innerWidth }; }, `[data-testid="${m}"]`);
        expect(r.l).toBeGreaterThanOrEqual(0);
        expect(r.r).toBeLessThanOrEqual(r.w);
        expect(r.t).toBeGreaterThanOrEqual(0);
        await b.keys(["Escape"]);
      }

      await b.$('[data-testid="chat-model-chip"]').click();
      await pick(b, '[data-testid="chat-model-menu"]', "Nueva sesión con otra cuenta");
      await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 5_000 });
    } finally {
      await ctx.cleanup();
    }
  }, 150_000);
});
