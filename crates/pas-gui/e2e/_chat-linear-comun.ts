// Helpers compartidos por las aceptaciones del chat Linear (mockup docs/superpowers/mockups/2026-12-08-chat-linear.html, aprobado 2026-12-08).
import { E2EContext, addProjectViaUi, answerTrustIfAsked } from "./helpers";

export type B = WebdriverIO.Browser;

export async function abrirChat(ctx: E2EContext, script: unknown[], prompt = "Ordená las categorías"): Promise<B> {
  const repo = ctx.createGitRepo("Pockt");
  ctx.createFakeAcpAdapterAlias("claude-agent-acp", script as never);
  await ctx.startPasd();
  const b = await ctx.openApp();
  await b.setWindowSize(1280, 800);
  await addProjectViaUi(b, repo);
  await b.$(".pas-new-btn").click();
  await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
  for (const r of await b.$$('.pas-dialog-card [aria-labelledby="ns-open-as-label"] button[role="radio"]')) {
    if ((await b.execute((e: HTMLElement) => e.textContent ?? "", r)).includes("Chat")) { await r.click(); break; }
  }
  await b.$('.pas-dialog-card button[type="submit"]').click();
  await answerTrustIfAsked(b);
  await b.$(".pas-chat-ta").waitForDisplayed({ timeout: 15_000 });
  if (prompt) {
    const ta = await b.$(".pas-chat-ta");
    await ta.click();
    await ta.setValue(prompt);
    await b.keys(["Enter"]);
  }
  return b;
}

/** Rect del elemento visible más profundo del panel de chat cuyo texto incluye `text`. */
export async function rectDeTexto(b: B, text: string): Promise<{ l: number; r: number; t: number; b: number; h: number } | null> {
  return b.execute((t: string) => {
    const pane = document.querySelector(".pas-chat-pane");
    if (!pane) return null;
    // Hojas que contienen el texto (ningún hijo lo contiene); si hay varias (p. ej. título de cabecera y mensaje), la más baja.
    const hojas = Array.from(pane.querySelectorAll("*")).filter((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || !(el.textContent ?? "").includes(t)) return false;
      return !Array.from(el.children).some((c) => (c.textContent ?? "").includes(t));
    });
    const best = hojas.sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top)[0] ?? null;
    if (!best) return null;
    const r = best.getBoundingClientRect();
    return { l: r.left, r: r.right, t: r.top, b: r.bottom, h: r.height };
  }, text);
}

/** Botón visible dentro del panel de chat por su nombre accesible (aria-label o texto). */
export async function boton(b: B, nombre: string) {
  for (const el of await b.$$(".pas-chat-pane button, .pas-chat-pane [role='button']")) {
    if (!(await el.isDisplayed())) continue;
    const label = (await el.getAttribute("aria-label")) ?? "";
    const txt = (await b.execute((e: HTMLElement) => (e.textContent ?? "").trim(), el)) as string;
    if (label === nombre || txt === nombre) return el;
  }
  return null;
}

export async function centroPanel(b: B): Promise<number> {
  return b.execute(() => { const r = document.querySelector(".pas-chat-pane")!.getBoundingClientRect(); return r.left + r.width / 2; }) as Promise<number>;
}

/** Al terminar, el proceso del turno queda plegado: espera el renglón y lo despliega. */
export async function desplegarTurno(b: B) {
  const renglon = b.$('[data-testid="turn-work-toggle"]');
  await renglon.waitForDisplayed({ timeout: 20_000, timeoutMsg: "no aparece el renglón 'Trabajó durante…'" });
  if ((await renglon.getAttribute("aria-expanded")) === "false") await renglon.click();
  await b.waitUntil(async () => (await renglon.getAttribute("aria-expanded")) === "true", { timeout: 3_000, timeoutMsg: "el renglón no despliega el turno" });
}
