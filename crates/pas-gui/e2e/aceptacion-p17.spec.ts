// Aceptación P17 (escrito por el orquestador a partir de la spec 2026-12-06-pas-p17-cuenta-git-encabezado.md
// y el mockup aprobado 2026-12-06-cuenta-git-encabezado.html). No se cambia para que pase: se cambia el código.
// Contrato de selectores: [data-testid="git-account"] (botón en el encabezado), [data-testid="git-account-details"]
// (tarjeta de detalles), clase "is-warn" en git-account cuando no coincide, data-compact="true" en el encabezado
// cuando hay una sola sesión en pantalla.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, openFakeAgentSessionViaUi, waitForPaneText } from "./helpers";

async function setup(email: string) {
  const ctx = new E2EContext();
  const repo = ctx.createGitRepo("cuenta-git");
  const git = (args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
  git(["config", "user.name", "Usuario Prueba"]);
  git(["config", "user.email", email]);
  git(["remote", "add", "origin", "https://github.com/example/project.git"]);
  const fake = path.join(ctx.tmpDir, "fake-gh");
  fs.writeFileSync(path.join(fake, "auth.txt"), "github.com\n  ✓ Logged in to github.com account usuario-prueba (keyring)\n  - Active account: true\n");
  fs.writeFileSync(path.join(fake, "user.json"), JSON.stringify({ login: "usuario-prueba", email: null }));
  fs.writeFileSync(path.join(fake, "emails.json"), JSON.stringify([{ email: "prueba@example.test", primary: true, verified: true }]));
  await ctx.startPasd();
  const b = await ctx.openApp();
  await addProjectViaUi(b, repo);
  await openFakeAgentSessionViaUi(b);
  await waitForPaneText(b, 0, "fake-agent listo");
  return { ctx, b };
}

describe("aceptación P17", () => {
  it("encabezado chico con la cuenta de GitHub; detalles al pasar el mouse y fijos con clic", async () => {
    const { ctx, b } = await setup("prueba@example.test");
    try {
      const head = await b.$('[data-compact="true"]');
      await head.waitForDisplayed({ timeout: 10_000, timeoutMsg: "con una sola sesión el encabezado tiene que ser el chico" });
      const acct = await b.$('[data-testid="git-account"]');
      await acct.waitForDisplayed({ timeout: 15_000 });
      // getText de WebDriver en WebKitGTK devuelve "" para este botón aunque se vea (medido 2026-12-08: innerText "usuario-prueba · git",
      // 140x22 px dentro de la ventana, opacity 1). Se mide texto renderizado + caja visible dentro de la ventana.
      await b.waitUntil(async () => (await b.execute(() => {
        const e = document.querySelector('[data-testid="git-account"]') as HTMLElement | null;
        if (!e) return false;
        const r = e.getBoundingClientRect();
        return e.innerText.includes("usuario-prueba") && r.width > 40 && r.right <= innerWidth && r.bottom <= innerHeight && getComputedStyle(e).visibility === "visible";
      })) as boolean, { timeout: 5_000, timeoutMsg: "la cuenta usuario-prueba no se ve en el encabezado/franja" });
      expect(await acct.$("svg").isExisting()).toBe(true);
      expect((await acct.getAttribute("class")) ?? "").not.toContain("is-warn");

      const details = await b.$('[data-testid="git-account-details"]');
      await acct.moveTo();
      await details.waitForDisplayed({ timeout: 3_000, timeoutMsg: "los detalles no aparecen al pasar el mouse" });
      const text = await details.getText();
      expect(text).toContain("prueba@example.test");
      expect(text).toContain("example/project");
      await b.$(".pas-terminal-pane .xterm").moveTo();
      await details.waitForDisplayed({ reverse: true, timeout: 3_000, timeoutMsg: "los detalles no se van al sacar el mouse" });

      await acct.click();
      await details.waitForDisplayed({ timeout: 3_000 });
      await b.$(".pas-terminal-pane .xterm").moveTo();
      await b.pause(600);
      expect(await details.isDisplayed()).toBe(true);
      await b.keys([""]);
      await details.waitForDisplayed({ reverse: true, timeout: 3_000, timeoutMsg: "Esc no cierra los detalles fijados" });
    } finally { await ctx.cleanup(); }
  });

  it("aviso cuando el correo de los commits no es de la cuenta", async () => {
    const { ctx, b } = await setup("otra-persona@example.test");
    try {
      const acct = await b.$('[data-testid="git-account"]');
      await acct.waitForDisplayed({ timeout: 15_000 });
      await b.waitUntil(async () => ((await acct.getAttribute("class")) ?? "").includes("is-warn"), { timeout: 10_000, timeoutMsg: "no marca el aviso con un correo ajeno" });
      await acct.click();
      const details = await b.$('[data-testid="git-account-details"]');
      await details.waitForDisplayed({ timeout: 3_000 });
      expect(await details.getText()).toContain("otra-persona@example.test");
    } finally { await ctx.cleanup(); }
  });
});
