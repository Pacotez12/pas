// Aceptación 2026-12-08: hilo del chat con las reglas Linear (mockup 2026-12-08-chat-linear.html, aprobado por el usuario).
// Escrita por el orquestador; no se cambia para que pase.
//  - El hilo es una columna centrada de hasta 760 px (con margen 780).
//  - Sin tarjeta "Turno N".
//  - Lecturas completadas se pliegan en un renglón con aria-expanded="false"; al abrirlo aparecen.
//  - Archivo editado: una fila fina (≤ 36 px) con ruta, +N y −M.
//  - Comando que falla: fila fina con "falló".
//  - El hilo respeta el orden en que pasaron las cosas: texto, pasos, archivo, comando, texto, fin del turno.
//  - Cada archivo editado aparece en una sola fila.
//  - Al terminar, el proceso se pliega bajo "Trabajó durante X" (2026-12-27); al desplegarlo queda arriba de todo.
//  - Fin del turno: un renglón con los archivos y un control "Ver cambios" (aria-expanded pasa a "true" al tocarlo).
//  - Permiso dentro del hilo: "Permitir una vez", "En esta sesión", "Rechazar"; solo el primero con fondo de acento,
//    "Rechazar" sin fondo.
import { describe, expect, it } from "vitest";
import { E2EContext } from "./helpers";
import { abrirChat, boton, centroPanel, desplegarTurno, rectDeTexto } from "./_chat-linear-comun";

const HILO = [
  { type: "text", text: "Listo el plan. Voy a tocar un archivo." },
  { type: "tool", title: "Read lib/leer_uno.dart", name: "read", status: "completed" },
  { type: "tool", title: "Read lib/leer_dos.dart", name: "read", status: "completed" },
  { type: "diff", path: "lib/resumen_mensual.dart", old_text: "a\nb\n", new_text: "a\nc\nd\n" },
  { type: "tool", title: "flutter test test/resumen_test.dart", name: "execute", status: "failed" },
  { type: "text", text: "Quedó listo el orden por gasto." },
];

describe("Chat Linear · hilo", () => {
  it("columna, filas finas, pasos plegados y fin de turno", async () => {
    const ctx = new E2EContext();
    try {
      const b = await abrirChat(ctx, HILO);
      await b.waitUntil(async () => (await rectDeTexto(b, "Quedó listo el orden por gasto.")) !== null, { timeout: 20_000, timeoutMsg: "no llegó el final del turno" });
      await desplegarTurno(b);

      // Columna centrada.
      const user = await rectDeTexto(b, "Ordená las categorías");
      const asis = await rectDeTexto(b, "Listo el plan. Voy a tocar un archivo.");
      expect(user && asis).toBeTruthy();
      const ancho = user!.r - asis!.l;
      expect(ancho, `la columna mide ${ancho}px`).toBeLessThanOrEqual(780);
      const centro = await centroPanel(b);
      expect(Math.abs((user!.r + asis!.l) / 2 - centro), "la columna no está centrada").toBeLessThanOrEqual(8);

      // Orden cronológico.
      const top = async (t: string) => (await rectDeTexto(b, t))?.t ?? -1;
      const orden = [await top("Trabajó durante"), await top("Listo el plan."), await top("Leyó"), await top("resumen_mensual.dart"), await top("flutter test"), await top("Quedó listo el orden"), await top("1 archivo")];
      for (let i = 1; i < orden.length; i++) expect(orden[i], `fuera de orden: ${JSON.stringify(orden)}`).toBeGreaterThan(orden[i - 1]);
      // Una sola fila por archivo.
      const filasArchivo = (await b.execute(() => {
        const pane = document.querySelector(".pas-chat-pane")!;
        return Array.from(pane.querySelectorAll("*")).filter((el) => (el.textContent ?? "").includes("resumen_mensual.dart") && el.getBoundingClientRect().height > 0 && !Array.from(el.children).some((c) => (c.textContent ?? "").includes("resumen_mensual.dart"))).length;
      })) as number;
      expect(filasArchivo, "el archivo aparece repetido").toBe(1);

      // Sin "Turno N".
      const texto = (await b.execute(() => document.querySelector(".pas-chat-pane")!.textContent ?? "")) as string;
      expect(texto).not.toMatch(/Turno \d/);

      // Lecturas plegadas.
      expect(await rectDeTexto(b, "lib/leer_uno.dart"), "las lecturas tienen que arrancar plegadas").toBeNull();
      const plegado = await b.$$(".pas-chat-pane [aria-expanded='false']");
      let abrio = false;
      for (const el of plegado) {
        if (!(await el.isDisplayed())) continue;
        const t = (await b.execute((e: HTMLElement) => e.textContent ?? "", el)) as string;
        if (!/2/.test(t) || /Ver cambios/.test(t)) continue;
        await el.click();
        abrio = true;
        break;
      }
      expect(abrio, "no hay renglón plegado con la cuenta de pasos").toBe(true);
      await b.waitUntil(async () => (await rectDeTexto(b, "lib/leer_uno.dart")) !== null, { timeout: 3_000, timeoutMsg: "al abrir el renglón no aparecen las lecturas" });

      // Fila de archivo.
      const fila = (await b.execute(() => {
        const pane = document.querySelector(".pas-chat-pane")!;
        let best: Element | null = null;
        for (const el of Array.from(pane.querySelectorAll("*"))) {
          const t = el.textContent ?? "";
          if (t.includes("resumen_mensual.dart") && /\+\d/.test(t) && /[−-]\d/.test(t) && el.getBoundingClientRect().height > 0) {
            if (!best || best.contains(el)) best = el;
          }
        }
        return best ? best.getBoundingClientRect().height : -1;
      })) as number;
      expect(fila, "falta la fila con ruta, +N y −M").toBeGreaterThan(0);
      expect(fila).toBeLessThanOrEqual(36);

      // Comando que falló.
      const fallo = (await b.execute(() => {
        const pane = document.querySelector(".pas-chat-pane")!;
        let best: Element | null = null;
        for (const el of Array.from(pane.querySelectorAll("*"))) {
          const t = el.textContent ?? "";
          if (t.includes("flutter test") && t.includes("falló") && el.getBoundingClientRect().height > 0) {
            if (!best || best.contains(el)) best = el;
          }
        }
        return best ? best.getBoundingClientRect().height : -1;
      })) as number;
      // Filas de archivo y de comando con el mismo ancho (el de la columna).
      const anchoDe = async (t: string) => (await b.execute((x: string) => {
        const pane = document.querySelector(".pas-chat-pane")!;
        const hojas = Array.from(pane.querySelectorAll("*")).filter((el) => (el.textContent ?? "").includes(x) && el.getBoundingClientRect().height > 0 && el.getBoundingClientRect().height <= 36);
        const fila = hojas.sort((a, c) => c.getBoundingClientRect().width - a.getBoundingClientRect().width)[0];
        return fila ? Math.round(fila.getBoundingClientRect().width) : -1;
      }, t)) as number;
      const aArch = await anchoDe("resumen_mensual.dart");
      const aCmd = await anchoDe("flutter test");
      expect(Math.abs(aArch - aCmd), `fila de archivo ${aArch}px y de comando ${aCmd}px`).toBeLessThanOrEqual(2);
      expect(fallo, "falta la fila del comando con 'falló'").toBeGreaterThan(0);
      expect(fallo).toBeLessThanOrEqual(36);

      // Ver cambios.
      const ver = await boton(b, "Ver cambios");
      expect(ver, "falta 'Ver cambios' al final del turno").toBeTruthy();
      expect(await ver!.getAttribute("aria-expanded")).toBe("false");
      await ver!.click();
      await b.waitUntil(async () => (await ver!.getAttribute("aria-expanded")) === "true", { timeout: 3_000, timeoutMsg: "'Ver cambios' no abre los cambios" });
    } finally {
      await ctx.cleanup();
    }
  });

  it("permiso dentro del hilo con un solo botón de acento", async () => {
    const ctx = new E2EContext();
    try {
      const b = await abrirChat(ctx, [
        { type: "text", text: "Necesito compilar." },
        { type: "permission", title: "flutter build apk --debug", name: "execute" },
        { type: "text", text: "Compilado." },
      ]);
      await b.waitUntil(async () => (await boton(b, "Permitir una vez")) !== null, { timeout: 20_000, timeoutMsg: "no apareció 'Permitir una vez'" });
      const fondo = async (n: string) => {
        const el = await boton(b, n);
        expect(el, `falta el botón ${n}`).toBeTruthy();
        return (await b.execute((e: HTMLElement) => getComputedStyle(e).backgroundColor, el!)) as string;
      };
      const pri = await fondo("Permitir una vez");
      const sec = await fondo("En esta sesión");
      const rec = await fondo("Rechazar");
      expect(pri).not.toBe(sec);
      expect(rec).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
      // El pedido vive en la columna del hilo, no a todo el ancho.
      const p = await rectDeTexto(b, "flutter build apk --debug");
      expect(p!.r - p!.l, "el pedido ocupa más que la columna").toBeLessThanOrEqual(780);
      await (await boton(b, "Permitir una vez"))!.click();
      await b.waitUntil(async () => (await rectDeTexto(b, "Compilado.")) !== null, { timeout: 10_000, timeoutMsg: "permitir no siguió el turno" });
    } finally {
      await ctx.cleanup();
    }
  });
});
