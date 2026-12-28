// Aceptación 2026-12-27: Bandeja de pendientes (mockup docs/superpowers/mockups/2026-12-27-bandeja.html, aprobado por el usuario).
// Escrita por el orquestador; no se cambia para que pase.
import net from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { auditOverflow } from "./auditoria-desbordes";
import { E2EContext, FAKE_ACP_AGENT_BIN, addProjectViaUi } from "./helpers";

const SHOTS = process.env.PAS_E2E_SHOTS;
const t = (id: string) => `[data-testid="${id}"]`;

function rpc(socket: string, method: string, params: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socket); let buf = "";
    c.on("data", (d) => { buf += d.toString(); if (buf.includes("\n")) { c.end(); const r = JSON.parse(buf.split("\n")[0]); r.error ? reject(new Error(r.error.message)) : resolve(r.result); } });
    c.on("error", reject);
    c.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n");
  });
}

describe("Bandeja de pendientes", () => {
  it("agrupa, responde permisos, marca vistos, se maneja con teclado y no desborda", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("gastos-app");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1280, 800);
      await addProjectViaUi(b, repo);

      const txt = (sel: string) => b.execute((s: string) => document.querySelector(s)?.textContent ?? "", sel) as Promise<string>;
      const rows = () => b.execute((s: string) => Array.from(document.querySelectorAll<HTMLElement>(s)).map((e) => ({ id: e.dataset.sessionId, group: e.dataset.group, seen: e.dataset.seen, cur: e.getAttribute("aria-current") === "true" })), t("inbox-row")) as Promise<{ id: string; group: string; seen: string; cur: boolean }[]>;
      const shot = async (n: string) => { if (SHOTS) await b.saveScreenshot(path.join(SHOTS, `bandeja-${n}.png`)); };
      const create = (p: object) => rpc(ctx.socketPath, "session.create", { cwd: repo, ...p });

      // Vacía: sin número en la barra.
      expect(await b.$(t("nav-inbox-count")).isExisting(), "con 0 pendientes no va número").toBe(false);
      await b.$(t("nav-inbox")).click();
      await b.$(t("inbox-empty")).waitForDisplayed({ timeout: 5_000 });
      await shot("vacia");

      const largo = `flutter build apk --debug --dart-define=RUTA=${"carpeta/".repeat(20)}fin-del-comando`;
      const chat = async (title: string, script: object[]) => {
        const s = await create({ mode: "chat", command: [FAKE_ACP_AGENT_BIN], title, env: { FAKE_ACP_SCRIPT: JSON.stringify(script) } });
        for (let i = 0; i < 100; i++) {
          const me = (await rpc(ctx.socketPath, "session.list", {})).find((x: any) => x.id === s.id);
          if (me?.state.state === "idle") break;
          await b.pause(100);
        }
        await rpc(ctx.socketPath, "chat.prompt", { id: s.id, text: "dale" });
        return s.id as string;
      };
      const termino = await chat("Atajos de teclado en tabla", [{ type: "diff", path: "a.txt", old_text: "a\n", new_text: "b\nc\n" }, { type: "text", text: "Quedaron los atajos." }]);
      const fallo = (await create({ command: ["/bin/sh", "-c", "echo no compila; sleep 1; exit 3"], title: "Migrar índices de turnos con un título larguísimo que no entra en la fila" })).id as string;
      const permiso = await chat("Resumen mensual ordenado", [
        { type: "permission", id: "p1", title: largo, name: "run_command", detail: { CommandLine: largo, toolSummary: "Compilar el APK" } },
        { type: "sleep", ms: 20_000 },
      ]);

      await b.waitUntil(async () => (await rows()).length === 3, { timeout: 15_000, timeoutMsg: "no aparecen los tres ítems" });
      expect((await rows()).map((r) => [r.id, r.group, r.seen])).toEqual([[permiso, "waiting", "false"], [fallo, "failed", "false"], [termino, "finished", "false"]]);
      expect((await txt(t("nav-inbox-count"))).trim()).toBe("3");
      const fila = (id: string) => `${t("inbox-row")}[data-session-id="${id}"]`;
      expect(await txt(fila(fallo))).toContain("código 3");
      expect(await txt(fila(termino))).toContain("+2");

      // Permiso: comando entero en el detalle, sin acción de visto.
      await b.$(fila(permiso)).click();
      expect(await txt(t("inbox-detail"))).toContain("fin-del-comando");
      expect(await b.$(t("inbox-mark-seen")).isExisting()).toBe(false);
      await shot("permiso");

      // Sin desbordes, con y sin detalle.
      for (const w of [1920, 1280, 960, 760]) {
        await b.setWindowSize(w, 800);
        await b.pause(350);
        expect(await auditOverflow(b, t("inbox")), `desbordes a ${w}`).toEqual([]);
        await shot(String(w));
      }
      // Angosta: el detalle tapa la lista y se vuelve con el botón.
      if (!(await b.$(t("inbox-back")).isDisplayed())) await b.$(fila(permiso)).click();
      await b.$(t("inbox-back")).waitForDisplayed({ timeout: 3_000 });
      expect(await b.$(fila(fallo)).isDisplayed()).toBe(false);
      await b.$(t("inbox-back")).click();
      await b.$(fila(fallo)).waitForDisplayed({ timeout: 3_000 });
      expect(await auditOverflow(b, t("inbox")), "desbordes de la lista a 760").toEqual([]);
      await b.setWindowSize(1280, 800);

      // Teclado.
      await b.$(fila(permiso)).click();
      await b.keys(["e"]);
      await b.keys(["ArrowDown"]);
      await b.waitUntil(async () => (await rows()).find((r) => r.cur)?.id === fallo, { timeout: 3_000, timeoutMsg: "↓ no pasa al siguiente" });
      expect((await txt(t("nav-inbox-count"))).trim(), "E no marca un permiso como visto").toBe("3");
      await b.keys(["e"]);
      await b.waitUntil(async () => (await rows()).find((r) => r.id === fallo)?.seen === "true", { timeout: 3_000 });
      expect((await txt(t("nav-inbox-count"))).trim()).toBe("2");

      // Marcar todos no toca lo que espera.
      await b.$(t("inbox-mark-all")).click();
      await b.waitUntil(async () => (await txt(t("nav-inbox-count"))).trim() === "1", { timeout: 3_000 });

      // Todos manda a la Bandeja en vez de repetir los botones.
      await b.$(".pas-nav-item*=Todos").click();
      const responder = b.$(t("overview-answer-in-inbox"));
      await responder.waitForDisplayed({ timeout: 5_000 });
      expect(await txt(".pas-ov-cols")).not.toContain("Permitir una vez");
      await responder.click();
      await b.waitUntil(async () => (await rows()).find((r) => r.cur)?.id === permiso, { timeout: 5_000, timeoutMsg: "no abre la Bandeja con esa sesión" });

      // Responder saca el ítem.
      await b.$(`${t("inbox-detail")} .pas-chat-perm-actions .pas-btn`).click();
      await b.waitUntil(async () => !(await rows()).some((r) => r.id === permiso), { timeout: 5_000, timeoutMsg: "el permiso respondido no sale" });
      expect(await b.$(t("nav-inbox-count")).isExisting()).toBe(false);

      // Enter abre la sesión.
      await b.$(fila(termino)).click();
      await b.keys(["Enter"]);
      await b.$(t("inbox")).waitForExist({ reverse: true, timeout: 5_000 });
      await b.waitUntil(async () => (await txt(".pas-chat-pane")).includes("Quedaron los atajos."), { timeout: 5_000 });
    } finally {
      await ctx.cleanup();
    }
  }, 150_000);
});
