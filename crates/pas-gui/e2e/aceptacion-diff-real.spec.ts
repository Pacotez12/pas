import { describe, expect, it } from "vitest";
import { abrirChat, desplegarTurno } from "./_chat-linear-comun";
import { E2EContext, readTextContent } from "./helpers";

describe("diff real en la fila de herramienta", () => {
  it("cuenta una edición de una línea, aunque el archivo tenga 50", async () => {
    const ctx = new E2EContext();
    try {
      const oldText = Array.from({ length: 50 }, (_, i) => `línea ${i + 1}`).join("\n") + "\n";
      const newText = oldText.replace("línea 27", "línea modificada");
      const b = await abrirChat(ctx, [{ type: "diff", path: "archivo.txt", old_text: oldText, new_text: newText }]);
      await desplegarTurno(b);
      await b.waitUntil(async () => (await readTextContent(b, ".pas-chat-feed")).includes("archivo.txt"), { timeout: 15_000 });
      const feed = await readTextContent(b, ".pas-chat-feed");
      expect(feed).toContain("+1");
      expect(feed).toContain("−1");
      expect(feed).not.toContain("+50");
      expect(feed).not.toContain("−50");
    } finally { await ctx.cleanup(); }
  });

  it("muestra Revisado por agy cuando el tool_call trae autoReview aprobado", async () => {
    const ctx = new E2EContext();
    try {
      const b = await abrirChat(ctx, [{ type: "tool", title: "Ejecutó una herramienta", meta: { antigravity: { autoReview: { decision: "approved" } } } }]);
      await desplegarTurno(b);
      await b.waitUntil(async () => (await readTextContent(b, ".pas-chat-feed")).includes("Revisado por agy"), { timeout: 15_000 });
      expect(await readTextContent(b, ".pas-chat-feed")).toContain("Revisado por agy");
    } finally { await ctx.cleanup(); }
  });
});
