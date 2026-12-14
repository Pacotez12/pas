// Aceptación 2026-12-07 (rediseño aprobado por el usuario: mockup docs/superpowers/mockups/2026-12-07-cabecera-panel-ba.html).
// Escrita por el orquestador; no se cambia para que pase.
// Cabecera mínima: logo, nombre (botón que abre Detalles), punto de estado + hora, Cambios y ⋯. Nada más.
// Franja al pie del panel: proyecto, rama, cuenta de git y PR. Click en el nombre: Detalles con proyecto, rama (copiar),
// cuenta del agente, Pasar a chat y Abrir terminal.
// Contrato de selectores:
//   [data-testid="pane-title-btn"]  botón con el nombre en la cabecera
//   [data-testid="pane-details"]    popover de detalles (role="dialog")
//   [data-testid="pane-details-copy-branch"] botón copiar rama dentro de detalles
//   [data-testid="pane-state"]      punto de estado; atributo title = "<estado> · <hora>"
//   [data-testid="pane-state-time"] hora junto al punto (se oculta en paneles angostos)
//   [data-testid="pane-footer"]     franja al pie del panel
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi } from "./helpers";

type B = WebdriverIO.Browser;
const PROJECT = "gestion-de-inventario";
const BRANCH = "feature/recepciones";

const audit = (b: B, project: string, branch: string) =>
  b.execute((project: string, branch: string) => {
    const out: string[] = [];
    const w = window.innerWidth;
    const visible = (el: Element | null) => {
      if (!el) return false;
      const r = (el as HTMLElement).getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.05;
    };
    const panes = Array.from(document.querySelectorAll(".pas-pane"));
    if (!panes.length) out.push(`${w}px: sin paneles`);
    panes.forEach((pane, i) => {
      const tag = `${w}px panel ${i + 1}`;
      const head = pane.querySelector(".pas-pane-header") as HTMLElement | null;
      if (!head) { out.push(`${tag}: sin cabecera`); return; }
      const hr = head.getBoundingClientRect();
      if (hr.height > 40.5) out.push(`${tag}: cabecera de ${Math.round(hr.height)}px (máx 40)`);
      // Lo que ya no va en la cabecera.
      for (const sel of [".pas-chat-head-meta", "[data-testid='git-account']", "[data-testid='session-account']", ".pas-pr-controls",
        "[data-testid='pass-to-chat']", ".pas-chat-head-quick", ".pas-chat-need-pill", ".pas-chat-head-convert"]) {
        const el = head.querySelector(sel);
        if (el && visible(el) && !el.closest("[data-testid='pane-details']") && !el.closest(".pas-menu")) out.push(`${tag}: la cabecera todavía muestra ${sel}`);
      }
      // Lo que sí va.
      const titleBtn = head.querySelector("[data-testid='pane-title-btn']");
      if (!visible(titleBtn)) out.push(`${tag}: falta el botón del nombre`);
      else if (!(titleBtn!.textContent || "").trim()) out.push(`${tag}: botón del nombre sin texto`);
      const state = head.querySelector("[data-testid='pane-state']");
      if (!visible(state)) out.push(`${tag}: falta el punto de estado`);
      else {
        const t = state!.getAttribute("title") || "";
        if (!t.includes(" · ")) out.push(`${tag}: el punto de estado no dice "<estado> · <hora>" al pasar el mouse (title="${t}")`);
        const label = t.split(" · ")[0].trim();
        if (label && (head.innerText || "").includes(label)) out.push(`${tag}: el texto del estado "${label}" sigue escrito en la cabecera`);
      }
      // Botones en reposo: sin borde ni fondo.
      for (const btn of Array.from(head.querySelectorAll("button"))) {
        if (!visible(btn) || btn.matches(":hover")) continue;
        const cs = getComputedStyle(btn);
        const bg = cs.backgroundColor;
        const bgAlpha = bg === "transparent" ? 0 : Number((bg.match(/rgba?\(([^)]+)\)/)?.[1].split(",")[3] ?? "1").trim());
        const pressed = btn.getAttribute("aria-pressed") === "true" || btn.getAttribute("aria-expanded") === "true";
        if (!pressed && bgAlpha > 0.02) out.push(`${tag}: botón "${(btn.getAttribute("aria-label") || btn.textContent || "").trim().slice(0, 30)}" con fondo en reposo (${bg})`);
        const bw = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
        const bc = cs.borderTopColor;
        const bcAlpha = bc === "transparent" ? 0 : Number((bc.match(/rgba?\(([^)]+)\)/)?.[1].split(",")[3] ?? "1").trim());
        if (bw > 0 && bcAlpha > 0.02 && cs.borderTopStyle !== "none") out.push(`${tag}: botón "${(btn.getAttribute("aria-label") || btn.textContent || "").trim().slice(0, 30)}" con borde en reposo`);
      }
      const visibleButtons = Array.from(head.querySelectorAll("button")).filter(visible).filter((b) => b.getAttribute("data-testid") !== "pane-title-btn");
      if (visibleButtons.length > 3) out.push(`${tag}: ${visibleButtons.length} botones en la cabecera (máx 3: Cambios, ⋯ y uno más)`);
      // Panel angosto: sin hora y Cambios solo ícono.
      const narrow = (pane as HTMLElement).getBoundingClientRect().width < 520;
      if (narrow) {
        if (visible(head.querySelector("[data-testid='pane-state-time']"))) out.push(`${tag}: panel angosto todavía muestra la hora`);
        const ch = head.querySelector("[data-testid='header-changes-btn']") as HTMLElement | null;
        if (ch && visible(ch) && (ch.innerText || "").includes("Cambios")) out.push(`${tag}: panel angosto todavía escribe "Cambios"`);
      }
      // Franja al pie.
      const foot = pane.querySelector("[data-testid='pane-footer']") as HTMLElement | null;
      if (!visible(foot)) { out.push(`${tag}: falta la franja al pie`); return; }
      const fr = foot!.getBoundingClientRect();
      const pr = (pane as HTMLElement).getBoundingClientRect();
      if (fr.height > 26.5) out.push(`${tag}: franja de ${Math.round(fr.height)}px (máx 26)`);
      if (pr.bottom - fr.bottom > 2) out.push(`${tag}: la franja no está al pie (queda ${Math.round(pr.bottom - fr.bottom)}px abajo)`);
      if (fr.top < hr.bottom) out.push(`${tag}: la franja está arriba del contenido`);
      if (parseFloat(getComputedStyle(foot!).borderTopWidth) > 0 && getComputedStyle(foot!).borderTopStyle !== "none") out.push(`${tag}: la franja tiene borde arriba`);
      if (foot!.scrollWidth > foot!.clientWidth + 1) out.push(`${tag}: la franja desborda (${foot!.scrollWidth} > ${foot!.clientWidth})`);
      const ft = foot!.innerText || "";
      if (!ft.includes(project)) out.push(`${tag}: la franja no muestra el proyecto`);
      if (!ft.includes(branch) && !Array.from(foot!.querySelectorAll("[title]")).some((e) => (e.getAttribute("title") || "").includes(branch))) out.push(`${tag}: la franja no muestra la rama`);
      for (const pc of Array.from(pane.querySelectorAll(".pas-pr-controls"))) if (!foot!.contains(pc)) out.push(`${tag}: los controles de PR no están en la franja`);
    });
    return out;
  }, project, branch) as Promise<string[]>;

async function checkDetails(b: B, paneIndex: number, expectPassToChat: boolean): Promise<string[]> {
  const out: string[] = [];
  const panes = await b.$$(".pas-pane");
  const btn = await panes[paneIndex].$("[data-testid='pane-title-btn']");
  if (!(await btn.isExisting())) return [`panel ${paneIndex + 1}: falta [data-testid="pane-title-btn"]`];
  await btn.click();
  const det = await b.$("[data-testid='pane-details']");
  try { await det.waitForDisplayed({ timeout: 3_000 }); } catch { return [`panel ${paneIndex + 1}: click en el nombre no abre Detalles`]; }
  const info = (await b.execute(() => {
    const d = document.querySelector("[data-testid='pane-details']") as HTMLElement;
    const r = d.getBoundingClientRect();
    return { text: d.innerText, role: d.getAttribute("role"), inside: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5,
      copy: !!d.querySelector("[data-testid='pane-details-copy-branch']"), pass: !!d.querySelector("[data-testid='pass-to-chat']") };
  })) as { text: string; role: string | null; inside: boolean; copy: boolean; pass: boolean };
  if (info.role !== "dialog") out.push(`panel ${paneIndex + 1}: Detalles sin role="dialog"`);
  if (!info.inside) out.push(`panel ${paneIndex + 1}: Detalles se sale de la ventana`);
  for (const t of ["Proyecto", "Rama", PROJECT, BRANCH, "Abrir terminal"]) if (!info.text.includes(t)) out.push(`panel ${paneIndex + 1}: Detalles no muestra "${t}"`);
  if (!info.copy) out.push(`panel ${paneIndex + 1}: Detalles sin botón copiar rama`);
  if (expectPassToChat && !info.pass) out.push(`panel ${paneIndex + 1}: Detalles sin "Pasar a chat"`);
  await b.keys("Escape");
  await b.pause(200);
  if (await b.$("[data-testid='pane-details']").isExisting()) out.push(`panel ${paneIndex + 1}: Escape no cierra Detalles`);
  // Click afuera también cierra.
  await btn.click();
  await b.$("[data-testid='pane-details']").waitForDisplayed({ timeout: 3_000 }).catch(() => {});
  await b.execute(() => document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
  await b.pause(200);
  if (await b.$("[data-testid='pane-details']").isExisting()) out.push(`panel ${paneIndex + 1}: click afuera no cierra Detalles`);
  return out;
}

describe("Cabecera mínima + franja al pie + Detalles", () => {
  it("chat y terminal, 1 y 2 paneles, 760 a 1920", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo(PROJECT);
      const git = (args: string[], input = "") => execFileSync("git", args, { cwd: repo, input, encoding: "utf8" }).trim();
      const tree = git(["mktree"]);
      const base = git(["hash-object", "-w", "-t", "commit", "--stdin"], `tree ${tree}\nauthor T <t@example.test> 1 +0000\ncommitter T <t@example.test> 1 +0000\n\nBase\n`);
      git(["update-ref", "refs/heads/main", base]);
      git(["update-ref", `refs/heads/${BRANCH}`, base]);
      git(["symbolic-ref", "HEAD", `refs/heads/${BRANCH}`]);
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
      for (const w of [760, 960, 1280, 1920]) {
        await b.setWindowSize(w, 900);
        await b.pause(300);
        problems.push(...(await audit(b, PROJECT, BRANCH)).map((p) => `1 panel ${p}`));
      }
      await b.setWindowSize(1600, 900);
      problems.push(...(await checkDetails(b, 0, false)));
      await b.setWindowSize(760, 900);
      await b.pause(300);
      problems.push(...(await checkDetails(b, 0, false)).map((p) => `760px ${p}`));
      await b.setWindowSize(1600, 900);
      await openFakeAgentSessionViaUi(b, { splitRightFromPane: 0 });
      await answerTrustIfAsked(b);
      await b.waitUntil(async () => (await b.$$(".pas-pane")).length === 2, { timeout: 10_000 });
      await b.pause(1_000);
      for (const w of [760, 960, 1280, 1920]) {
        await b.setWindowSize(w, 900);
        await b.pause(300);
        problems.push(...(await audit(b, PROJECT, BRANCH)).map((p) => `2 paneles ${p}`));
      }
      await b.setWindowSize(1600, 900);
      problems.push(...(await checkDetails(b, 1, false)).map((p) => `terminal ${p}`));
      expect(problems, "\n" + problems.join("\n")).toEqual([]);
    } finally {
      await ctx.cleanup();
    }
  }, 240_000);
});
