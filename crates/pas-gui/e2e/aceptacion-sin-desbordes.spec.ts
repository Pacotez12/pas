// Aceptación 2026-12-07 (plan, Tarea 2b): nada se sale, se corta ni se pisa, a ningún ancho.
// Escrita por el orquestador; no se cambia para que pase.
//
// Datos realistas: repo con rama larga con commits (aparece "Abrir PR"), nombre de proyecto largo,
// 3 pestañas (terminal, terminal, chat). Anchos 760/960/1280/1920, barra lateral abierta y plegada.
// Vistas: sesión de terminal, sesión de chat, Todos, Cuentas, cada sección de Ajustes,
// diálogo de nueva sesión, paleta Ctrl+K y división en 2 paneles.
// Espera: auditOverflow() === [] en cada combinación. Si falla, el mensaje lista todo lo encontrado.
// Capturas: con PAS_SHOT_DIR=<dir> guarda una por vista y ancho (para la revisión visual de Claude).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { auditOverflow, formatIssues } from "./auditoria-desbordes";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi } from "./helpers";

type B = WebdriverIO.Browser;
const WIDTHS = [760, 960, 1280, 1920] as const;
const SHOTS = process.env.PAS_SHOT_DIR;

function repoConRamaLarga(ctx: E2EContext): string {
  const repo = ctx.createGitRepo("gestion-de-inventario-movil-sucursales-centro");
  const git = (args: string[], input = "") => execFileSync("git", args, { cwd: repo, input, encoding: "utf8" }).trim();
  const tree = git(["mktree"]);
  const base = git(["hash-object", "-w", "-t", "commit", "--stdin"], `tree ${tree}\nauthor T <t@example.test> 1 +0000\ncommitter T <t@example.test> 1 +0000\n\nBase\n`);
  const tip = git(["hash-object", "-w", "-t", "commit", "--stdin"], `tree ${tree}\nparent ${base}\nauthor T <t@example.test> 2 +0000\ncommitter T <t@example.test> 2 +0000\n\nCambio\n`);
  git(["update-ref", "refs/heads/main", base]);
  git(["update-ref", "refs/heads/feature/recepciones-de-traspasos-entre-depositos", tip]);
  git(["symbolic-ref", "HEAD", "refs/heads/feature/recepciones-de-traspasos-entre-depositos"]);
  return repo;
}

async function clickByText(b: B, selector: string, text: string) {
  for (const el of await b.$$(selector)) if ((await el.getText()).trim().includes(text)) { await el.click(); return; }
  throw new Error(`no encontré "${text}" en ${selector}`);
}

async function setSidebar(b: B, collapsed: boolean) {
  const isCollapsed = await b.execute(() => !!document.querySelector(".pas-sidebar.is-collapsed, .pas-sidebar[data-collapsed='true']"));
  if (isCollapsed !== collapsed) await b.$('[data-testid="sidebar-collapse"]').click();
}

describe("Sin desbordes", () => {
  it("ninguna vista se sale, se corta ni se pisa en 760/960/1280/1920", async () => {
    const ctx = new E2EContext();
    const problems: string[] = [];
    try {
      const repo = repoConRamaLarga(ctx);
      ctx.createFakeAcpAdapterAlias("claude-agent-acp", []);
      // Con datos de uso de 30 días: sin datos, Uso no dibuja el gráfico ni el mapa de horas.
      ctx.seedUsageData(repo);
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1600, 1000);
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b);
      await answerTrustIfAsked(b);
      await b.$(".pas-pr-pill").waitForDisplayed({ timeout: 15_000, timeoutMsg: "no apareció Abrir PR: los datos no son realistas" });
      await openFakeAgentSessionViaUi(b);
      await b.$(".pas-new-btn").click();
      await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
      await clickByText(b, '.pas-dialog-card [aria-labelledby="ns-open-as-label"] button[role="radio"]', "Chat");
      await b.$('.pas-dialog-card button[type="submit"]').click();
      await answerTrustIfAsked(b);
      await b.$(".pas-chat-ta").waitForDisplayed({ timeout: 15_000 });

      const check = async (view: string, w: number, collapsed: boolean, root = "body") => {
        const where = `${view} @${w}${collapsed ? " (barra plegada)" : ""}`;
        const issues = await auditOverflow(b, root);
        if (issues.length) problems.push(formatIssues(where, issues));
        if (SHOTS) await b.saveScreenshot(path.join(SHOTS, `${view.replace(/\W+/g, "-")}-${w}${collapsed ? "-plegada" : ""}.png`));
      };

      if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
      for (const w of WIDTHS) {
        await b.setWindowSize(w, 900);
        for (const collapsed of [false, true]) {
          await setSidebar(b, collapsed);
          await b.pause(250);
          // Sesión de chat (pestaña 3) y de terminal (pestaña 1).
          const tabs = await b.$$(".pas-tab");
          await tabs[tabs.length - 1].click();
          await b.pause(150);
          await check("sesion-chat", w, collapsed);
          await (await b.$$(".pas-tab"))[0].click();
          await b.pause(150);
          await check("sesion-terminal", w, collapsed);
          if (collapsed) continue;
          // Paleta Ctrl+K.
          await b.keys(["Control", "k"]);
          await b.pause(200);
          await check("paleta", w, collapsed);
          await b.keys(["Escape"]);
          // Diálogo de nueva sesión.
          await b.$(".pas-new-btn").click();
          await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 5_000 });
          await check("nueva-sesion", w, collapsed);
          await b.keys(["Escape"]);
          await b.pause(150);
          // Todos y Cuentas.
          await clickByText(b, ".pas-nav-item", "Todos");
          await b.pause(200);
          await check("todos", w, collapsed);
          await clickByText(b, ".pas-nav-item", "Cuentas");
          await b.pause(200);
          await check("cuentas", w, collapsed);
          // Uso y Recurrentes (agregadas 2026-12-08; con la barra plegada se llega por su ícono en el riel).
          for (const [tid, name] of [["sidebar-usage-nav", "uso"], ["sidebar-recurring-nav", "recurrentes"]] as const) {
            await b.$(`[data-testid="${tid}"]`).click();
            await b.pause(400);
            if (name === "uso") {
              await clickByText(b, ".usage-segment button", "30d");
              await b.$(".usage-day").waitForDisplayed({ timeout: 15_000, timeoutMsg: "Uso no mostró el gráfico por día con los datos sembrados" });
              const dias = (await b.$$(".usage-day")).length;
              expect(dias, "días en el gráfico de 30d").toBeGreaterThanOrEqual(28);
            }
            await check(name, w, collapsed);
          }
          // Cada sección de Ajustes.
          await b.$('.pas-sidebar button[aria-label="Ajustes"]').click();
          await b.$(".pas-set-nav").waitForDisplayed({ timeout: 5_000 });
          const n = (await b.$$(".pas-set-nav-item")).length;
          for (let i = 0; i < n; i++) {
            const item = (await b.$$(".pas-set-nav-item"))[i];
            const label = (await item.getText()).trim();
            await item.click();
            await b.pause(150);
            await check(`ajustes-${label}`, w, collapsed);
          }
          await b.keys(["Escape"]);
          await (await b.$$(".pas-tab"))[0]?.click();
        }
      }

      if (problems.length) console.log("DESBORDES\n" + problems.join("\n"));
      // División en 2 paneles, a media pantalla (desde la sesión de terminal).
      await (await b.$$(".pas-tab"))[0].click();
      await b.setWindowSize(960, 900);
      await setSidebar(b, false);
      await openFakeAgentSessionViaUi(b, { splitRightFromPane: 0 });
      await b.pause(300);
      await check("division-2", 960, false);
      await b.setWindowSize(1920, 1000);
      await b.pause(300);
      await check("division-2", 1920, false);

      expect(problems, "\n" + problems.join("\n")).toEqual([]);
    } finally {
      await ctx.cleanup();
    }
  }, 900_000);
});
