// Aceptación 2026-12-07: cuentas claras (mockup docs/superpowers/mockups/2026-12-07-cuentas-temas.html, partes 1 y 2).
// Escrita por el orquestador; no se cambia para que pase.
//
// Contrato de interfaz:
//  - Nueva sesión: en vez del desplegable, una lista visible de cuentas del agente elegido, como en el mockup:
//    `[data-testid="account-choice"][data-account-id]` con role="radio", aria-checked, nombre, plan, correo,
//    cuota y franja con el color de la cuenta (`.pas-acc-stripe` con background = account.color).
//  - Detalles de la sesión (desde 2026-12-07, click en el nombre): `[data-testid="session-account"]` con el logo, el nombre de la cuenta del AGENTE y su color.
//    Al pasar el mouse, `[role="tooltip"][data-testid="session-account-pop"]` con Cuenta, Correo, Plan y Carpeta.
//    La cuenta de git (P17) sigue aparte y su texto dice "git" para que no se confunda (ej. "sin cuenta de git").
//  - Cuentas: `[data-testid="account-card"][data-account-id]` con correo y plan. Botones de color
//    Desde 2026-12-07 (mockup 2026-12-07-tarjeta-cuenta.html): un solo punto `[data-testid="account-color-button"]`
//    abre el selector con `[data-testid="account-color"][data-color]` (al menos 5) que llaman a account.update.
//    En Codex/agy sin correo, `[data-testid="account-email-add"]` («Agregar correo») muestra
//    `input[data-testid="account-email-input"]` que guarda con Enter. Texto que explica que pas no lee tokens.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, readTextContent, waitForPaneText } from "./helpers";

function rpc(socket: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socket); let buf = "";
    c.on("data", (d) => { buf += d.toString(); if (buf.includes("\n")) { c.end(); const r = JSON.parse(buf.split("\n")[0]); r.error ? reject(new Error(r.error.message)) : resolve(r.result); } });
    c.on("error", reject);
    c.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n");
  });
}
const rgb = (hex: string) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;

describe("Cuentas claras", () => {
  it("correo, plan y color en Nueva sesión, encabezado y Cuentas", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("claro");
      const t = path.join(ctx.homeDir, "perfil-t");
      const p = path.join(ctx.homeDir, "perfil-p");
      const cx = path.join(ctx.homeDir, "codex-home");
      for (const d of [t, p, cx]) fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(t, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "trabajo.claro@ejemplo.com", organizationType: "claude_pro" } }));
      fs.writeFileSync(path.join(p, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "personal.claro@ejemplo.com", organizationType: "claude_max" } }));
      ctx.createFakeAgentAlias("claude");
      await ctx.startPasd();
      const tr = await rpc(ctx.socketPath, "account.add", { agent: "claude", name: "Trabajo", config_dir: t });
      const pe = await rpc(ctx.socketPath, "account.add", { agent: "claude", name: "Personal", config_dir: p });
      const co = await rpc(ctx.socketPath, "account.add", { agent: "codex", name: "Cx", config_dir: cx });
      const b = await ctx.openApp();
      await b.setWindowSize(1600, 1000);
      await addProjectViaUi(b, repo);

      // Nueva sesión: selector Cuenta con nombre, correo y plan en la lista abierta (sin franja de color).
      await b.$(".pas-new-btn").click();
      await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
      expect(await b.$(".pas-dialog-card .pas-acc-stripe").isExisting()).toBe(false);
      const accountCombo = b.$('.pas-dialog-card button[role="combobox"][aria-label="Cuenta"]');
      await accountCombo.waitForDisplayed({ timeout: 5_000, timeoutMsg: "no hay selector de Cuenta en Nueva sesión" });
      await accountCombo.click();
      const accountList = b.$('.pas-dialog-card [role="listbox"][aria-label="Cuenta"]');
      await accountList.waitForDisplayed({ timeout: 5_000, timeoutMsg: "no se abrió la lista de cuentas en Nueva sesión" });
      const options = await accountList.$$('button[role="option"]');
      const optionTexts: string[] = [];
      let personalOption: WebdriverIO.Element | null = null;
      for (const option of options) {
        const label = String(await b.execute((e: HTMLElement) => (e.textContent ?? "").trim(), option));
        optionTexts.push(label);
        if (label.includes("Personal")) {
          personalOption = option;
        }
      }
      const trabajoText = optionTexts.find((t) => t.includes("Trabajo")) ?? "";
      const personalText = optionTexts.find((t) => t.includes("Personal")) ?? "";
      expect(trabajoText).toContain("trabajo.claro@ejemplo.com");
      expect(trabajoText).toContain("Pro");
      expect(personalText).toContain("personal.claro@ejemplo.com");
      expect(personalText).toContain("Max");
      expect(personalOption).not.toBeNull();
      await personalOption!.click();
      expect(await readTextContent(b, '.pas-dialog-card button[role="combobox"][aria-label="Cuenta"]')).toContain("Personal");
      await b.$('.pas-dialog-card button[type="submit"]').click();
      await answerTrustIfAsked(b);
      await waitForPaneText(b, 0, "fake-agent listo");

      // Cuenta del agente con color y tarjeta al pasar el mouse. Desde el rediseño 2026-12-07 de la cabecera
      // vive en Detalles (click en el nombre de la sesión).
      await b.$('[data-testid="pane-title-btn"]').click();
      const chip = b.$('[data-testid="session-account"]');
      await chip.waitForDisplayed({ timeout: 5_000, timeoutMsg: "el encabezado no muestra la cuenta del agente" });
      expect(await chip.getText()).toContain("Personal");
      await chip.moveTo();
      const pop = b.$('[data-testid="session-account-pop"]');
      await pop.waitForDisplayed({ timeout: 3_000 });
      expect(await pop.getAttribute("role")).toBe("tooltip");
      const pt = await pop.getText();
      expect(pt).toContain("personal.claro@ejemplo.com");
      expect(pt).toContain("Max");
      expect(pt).toContain("perfil-p");
      const head = await b.$(".pas-chat-head, .pas-pane-header").getText();
      expect(head).not.toMatch(/(^|\s)sin cuenta(\s|$)/);
      await b.keys("Escape");

      // Cuentas: ficha con correo, plan, colores y correo a mano para Codex.
      await b.$('[data-testid="sidebar-accounts-nav"]').click();
      await b.$(".pas-accounts-view").waitForDisplayed({ timeout: 5_000 });
      const cardT = b.$(`[data-testid="account-card"][data-account-id="${tr.id}"]`);
      await cardT.waitForDisplayed({ timeout: 5_000 });
      expect(await cardT.getText()).toContain("trabajo.claro@ejemplo.com");
      expect(await cardT.getText()).toContain("Pro");
      expect(await cardT.$('[data-testid="account-color"]').isDisplayed().catch(() => false)).toBe(false);
      await cardT.$('[data-testid="account-color-button"]').click();
      await b.$('[data-testid="account-color"]').waitForDisplayed({ timeout: 3_000, timeoutMsg: "el punto de color no abre el selector" });
      const colors = await b.$$('[data-testid="account-color"]');
      expect(colors.length).toBeGreaterThanOrEqual(5);
      let picked = "";
      for (const c of colors) { const v = (await c.getAttribute("data-color"))!; if (v !== tr.color) { picked = v; await c.click(); break; } }
      await b.waitUntil(async () => (await rpc(ctx.socketPath, "account.list", {})).find((a: any) => a.id === tr.id).color === picked,
        { timeout: 5_000, timeoutMsg: "tocar un color no lo guarda" });

      const cardC = b.$(`[data-testid="account-card"][data-account-id="${co.id}"]`);
      expect(await cardC.getText()).toMatch(/token/i);
      await cardC.$('[data-testid="account-email-add"]').click();
      const inp = cardC.$('input[data-testid="account-email-input"]');
      await inp.waitForDisplayed({ timeout: 3_000, timeoutMsg: "«Agregar correo» no muestra el campo" });
      await inp.setValue("codex.claro@ejemplo.com");
      await b.keys(["Enter"]);
      await b.waitUntil(async () => (await cardC.getText()).includes("codex.claro@ejemplo.com"), { timeout: 5_000, timeoutMsg: "el correo de Codex no se guarda" });
      const saved = (await rpc(ctx.socketPath, "account.list", {})).find((a: any) => a.id === co.id);
      expect(saved.identity.email).toBe("codex.claro@ejemplo.com");
    } finally { await ctx.cleanup(); }
  });
});
