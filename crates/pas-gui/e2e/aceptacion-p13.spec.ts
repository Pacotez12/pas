// Aceptación P13 (escrito por el orquestador a partir de la spec 2026-12-05-pas-p13-pr-ci.md).
// No se cambia para que pase: se cambia el código.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, openFakeAgentSessionViaUi, readTextContent, waitForPaneText } from "./helpers";

describe("aceptación P13", () => {
  it("check fallido: la sesión pasa a Te necesita y el error y el comentario llegan al agente", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("pr-acept");
      const git = (args: string[], input = "") => execFileSync("git", args, { cwd: repo, input, encoding: "utf8" }).trim();
      const tree = git(["mktree"]);
      const commit = git(["hash-object", "-w", "-t", "commit", "--stdin"], `tree ${tree}\nauthor T <t@example.test> 1 +0000\ncommitter T <t@example.test> 1 +0000\n\nFixture\n`);
      git(["update-ref", "refs/heads/fixture", commit]);
      git(["symbolic-ref", "HEAD", "refs/heads/fixture"]);
      const fake = path.join(ctx.tmpDir, "fake-gh");
      fs.writeFileSync(path.join(fake, "view.json"), JSON.stringify({ number: 54, url: "https://github.com/example/project/pull/54", state: "OPEN", isDraft: false,
        statusCheckRollup: [{ name: "tests", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://github.com/example/project/actions/runs/1/job/1" }] }));
      fs.writeFileSync(path.join(fake, "comments.json"), JSON.stringify([{ id: 7, path: "app/Exports/TurnosCsv.php", line: 18, body: "Falta el encabezado zona-horaria-77 en el CSV." }]));
      fs.writeFileSync(path.join(fake, "threads.json"), JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes: [{ isResolved: false, comments: { nodes: [{ databaseId: 7 }] } }] } } } } }));
      fs.writeFileSync(path.join(fake, "log.txt"), "FAILED Tests\\Feature\\ExportarTurnosTest > respeta-la-zona-88\nFailed asserting that the dates match.\n");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b);
      await waitForPaneText(b, 0, "fake-agent listo");

      // El check fallido mueve la sesión al grupo "Te necesita" de la barra lateral (spec §3).
      await b.waitUntil(async () => {
        const side = await readTextContent(b, ".pas-sidebar");
        const i = side.indexOf("Te necesita");
        return i >= 0 && side.slice(i).includes("fake-agent");
      }, { timeout: 20_000, timeoutMsg: "la sesión no pasó a Te necesita con el check fallido" });

      await b.$(".pas-pr-pill").click();
      const panel = await b.$(".pas-pr-panel");
      await panel.waitForDisplayed({ timeout: 5_000 });
      expect(await panel.getText()).toContain("tests");

      const clickByText = async (text: string) => {
        for (const btn of await panel.$$("button")) {
          if ((await btn.getText()).includes(text)) { await btn.click(); return; }
        }
        throw new Error(`no encontré el botón "${text}" en el panel del PR`);
      };
      await clickByText("Mandarle el error");
      await waitForPaneText(b, 0, "respeta-la-zona-88");
      await clickByText("Mandar el comentario");
      await waitForPaneText(b, 0, "zona-horaria-77");
      // Un comentario ya mandado no se ofrece otra vez como nuevo.
      await b.waitUntil(async () => !(await panel.getText()).includes("Mandar el comentario"), { timeout: 5_000, timeoutMsg: "el comentario mandado sigue apareciendo como nuevo" });
    } finally { await ctx.cleanup(); }
  });
});
