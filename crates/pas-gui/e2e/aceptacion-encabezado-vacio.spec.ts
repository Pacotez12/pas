// Aceptación 2026-12-08 (auditoría visual H1 y V1). Escrita por el orquestador; no se cambia para que pase.
// H1 — un solo encabezado de página: en Todos, Uso, Recurrentes, Cuentas y Skills y MCP el título (primer h1 visible fuera de
//      la barra lateral) tiene el mismo x, el mismo y, el mismo tamaño y el mismo peso (±1 px). Los botones de la fila del título
//      quedan centrados con el título (±2 px). En Ajustes, el título de cada sección (primer h1 o h2 visible del contenido, fuera de
//      .pas-set-nav) tiene el mismo x entre secciones, y el mismo y, tamaño y peso que los títulos de página.
// V1 — un solo estado vacío: Uso, Recurrentes y Skills y MCP vacíos muestran exactamente un `.pas-empty` visible, sin tarjeta
//      (sin fondo ni borde), con un solo ícono svg suelto fuera de botones (ningún ancestro dentro de `.pas-empty` con fondo o borde), un texto,
//      y como mucho un botón que no usa el color de acento. Ícono, tamaño de texto y alineación iguales en las tres pantallas.
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "vitest";
import { E2EContext, addProjectViaUi } from "./helpers";

type B = WebdriverIO.Browser;

const nav = async (b: B, label: string) => {
  for (const it of await b.$$(".pas-sidebar .pas-nav-item")) if ((String(await b.execute((e: HTMLElement) => e.textContent ?? "", it))).trim().startsWith(label)) { await it.click(); await b.pause(600); return; }
  throw new Error(`no encuentro ${label}`);
};

type Head = { text: string; x: number; y: number; size: string; weight: string; off: string[] };
const titulo = (b: B, sel: string, outside: string) => b.execute((sel: string, outside: string) => {
  const vis = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; };
  const h = Array.from(document.querySelectorAll(sel)).find((e) => vis(e) && !e.closest(outside)) as HTMLElement | undefined;
  if (!h) return null;
  const r = h.getBoundingClientRect();
  const cs = getComputedStyle(h);
  const mid = r.top + r.height / 2;
  const off: string[] = [];
  for (const btn of Array.from(document.querySelectorAll("button")) as HTMLElement[]) {
    if (!vis(btn) || btn.closest(outside) || btn.closest(".pas-statusbar, [role=dialog]")) continue;
    const br = btn.getBoundingClientRect();
    const bm = br.top + br.height / 2;
    if (bm < r.top - 16 || bm > r.bottom + 16) continue;
    if (Math.abs(bm - mid) > 2) off.push(`"${(btn.textContent || btn.getAttribute("aria-label") || "").trim().slice(0, 24)}" centro ${Math.round(bm)} vs título ${Math.round(mid)}`);
  }
  return { text: (h.textContent ?? "").trim(), x: Math.round(r.left), y: Math.round(r.top), size: cs.fontSize, weight: cs.fontWeight, off };
}, sel, outside) as Promise<Head | null>;

type Empty = { count: number; problems: string[]; icon: string; textSize: string; align: string };
const vacio = (b: B) => b.execute(() => {
  const vis = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; };
  const boxed = (e: Element) => { const cs = getComputedStyle(e); const bg = !/rgba\([^)]*,\s*0\)|transparent/.test(cs.backgroundColor); const bd = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== "none"; return bg || bd; };
  const all = Array.from(document.querySelectorAll(".pas-empty")).filter(vis) as HTMLElement[];
  const problems: string[] = [];
  if (all.length !== 1) return { count: all.length, problems, icon: "", textSize: "", align: "" };
  const el = all[0];
  if (boxed(el)) problems.push("el estado vacío es una tarjeta (fondo o borde)");
  const svgs = Array.from(el.querySelectorAll("svg")).filter((s) => vis(s) && !s.closest("button"));
  if (svgs.length !== 1) problems.push(`tiene ${svgs.length} íconos (debe ser 1)`);
  const svg = svgs[0];
  if (svg) for (let p = svg.parentElement; p && p !== el; p = p.parentElement) if (boxed(p)) problems.push("el ícono está dentro de un recuadro");
  const text = Array.from(el.querySelectorAll("p, span, div")).find((e) => vis(e) && e.children.length === 0 && (e.textContent ?? "").trim().length > 10) as HTMLElement | undefined;
  if (!text) problems.push("no tiene texto");
  const btns = Array.from(el.querySelectorAll("button")).filter(vis) as HTMLElement[];
  if (btns.length > 1) problems.push(`tiene ${btns.length} botones (máximo 1)`);
  const probe = document.createElement("span");
  probe.style.color = "var(--acc)";
  document.body.appendChild(probe);
  const acc = getComputedStyle(probe).color;
  probe.remove();
  for (const btn of btns) if (getComputedStyle(btn).backgroundColor === acc) problems.push("el botón usa el color de acento (debe ser secundario)");
  const sr = svg?.getBoundingClientRect();
  return { count: 1, problems, icon: sr ? `${Math.round(sr.width)}x${Math.round(sr.height)}` : "", textSize: text ? getComputedStyle(text).fontSize : "", align: getComputedStyle(el).textAlign + "/" + getComputedStyle(el).alignItems };
}) as Promise<Empty>;

describe("Auditoría H1 y V1: un solo encabezado y un solo estado vacío", () => {
  it("los títulos de página se alinean y los estados vacíos son iguales", async () => {
    const ctx = new E2EContext();
    try {
      const dir = path.join(ctx.homeDir, "perfil-p");
      fs.mkdirSync(dir, { recursive: true });
      const repo = ctx.createGitRepo("pockt");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1280, 800);
      await addProjectViaUi(b, repo);
      const problems: string[] = [];
      const heads: Record<string, Head> = {};
      const empties: Record<string, Empty> = {};

      for (const v of ["Todos", "Uso", "Recurrentes", "Cuentas", "Skills y MCP"]) {
        await nav(b, v);
        await b.waitUntil(async () => !(await b.execute(() => /Cargando/.test(document.body.innerText))), { timeout: 15_000, timeoutMsg: `${v} sigue cargando` });
        const h = await titulo(b, "h1", ".pas-sidebar");
        if (!h) { problems.push(`${v}: sin h1 visible`); continue; }
        heads[v] = h;
        for (const o of h.off) problems.push(`${v}: botón fuera de la fila del título: ${o}`);
        if (v === "Uso" || v === "Recurrentes" || v === "Skills y MCP") {
          const e = await vacio(b);
          if (e.count !== 1) problems.push(`${v}: ${e.count} estados vacíos .pas-empty visibles (debe ser 1)`);
          for (const p of e.problems) problems.push(`${v}: ${p}`);
          empties[v] = e;
        }
      }
      const ref = heads.Todos;
      for (const [v, h] of Object.entries(heads)) {
        if (!ref || v === "Todos") continue;
        if (Math.abs(h.x - ref.x) > 1 || Math.abs(h.y - ref.y) > 1) problems.push(`${v}: título en (${h.x}, ${h.y}), Todos en (${ref.x}, ${ref.y})`);
        if (h.size !== ref.size || h.weight !== ref.weight) problems.push(`${v}: título ${h.size}/${h.weight}, Todos ${ref.size}/${ref.weight}`);
      }
      const ev = Object.entries(empties);
      for (const [v, e] of ev.slice(1)) {
        const [v0, e0] = ev[0];
        if (e.icon !== e0.icon) problems.push(`vacío ${v}: ícono ${e.icon}, ${v0}: ${e0.icon}`);
        if (e.textSize !== e0.textSize) problems.push(`vacío ${v}: texto ${e.textSize}, ${v0}: ${e0.textSize}`);
        if (e.align !== e0.align) problems.push(`vacío ${v}: alineación ${e.align}, ${v0}: ${e0.align}`);
      }

      await b.$('.pas-sidebar button[aria-label="Ajustes"]').click();
      await b.$(".pas-set-nav").waitForDisplayed({ timeout: 5_000 });
      const n = (await b.$$(".pas-set-nav-item")).length;
      let setX: number | null = null;
      for (let i = 0; i < n; i++) {
        const it = (await b.$$(".pas-set-nav-item"))[i];
        const label = String(await b.execute((e: HTMLElement) => (e.textContent ?? "").trim(), it));
        await it.click();
        await b.pause(400);
        const h = await titulo(b, "h1, h2", ".pas-sidebar, .pas-set-nav");
        if (!h) { problems.push(`Ajustes ${label}: sin título visible`); continue; }
        setX ??= h.x;
        if (Math.abs(h.x - setX) > 1) problems.push(`Ajustes ${label}: título en x=${h.x}, otras secciones en x=${setX}`);
        if (ref && Math.abs(h.y - ref.y) > 1) problems.push(`Ajustes ${label}: título en y=${h.y}, páginas en y=${ref.y}`);
        if (ref && (h.size !== ref.size || h.weight !== ref.weight)) problems.push(`Ajustes ${label}: título ${h.size}/${h.weight}, páginas ${ref.size}/${ref.weight}`);
        for (const o of h.off) problems.push(`Ajustes ${label}: botón fuera de la fila del título: ${o}`);
      }
      if (problems.length) throw new Error("\n" + [...new Set(problems)].join("\n"));
    } finally { await ctx.cleanup(); }
  }, 240_000);
});
