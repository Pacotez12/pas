// Aceptación 2026-12-08 (captura del usuario: "pildora!!!" en los botones Cerrar / Abrir de nuevo de la franja de sesión interrumpida).
// Escrita por el orquestador; no se cambia para que pase.
// Contrato: ningún CONTROL tiene forma de píldora. Control = button, select, input de botón, [role=button|radio|tab|menuitem|menuitemradio|option]
// y los contenedores de controles segmentados ([role=radiogroup], [role=tablist], o un elemento cuyos hijos directos sean ≥ 2 botones).
// Píldora = visible, alto ≤ 40 px, ancho ≥ alto + 8, con fondo o borde visible y radio ≥ alto/2 − 1.
// Excepciones: interruptores ([role=switch] y su riel), deslizadores (input[type=range]), la terminal.
// Pantallas: chat (compositor), sesión interrumpida (franja), Nueva sesión, Todos con una sesión que te necesita, Uso, Recurrentes, Cuentas,
// Skills y MCP, y todas las secciones de Ajustes.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, readTextContent, waitForPaneText } from "./helpers";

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


const pildoras = (b: B, where: string) => b.execute((where: string) => {
  const out: string[] = [];
  const CTRL = "button, select, input[type=button], input[type=submit], [role=button], [role=radio], [role=tab], [role=menuitem], [role=menuitemradio], [role=option], [role=radiogroup], [role=tablist]";
  const visible = (c: string) => !/rgba\([^)]*,\s*0\)|transparent/.test(c);
  for (const el of Array.from(document.querySelectorAll("body *")) as HTMLElement[]) {
    const isCtrl = el.matches(CTRL) || Array.from(el.children).filter((c) => c.tagName === "BUTTON").length >= 2 && el.children.length === Array.from(el.children).filter((c) => c.tagName === "BUTTON").length;
    if (!isCtrl) continue;
    if (el.closest(".xterm, [role=switch]") || el.matches("input[type=range]")) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || Number(cs.opacity) === 0) continue;
    const hasBg = visible(cs.backgroundColor);
    const hasBorder = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== "none" && visible(cs.borderTopColor);
    const radius = parseFloat(cs.borderTopLeftRadius);
    if ((hasBg || hasBorder) && r.height <= 40 && r.width >= r.height + 8 && radius >= r.height / 2 - 1) {
      out.push(`${where}: píldora "${(el.textContent ?? el.getAttribute("aria-label") ?? "").trim().slice(0, 30)}" (${String(el.className).slice(0, 60) || el.tagName}) ${Math.round(r.width)}×${Math.round(r.height)} r=${radius}`);
    }
  }
  return out;
}, where) as Promise<string[]>;

const nav = async (b: B, label: string) => {
  for (const it of await b.$$(".pas-sidebar .pas-nav-item")) if ((String(await b.execute((e: HTMLElement) => e.textContent ?? "", it))).trim().startsWith(label)) { await it.click(); await b.pause(500); return; }
  throw new Error(`no encuentro ${label}`);
};

describe("Rumbo Linear: controles sin forma de píldora", () => {
  it("ningún botón, selector ni control segmentado es una píldora", async () => {
    const ctx = new E2EContext();
    try {
      const dir = path.join(ctx.homeDir, "perfil-p");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "personal.e2e@ejemplo.com", organizationType: "claude_pro" } }));
      const repo = ctx.createGitRepo("pockt");
      ctx.createFakeAcpAdapterAlias("claude-agent-acp", [{ type: "text", text: "Listo." }] as never);
      await ctx.startPasd();
      await rpc(ctx.socketPath, "account.add", { agent: "claude", name: "Personal", config_dir: dir });
      const b = await ctx.openApp();
      await b.setWindowSize(1280, 800);
      await addProjectViaUi(b, repo);
      const problems: string[] = [];

      // Sesión de terminal que queda interrumpida tras reiniciar pasd.
      await openFakeAgentSessionViaUi(b, { command: "/bin/sh -c 'echo historial-uno; exec sleep 300'" });
      await answerTrustIfAsked(b);
      await waitForPaneText(b, 0, "historial-uno");
      await b.pause(6_000);
      await ctx.killPasd();
      await ctx.startPasd();
      await b.waitUntil(async () => (await readTextContent(b, ".pas-sidebar")).includes("Interrumpidas"), { timeout: 20_000, timeoutMsg: "no aparece Interrumpidas" });
      await b.$(".pas-sidebar [data-session-id]").click();
      await b.$('[data-testid="interrupted-band"]').waitForDisplayed({ timeout: 5_000 });
      problems.push(...(await pildoras(b, "franja interrumpida")));
      // 2026-12-09 (captura del usuario "pildoras aun!!"): la franja no es una tarjeta redondeada con barra a la izquierda;
      // radio ≤ 6 px, borde izquierdo igual a los otros, y el botón secundario sin caja (sin fondo ni borde en reposo).
      problems.push(...((await b.execute(() => {
        const out: string[] = [];
        const band = document.querySelector('[data-testid="interrupted-band"]') as HTMLElement;
        const cs = getComputedStyle(band);
        if (parseFloat(cs.borderTopLeftRadius) > 6) out.push(`franja: radio ${cs.borderTopLeftRadius} (máx 6px)`);
        if (parseFloat(cs.borderLeftWidth) > parseFloat(cs.borderTopWidth)) out.push(`franja: barra a la izquierda de ${cs.borderLeftWidth}`);
        const sec = Array.from(band.querySelectorAll("button")).find((x) => (x as HTMLElement).innerText.trim() === "Cerrar") as HTMLElement | undefined;
        if (sec) {
          const bs = getComputedStyle(sec);
          if (!/rgba\([^)]*,\s*0\)|transparent/.test(bs.backgroundColor)) out.push(`franja: "Cerrar" tiene fondo ${bs.backgroundColor}`);
          if (parseFloat(bs.borderTopWidth) > 0 && bs.borderTopStyle !== "none" && !/rgba\([^)]*,\s*0\)|transparent/.test(bs.borderTopColor)) out.push("franja: \"Cerrar\" tiene borde");
        } else out.push('franja: no encuentro "Cerrar"');
        return out;
      })) as string[]));

      // Chat (compositor) y una sesión que te necesita para Todos.
      await b.$(".pas-new-btn").click();
      await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 5_000 });
      problems.push(...(await pildoras(b, "Nueva sesión")));
      for (const r of await b.$$('.pas-dialog-card [aria-labelledby="ns-open-as-label"] button[role="radio"]')) if (String(await b.execute((e: HTMLElement) => e.textContent ?? "", r)).includes("Chat")) { await r.click(); break; }
      await b.$('.pas-dialog-card button[type="submit"]').click();
      await answerTrustIfAsked(b);
      await b.$(".pas-chat-ta").waitForDisplayed({ timeout: 15_000 });
      problems.push(...(await pildoras(b, "chat")));
      const ids = (await b.execute(() => Array.from(new Set(Array.from(document.querySelectorAll(".pas-sidebar [data-session-id]")).map((e) => e.getAttribute("data-session-id")!))))) as string[];
      await rpc(ctx.socketPath, "session.hook", { id: ids[0], agent: "claude", event: "PermissionRequest", conversation_id: "c1" }).catch(() => undefined);

      for (const v of ["Todos", "Uso", "Recurrentes", "Cuentas", "Skills y MCP"]) { await nav(b, v); problems.push(...(await pildoras(b, v))); }

      await b.$('.pas-sidebar button[aria-label="Ajustes"]').click();
      await b.$(".pas-set-nav").waitForDisplayed({ timeout: 5_000 });
      const n = (await b.$$(".pas-set-nav-item")).length;
      for (let i = 0; i < n; i++) {
        const it = (await b.$$(".pas-set-nav-item"))[i];
        const label = String(await b.execute((e: HTMLElement) => (e.textContent ?? "").trim(), it));
        await it.click();
        await b.pause(400);
        problems.push(...(await pildoras(b, `Ajustes ${label}`)));
      }
      expect([...new Set(problems)], "\n" + [...new Set(problems)].join("\n")).toEqual([]);
    } finally { await ctx.cleanup(); }
  }, 240_000);
});
