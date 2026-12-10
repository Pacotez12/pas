// Aceptación 2026-12-08 (spec rumbo Linear §2-§3, captura del usuario 10:31 "sigue teniendo pills de estado").
// Escrita por el orquestador; no se cambia para que pase.
// Contrato: en ninguna pantalla quedan etiquetas con forma de pastilla. Una "pastilla" es un elemento visible que no es
// control (button, a, input, select, kbd, [role=radio|tab|switch|option|menuitem]) —sí puede estar dentro de uno—, con texto propio,
// fondo o borde visible y radio ≥ alto/2 − 1 (alto ≤ 28 px). Tampoco barras de color de estado a la izquierda de una
// tarjeta (elemento de ≤ 4 px de ancho con fondo de color). El estado se dice con el ícono de estado o con texto en
// gris (--mu); el plan de la cuenta va como texto, no como etiqueta.
// Pantallas: barra lateral + sesión, Nueva sesión (Claude con cuenta), Todos, Uso, Recurrentes, Cuentas, Skills y MCP,
// Ajustes (General, Agentes, Git).
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, waitForPaneText } from "./helpers";

type B = WebdriverIO.Browser;
function rpc(socket: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socket);
    let buf = "";
    c.on("data", (d) => { buf += d; if (buf.includes("\n")) { c.end(); const r = JSON.parse(buf.split("\n")[0]); r.error ? reject(new Error(r.error.message)) : resolve(r.result); } });
    c.on("error", reject);
    c.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n");
  });
}

const pills = (b: B, where: string) => b.execute((where: string) => {
  const out: string[] = [];
  const CTRL = "button, a, input, select, textarea, kbd, [role=radio], [role=tab], [role=switch], [role=option], [role=menuitem], [role=slider], .xterm";
  for (const el of Array.from(document.querySelectorAll("body *")) as HTMLElement[]) {
    if (el.matches(CTRL) || el.closest(".xterm")) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || Number(cs.opacity) === 0) continue;
    const bg = cs.backgroundColor;
    const hasBg = !/rgba\([^)]*,\s*0\)|transparent/.test(bg) && bg !== getComputedStyle(el.parentElement ?? document.body).backgroundColor;
    const hasBorder = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== "none" && !/rgba\([^)]*,\s*0\)|transparent/.test(cs.borderTopColor);
    const ownText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? "").trim());
    const radius = parseFloat(cs.borderTopLeftRadius);
    if (ownText && (hasBg || hasBorder) && r.height <= 28 && radius >= r.height / 2 - 1) {
      out.push(`${where}: pastilla "${(el.textContent ?? "").trim().slice(0, 30)}" (${el.className || el.tagName})`);
    }
    if (r.width <= 4 && r.height >= 12 && hasBg && !el.closest(".pas-sb-seg, [role=separator], .pas-split-handle, .pas-resizer")) {
      out.push(`${where}: barra de color "${el.className || el.tagName}" ${Math.round(r.width)}×${Math.round(r.height)}`);
    }
  }
  return out;
}, where) as Promise<string[]>;

const nav = async (b: B, label: string) => {
  for (const it of await b.$$(".pas-sidebar .pas-nav-item")) if ((String(await b.execute((e: HTMLElement) => e.textContent ?? "", it))).trim().startsWith(label)) { await it.click(); await b.pause(500); return; }
  throw new Error(`no encuentro ${label}`);
};

describe("Rumbo Linear: sin pastillas", () => {
  it("ninguna pantalla tiene etiquetas en forma de pastilla ni barras de estado", async () => {
    const ctx = new E2EContext();
    try {
      const dir = path.join(ctx.homeDir, "perfil-p");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "personal.e2e@ejemplo.com", organizationType: "claude_pro" } }));
      const repo = ctx.createGitRepo("pockt");
      await ctx.startPasd();
      const acc = await rpc(ctx.socketPath, "account.add", { agent: "claude", name: "Personal", config_dir: dir });
      const now = Math.floor(Date.now() / 1000);
      await rpc(ctx.socketPath, "quota.report", { agent: "claude", account_id: acc.id, payload: { rate_limits: { five_hour: { used_percentage: 27, resets_at: now + 3000 }, seven_day: { used_percentage: 95, resets_at: now + 86400 } } } });
      const b = await ctx.openApp();
      await b.setWindowSize(1440, 900);
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b, {});
      await answerTrustIfAsked(b);
      await waitForPaneText(b, 0, "fake-agent listo");
      const problems: string[] = [];
      problems.push(...(await pills(b, "sesión")));

      await b.$(".pas-new-btn").click();
      await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 5_000 });
      for (const c of await b.$$(".pas-dialog-card button")) if (/^Claude/.test(String(await b.execute((e: HTMLElement) => (e.textContent ?? "").trim(), c)))) { await c.click(); break; }
      await b.pause(500);
      problems.push(...(await pills(b, "Nueva sesión")));
      await b.keys(["Escape"]);
      await b.pause(300);

      for (const v of ["Todos", "Uso", "Recurrentes", "Cuentas", "Skills y MCP"]) { await nav(b, v); problems.push(...(await pills(b, v))); }

      await b.$('.pas-sidebar button[aria-label="Ajustes"]').click();
      await b.$(".pas-set-nav").waitForDisplayed({ timeout: 5_000 });
      for (const sec of ["General", "Agentes", "Git"]) {
        for (const it of await b.$$(".pas-set-nav-item")) if (String(await b.execute((e: HTMLElement) => (e.textContent ?? "").trim(), it)) === sec) { await it.click(); break; }
        await b.pause(400);
        problems.push(...(await pills(b, `Ajustes ${sec}`)));
      }
      expect([...new Set(problems)], "\n" + [...new Set(problems)].join("\n")).toEqual([]);
    } finally { await ctx.cleanup(); }
  }, 180_000);
});
