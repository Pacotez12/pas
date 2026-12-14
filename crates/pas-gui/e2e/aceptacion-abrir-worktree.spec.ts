import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { auditOverflow } from "./auditoria-desbordes";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, readTextContent, setSidebarMode } from "./helpers";

type B = WebdriverIO.Browser;

function rpc(socket: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socket); let buf = "";
    c.on("data", (data) => { buf += data.toString(); if (!buf.includes("\n")) return; c.end(); const response = JSON.parse(buf.split("\n")[0]); response.error ? reject(new Error(response.error.message)) : resolve(response.result); });
    c.on("error", reject);
    c.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n");
  });
}

function git(repo: string, args: string[], input?: string): string {
  return execFileSync("git", args, { cwd: repo, input, encoding: "utf8" }).trim();
}

function repoConRamas(ctx: E2EContext): { repo: string; defaultBranch: string; remoteOnly: string } {
  const repo = ctx.createGitRepo("repo-worktrees");
  git(repo, ["config", "user.email", "test@example.test"]);
  git(repo, ["config", "user.name", "Test"]);
  fs.writeFileSync(path.join(repo, "README.md"), "base\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "base"]);
  const defaultBranch = git(repo, ["symbolic-ref", "--short", "HEAD"]);
  git(repo, ["branch", "feature/local"]);
  git(repo, ["branch", "feature/existing"]);
  const existing = path.join(ctx.tmpDir, "existing-worktree");
  git(repo, ["worktree", "add", "-q", existing, "feature/existing"]);
  const bare = path.join(ctx.tmpDir, "remote.git");
  execFileSync("git", ["init", "--bare", "-q", bare]);
  git(repo, ["remote", "add", "origin", bare]);
  git(repo, ["branch", "remote-only"]);
  git(repo, ["push", "-q", "origin", defaultBranch, "remote-only"]);
  git(repo, ["branch", "-D", "remote-only"]);
  git(repo, ["fetch", "-q", "origin"]);
  return { repo, defaultBranch, remoteOnly: "remote-only" };
}

async function openMenu(b: B): Promise<void> {
  await setSidebarMode(b, "project");
  // Un proyecto solo en su grupo se muestra como encabezado (.pas-fam); varios, como filas (.pas-rep).
  await b.$(".pas-sidebar .pas-fam, .pas-sidebar .pas-rep").click({ button: "right" });
  await b.$('.pas-project-menu [role="menuitem"]').waitForDisplayed({ timeout: 5_000 });
  for (const item of await b.$$('.pas-project-menu [role="menuitem"]')) {
    if ((await item.getText()).includes("Abrir worktree")) { await item.click(); return; }
  }
  throw new Error("no apareció Abrir worktree…");
}

describe("Abrir worktree desde un proyecto", () => {
  it("lista locales/remotas, conserva el nombre, tracking, existente, Esc y no desborda", async () => {
    const ctx = new E2EContext();
    try {
      const { repo, defaultBranch, remoteOnly } = repoConRamas(ctx);
      ctx.createFakeAgentAlias("claude");
      ctx.createFakeAcpAdapterAlias("agy-agent-acp", [{ type: "text", text: "Sesión lista" }]);
      await ctx.startPasd();
      const agyConfig = path.join(ctx.homeDir, "agy-config");
      fs.mkdirSync(agyConfig, { recursive: true });
      await rpc(ctx.socketPath, "account.add", { agent: "agy", name: "Prueba", config_dir: agyConfig });
      const b = await ctx.openApp();
      await b.setWindowSize(1280, 900);
      await addProjectViaUi(b, repo);
      await b.$('.pas-sidebar button[aria-label="Agrupar sesiones"]').click();
      for (const item of await b.$$('[role="menu"] [role="menuitemradio"]')) {
        if ((await item.getText()).startsWith("Proyecto")) { await item.click(); break; }
      }
      await openMenu(b);
      const dialog = b.$('[role="dialog"][aria-labelledby="new-session-title"]');
      await dialog.waitForDisplayed({ timeout: 10_000 });
      const search = dialog.$('input[aria-label="Buscar rama…"]');
      await b.waitUntil(async () => await search.isFocused(), { timeout: 3_000 });
      const dialogText = await readTextContent(b, '[role="dialog"][aria-labelledby="new-session-title"]');
      expect(dialogText).toContain(defaultBranch);
      expect(dialogText).toContain("en la carpeta principal");
      expect(dialogText).toContain("feature/existing");
      expect(dialogText).toContain("ya tiene worktree · Ir");
      // El driver escribe "/" según la distribución de teclado (sale "7"): buscamos sin barra.
      await search.setValue("local");
      const filteredDialogText = await readTextContent(b, '[role="dialog"][aria-labelledby="new-session-title"]');
      expect(filteredDialogText).toContain("feature/local");
      expect(filteredDialogText).not.toContain(remoteOnly);

      for (const width of [760, 1920]) {
        await b.setWindowSize(width, 900);
        expect(await auditOverflow(b, '[role="dialog"]')).toEqual([]);
        // Cancelar y Crear en la misma fila y con la misma altura.
        const filas = (await b.execute(() => Array.from(document.querySelectorAll('.pas-ns-foot .pas-btn')).map((el) => { const r = el.getBoundingClientRect(); return `${Math.round(r.top)}:${Math.round(r.height)}`; }))) as string[];
        expect(filas.length).toBe(2);
        expect(filas[0]).toBe(filas[1]);
      }
      await b.keys(["Escape"]);
      await b.waitUntil(async () => !(await dialog.isExisting()), { timeout: 5_000 });

      await openMenu(b);
      await dialog.waitForDisplayed({ timeout: 10_000 });
      await search.waitForDisplayed({ timeout: 5_000 });
      // El driver escribe "/" según la distribución de teclado (sale "7"): buscamos sin barra.
      await search.setValue("local");
      let clickedLocal = false;
      for (const row of await dialog.$$('[role="listbox"][aria-label="Ramas"] button[role="option"]')) {
        const txt = String(await b.execute((el: HTMLElement) => el.textContent ?? "", row as unknown as HTMLElement));
        if (txt.includes("feature/local")) {
          await row.click();
          clickedLocal = true;
          break;
        }
      }
      expect(clickedLocal).toBe(true);
      await dialog.$('button.is-primary').click();
      await answerTrustIfAsked(b);
      await b.waitUntil(async () => fs.existsSync(path.join(ctx.pasDataDir, "worktrees", "repo-worktrees", "feature-local")), { timeout: 15_000 });
      expect(fs.existsSync(path.join(ctx.pasDataDir, "worktrees", "repo-worktrees", "feature-local"))).toBe(true);
      expect(fs.existsSync(path.join(ctx.pasDataDir, "worktrees", "repo-worktrees", "feature-local-2"))).toBe(false);
      await b.waitUntil(async () => (await b.$$(".pas-pane")).length > 0, { timeout: 15_000 });

      await openMenu(b);
      const remoteDialog = b.$('[role="dialog"][aria-labelledby="new-session-title"]');
      await remoteDialog.waitForDisplayed({ timeout: 10_000 });
      // getText() de WebKitWebDriver omite el texto de <code>: se busca la fila por textContent.
      for (const row of await remoteDialog.$$('[role="listbox"][aria-label="Ramas"] button[role="option"]')) {
        if (String(await b.execute((el: HTMLElement) => el.textContent ?? "", row as unknown as HTMLElement)).includes(remoteOnly)) { await row.click(); break; }
      }
      expect(await readTextContent(b, '[role="dialog"][aria-labelledby="new-session-title"]')).toContain(`Crea la rama local ${remoteOnly} siguiendo a origin/${remoteOnly}.`);
      await remoteDialog.$('button.is-primary').click();
      await answerTrustIfAsked(b);
      const remotePath = path.join(ctx.pasDataDir, "worktrees", "repo-worktrees", remoteOnly);
      await b.waitUntil(async () => fs.existsSync(remotePath), { timeout: 15_000 });
      expect(git(remotePath, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])).toBe(`origin/${remoteOnly}`);
    } finally { await ctx.cleanup(); }
  });

  it("avisa si el remoto no responde y deja el diálogo usable", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("repo-offline");
      git(repo, ["config", "user.email", "test@example.test"]); git(repo, ["config", "user.name", "Test"]);
      fs.writeFileSync(path.join(repo, "README.md"), "base\n"); git(repo, ["add", "."]); git(repo, ["commit", "-qm", "base"]);
      git(repo, ["branch", "feature/local"]); git(repo, ["remote", "add", "origin", path.join(ctx.tmpDir, "missing.git")]);
      await ctx.startPasd(); const b = await ctx.openApp(); await addProjectViaUi(b, repo);
      await b.$('.pas-sidebar button[aria-label="Agrupar sesiones"]').click();
      for (const item of await b.$$('[role="menu"] [role="menuitemradio"]')) if ((await item.getText()).startsWith("Proyecto")) { await item.click(); break; }
      await openMenu(b);
      const dialog = b.$('[role="dialog"][aria-labelledby="new-session-title"]'); await dialog.waitForDisplayed({ timeout: 10_000 });
      await b.waitUntil(async () => (await readTextContent(b, '[role="dialog"][aria-labelledby="new-session-title"]')).includes("No pude actualizar las ramas"), { timeout: 10_000 });
      expect(await dialog.$('input[aria-label="Buscar rama…"]').isDisplayed()).toBe(true);
      await b.keys(["Escape"]);
    } finally { await ctx.cleanup(); }
  });
});
