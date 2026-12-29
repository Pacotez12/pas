import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { auditOverflow } from "./auditoria-desbordes";
import { E2EContext, addProjectViaUi, readTextContent, setSidebarMode } from "./helpers";

type B = WebdriverIO.Browser;
const CONFIRMAR = '[data-dialog="worktree-confirm-remove"]';

function rpc(socket: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socket);
    let buf = "";
    c.on("data", (data) => {
      buf += data.toString();
      if (!buf.includes("\n")) return;
      c.end();
      const response = JSON.parse(buf.split("\n")[0]);
      response.error ? reject(new Error(response.error.message)) : resolve(response.result);
    });
    c.on("error", reject);
    c.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n");
  });
}

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

async function borrarDesdeTabla(b: B, branch: string): Promise<void> {
  const row = b.$(`tr[data-worktree-branch="${branch}"]`);
  await row.waitForDisplayed({ timeout: 10_000 });
  for (const button of await row.$$("button")) {
    if ((await button.getText()).trim() === "Borrar") {
      await button.click();
      return;
    }
  }
  throw new Error(`${branch} no ofrece Borrar`);
}

describe("Borrar worktrees sin perder trabajo", () => {
  it("avisa por un .env distinto, conserva la rama previa y reconoce un squash", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("repo-borrar");
      git(repo, "config", "user.email", "test@example.test");
      git(repo, "config", "user.name", "Test");
      fs.writeFileSync(path.join(repo, ".gitignore"), ".env\n");
      git(repo, "add", ".");
      git(repo, "commit", "-qm", "base");
      git(repo, "branch", "previa");
      fs.writeFileSync(path.join(repo, ".env"), "MODO=uno\n");

      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1280, 900);
      await addProjectViaUi(b, repo);
      const [project] = await rpc(ctx.socketPath, "project.list", {});
      const previa = await rpc(ctx.socketPath, "worktree.create", { project_id: project.id, branch: "previa" });
      const squash = await rpc(ctx.socketPath, "worktree.create", { project_id: project.id, branch: "con-squash" });
      fs.writeFileSync(path.join(previa.path, ".env"), "MODO=dos\n");
      fs.writeFileSync(path.join(squash.path, "nuevo.txt"), "contenido\n");
      git(squash.path, "add", ".");
      git(squash.path, "commit", "-qm", "cambio");
      git(repo, "merge", "--squash", "con-squash");
      git(repo, "commit", "-qm", "cambio integrado");

      await setSidebarMode(b, "project");
      await b.$(".pas-sidebar .pas-fam, .pas-sidebar .pas-rep").click({ button: "right" });
      await b.$('.pas-project-menu [role="menuitem"]').waitForDisplayed({ timeout: 5_000 });
      for (const item of await b.$$('.pas-project-menu [role="menuitem"]')) {
        if ((await item.getText()).trim().startsWith("Worktrees")) {
          await item.click();
          break;
        }
      }

      // Integrado con squash: no pierde nada, se borra sin preguntar, con su rama.
      await borrarDesdeTabla(b, "con-squash");
      await b.waitUntil(async () => !fs.existsSync(squash.path), { timeout: 10_000 });
      await b.waitUntil(async () => git(repo, "branch", "--list", "con-squash") === "", { timeout: 5_000 });
      expect(await b.$(CONFIRMAR).isExisting()).toBe(false);

      await borrarDesdeTabla(b, "previa");
      await b.$(CONFIRMAR).waitForDisplayed({ timeout: 10_000 });
      const text = await readTextContent(b, CONFIRMAR);
      expect(text).toContain("1 archivo que git ignora y no está igual en el proyecto");
      expect(text).toContain(".env");
      expect(text).toContain("La rama se conserva: no la creó pas.");
      const danger = b.$(`${CONFIRMAR} button.is-danger`);
      expect(await danger.isEnabled()).toBe(false);
      for (const width of [760, 1280, 1920]) {
        await b.setWindowSize(width, 900);
        expect(await auditOverflow(b, CONFIRMAR)).toEqual([]);
        if (process.env.PAS_E2E_SHOTS) {
          await b.saveScreenshot(path.join(process.env.PAS_E2E_SHOTS, `borrar-worktree-${width}.png`));
        }
      }
      expect(fs.readFileSync(path.join(previa.path, ".env"), "utf8")).toBe("MODO=dos\n");

      await b.$("#wt-confirm-loss").click();
      await b.waitUntil(async () => danger.isEnabled(), { timeout: 5_000 });
      await danger.click();
      await b.waitUntil(async () => !fs.existsSync(previa.path), { timeout: 10_000 });
      await b.waitUntil(async () => !(await b.$(CONFIRMAR).isExisting()), { timeout: 5_000 });
      expect(git(repo, "branch", "--list", "previa")).toContain("previa");
    } finally {
      await ctx.cleanup();
    }
  });
});
