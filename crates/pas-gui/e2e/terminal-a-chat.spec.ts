import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, readTextContent, waitForPaneText } from "./helpers";

function rpc(socket: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socket);
    let buf = "";
    c.on("data", (data) => {
      buf += data.toString();
      if (!buf.includes("\n")) return;
      c.end();
      const response = JSON.parse(buf.split("\n")[0]);
      if (response.error) reject(new Error(response.error.message));
      else resolve(response.result);
    });
    c.on("error", reject);
    c.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n");
  });
}

describe("terminal a chat", () => {
  it("pasa Claude a chat y conserva la conversación en el mismo pane", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("terminal-a-chat");
      ctx.createFakeAgentAlias("claude");
      ctx.createFakeAcpAdapterAlias("claude-agent-acp");
      await ctx.startPasd();
      fs.mkdirSync(path.join(ctx.homeDir, ".claude"), { recursive: true });
      const account = await rpc(ctx.socketPath, "account.add", {
        agent: "claude", name: "Trabajo", config_dir: path.join(ctx.homeDir, ".claude"),
      });
      const browser = await ctx.openApp();
      await addProjectViaUi(browser, repo);
      await openFakeAgentSessionViaUi(browser, { command: "claude" });
      await answerTrustIfAsked(browser);
      await waitForPaneText(browser, 0, "fake-agent listo");
      const terminalId = await browser.$(".pas-pane").getAttribute("data-session-id");
      await rpc(ctx.socketPath, "session.hook", { id: terminalId, agent: "claude", event: "UserPromptSubmit", conversation_id: "conv-e2e" });
      // Desde el rediseño 2026-12-07, "Pasar a chat" vive en Detalles (click en el nombre de la sesión).
      await browser.$('[data-testid="pane-title-btn"]').click();
      const button = browser.$('[data-testid="pass-to-chat"]');
      await button.waitForDisplayed({ timeout: 10_000 });
      await button.click();
      const confirmButtons = await browser.$$('.pas-confirm-popover button');
      await confirmButtons[1].click();
      await rpc(ctx.socketPath, "session.hook", { id: terminalId, agent: "claude", event: "Stop" });
      await browser.waitUntil(async () => await browser.$(".pas-chat-pane").isExisting() || await browser.$(".pas-error-bar").isExisting(), { timeout: 10_000 });
      if (!(await browser.$(".pas-chat-pane").isExisting())) throw new Error(await readTextContent(browser, ".pas-error-bar"));
      expect(await readTextContent(browser, ".pas-error-bar")).toBe("");
      expect(await readTextContent(browser, ".pas-chat-pane")).toContain("Volver a terminal");
    } finally {
      await ctx.cleanup();
    }
  });
});
