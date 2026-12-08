// Bug 2026-12-06: después de abrir "Skills y MCP", ir a Todos o a una sesión dejaba la vista de Skills y MCP encima.
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, openFakeAgentSessionViaUi, waitForPaneText } from "./helpers";

describe("navegación", () => {
  it("Skills y MCP se cierra al ir a Todos o a una sesión", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("nav");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b);
      await waitForPaneText(b, 0, "fake-agent listo");

      await b.$('[data-testid="sidebar-extensions-nav"]').click();
      await b.$(".pas-ext-view").waitForDisplayed({ timeout: 5_000 });
      for (const item of await b.$$(".pas-nav-item")) {
        if ((await item.getText()).includes("Todos")) { await item.click(); break; }
      }
      await b.$(".pas-ov").waitForDisplayed({ timeout: 5_000, timeoutMsg: "Todos no se abrió" });
      expect(await b.$(".pas-ext-view").isExisting()).toBe(false);

      await b.$('[data-testid="sidebar-extensions-nav"]').click();
      await b.$(".pas-ext-view").waitForDisplayed({ timeout: 5_000 });
      await b.$(".pas-sidebar [data-session-id]").click();
      await b.$(".pas-ext-view").waitForDisplayed({ reverse: true, timeout: 5_000, timeoutMsg: "Skills y MCP sigue abierta al elegir una sesión" });
    } finally { await ctx.cleanup(); }
  });
});
