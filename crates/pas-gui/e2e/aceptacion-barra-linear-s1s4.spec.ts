// Aceptación 2026-12-08: barra lateral S1-S4 (mockup aprobado docs/superpowers/mockups/2026-12-08-barra-linear.html).
// Escrita por el orquestador; no se cambia para que pase.
// Contrato (ventana 1600x1000):
// S1 Cabecera en un renglón: dentro de .pas-sidebar hay botones con aria-label exacto "Plegar barra", "Buscar" y "Nueva sesión",
//    cada uno ≤ 32x32 px, sin texto visible, centrados en la misma altura que el nombre "pas" (±2 px) y a ≤ 52 px del borde de
//    arriba de la barra. No hay texto visible "Nueva sesión" ni "Buscar" en la barra. "Nueva sesión" abre el diálogo de nueva
//    sesión (.pas-dialog-card) y "Buscar" abre la paleta (un [role=dialog] visible). El botón "Ajustes" (aria-label exacto) está al
//    pie: debajo de la última fila de sesión y a la altura de la fila de cuotas (±3 px); abre Ajustes (.pas-set-nav).
// S2 Grupos: con una sesión que te necesita y otra terminada hoy se ven los títulos "Te necesitan" y "Hoy" (no "Terminó").
//    Un título de grupo no tiene ícono (ningún svg en su renglón), mide ≤ 12 px, peso ≤ 500 y su color no es el del título de
//    las filas. No hay botones visibles "Estado" ni "Proyecto" en la barra. Un botón aria-label "Agrupar sesiones" abre un
//    [role=menu] con [role=menuitemradio] "Estado" (aria-checked=true) y "Proyecto"; elegir "Proyecto" cierra el menú, agrupa
//    por proyecto (se ve el nombre del repo como título de grupo) y saca la sección "Proyectos" de abajo; al reabrir el menú,
//    "Proyecto" queda marcado.
// S3 Cuotas en un renglón: con 3 cuentas, todos los [data-testid="quota-item"] tienen el centro a la misma altura (±2 px) y ningún
//    porcentaje se parte en dos renglones (captura del usuario 2026-12-08: "91" arriba y "%" cortado abajo).
// S4 Filas: en toda fila de sesión (.pas-sidebar [data-session-id]) el primer ícono de la izquierda es el logo del agente
//    (.pas-agent-logo). Las filas de proyecto no tienen avatar: ningún elemento con fondo de color ni foto dentro de la fila;
//    su ícono es una carpeta gris (svg de color distinto al del acento). Con el mouse encima de una fila de sesión aparecen
//    botones "Más acciones" y "Cerrar"; "Más acciones" abre un [role=menu] con "Renombrar".
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { describe, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, setQuotaStyle } from "./helpers";

type B = WebdriverIO.Browser;
function rpc(socketPath: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const s = net.createConnection(socketPath);
    let buf = "";
    s.on("connect", () => s.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n"));
    s.on("data", (d) => { buf += d.toString(); const i = buf.indexOf("\n"); if (i >= 0) { s.end(); const r = JSON.parse(buf.slice(0, i)); r.error ? reject(new Error(r.error.message)) : resolve(r.result); } });
    s.on("error", reject);
  });
}
const btn = (b: B, label: string) => b.$(`.pas-sidebar button[aria-label="${label}"]`);
const rect = (b: B, el: WebdriverIO.Element) => b.execute((e: HTMLElement) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, cy: r.top + r.height / 2, bottom: r.bottom, text: (e.innerText ?? "").trim() }; }, el as unknown as HTMLElement);

describe("Barra lateral Linear S1-S4", () => {
  it("cabecera en un renglón, grupos grises, menú de agrupar, cuotas en una fila y filas con logo", async () => {
    const ctx = new E2EContext();
    try {
      await ctx.startPasd();
      for (const [agent, name] of [["claude", "Personal"], ["codex", "Trabajo"], ["agy", "Predeterminada"]]) {
        const dir = path.join(ctx.homeDir, `perfil-${name}`);
        fs.mkdirSync(dir, { recursive: true });
        await rpc(ctx.socketPath, "account.add", { agent, name, config_dir: dir });
      }
      const repo = ctx.createGitRepo("pockt");
      const b = await ctx.openApp();
      await b.setWindowSize(1600, 1000);
      await addProjectViaUi(b, repo);
      for (let i = 0; i < 2; i++) { await openFakeAgentSessionViaUi(b, {}); await answerTrustIfAsked(b); }
      await b.pause(1_500);
      await setQuotaStyle(b, "justa");
      const ids = (await b.execute(() => Array.from(new Set(Array.from(document.querySelectorAll(".pas-sidebar [data-session-id]")).map((e) => e.getAttribute("data-session-id")!))))) as string[];
      await rpc(ctx.socketPath, "session.hook", { id: ids[0], agent: "claude", event: "PermissionRequest", conversation_id: "c1" });
      await rpc(ctx.socketPath, "session.hook", { id: ids[1], agent: "claude", event: "UserPromptSubmit", conversation_id: "c2" });
      await rpc(ctx.socketPath, "session.hook", { id: ids[1], agent: "claude", event: "Stop", conversation_id: "c2" });
      await b.pause(1_200);
      const problems: string[] = [];

      // S1
      const side = await b.$(".pas-sidebar");
      const sr = await rect(b, side);
      const brand = await b.execute(() => {
        const el = Array.from(document.querySelectorAll(".pas-sidebar *")).find((e) => e.children.length === 0 && (e.textContent ?? "").trim() === "pas") as HTMLElement | undefined;
        if (!el) return null; const r = el.getBoundingClientRect(); return r.top + r.height / 2;
      }) as number | null;
      if (brand === null) problems.push("S1: no se ve el nombre pas");
      for (const l of ["Plegar barra", "Buscar", "Nueva sesión"]) {
        const e = await btn(b, l);
        if (!(await e.isDisplayed().catch(() => false))) { problems.push(`S1: falta el botón "${l}" en la cabecera`); continue; }
        const r = await rect(b, e);
        if (r.w > 32 || r.h > 32) problems.push(`S1: "${l}" mide ${Math.round(r.w)}x${Math.round(r.h)} (máx 32x32)`);
        if (r.text) problems.push(`S1: "${l}" muestra texto "${r.text}" (solo ícono)`);
        if (brand !== null && Math.abs(r.cy - brand) > 2) problems.push(`S1: "${l}" centrado en y=${Math.round(r.cy)}, pas en y=${Math.round(brand)}`);
        if (r.bottom - sr.y > 52) problems.push(`S1: "${l}" termina a ${Math.round(r.bottom - sr.y)} px del borde de arriba (máx 52)`);
      }
      const visibleTexts = (await b.execute(() => Array.from(document.querySelectorAll(".pas-sidebar *")).filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.children.length === 0; }).map((e) => (e.textContent ?? "").trim()))) as string[];
      for (const t of ["Nueva sesión", "Buscar"]) if (visibleTexts.includes(t)) problems.push(`S1: se ve el texto "${t}" en la barra`);
      if (await (await btn(b, "Nueva sesión")).isDisplayed().catch(() => false)) {
        await (await btn(b, "Nueva sesión")).click();
        if (!(await b.$(".pas-dialog-card").waitForDisplayed({ timeout: 3_000 }).catch(() => false))) problems.push("S1: Nueva sesión no abre el diálogo");
        await b.keys("Escape"); await b.pause(400);
      }
      if (await (await btn(b, "Buscar")).isDisplayed().catch(() => false)) {
        await (await btn(b, "Buscar")).click();
        if (!(await b.$("[role=dialog]").waitForDisplayed({ timeout: 3_000 }).catch(() => false))) problems.push("S1: Buscar no abre la paleta");
        await b.keys("Escape"); await b.pause(400);
      }
      const gear = await btn(b, "Ajustes");
      const items = await b.$$('[data-testid="quota-item"]');
      if (!(await gear.isDisplayed().catch(() => false))) problems.push('S1: falta el botón "Ajustes" al pie');
      else {
        const g = await rect(b, gear);
        const lastRow = (await b.execute(() => Math.max(...Array.from(document.querySelectorAll(".pas-sidebar [data-session-id]")).map((e) => e.getBoundingClientRect().bottom)))) as number;
        if (g.y < lastRow) problems.push("S1: Ajustes no está debajo de las sesiones");
        if (items.length) { const q = await rect(b, items[0]); if (Math.abs(q.cy - g.cy) > 3) problems.push(`S1: Ajustes en y=${Math.round(g.cy)}, cuotas en y=${Math.round(q.cy)}`); }
      }

      // S3
      if (items.length < 3) problems.push(`S3: ${items.length} cuotas visibles (esperaba 3)`);
      for (const it of Array.from(items)) {
        const lines = (await b.execute((e: HTMLElement) => { const n = e.querySelector("b"); return n ? { n: n.getClientRects().length, sh: n.scrollHeight, ch: n.clientHeight, t: n.textContent } : null; }, it as unknown as HTMLElement)) as { n: number; sh: number; ch: number; t: string } | null;
        if (lines && (lines.n > 1 || lines.sh > lines.ch + 1)) problems.push(`S3: el porcentaje "${lines.t}" se parte en dos renglones`);
      }
      if (items.length >= 2) { const ys = await Promise.all(Array.from(items).map(async (i) => (await rect(b, i)).cy)); if (Math.max(...ys) - Math.min(...ys) > 2) problems.push(`S3: cuotas en alturas ${ys.map(Math.round).join(", ")} (una fila)`); }

      // S2
      const groups = (await b.execute(() => {
        const out: Record<string, { svg: number; size: number; weight: number; color: string } | null> = {};
        const rowTitle = document.querySelector(".pas-sidebar [data-session-id] .pas-st-title, .pas-sidebar [data-session-id]") as HTMLElement | null;
        for (const label of ["Te necesitan", "Hoy", "Terminó"]) {
          const el = Array.from(document.querySelectorAll(".pas-sidebar *")).find((e) => { const r = e.getBoundingClientRect(); return r.height > 0 && e.children.length === 0 && (e.textContent ?? "").trim() === label; }) as HTMLElement | undefined;
          if (!el) { out[label] = null; continue; }
          const line = el.parentElement!;
          const cs = getComputedStyle(el);
          out[label] = { svg: line.querySelectorAll("svg").length, size: parseFloat(cs.fontSize), weight: Number(cs.fontWeight), color: cs.color === (rowTitle ? getComputedStyle(rowTitle).color : "") ? "igual" : "distinto" };
        }
        return out;
      })) as Record<string, { svg: number; size: number; weight: number; color: string } | null>;
      for (const l of ["Te necesitan", "Hoy"]) {
        const g = groups[l];
        if (!g) { problems.push(`S2: no se ve el grupo "${l}"`); continue; }
        if (g.svg) problems.push(`S2: el título "${l}" tiene ícono`);
        if (g.size > 12) problems.push(`S2: el título "${l}" mide ${g.size}px (máx 12)`);
        if (g.weight > 500) problems.push(`S2: el título "${l}" tiene peso ${g.weight} (máx 500)`);
        if (g.color === "igual") problems.push(`S2: el título "${l}" tiene el color de las filas (debe ser gris)`);
      }
      if (groups["Terminó"]) problems.push('S2: sigue el grupo "Terminó" (ahora es "Hoy")');
      for (const t of ["Estado", "Proyecto"]) {
        const vis = await b.execute((t: string) => Array.from(document.querySelectorAll(".pas-sidebar button")).some((e) => (e as HTMLElement).innerText.trim() === t && e.getBoundingClientRect().height > 0), t);
        if (vis) problems.push(`S2: se ve el botón "${t}" en la barra (va en el menú de agrupar)`);
      }
      const grp = await btn(b, "Agrupar sesiones");
      if (!(await grp.isDisplayed().catch(() => false))) problems.push('S2: falta el botón "Agrupar sesiones"');
      else {
        await grp.click();
        await b.pause(300);
        const radios = (await b.execute(() => Array.from(document.querySelectorAll("[role=menu] [role=menuitemradio]")).map((e) => ({ t: (e as HTMLElement).innerText.trim(), c: e.getAttribute("aria-checked") })))) as { t: string; c: string | null }[];
        const est = radios.find((r) => r.t.startsWith("Estado")); const pro = radios.find((r) => r.t.startsWith("Proyecto"));
        if (!est || !pro) problems.push(`S2: el menú no tiene Estado y Proyecto (${radios.map((r) => r.t).join(", ")})`);
        else {
          if (est.c !== "true") problems.push("S2: Estado no está marcado al abrir el menú");
          for (const e of await b.$$("[role=menu] [role=menuitemradio]")) if ((await b.execute((x: HTMLElement) => x.innerText.trim(), e as unknown as HTMLElement)).startsWith("Proyecto")) { await e.click(); break; }
          await b.pause(500);
          if (await b.$("[role=menu]").isDisplayed().catch(() => false)) problems.push("S2: el menú no se cierra al elegir");
          const after = (await b.execute(() => Array.from(document.querySelectorAll(".pas-sidebar *")).filter((e) => e.getBoundingClientRect().height > 0 && e.children.length === 0).map((e) => (e.textContent ?? "").trim()))) as string[];
          if (!after.includes("pockt")) problems.push("S2: en vista Proyecto no se ve el grupo pockt");
          if (after.includes("Proyectos")) problems.push('S2: en vista Proyecto sigue la sección "Proyectos"');
          await grp.click(); await b.pause(300);
          const again = (await b.execute(() => Array.from(document.querySelectorAll("[role=menu] [role=menuitemradio]")).map((e) => ({ t: (e as HTMLElement).innerText.trim(), c: e.getAttribute("aria-checked") })))) as { t: string; c: string | null }[];
          if (again.find((r) => r.t.startsWith("Proyecto"))?.c !== "true") problems.push("S2: al reabrir, Proyecto no queda marcado");
          for (const e of await b.$$("[role=menu] [role=menuitemradio]")) if ((await b.execute((x: HTMLElement) => x.innerText.trim(), e as unknown as HTMLElement)).startsWith("Estado")) { await e.click(); break; }
          await b.pause(500);
        }
      }

      // S4
      problems.push(...((await b.execute(() => {
        const out: string[] = [];
        for (const row of Array.from(document.querySelectorAll(".pas-sidebar [data-session-id]")) as HTMLElement[]) {
          if (row.getBoundingClientRect().height === 0) continue;
          const icons = Array.from(row.querySelectorAll("svg, img, .pas-agent-logo")).filter((e) => e.getBoundingClientRect().width > 0) as HTMLElement[];
          icons.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
          if (!icons[0] || !icons[0].closest(".pas-agent-logo")) out.push(`S4: la fila "${row.innerText.trim().slice(0, 30)}" no empieza con el logo del agente`);
        }
        const probe = document.createElement("span"); probe.style.color = "var(--acc)"; document.body.appendChild(probe); const acc = getComputedStyle(probe).color; probe.remove();
        const projRows = Array.from(document.querySelectorAll(".pas-sidebar *")).filter((e) => e.children.length === 0 && (e.textContent ?? "").trim() === "pockt" && e.getBoundingClientRect().height > 0).map((e) => (e as HTMLElement).closest("button, [role=button], li, div") as HTMLElement);
        if (!projRows.length) out.push("S4: no encuentro la fila del proyecto pockt");
        for (const pr of projRows) {
          if (pr.querySelector("img")) out.push("S4: la fila de proyecto tiene foto");
          for (const e of Array.from(pr.querySelectorAll("*")) as HTMLElement[]) { const bg = getComputedStyle(e).backgroundColor; if (!/rgba\([^)]*,\s*0\)|transparent/.test(bg) && e.getBoundingClientRect().width <= 24) { out.push("S4: la fila de proyecto tiene un avatar de color"); break; } }
          const svg = pr.querySelector("svg"); if (!svg) out.push("S4: la fila de proyecto no tiene ícono de carpeta"); else if (getComputedStyle(svg).color === acc) out.push("S4: la carpeta del proyecto usa el acento (debe ser gris)");
        }
        return out;
      })) as string[]));
      const row = await b.$(`.pas-sidebar [data-session-id="${ids[1]}"]`);
      await row.moveTo();
      await b.pause(300);
      for (const l of ["Más acciones", "Cerrar"]) if (!(await row.$(`button[aria-label="${l}"]`).isDisplayed().catch(() => false))) problems.push(`S4: con el mouse encima no aparece "${l}"`);
      const more = await row.$('button[aria-label="Más acciones"]');
      if (await more.isDisplayed().catch(() => false)) {
        await more.click(); await b.pause(300);
        const txt = String(await b.execute(() => (document.querySelector("[role=menu]") as HTMLElement | null)?.innerText ?? ""));
        if (!txt.includes("Renombrar")) problems.push("S4: Más acciones no ofrece Renombrar");
        await b.keys("Escape");
      }

      if (await (await btn(b, "Ajustes")).isDisplayed().catch(() => false)) {
        await (await btn(b, "Ajustes")).click();
        if (!(await b.$(".pas-set-nav").waitForDisplayed({ timeout: 3_000 }).catch(() => false))) problems.push("S1: Ajustes no abre Ajustes");
      }

      if (problems.length) throw new Error("\n" + [...new Set(problems)].join("\n"));
    } finally { await ctx.cleanup(); }
  }, 240_000);
});
