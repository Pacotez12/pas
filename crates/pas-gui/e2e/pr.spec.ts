import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, openFakeAgentSessionViaUi } from "./helpers";

describe("PR y CI", () => {
  it("abre el diálogo y crea el PR usando git y gh falsos", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("pr-e2e");
      const git = (args: string[], input = "") => execFileSync("git", args, { cwd:repo, input, encoding:"utf8" }).trim();
      const tree = git(["mktree"]);
      const base = git(["hash-object", "-w", "-t", "commit", "--stdin"], `tree ${tree}\nauthor Test <t@example.test> 1 +0000\ncommitter Test <t@example.test> 1 +0000\n\nBase\n`);
      const tip = git(["hash-object", "-w", "-t", "commit", "--stdin"], `tree ${tree}\nparent ${base}\nauthor Test <t@example.test> 2 +0000\ncommitter Test <t@example.test> 2 +0000\n\nCambio de prueba\n`);
      git(["update-ref", "refs/heads/main", base]);
      git(["update-ref", "refs/heads/feature", tip]);
      git(["symbolic-ref", "HEAD", "refs/heads/feature"]);
      const pushLog = ctx.createFakeGitPush();
      const fake = path.join(ctx.tmpDir, "fake-gh");
      fs.writeFileSync(path.join(fake, "created-view.json"), JSON.stringify({number:54,url:"https://github.com/example/project/pull/54",state:"OPEN",isDraft:false,statusCheckRollup:[]}));
      await ctx.startPasd();
      const browser = await ctx.openApp();
      await addProjectViaUi(browser, repo);
      await openFakeAgentSessionViaUi(browser);
      const open = await browser.$(".pas-pr-pill");
      await open.waitForDisplayed({timeout:15_000});
      await open.click();
      const dialog = await browser.$(".pas-pr-dialog");
      await dialog.waitForDisplayed({timeout:5_000});
      expect(await dialog.getText()).toContain("Cambio de prueba");
      await dialog.$("textarea").setValue("Descripción de prueba");
      const submit = await dialog.$(".pas-pr-primary");
      await submit.click();
      await browser.waitUntil(async () => (await browser.$(".pas-pr-pill").getText()).includes("#54"), {timeout:10_000});
      expect(fs.readFileSync(pushLog, "utf8")).toContain("push -u origin feature");
      expect(fs.readFileSync(path.join(fake, "calls"), "utf8")).toContain("pr create --base main --head feature");
    } finally { await ctx.cleanup(); }
  });
});
