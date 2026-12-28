// Aceptación 2026-12-27: crear un worktree muestra los pasos reales, se puede cancelar y reintentar (mockup 2026-12-27-worktree-progreso.html).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { E2EContext, FAKE_AGENT_BIN, PAS_CLI_BIN, addProjectViaUi, readTextContent, typeLineInPane, waitForPaneText } from "./helpers";
import type { B } from "./_chat-linear-comun";

const SHOTS = process.env.PAS_E2E_SHOTS;
const PANEL = '[data-testid="worktree-progress"]';
const shot = async (b: B, n: string) => { if (SHOTS) await b.saveScreenshot(path.join(SHOTS, `worktree-${n}.png`)); };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

/** Repo con remoto local, un PR (n.º 128) y puntos de espera controlados por archivos. */
function escenario(ctx: E2EContext) {
  const repo = path.join(ctx.tmpDir, "cuaderno-api");
  const remoto = path.join(ctx.tmpDir, "remoto.git");
  const holdGh = path.join(ctx.tmpDir, "hold-gh");
  const holdCreate = path.join(ctx.tmpDir, "hold-create");
  fs.mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remoto]);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.com");
  fs.writeFileSync(path.join(repo, "README.md"), "inicial\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "init");
  git(repo, "remote", "add", "origin", remoto);
  git(repo, "push", "-q", "origin", "main");
  git(repo, "checkout", "-q", "-b", "feat/validar-fechas");
  fs.writeFileSync(path.join(repo, "fechas.txt"), "ok\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "fechas");
  git(repo, "push", "-q", "origin", "HEAD:refs/pull/128/head");
  git(repo, "checkout", "-q", "main");
  git(repo, "branch", "-qD", "feat/validar-fechas");
  fs.writeFileSync(path.join(repo, ".git/hooks/post-checkout"), `#!/bin/sh\nwhile [ -e '${holdCreate}' ]; do sleep 0.1; done\n`, { mode: 0o755 });
  const gh = path.join(ctx.tmpDir, "gh-falso");
  const pr = JSON.stringify([{ number: 128, title: "Validar fechas", author: { login: "test" }, headRefName: "feat/validar-fechas", url: "https://github.com/ejemplo/cuaderno-api/pull/128", updatedAt: "2026-12-27T10:00:00Z" }]);
  fs.writeFileSync(gh, `#!/bin/sh
case "$1 $2" in
  "pr view") while [ -e '${holdGh}' ]; do sleep 0.1; done; echo '{"headRefName":"feat/validar-fechas","isCrossRepository":false}';;
  "pr list") echo '${pr}';;
  *) echo '[]';;
esac
`, { mode: 0o755 });
  process.env.PAS_GH_BIN = gh;
  return { repo, remoto, holdGh, holdCreate, destino: path.join(ctx.pasDataDir, "worktrees", "cuaderno-api", "feat-validar-fechas") };
}

async function clicPorTexto(b: B, sel: string, texto: string) {
  await b.waitUntil(async () => {
    for (const el of await b.$$(sel)) {
      if (!(await el.isDisplayed())) continue;
      const t = String(await b.execute((e: HTMLElement) => (e.textContent ?? "").trim(), el));
      if (t === texto || t.startsWith(texto)) { await el.click(); return true; }
    }
    return false;
  }, { timeout: 8_000, timeoutMsg: `no encontré "${texto}" en ${sel}` });
}

async function formulario(b: B, pestana: "GitHub" | "Nombre") {
  await b.$(".pas-new-btn").click();
  await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 10_000 });
  await b.$('.pas-dialog-card button[role="combobox"][aria-label="Agente"]').click();
  await clicPorTexto(b, '.pas-dialog-card [role="listbox"][aria-label="Agente"] button[role="option"]', "Comando");
  await b.$("#ns-cmd").setValue(FAKE_AGENT_BIN);
  await clicPorTexto(b, '.pas-dialog-card [aria-labelledby="ns-where-label"] button[role="radio"]', "Worktree nuevo");
  await clicPorTexto(b, '.pas-ns-create-from [role="tab"]', pestana);
}
const elegirPr = (b: B) => clicPorTexto(b, '.pas-ns-create-from [role="option"], .pas-ns-create-from .pas-ns-res button', "#128");
const crear = (b: B) => b.$('.pas-dialog-card button[type="submit"]').click();
const pasos = (b: B) => b.execute(() => Object.fromEntries(Array.from(document.querySelectorAll('[data-testid="worktree-step"]')).map((e) => [e.getAttribute("data-kind"), e.getAttribute("data-state")]))) as Promise<Record<string, string>>;
const esperarPaso = (b: B, kind: string, state: string) => b.waitUntil(async () => (await pasos(b))[kind] === state, { timeout: 10_000, interval: 50, timeoutMsg: `el paso ${kind} no llegó a ${state}` });
const cerrado = (b: B) => b.waitUntil(async () => !(await b.$(".pas-dialog-backdrop").isExisting()), { timeout: 15_000, timeoutMsg: "el diálogo no se cerró" });
const sinDesborde = (b: B) => b.execute((s: string) => {
  const card = document.querySelector(s)!.closest(".pas-dialog-card")!;
  const r = card.getBoundingClientRect();
  const fuera = Array.from(card.querySelectorAll("*")).filter((e) => { const x = e.getBoundingClientRect(); return x.width > 0 && (x.right > r.right + 1 || x.left < r.left - 1); }).length;
  return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && fuera === 0;
}, PANEL) as Promise<boolean>;

describe("Worktree con progreso", () => {
  afterEach(() => { delete process.env.PAS_GH_BIN; });

  it("PR: pasos reales, terminal que responde, cancelar conserva el formulario y al reintentar abre la sesión", async () => {
    const ctx = new E2EContext();
    try {
      const e = escenario(ctx);
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1280, 800);
      await addProjectViaUi(b, e.repo);

      fs.writeFileSync(e.holdGh, "");
      await formulario(b, "GitHub");
      await elegirPr(b);
      await crear(b);
      await b.$(PANEL).waitForDisplayed({ timeout: 5_000 });
      expect(await pasos(b)).toEqual({ read_pr: "running", fetch: "pending", create: "pending", open: "pending" });
      // El texto para lectores de pantalla no se ve.
      const vivo = (await b.execute((s: string) => { const r = document.querySelector(`${s} [aria-live]`)!.getBoundingClientRect(); return r.width * r.height; }, PANEL)) as number;
      expect(vivo).toBeLessThanOrEqual(1);
      await shot(b, "pr-leyendo");
      await b.setWindowSize(760, 800);
      await b.pause(300);
      expect(await sinDesborde(b), "se corta a 760 px").toBe(true);
      await shot(b, "pr-760");
      await b.setWindowSize(1280, 800);

      // pasd sigue respondiendo mientras gh espera (la misma conexión se prueba en pasd/tests/it/worktree_job.rs).
      const t0 = Date.now();
      const lista = execFileSync(PAS_CLI_BIN, ["list"], { env: { ...process.env, PAS_SOCKET: ctx.socketPath }, encoding: "utf8" });
      expect(Date.now() - t0, lista).toBeLessThan(2_000);

      await clicPorTexto(b, ".pas-dialog-card button", "Cancelar");
      await b.$(PANEL).waitForExist({ reverse: true, timeout: 6_000 });
      expect(await b.$("#ns-cmd").getValue(), "se perdió lo cargado").toBe(FAKE_AGENT_BIN);
      expect(await b.$("#ns-cmd").isExisting()).toBe(true);

      fs.writeFileSync(e.holdCreate, "");
      fs.rmSync(e.holdGh);
      await crear(b);
      await esperarPaso(b, "create", "running");
      expect((await pasos(b)).fetch).toBe("done");
      await clicPorTexto(b, `${PANEL} button, .pas-dialog-card button`, "Ver detalle");
      expect(await readTextContent(b, PANEL)).toContain("git fetch origin +pull/128/head");
      await shot(b, "pr-creando");

      // Cancelar en plena creación no deja nada.
      await clicPorTexto(b, ".pas-dialog-card button", "Cancelar");
      await b.$(PANEL).waitForExist({ reverse: true, timeout: 8_000 });
      await b.waitUntil(async () => !fs.existsSync(e.destino), { timeout: 5_000, timeoutMsg: "quedó la carpeta" });
      expect(git(e.repo, "worktree", "list").split("\n").length).toBe(1);
      expect(git(e.repo, "branch", "--list", "feat/validar-fechas")).toBe("");

      fs.rmSync(e.holdCreate);
      await crear(b);
      await cerrado(b);
      await waitForPaneText(b, 0, "fake-agent listo");
      expect(fs.existsSync(path.join(e.destino, "fechas.txt")), "no trajo el código del PR").toBe(true);
      await typeLineInPane(b, 0, "hola");
    } finally {
      await ctx.cleanup();
    }
  }, 120_000);

  it("sin red dice qué pasó y reintenta; rama ya abierta ofrece abrirla", async () => {
    const ctx = new E2EContext();
    try {
      const e = escenario(ctx);
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1280, 800);
      await addProjectViaUi(b, e.repo);

      fs.renameSync(e.remoto, `${e.remoto}.off`);
      await formulario(b, "GitHub");
      await elegirPr(b);
      await crear(b);
      await esperarPaso(b, "fetch", "failed");
      const texto = await readTextContent(b, ".pas-dialog-card");
      expect(texto).toContain("No se pudo traer la rama del remoto");
      expect(texto, "la salida cruda de git va solo en el detalle").not.toContain("fatal:");
      expect(texto).toContain("Volver al formulario");
      expect(await sinDesborde(b)).toBe(true);
      await shot(b, "sin-red");
      fs.renameSync(`${e.remoto}.off`, e.remoto);
      await clicPorTexto(b, ".pas-dialog-card button", "Reintentar");
      await cerrado(b);
      await waitForPaneText(b, 0, "fake-agent listo");

      // Misma rama otra vez: ya está abierta.
      await formulario(b, "GitHub");
      await elegirPr(b);
      await crear(b);
      await esperarPaso(b, "create", "failed");
      expect(await readTextContent(b, ".pas-dialog-card")).toContain("ya está abierta");
      await shot(b, "rama-abierta");
      await clicPorTexto(b, ".pas-dialog-card button", "Abrir ese worktree");
      await cerrado(b);
      expect(git(e.repo, "worktree", "list").split("\n").length).toBe(2);
    } finally {
      await ctx.cleanup();
    }
  }, 120_000);

  it("una rama local rápida abre directo, sin mostrar el panel", async () => {
    const ctx = new E2EContext();
    try {
      const e = escenario(ctx);
      await ctx.startPasd();
      const b = await ctx.openApp();
      await addProjectViaUi(b, e.repo);
      await formulario(b, "Nombre");
      await b.$("#ns-wt-branch-tab").setValue("pas/rapida");
      await b.execute((s: string) => {
        (window as unknown as { __vio: boolean }).__vio = false;
        new MutationObserver(() => { if (document.querySelector(s)) (window as unknown as { __vio: boolean }).__vio = true; }).observe(document.body, { childList: true, subtree: true });
      }, PANEL);
      await crear(b);
      await cerrado(b);
      await waitForPaneText(b, 0, "fake-agent listo");
      expect(await b.execute(() => (window as unknown as { __vio: boolean }).__vio), "el panel parpadeó").toBe(false);
      expect(fs.existsSync(path.join(ctx.pasDataDir, "worktrees", "cuaderno-api", "pas-rapida"))).toBe(true);
    } finally {
      await ctx.cleanup();
    }
  }, 120_000);
});
