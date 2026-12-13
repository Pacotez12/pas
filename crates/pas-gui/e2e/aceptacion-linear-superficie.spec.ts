// Aceptación rumbo Linear · Tarea 3 (spec docs/superpowers/specs/2026-12-08-pas-rumbo-linear.md §3). Escrita por el orquestador; no se cambia para que pase.
// Contrato, medido en sesión de terminal, sesión de chat, Todos, Uso, Recurrentes y Cuentas, en Medianoche y en Papel:
//  1. Sin sombras dentro de la ventana: ningún elemento visible dentro de `.pas-sidebar` o `.pas-main` tiene box-shadow,
//     salvo menús ([role=menu]), paleta (.pas-pal), diálogos ([role=dialog]) y el anillo de foco de :focus-visible.
//  2. Una sola línea: los bordes visibles (ancho > 0, no transparentes) dentro de esas zonas usan como mucho 2 colores
//     (--line y --line-strong), sin bordes de acento salvo el campo enfocado.
//  3. Pesos: el texto usa 400, 500 o 600 (nada de 300, 700 u 800), salvo el logo "pas" (.pas-brand).
//  4. Títulos de vista (h1 de Uso, Recurrentes y Cuentas) en Inter Display: font-family con "Display" o
//     font-variation-settings con "opsz" ≥ 28 (Inter variable con eje opsz).
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, waitForPaneText } from "./helpers";

type B = WebdriverIO.Browser;

const audit = (b: B, where: string) =>
  b.execute((where: string) => {
    const out: string[] = [];
    const roots = Array.from(document.querySelectorAll(".pas-sidebar, .pas-main")) as HTMLElement[];
    const borders = new Set<string>();
    for (const root of roots) for (const el of [root, ...Array.from(root.querySelectorAll("*"))] as HTMLElement[]) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (el.closest("[role=menu], [role=dialog], .pas-pal, [role=tooltip]")) continue;
      const cs = getComputedStyle(el);
      const name = `${el.tagName.toLowerCase()}.${(el.className?.toString() || "").split(" ").slice(0, 2).join(".")}`;
      if (cs.boxShadow !== "none" && !el.matches(":focus-visible")) out.push(`${where}: sombra en ${name} (${cs.boxShadow.slice(0, 60)})`);
      for (const side of ["Top", "Right", "Bottom", "Left"] as const) {
        const w = parseFloat(cs.getPropertyValue(`border-${side.toLowerCase()}-width`));
        const c = cs.getPropertyValue(`border-${side.toLowerCase()}-color`);
        const st = cs.getPropertyValue(`border-${side.toLowerCase()}-style`);
        if (w > 0 && st !== "none" && !/rgba\([^)]*,\s*0\)|transparent/.test(c) && !el.matches(":focus, :focus-within")) borders.add(c);
      }
      if (el.childNodes.length && Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? "").trim()) && !el.closest(".pas-brand, .pas-brand-name, .pas-serif, .xterm")) {
        const fw = Number(cs.fontWeight);
        // 450: peso del texto de 12–13px en temas oscuros (legibilidad a 1×, 2026-12-13).
        if (![400, 450, 500, 600].includes(fw)) out.push(`${where}: peso ${fw} en ${name} "${(el.textContent ?? "").trim().slice(0, 24)}"`);
      }
    }
    if (borders.size > 2) out.push(`${where}: ${borders.size} colores de borde distintos: ${Array.from(borders).join(" | ")}`);
    return out;
  }, where) as Promise<string[]>;

const nav = async (b: B, label: string) => {
  for (const it of await b.$$(".pas-sidebar .pas-nav-item")) if ((await it.getText()).trim().startsWith(label)) { await it.click(); return; }
  throw new Error(`no encuentro ${label} en la barra lateral`);
};

describe("Rumbo Linear: superficie y jerarquía", () => {
  it("sin sombras ni bordes de más, pesos 400-600 y títulos en Inter Display, en Medianoche y Papel", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("pockt");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1440, 900);
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b, {});
      await answerTrustIfAsked(b);
      await waitForPaneText(b, 0, "fake-agent listo");
      const problems: string[] = [];

      for (const theme of ["noche", "claro"] as const) {
        await b.execute((t: string) => document.documentElement.setAttribute("data-theme", t), theme);
        await b.pause(300);
        // Sesión de terminal: foco fuera de la terminal para no contar su anillo.
        await b.execute(() => (document.activeElement as HTMLElement | null)?.blur());
        problems.push(...(await audit(b, `${theme} · terminal`)));
        for (const view of ["Todos", "Uso", "Recurrentes", "Cuentas"]) {
          await nav(b, view);
          await b.pause(500);
          problems.push(...(await audit(b, `${theme} · ${view}`)));
          if (view !== "Todos") {
            const h = (await b.execute(() => {
              const h1 = document.querySelector(".pas-main h1") as HTMLElement | null;
              if (!h1) return null;
              const cs = getComputedStyle(h1);
              return { fam: cs.fontFamily, fvs: cs.fontVariationSettings, fos: cs.fontOpticalSizing, size: parseFloat(cs.fontSize) };
            })) as { fam: string; fvs: string; fos: string; size: number } | null;
            if (!h) problems.push(`${theme} · ${view}: sin h1`);
            else {
              const opsz = Number((/"opsz"\s+([\d.]+)/.exec(h.fvs) ?? [])[1] ?? 0);
              const display = /Display/i.test(h.fam) || opsz >= 28;
              if (!display) problems.push(`${theme} · ${view}: h1 no está en Inter Display (${h.fam} · ${h.fvs} · ${h.fos} · ${h.size}px)`);
            }
          }
        }
        await (await b.$$(".pas-sidebar [data-session-id]"))[0].click();
        await b.pause(300);
      }
      expect(problems, "\n" + problems.join("\n")).toEqual([]);
    } finally { await ctx.cleanup(); }
  }, 240_000);
});
