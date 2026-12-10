// Aceptación 2026-12-08: compositor y cabecera del chat con las reglas Linear (mockup 2026-12-08-chat-linear.html, aprobado).
// Escrita por el orquestador; no se cambia para que pase.
//  - Compositor centrado, hasta 760 px (margen 780).
//  - Enviar: botón solo ícono (aria-label "Enviar", ≤ 32 × 32, sin texto visible).
//  - "Más opciones de envío": botón solo ícono (reloj) a la izquierda de Enviar, a ≤ 12 px; su menú tiene "Enviar a…" y
//    "En 30 minutos". Ya no hay botón ancho "Enviar" con flecha pegada.
//  - Mientras el agente trabaja: botón "Detener" solo ícono en el lugar de Enviar.
//  - Chips de modelo y modo sin borde.
//  - Cabecera: "Cambios" muestra la cantidad de archivos cambiados; el menú "Más acciones" tiene
//    "Dividir a la derecha", "Dividir abajo", "Renombrar" y "Cerrar sesión"; "Dividir a la derecha" abre un segundo panel.
import { describe, expect, it } from "vitest";
import { E2EContext } from "./helpers";
import { abrirChat, boton, centroPanel } from "./_chat-linear-comun";

describe("Chat Linear · compositor y cabecera", () => {
  it("compositor, enviar, detener y chips", async () => {
    const ctx = new E2EContext();
    try {
      const b = await abrirChat(ctx, [
        { type: "text", text: "Arranco." },
        { type: "sleep", ms: 4000 },
        { type: "diff", path: "lib/a.dart", old_text: "a\n", new_text: "b\n" },
        { type: "text", text: "Fin." },
      ]);
      // Mientras trabaja.
      await b.waitUntil(async () => (await boton(b, "Detener")) !== null, { timeout: 10_000, timeoutMsg: "falta 'Detener' mientras trabaja" });
      const det = (await boton(b, "Detener"))!;
      const ds = await det.getSize();
      expect(ds.width).toBeLessThanOrEqual(32);
      expect(ds.height).toBeLessThanOrEqual(32);
      expect(((await b.execute((e: HTMLElement) => e.textContent ?? "", det)) as string).trim()).toBe("");

      await b.waitUntil(async () => (await boton(b, "Enviar")) !== null, { timeout: 15_000, timeoutMsg: "no volvió 'Enviar' al terminar" });
      const env = (await boton(b, "Enviar"))!;
      const es = await env.getSize();
      expect(es.width).toBeLessThanOrEqual(32);
      expect(es.height).toBeLessThanOrEqual(32);
      expect(((await b.execute((e: HTMLElement) => e.textContent ?? "", env)) as string).trim(), "Enviar no lleva texto").toBe("");

      // Compositor centrado.
      const comp = (await b.execute(() => {
        const ta = document.querySelector(".pas-chat-ta")!;
        let el: Element | null = ta;
        // sube hasta el contenedor que también contiene el botón Enviar
        while (el && !el.querySelector('[aria-label="Enviar"]')) el = el.parentElement;
        const r = el!.getBoundingClientRect();
        return { l: r.left, r: r.right };
      })) as { l: number; r: number };
      expect(comp.r - comp.l, "el compositor es más ancho que la columna").toBeLessThanOrEqual(780);
      expect(Math.abs((comp.l + comp.r) / 2 - (await centroPanel(b)))).toBeLessThanOrEqual(8);

      // Más opciones de envío.
      const mas = await boton(b, "Más opciones de envío");
      expect(mas, "falta 'Más opciones de envío'").toBeTruthy();
      const ms = await mas!.getSize();
      expect(ms.width).toBeLessThanOrEqual(32);
      const ml = await mas!.getLocation();
      const el = await env.getLocation();
      expect(ml.x).toBeLessThan(el.x);
      expect(el.x - (ml.x + ms.width)).toBeLessThanOrEqual(12);
      await mas!.click();
      const items = (await b.execute(() => Array.from(document.querySelectorAll('[role="menu"] [role="menuitem"]')).map((e) => (e.textContent ?? "").trim()))) as string[];
      expect(items.some((t) => t.includes("Enviar a…"))).toBe(true);
      expect(items.some((t) => t.includes("En 30 minutos"))).toBe(true);
      await b.keys(["Escape"]);

      // Chips sin borde.
      for (const id of ["chat-model-chip", "chat-mode-chip"]) {
        const bw = (await b.execute((s: string) => getComputedStyle(document.querySelector(s)!).borderTopWidth, `[data-testid="${id}"]`)) as string;
        expect(bw, `${id} tiene borde`).toBe("0px");
      }
    } finally {
      await ctx.cleanup();
    }
  });

  it("cabecera: Cambios con cantidad y menú Más acciones", async () => {
    const ctx = new E2EContext();
    try {
      const b = await abrirChat(ctx, [
        { type: "diff", path: "lib/a.dart", old_text: "a\n", new_text: "b\n", write_disk: true },
        { type: "text", text: "Fin." },
      ]);
      await b.waitUntil(async () => {
        const t = (await b.execute(() => document.querySelector('[aria-label="Cambios"]')?.textContent ?? "")) as string;
        return /Cambios\s*1/.test(t);
      }, { timeout: 20_000, timeoutMsg: "'Cambios' no muestra la cantidad" });

      await b.$('.pas-chat-pane [aria-label="Más acciones"]').click(); // 2026-12-08: las filas de la barra también tienen "Más acciones"
      const items = (await b.execute(() => Array.from(document.querySelectorAll('[role="menu"] [role="menuitem"]')).map((e) => (e.textContent ?? "").trim()))) as string[];
      for (const n of ["Dividir a la derecha", "Dividir abajo", "Renombrar", "Cerrar sesión"]) {
        expect(items.some((t) => t.startsWith(n)), `falta '${n}' en Más acciones`).toBe(true);
      }
      const antes = (await b.$$(".pas-pane")).length;
      for (const it of await b.$$('[role="menu"] [role="menuitem"]')) {
        if (((await b.execute((e: HTMLElement) => e.textContent ?? "", it)) as string).trim().startsWith("Dividir a la derecha")) { await it.click(); break; }
      }
      // Dividir abre el diálogo de nueva sesión para el panel nuevo (comportamiento existente) o directamente otro panel.
      await b.waitUntil(async () => (await b.$$(".pas-pane")).length > antes || (await b.$(".pas-dialog-card").isDisplayed().catch(() => false)), { timeout: 10_000, timeoutMsg: "'Dividir a la derecha' no hizo nada" });
    } finally {
      await ctx.cleanup();
    }
  });
});
