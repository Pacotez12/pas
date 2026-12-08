// Aceptación 2026-12-06 (P8): la primera vez que se abre Codex/Claude/agy en un proyecto, pas pregunta
// si marcarlo como confiable; la respuesta queda guardada y no vuelve a preguntar.
// Antes había un atajo (PAS_E2E en el servidor + clic automático en "Ahora no") que escondía esto en los tests.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { E2EContext, FAKE_AGENT_BIN, addProjectViaUi, openFakeAgentSessionViaUi, waitForPaneText } from "./helpers";

async function trustDialog(b: WebdriverIO.Browser) {
  return b.$('.pas-dialog-card[role="dialog"] #trust-title');
}

describe("confianza del proyecto", () => {
  it("pregunta una vez, recuerda la respuesta", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("conf");
      const bin = path.join(ctx.homeDir, "bin");
      fs.mkdirSync(bin, { recursive: true });
      const codex = path.join(bin, "codex");
      fs.symlinkSync(FAKE_AGENT_BIN, codex);
      await ctx.startPasd();
      const b = await ctx.openApp();
      await addProjectViaUi(b, repo);

      await openFakeAgentSessionViaUi(b, { command: codex });
      const title = await trustDialog(b);
      await title.waitForDisplayed({ timeout: 10_000, timeoutMsg: "No apareció la pregunta de confianza" });
      expect(await title.getText()).toContain("Codex");
      for (const btn of await b.$$(".pas-dialog-card button")) {
        if ((await btn.getText()).trim() === "Marcar como confiable") { await btn.click(); break; }
      }
      await waitForPaneText(b, 0, "fake-agent listo");

      await openFakeAgentSessionViaUi(b, { command: codex });
      await waitForPaneText(b, 1, "fake-agent listo");
      expect(await (await trustDialog(b)).isExisting()).toBe(false);
    } finally { await ctx.cleanup(); }
  });

  it("\"Ahora no\" abre igual la sesión", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("conf2");
      const bin = path.join(ctx.homeDir, "bin");
      fs.mkdirSync(bin, { recursive: true });
      const claude = path.join(bin, "claude");
      fs.symlinkSync(FAKE_AGENT_BIN, claude);
      await ctx.startPasd();
      const b = await ctx.openApp();
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b, { command: claude });
      const title = await trustDialog(b);
      await title.waitForDisplayed({ timeout: 10_000 });
      expect(await title.getText()).toContain("Claude");
      for (const btn of await b.$$(".pas-dialog-card button")) {
        if ((await btn.getText()).trim() === "Ahora no") { await btn.click(); break; }
      }
      await waitForPaneText(b, 0, "fake-agent listo");
    } finally { await ctx.cleanup(); }
  });
});
