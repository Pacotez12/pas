// Aceptación 2026-12-08 (reporte del usuario 23:45, captura 1: "el sidebar se ve raro"). Escrita por el orquestador; no se cambia para que pase.
// Contrato:
//  1. El contador "Sesiones · N" cuenta TODAS las filas de sesión que muestra la barra lateral (también las interrumpidas).
//     En la captura decía "Sesiones · 0" con dos sesiones en pantalla.
//  2. Fila activa legible: título y subtítulo con contraste ≥ 4.5:1 contra el fondo real de la fila (la captura tenía
//     texto blanco sobre azul claro). Lo mismo para la fila elegida de la paleta Ctrl+K.
//  3. Tamaños mínimos: título de fila ≥ 13 px, subtítulo ≥ 11 px, logo/ícono de agente de la fila ≥ 14 px de lado.
//  4. Una sesión interrumpida no muestra nada girando: ningún elemento animado (animation-name distinto de none
//     con iteraciones infinitas) dentro de su fila.
//  5. El subtítulo de la fila no queda recortado a menos de 6 caracteres visibles a 1600 px (en la captura: "Chat · Interru…").
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, readTextContent, waitForPaneText } from "./helpers";

type B = WebdriverIO.Browser;

// Contraste WCAG del texto de cada selector contra el fondo efectivo (componiendo fondos semitransparentes hacia arriba).
const contrast = (b: B, rowSel: string, textSels: string[]) =>
  b.execute((rowSel: string, textSels: string[]) => {
    const parse = (c: string) => { const m = c.match(/[\d.]+/g)!.map(Number); return { r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1 }; };
    const bgOf = (el: Element | null) => {
      const layers: { r: number; g: number; b: number; a: number }[] = [];
      for (let e = el; e; e = e.parentElement) {
        const c = parse(getComputedStyle(e).backgroundColor);
        if (c.a > 0) layers.push(c);
        if (c.a >= 1) break;
      }
      let acc = { r: 0, g: 0, b: 0 };
      for (const l of layers.reverse()) acc = { r: l.r * l.a + acc.r * (1 - l.a), g: l.g * l.a + acc.g * (1 - l.a), b: l.b * l.a + acc.b * (1 - l.a) };
      return acc;
    };
    const lum = (c: { r: number; g: number; b: number }) => {
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
    };
    const row = document.querySelector(rowSel);
    if (!row) return [`no está ${rowSel}`];
    const out: string[] = [];
    for (const s of textSels) {
      const t = row.querySelector(s) as HTMLElement | null;
      if (!t || !t.textContent?.trim()) continue;
      const fg = parse(getComputedStyle(t).color);
      const bg = bgOf(t);
      const fgc = { r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a) };
      const [l1, l2] = [lum(fgc), lum(bg)].sort((x, y) => y - x);
      const ratio = (l1 + 0.05) / (l2 + 0.05);
      if (ratio < 4.5) out.push(`${rowSel} ${s}: contraste ${ratio.toFixed(2)} < 4.5`);
    }
    return out;
  }, rowSel, textSels) as Promise<string[]>;

describe("Reporte 23:45: barra lateral", () => {
  it("contador real, fila activa legible, tamaños, sin ruedita en interrumpidas", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("reinicio");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1600, 1000);
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b, { command: "/bin/sh -c 'echo historial-uno; echo historial-dos; exec sleep 120'" });
      await answerTrustIfAsked(b);
      await waitForPaneText(b, 0, "historial-dos");
      await b.pause(6_000);
      await ctx.killPasd();
      await ctx.startPasd();
      await b.waitUntil(async () => (await readTextContent(b, ".pas-sidebar")).includes("Interrumpidas"), { timeout: 20_000, timeoutMsg: "no aparece Interrumpidas" });
      await b.pause(500);
      const problems: string[] = [];

      // 1. Contador.
      const count = (await b.execute(() => {
        const rows = new Set(Array.from(document.querySelectorAll(".pas-sidebar [data-session-id]")).map((e) => e.getAttribute("data-session-id")));
        const m = (document.querySelector(".pas-sidebar")!.textContent ?? "").match(/Sesiones · (\d+)/);
        return { rows: rows.size, shown: m ? Number(m[1]) : -1 };
      })) as { rows: number; shown: number };
      if (count.shown !== count.rows) problems.push(`contador dice ${count.shown} con ${count.rows} filas`);

      // Abrir la interrumpida para que sea la fila activa.
      await b.$(".pas-sidebar [data-session-id]").click();
      await b.pause(400);

      // 2. Contraste de la fila activa.
      problems.push(...(await contrast(b, ".pas-sidebar .pas-ses.is-active", [".pas-st-title", ".pas-st-sub", ".pas-ses-meta"])));

      // 3, 4, 5. Tamaños, animaciones, subtítulo.
      problems.push(...((await b.execute(() => {
        const out: string[] = [];
        for (const row of Array.from(document.querySelectorAll(".pas-sidebar .pas-ses")) as HTMLElement[]) {
          if (row.getBoundingClientRect().width === 0) continue;
          const title = row.querySelector(".pas-st-title") as HTMLElement | null;
          const sub = row.querySelector(".pas-st-sub, .pas-ses-meta") as HTMLElement | null;
          if (title && parseFloat(getComputedStyle(title).fontSize) < 13) out.push(`título de fila ${getComputedStyle(title).fontSize} < 13px`);
          if (sub && parseFloat(getComputedStyle(sub).fontSize) < 11) out.push(`subtítulo de fila ${getComputedStyle(sub).fontSize} < 11px`);
          const logo = row.querySelector("img, [data-testid='agent-logo']") as HTMLElement | null;
          if (logo) { const r = logo.getBoundingClientRect(); if (Math.min(r.width, r.height) < 14) out.push(`logo de agente ${r.width}x${r.height} < 14px`); }
          if (row.classList.contains("is-interrupted")) {
            for (const el of [row, ...Array.from(row.querySelectorAll("*"))] as HTMLElement[]) {
              const cs = getComputedStyle(el);
              if (cs.animationName !== "none" && cs.animationIterationCount === "infinite") out.push(`algo gira en la fila interrumpida (${el.tagName.toLowerCase()}.${el.className?.toString().slice(0, 30)})`);
            }
          }
          if (sub && sub.scrollWidth > sub.clientWidth + 1) {
            // texto visible aproximado: ancho visible / ancho medio de carácter
            const avg = sub.scrollWidth / Math.max(1, (sub.textContent ?? "").length);
            if (sub.clientWidth / avg < 6) out.push(`subtítulo recortado a menos de 6 caracteres: "${sub.textContent}"`);
          }
        }
        return out;
      })) as string[]));

      // 2b. Paleta: fila elegida legible.
      await b.keys(["Control", "k"]);
      await b.$(".pas-pal").waitForDisplayed({ timeout: 5_000 });
      await b.pause(300);
      const sel = (await b.execute(() => {
        const el = document.querySelector(".pas-pal [aria-selected='true'], .pas-pal .is-selected, .pas-pal .is-active");
        if (!el) return "";
        el.setAttribute("data-e2e-sel", "1");
        return "ok";
      })) as string;
      if (!sel) problems.push("paleta: no encuentro la fila elegida ([aria-selected=true])");
      else problems.push(...(await contrast(b, ".pas-pal [data-e2e-sel]", ["span", "strong", "div"])));
      await b.keys("Escape");

      expect(problems, problems.join("\n")).toEqual([]);
    } finally { await ctx.cleanup(); }
  });
});
