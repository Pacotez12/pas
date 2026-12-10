// Aceptación 2026-12-08 (auditoría visual A1 y E1). Escrita por el orquestador; no se cambia para que pase.
// A1 — Cuentas: el plan ("Pro") es texto gris, sin fondo ni borde; cada tarjeta de cuenta ocupa al menos el 90 % del ancho útil
//      de la lista; la nota "agy usa una sola cuenta por ahora." queda debajo del grupo de agy, alineada a su izquierda (±4 px),
//      no a la derecha de las tarjetas. El punto de color de cuenta (mockup aprobado 2026-12-07) se mantiene.
// E1 — Ajustes: en Atajos la primera fila arranca a ≤ 24 px del buscador (sin franja vacía). En Git la casilla
//      "Expresión regular" no es la casilla nativa (appearance none, o input invisible con una casilla propia), y hacer clic
//      en su texto la marca y la desmarca.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { describe, it } from "vitest";
import { E2EContext } from "./helpers";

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

const nav = async (b: B, label: string) => {
  for (const it of await b.$$(".pas-sidebar .pas-nav-item")) if ((String(await b.execute((e: HTMLElement) => e.textContent ?? "", it))).trim().startsWith(label)) { await it.click(); await b.pause(600); return; }
  throw new Error(`no encuentro ${label}`);
};
const setSection = async (b: B, label: string) => {
  for (const it of await b.$$(".pas-set-nav-item")) if ((String(await b.execute((e: HTMLElement) => e.textContent ?? "", it))).trim().startsWith(label)) { await it.click(); await b.pause(400); return; }
  throw new Error(`no encuentro la sección ${label}`);
};

describe("Auditoría A1 y E1: Cuentas y Ajustes", () => {
  it("cuentas a todo el ancho, plan en texto gris, nota de agy debajo; atajos sin franja; casilla propia en Git", async () => {
    const ctx = new E2EContext();
    try {
      const dir = path.join(ctx.homeDir, "perfil-p");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "personal.e2e@ejemplo.com", organizationType: "claude_pro" } }));
      await ctx.startPasd();
      await rpc(ctx.socketPath, "account.add", { agent: "claude", name: "Personal", config_dir: dir });
      const b = await ctx.openApp();
      await b.setWindowSize(1280, 800);
      const problems: string[] = [];

      await nav(b, "Cuentas");
      await b.$('[data-testid="account-card"]').waitForDisplayed({ timeout: 10_000 });
      problems.push(...(await b.execute(() => {
        const out: string[] = [];
        const vis = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const plan = Array.from(document.querySelectorAll('[data-testid="account-card"] *')).find((e) => e.children.length === 0 && (e.textContent ?? "").trim() === "Pro" && vis(e)) as HTMLElement | undefined;
        if (!plan) out.push("no se ve el plan Pro de la cuenta");
        else {
          for (let p: HTMLElement | null = plan; p && !p.matches('[data-testid="account-card"]'); p = p.parentElement) {
            const cs = getComputedStyle(p);
            if (!/rgba\([^)]*,\s*0\)|transparent/.test(cs.backgroundColor) || (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== "none")) { out.push("el plan Pro tiene fondo o borde (insignia)"); break; }
          }
          const name = document.querySelector('[data-testid="account-name"]') as HTMLElement | null;
          if (name && getComputedStyle(plan).color === getComputedStyle(name).color) out.push("el plan Pro no es gris (mismo color que el nombre)");
        }
        const list = document.querySelector(".pas-accounts-inner") as HTMLElement | null;
        if (list) {
          const cs = getComputedStyle(list);
          const useful = list.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
          for (const c of Array.from(document.querySelectorAll('[data-testid="account-card"]')).filter(vis)) {
            const w = c.getBoundingClientRect().width;
            if (w < useful * 0.9) out.push(`tarjeta de cuenta de ${Math.round(w)} px en una lista de ${Math.round(useful)} px (debe ocupar ≥ 90 %)`);
          }
        }
        const note = Array.from(document.querySelectorAll("p, span, div")).find((e) => e.children.length === 0 && /agy usa una sola cuenta/.test(e.textContent ?? "") && vis(e)) as HTMLElement | undefined;
        const group = document.querySelector('[data-agent-group="agy"]') as HTMLElement | null;
        if (!note || !group) out.push("no encuentro la nota de agy o su grupo");
        else {
          const nr = note.getBoundingClientRect();
          const head = (group.firstElementChild as HTMLElement).getBoundingClientRect();
          if (Math.abs(nr.left - head.left) > 4) out.push(`la nota de agy arranca en x=${Math.round(nr.left)}, el grupo en x=${Math.round(head.left)}`);
          for (const c of Array.from(group.querySelectorAll("article, button")).filter(vis)) if (c.getBoundingClientRect().bottom > nr.top + 1) out.push("la nota de agy no queda debajo de las filas de su grupo");
          if (nr.top < head.bottom) out.push("la nota de agy queda arriba del título de su grupo");
        }
        return out;
      })) as string[]);

      await b.$('.pas-sidebar button[aria-label="Ajustes"]').click();
      await b.$(".pas-set-nav").waitForDisplayed({ timeout: 5_000 });
      await setSection(b, "Atajos");
      problems.push(...(await b.execute(() => {
        const srch = document.querySelector(".pas-set-srch") as HTMLElement | null;
        const row = document.querySelector(".pas-set-kr") as HTMLElement | null;
        if (!srch || !row) return ["Atajos: no encuentro el buscador o la primera fila"];
        const gap = row.getBoundingClientRect().top - srch.getBoundingClientRect().bottom;
        return gap > 24 ? [`Atajos: ${Math.round(gap)} px entre el buscador y la primera fila (máximo 24)`] : [];
      })) as string[]);

      await setSection(b, "Git");
      const label = await b.execute(() => {
        const lab = Array.from(document.querySelectorAll("label")).find((l) => /Expresión regular/i.test(l.textContent ?? "")) as HTMLLabelElement | undefined;
        const input = lab?.querySelector("input[type=checkbox]") as HTMLInputElement | null | undefined;
        if (!lab || !input) return { err: "Git: no encuentro la casilla Expresión regular" };
        const cs = getComputedStyle(input) as CSSStyleDeclaration & { webkitAppearance?: string };
        const app = cs.appearance || cs.webkitAppearance || "";
        const hidden = Number(cs.opacity) === 0 || input.getBoundingClientRect().width <= 1;
        return { err: app === "none" || hidden ? "" : `Git: la casilla Expresión regular es la nativa (appearance ${app})`, checked: input.checked };
      }) as { err: string; checked?: boolean };
      if (label.err) problems.push(label.err);
      else {
        for (const el of await b.$$("label")) {
          if (!/Expresión regular/i.test(String(await b.execute((e: HTMLElement) => e.textContent ?? "", el)))) continue;
          await (await el.$("span*=Expresión")).click();
          await b.pause(200);
          const now = await b.execute(() => (Array.from(document.querySelectorAll("label")).find((l) => /Expresión regular/i.test(l.textContent ?? ""))!.querySelector("input[type=checkbox]") as HTMLInputElement).checked);
          if (now === label.checked) problems.push("Git: clic en 'Expresión regular' no cambia la casilla");
          break;
        }
      }
      if (problems.length) throw new Error("\n" + [...new Set(problems)].join("\n"));
    } finally { await ctx.cleanup(); }
  }, 180_000);
});
