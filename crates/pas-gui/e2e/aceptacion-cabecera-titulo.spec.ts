// Aceptación 2026-12-07 (reporte del usuario): en la cabecera del chat los botones de opciones se superponen sobre el nombre del chat.
// Escrita por el orquestador; no se cambia para que pase.
// Con un chat de título largo, a 760/960/1280/1600/1920 y con 1 y 2 paneles: el rectángulo del título (.pas-chat-head-title o el
// elemento del nombre) no se cruza con ningún botón ni chip de la cabecera, y el título termina en "…" si no entra.
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi } from "./helpers";

type B = WebdriverIO.Browser;

const overlaps = (b: B) =>
  b.execute(() => {
    const out: string[] = [];
    for (const head of Array.from(document.querySelectorAll(".pas-pane .pas-pane-header"))) {
      const title = head.querySelector("[data-testid='session-title'], .pas-chat-head-title, .pas-chat-title, h2, h3") as HTMLElement | null;
      if (!title) { out.push("sin título"); continue; }
      const t = title.getBoundingClientRect();
      // El título es lo último que se oculta: siempre visible, con texto y al menos 60 px (o su ancho natural si es menor).
      const natural = title.scrollWidth;
      if (!(title.textContent || "").trim() || getComputedStyle(title).display === "none" || t.width < Math.min(60, natural) - 1) {
        out.push(`${window.innerWidth}px: título invisible o aplastado (${Math.round(t.width)}px de ${natural}px)`);
      }
      for (const el of Array.from(head.querySelectorAll("button, .pas-chat-chip, .pas-pr-pill, [role='button']"))) {
        if (title.contains(el) || el.contains(title)) continue;
        const r = (el as HTMLElement).getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || getComputedStyle(el).visibility === "hidden") continue;
        const ix = Math.min(t.right, r.right) - Math.max(t.left, r.left);
        const iy = Math.min(t.bottom, r.bottom) - Math.max(t.top, r.top);
        if (ix > 1 && iy > 1) out.push(`${window.innerWidth}px: título pisa ${(el.getAttribute("aria-label") || el.textContent || el.className).toString().trim().slice(0, 40)} (${Math.round(ix)}px)`);
      }
    }
    return out;
  }) as Promise<string[]>;

describe("Cabecera: título y botones no se pisan", () => {
  it("chat de título largo con 1 y 2 paneles", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("gestion-de-inventario-movil-sucursales-centro");
      const git = (args: string[], input = "") => execFileSync("git", args, { cwd: repo, input, encoding: "utf8" }).trim();
      const tree = git(["mktree"]);
      const base = git(["hash-object", "-w", "-t", "commit", "--stdin"], `tree ${tree}\nauthor T <t@example.test> 1 +0000\ncommitter T <t@example.test> 1 +0000\n\nBase\n`);
      const tip = git(["hash-object", "-w", "-t", "commit", "--stdin"], `tree ${tree}\nparent ${base}\nauthor T <t@example.test> 2 +0000\ncommitter T <t@example.test> 2 +0000\n\nCambio\n`);
      git(["update-ref", "refs/heads/main", base]);
      git(["update-ref", "refs/heads/feature/recepciones-de-traspasos-entre-depositos", tip]);
      git(["symbolic-ref", "HEAD", "refs/heads/feature/recepciones-de-traspasos-entre-depositos"]);
      ctx.createFakeAcpAdapterAlias("claude-agent-acp", []);
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1600, 900);
      await addProjectViaUi(b, repo);
      await b.$(".pas-new-btn").click();
      await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
      for (const r of await b.$$('.pas-dialog-card [aria-labelledby="ns-open-as-label"] button[role="radio"]')) if ((await r.getText()).trim() === "Chat") { await r.click(); break; }
      await b.$('.pas-dialog-card button[type="submit"]').click();
      await answerTrustIfAsked(b);
      await b.$(".pas-chat-ta").waitForDisplayed({ timeout: 15_000 });
      await b.pause(1_500);
      const problems: string[] = [];
      for (const w of [760, 860, 960, 1100, 1280, 1600, 1920]) {
        await b.setWindowSize(w, 900);
        await b.pause(300);
        problems.push(...(await overlaps(b)).map((p) => `1 panel ${p}`));
      }
      await b.setWindowSize(1600, 900);
      await openFakeAgentSessionViaUi(b, { splitRightFromPane: 0 });
      await answerTrustIfAsked(b);
      await b.waitUntil(async () => (await b.$$(".pas-pane")).length === 2, { timeout: 10_000 });
      for (const w of [760, 860, 960, 1100, 1280, 1600, 1920]) {
        await b.setWindowSize(w, 900);
        await b.pause(300);
        problems.push(...(await overlaps(b)).map((p) => `2 paneles ${p}`));
      }
      expect(problems, "\n" + problems.join("\n")).toEqual([]);
    } finally {
      await ctx.cleanup();
    }
  }, 180_000);
});
