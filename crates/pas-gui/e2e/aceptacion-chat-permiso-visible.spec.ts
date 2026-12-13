// Aceptación 2026-12-13 (QA visual): un pedido de permiso al final de una respuesta larga tiene que quedar
// entero a la vista, con sus botones, aunque el contenido crezca después del primer render.
import { describe, expect, it } from "vitest";
import { E2EContext } from "./helpers";
import { abrirChat } from "./_chat-linear-comun";

describe("Chat · permiso visible", () => {
  it("el hilo baja hasta mostrar el permiso completo, también al agrandar la ventana", async () => {
    const ctx = new E2EContext();
    try {
      const b = await abrirChat(ctx, [
        { type: "text", text: "Uno\n\ndos\n\ntres\n\ncuatro\n\ncinco\n\nseis\n\nsiete\n\nocho\n\nnueve\n\ndiez\n\nonce\n\ndoce" },
        { type: "tool", title: "Leer a", name: "Read", status: "completed" },
        { type: "diff", path: "lib/a.dart", old_text: "a\n", new_text: "b\n" },
        { type: "text", text: "Listo." },
        { type: "permission", title: "Ejecutar flutter test", name: "Bash", detail: "flutter test" },
      ]);
      await b.$(".pas-chat-perm").waitForDisplayed({ timeout: 15_000 });
      for (const [w, h] of [[1280, 800], [1440, 900]]) {
        await b.setWindowSize(w, h);
        await b.pause(1_200);
        const r = (await b.execute(() => {
          const f = document.querySelector(".pas-chat-feed")!.getBoundingClientRect();
          const p = document.querySelector(".pas-chat-perm:not(.is-resolved)")!.getBoundingClientRect();
          const btn = document.querySelector(".pas-chat-perm-actions .pas-btn")!.getBoundingClientRect();
          return { fb: f.bottom, pb: p.bottom, bb: btn.bottom };
        })) as { fb: number; pb: number; bb: number };
        expect(r.pb, `${w}px: el permiso queda cortado`).toBeLessThanOrEqual(r.fb + 1);
        expect(r.bb, `${w}px: los botones del permiso no se ven`).toBeLessThanOrEqual(r.fb + 1);
      }
    } finally {
      await ctx.cleanup();
    }
  }, 120_000);
});
