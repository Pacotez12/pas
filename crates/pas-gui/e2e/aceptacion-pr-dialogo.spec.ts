// Aceptación 2026-12-08 (captura del usuario 12:15: "le di a abrir pr y se abrió por debajo de la terminal").
// Escrita por el orquestador; no se cambia para que pase.
// Contrato: "Abrir PR" (pie del panel) abre el diálogo [role=dialog] .pas-pr-dialog entero dentro de la ventana, por
// encima de todo (el elemento en su centro y en sus 4 esquinas internas es parte del diálogo), con el fondo oscurecido
// cubriendo la ventana completa; en 760 y 1280 px.
// Igual para el panel del PR ya abierto (.pas-pr-panel, al tocar la pastilla del PR en el pie): entero en la ventana
// y por encima de la terminal.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi } from "./helpers";

function repoConRama(ctx: E2EContext): string {
  const repo = ctx.createGitRepo("pockt");
  const git = (args: string[], input = "") => execFileSync("git", args, { cwd: repo, input, encoding: "utf8" }).trim();
  const tree = git(["mktree"]);
  const base = git(["hash-object", "-w", "-t", "commit", "--stdin"], `tree ${tree}\nauthor T <t@example.test> 1 +0000\ncommitter T <t@example.test> 1 +0000\n\nBase\n`);
  const tip = git(["hash-object", "-w", "-t", "commit", "--stdin"], `tree ${tree}\nparent ${base}\nauthor T <t@example.test> 2 +0000\ncommitter T <t@example.test> 2 +0000\n\nfix: colores de la web\n`);
  git(["update-ref", "refs/heads/main", base]);
  git(["update-ref", "refs/heads/father", tip]);
  git(["symbolic-ref", "HEAD", "refs/heads/father"]);
  return repo;
}

describe("Diálogo Abrir PR", () => {
  it("se abre arriba de la terminal y entero en la ventana", async () => {
    const ctx = new E2EContext();
    try {
      const repo = repoConRama(ctx);
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1280, 800);
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b);
      await answerTrustIfAsked(b);
      const problems: string[] = [];
      for (const w of [1280, 760]) {
        await b.setWindowSize(w, 800);
        await b.pause(300);
        await b.$(".pas-pr-pill").waitForDisplayed({ timeout: 15_000, timeoutMsg: "no apareció Abrir PR" });
        await b.$(".pas-pr-pill").click();
        await b.$(".pas-pr-dialog").waitForExist({ timeout: 5_000, timeoutMsg: "no se creó el diálogo" });
        await b.pause(300);
        const m = (await b.execute(() => {
          const d = document.querySelector(".pas-pr-dialog") as HTMLElement;
          const r = d.getBoundingClientRect();
          const o = document.querySelector(".pas-pr-overlay")!.getBoundingClientRect();
          const pts = [[(r.left + r.right) / 2, (r.top + r.bottom) / 2], [r.left + 8, r.top + 8], [r.right - 8, r.top + 8], [r.left + 8, r.bottom - 8], [r.right - 8, r.bottom - 8]];
          const covered = pts.filter(([x, y]) => { const e = document.elementFromPoint(x, y); return !e || !d.contains(e); }).length;
          return { inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, h: r.height, covered, overlay: o.left <= 0 && o.top <= 0 && o.right >= innerWidth && o.bottom >= innerHeight };
        })) as { inside: boolean; h: number; covered: number; overlay: boolean };
        if (!m.inside) problems.push(`${w}px: el diálogo se sale de la ventana`);
        if (m.h < 150) problems.push(`${w}px: el diálogo queda recortado (${Math.round(m.h)} px de alto)`);
        if (m.covered) problems.push(`${w}px: ${m.covered} de 5 puntos del diálogo quedan tapados por otra cosa`);
        if (!m.overlay) problems.push(`${w}px: el fondo oscurecido no cubre la ventana`);
        await b.keys(["Escape"]);
        await b.pause(300);
        if (await b.$(".pas-pr-dialog").isExisting()) { for (const x of await b.$$(".pas-pr-dialog button")) if (String(await b.execute((e: HTMLElement) => (e.textContent ?? "").trim(), x)) === "Cancelar") { await x.click(); break; } }
      }
      expect(problems, "\n" + problems.join("\n")).toEqual([]);
    } finally { await ctx.cleanup(); }
  });

  it("el panel del PR abierto se ve entero y arriba de la terminal", async () => {
    const ctx = new E2EContext();
    try {
      const repo = repoConRama(ctx);
      const gh = path.join(ctx.tmpDir, "fake-gh");
      const view = { number: 54, state: "OPEN", isDraft: false, url: "https://github.com/example/project/pull/54", statusCheckRollup: [], reviewDecision: "", reviews: [], comments: [] };
      fs.writeFileSync(path.join(gh, "list.json"), JSON.stringify([{ number: 54, headRefName: "father", url: view.url, state: "OPEN" }]));
      fs.writeFileSync(path.join(gh, "view.json"), JSON.stringify(view));
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1280, 800);
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b);
      await answerTrustIfAsked(b);
      const problems: string[] = [];
      for (const w of [1280, 760]) {
        await b.setWindowSize(w, 800);
        await b.pause(300);
        const pill = b.$(".pas-pane-footer .pas-pr-controls button");
        await pill.waitForDisplayed({ timeout: 15_000, timeoutMsg: "no apareció la pastilla del PR abierto" });
        await pill.click();
        await b.$(".pas-pr-panel").waitForExist({ timeout: 5_000, timeoutMsg: "no se creó el panel del PR" });
        await b.pause(300);
        const m = (await b.execute(() => {
          const d = document.querySelector(".pas-pr-panel") as HTMLElement;
          const r = d.getBoundingClientRect();
          const pts = [[(r.left + r.right) / 2, (r.top + r.bottom) / 2], [r.left + 8, r.top + 8], [r.right - 8, r.bottom - 8]];
          const covered = pts.filter(([x, y]) => { const e = document.elementFromPoint(x, y); return !e || !d.contains(e); }).length;
          return { inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, h: r.height, covered };
        })) as { inside: boolean; h: number; covered: number };
        if (!m.inside) problems.push(`${w}px: el panel del PR se sale de la ventana`);
        if (m.h < 60) problems.push(`${w}px: el panel del PR queda recortado (${Math.round(m.h)} px)`);
        if (m.covered) problems.push(`${w}px: ${m.covered} de 3 puntos del panel quedan tapados`);
        await pill.click();
        await b.pause(300);
      }
      expect(problems, "\n" + problems.join("\n")).toEqual([]);
    } finally { await ctx.cleanup(); }
  });
});
