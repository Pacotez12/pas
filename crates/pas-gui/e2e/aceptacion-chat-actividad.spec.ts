// Aceptación 2026-12-27: mientras el agente trabaja el chat lo dice, muestra su razonamiento y no da el turno por terminado.
import path from "node:path";
import { describe, expect, it } from "vitest";
import { E2EContext } from "./helpers";
import { abrirChat, rectDeTexto } from "./_chat-linear-comun";

const SHOTS = process.env.PAS_E2E_SHOTS;

describe("Chat · actividad del turno", () => {
  it("razonamiento, Pensando/Trabajando, permiso legible y contador", async () => {
    const ctx = new E2EContext();
    try {
      const b = await abrirChat(ctx, [
        { type: "thought", text: "Primero miro la fecha del equipo." },
        { type: "sleep", ms: 4000 },
        { type: "permission", title: "sleep 3; date", name: "run_command", detail: { CommandLine: "sleep 3; date", WaitMsBeforeAsync: 6000, toolSummary: "Ver la fecha" } },
        { type: "sleep", ms: 4000 },
        { type: "text", text: "Listo, es domingo." },
      ]);
      const shot = async (n: string) => { if (SHOTS) await b.saveScreenshot(path.join(SHOTS, `actividad-${n}.png`)); };
      const texto = (sel: string) => b.execute((s: string) => document.querySelector(s)?.textContent ?? "", sel) as Promise<string>;
      const sigue = '[data-testid="chat-working"]';

      await b.waitUntil(async () => (await texto(sigue)).includes("Pensando…"), { timeout: 10_000, timeoutMsg: "no dice Pensando…" });
      expect(await rectDeTexto(b, "Primero miro la fecha"), "el razonamiento no se ve mientras llega").not.toBeNull();
      expect(await rectDeTexto(b, "Terminó")).toBeNull();
      await b.setWindowSize(760, 800);
      await b.pause(300);
      const caja = (await b.execute((s: string) => {
        const f = document.querySelector(".pas-chat-feed")!;
        const r = document.querySelector(s)!.getBoundingClientRect();
        return { dentro: r.bottom <= f.getBoundingClientRect().bottom + 1, desborda: f.scrollWidth > f.clientWidth + 1 };
      }, sigue)) as { dentro: boolean; desborda: boolean };
      expect(caja).toEqual({ dentro: true, desborda: false });
      await shot("pensando");
      await b.setWindowSize(1280, 800);

      await b.$(".pas-chat-perm-actions").waitForDisplayed({ timeout: 10_000 });
      expect(await texto(".pas-chat-perm-title")).toBe("Ver la fecha");
      expect(await texto(".pas-perm-command")).toBe("sleep 3; date");
      expect(await b.$(sigue).isExisting(), "esperando permiso no está trabajando").toBe(false);
      await shot("permiso");
      await b.$(".pas-chat-perm-actions .pas-btn").click();
      await b.$(sigue).waitForDisplayed({ timeout: 3_000, timeoutMsg: "después de aprobar no se ve que sigue" });
      await b.waitUntil(async () => (await b.$(".pas-sb-status[role=status]").getAttribute("aria-label")) === "1 trabajando", { timeout: 2_000, timeoutMsg: "la barra no cuenta la sesión que trabaja" });

      await b.waitUntil(async () => (await rectDeTexto(b, "Listo, es domingo.")) !== null, { timeout: 10_000 });
      await b.$(sigue).waitForExist({ reverse: true, timeout: 3_000 });
      expect(await rectDeTexto(b, "Primero miro la fecha"), "el razonamiento queda plegado").toBeNull();
      expect(await b.$(".pas-chat-perm").isExisting(), "el permiso aprobado se repite al final").toBe(false);
      await shot("fin");
    } finally {
      await ctx.cleanup();
    }
  }, 120_000);
});
