// Aceptación 2026-12-07: auditoría de interfaz de todas las pantallas, ronda 2 (informe auditoria-todas-0215.html).
// Escrita por el orquestador; no se cambia para que pase.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, setQuotaStyle, waitForPaneText } from "./helpers";

type B = WebdriverIO.Browser;
function rpc(socket: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socket); let buf = "";
    c.on("data", (d) => { buf += d.toString(); if (buf.includes("\n")) { c.end(); const r = JSON.parse(buf.split("\n")[0]); r.error ? reject(new Error(r.error.message)) : resolve(r.result); } });
    c.on("error", reject);
    c.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n");
  });
}
async function rect(b: B, sel: string) {
  return b.execute((s: string) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; }, sel);
}
/** Ningún descendiente visible se sale por la derecha del contenedor (ni de la ventana). */
async function overflowRight(b: B, sel: string): Promise<string[]> {
  return b.execute((s: string) => {
    const root = document.querySelector(s); if (!root) return ["no existe " + s];
    const lim = Math.min(root.getBoundingClientRect().right, window.innerWidth) + 1;
    const bad: string[] = [];
    root.querySelectorAll("button, a, input, select, label, span, h1, h2").forEach((e) => {
      const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
      if (r.width > 0 && cs.visibility !== "hidden" && r.right > lim) bad.push(`${e.tagName}.${(e as HTMLElement).className} "${(e.textContent ?? "").trim().slice(0, 30)}"`);
    });
    return bad;
  }, sel) as Promise<string[]>;
}
async function openSettings(b: B, section: string) {
  await b.$('.pas-sidebar button[aria-label="Ajustes"]').click();
  await b.$(".pas-set-nav").waitForDisplayed({ timeout: 5_000 });
  for (const it of await b.$$(".pas-set-nav-item")) if ((await it.getText()).trim() === section) { await it.click(); return; }
  throw new Error("no hay sección " + section);
}

describe("auditoría de interfaz ronda 2", () => {
  it("anillo con logo a color, Ajustes Git con el estilo de General, Agentes sin 'Actualizar' si no está instalado, Todos sin hueco", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("aud2");
      const cfg = path.join(ctx.homeDir, "perfil");
      fs.mkdirSync(cfg, { recursive: true });
      ctx.createFakeAgentAlias("claude");
      await ctx.startPasd();
      const acc = await rpc(ctx.socketPath, "account.add", { agent: "claude", name: "Trabajo", config_dir: cfg });
      const b = await ctx.openApp();
      await b.setWindowSize(1600, 1000);
      await setQuotaStyle(b, "justa");

      // 1. Logo del anillo: el logo real a color (no el compacto blanco). Desde 2026-12-07 el anillo es mini (barra de estado), logo de 9 px o más.
      // (2026-12-08 rumbo Linear §4) el anillo pasó a ser logo + porcentaje: [data-testid="quota-item"].
      const ring = `[data-testid="quota-item"][data-account-id="${acc.id}"]`;
      await b.$(ring).waitForDisplayed({ timeout: 10_000 });
      const logo = await b.execute((s: string) => {
        const el = document.querySelector(s)!.querySelector('img, svg') as HTMLElement | null;
        if (!el) return null; const r = el.getBoundingClientRect();
        return { w: r.width, src: el.tagName === "IMG" ? (el as HTMLImageElement).src : "", fill: getComputedStyle(el).fill || "" };
      }, ring) as { w: number; src: string; fill: string } | null;
      expect(logo, "el anillo no tiene logo").not.toBeNull();
      expect(logo!.w, "el logo del anillo es muy chico").toBeGreaterThanOrEqual(9);
      expect(await b.$(`${ring} [data-compact="true"]`).isExisting(), "el anillo usa el logo compacto").toBe(false);

      // 2. Ajustes · Git usa los mismos grupos/filas que General y sin controles nativos sin estilo.
      await openSettings(b, "Git");
      const git = b.$(".pas-set-pan, .pas-set-view");
      await git.waitForDisplayed({ timeout: 5_000 });
      expect((await b.$$(".pas-set-view .pas-set-pan")).length, "Git no usa los grupos .pas-set-pan").toBeGreaterThan(0);
      const nativos = await b.execute(() => Array.from(document.querySelectorAll(".pas-set-view select, .pas-set-view input"))
        .filter((e) => { const cs = getComputedStyle(e); return (e as HTMLElement).offsetParent && (cs.appearance === "auto" || cs.appearance === "menulist" || cs.appearance === "menulist-button") && (e as HTMLInputElement).type !== "checkbox"; })
        .map((e) => e.outerHTML.slice(0, 80))) as string[];
      expect(nativos, "controles nativos sin estilo en Ajustes · Git").toEqual([]);
      const pegados = await b.execute(() => (document.querySelector(".pas-set-view")?.textContent ?? "").includes("regularAgregar"));
      expect(pegados, "'Expresión regular' y 'Agregar regla' están pegados").toBe(false);

      // 3. Agentes: si un agente no está instalado, no ofrece "Actualizar".
      await openSettings(b, "Agentes");
      await b.waitUntil(
        async () => {
          const t = await b.$(".pas-set-view").getText();
          return (
            t.includes("Los asistentes de IA que usa pas") &&
            (t.includes("Versión ") || t.includes("No está instalado en esta computadora"))
          );
        },
        { timeout: 10_000 },
      );
      const filas = await b.execute(() => Array.from(document.querySelectorAll(".pas-set-view [data-agent-row]")).map((r) => ({
        txt: (r.textContent ?? ""), btns: Array.from(r.querySelectorAll("button")).map((x) => (x.textContent ?? "").trim()) }))) as { txt: string; btns: string[] }[];
      expect(filas.length, "faltan filas [data-agent-row] en Agentes").toBe(3);
      for (const f of filas) if (/no detectado|no está instalado/i.test(f.txt)) expect(f.btns).not.toContain("Actualizar");

      // 4. Todos: "Inactivas" va pegado al contenido, no al fondo de la ventana.
      await b.keys(["Escape"]);
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b);
      await answerTrustIfAsked(b);
      await waitForPaneText(b, 0, "fake-agent listo");
      for (const i of await b.$$(".pas-nav-item")) if ((await i.getText()).includes("Todos")) { await i.click(); break; }
      await b.$(".pas-ov").waitForDisplayed({ timeout: 5_000 });
      const cols = await b.execute(() => Math.max(...Array.from(document.querySelectorAll(".pas-ov-col, .pas-ov-column")).map((c) => c.getBoundingClientRect().bottom)));
      const inact = await rect(b, ".pas-ov-inactive");
      if (inact) expect(inact.t - (cols as number), "hueco grande entre columnas e Inactivas").toBeLessThan(80);
    } finally { await ctx.cleanup(); }
  });

  it("a 820 px nada se sale ni se aplasta: Ajustes, Skills y MCP, Cuentas", async () => {
    const ctx = new E2EContext();
    try {
      const h = ctx.homeDir;
      fs.mkdirSync(path.join(h, ".claude", "skills", "probar"), { recursive: true });
      fs.writeFileSync(path.join(h, ".claude", "skills", "probar", "SKILL.md"), "---\nname: probar\ndescription: Corre las pruebas del proyecto y resume los fallos\n---\n");
      await ctx.startPasd();
      await rpc(ctx.socketPath, "account.add", { agent: "claude", name: "Claude", config_dir: path.join(h, ".claude") });
      const b = await ctx.openApp();
      await b.setWindowSize(820, 900);

      // Ajustes · General: cada etiqueta tiene al menos 160 px de ancho (no una palabra por renglón).
      await openSettings(b, "General");
      await b.$('[data-testid="settings-general"]').waitForDisplayed({ timeout: 5_000 });
      const angostas = await b.execute(() => Array.from(document.querySelectorAll('[data-testid="settings-general"] b, [data-testid="settings-general"] .pas-set-kv > :first-child'))
        .map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.width < 160).length) as number;
      expect(angostas, "etiquetas de Ajustes aplastadas a 820 px").toBe(0);
      expect(await overflowRight(b, ".pas-set-view")).toEqual([]);
      await b.keys(["Escape"]);

      // Skills y MCP: la tabla tiene al menos 420 px y los logos del encabezado no se pisan con "Skill".
      await b.$('[data-testid="sidebar-extensions-nav"]').click();
      await b.$(".pas-ext-view").waitForDisplayed({ timeout: 5_000 });
      await b.$('[data-testid="ext-row"]').waitForDisplayed({ timeout: 10_000 });
      const tabla = await b.execute(() => {
        const row = document.querySelector('[data-testid="ext-row"]')!; let t: Element | null = row;
        while (t && !(t.getBoundingClientRect().width > row.getBoundingClientRect().width + 1) && t.parentElement) t = t.parentElement;
        return row.getBoundingClientRect().width;
      }) as number;
      expect(tabla, "la tabla de skills queda aplastada").toBeGreaterThanOrEqual(420);
      const pisados = await b.execute(() => {
        const head = Array.from(document.querySelectorAll(".pas-ext-view *")).find((e) => e.children.length === 0 && (e.textContent ?? "").trim() === "Skill");
        if (!head) return "no hay encabezado Skill";
        const hr = head.getBoundingClientRect();
        const logos = Array.from(head.parentElement!.parentElement!.querySelectorAll("img, svg")).map((x) => x.getBoundingClientRect());
        return logos.some((r) => r.left < hr.right && r.right > hr.left && r.top < hr.bottom && r.bottom > hr.top) ? "se pisan" : "";
      });
      expect(pisados).toBe("");
      expect(await overflowRight(b, ".pas-ext-view")).toEqual([]);

      // Cuentas: los botones del encabezado no se salen de la ventana.
      await b.$('[data-testid="sidebar-accounts-nav"]').click();
      await b.$(".pas-accounts-view").waitForDisplayed({ timeout: 5_000 });
      expect(await overflowRight(b, ".pas-accounts-header")).toEqual([]);
    } finally { await ctx.cleanup(); }
  });
});
