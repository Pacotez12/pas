// Aceptación 2026-12-07: rediseño etapa 3, Tarea 8 (animaciones 2, 7 y 11). Escrita por el orquestador; no se cambia para que pase.
//  2 Grupos de la barra: cuando una sesión cambia de grupo, las filas que se movieron se animan con FLIP (Element.animate con transform,
//    vía playFlip de state/motion.ts) y a los 400 ms todas las .pas-ses tienen transform none. El ícono de "te necesita" (state-icon waiting, desde 2026-12-08 en vez del punto) late
//    (animation-name distinto de none) y con html.pas-reduced-motion no late.
//  7 (Retirado 2026-12-08: el selector Estado · Proyecto pasó al menú "Agrupar sesiones", mockup barra-linear aprobado.)
// 11 Contadores de la barra de estado: al subir, el número nuevo entra con .is-roll-up (state rollDirection) y queda un solo .pas-sb-num por píldora.
// (Copiar, tarjeta de herramienta y switch se revisan en capturas: no hay forma estable de medirlos desde webdriver.)
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { E2EContext, PAS_CLI_BIN, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi } from "./helpers";

describe("Rediseño · etapa 3 · tarea 8", () => {
  it("barra: FLIP al cambiar de grupo, latido, selector y contadores", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("movbarra");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1400, 900);
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b);
      await answerTrustIfAsked(b);
      await openFakeAgentSessionViaUi(b);
      await answerTrustIfAsked(b);
      await b.waitUntil(async () => (await b.$$(".pas-sidebar .pas-ses")).length === 2, { timeout: 10_000, timeoutMsg: "no hay 2 filas" });
      await b.pause(1_500);

      // Espía de animate y de contadores antes del cambio de grupo.
      await b.execute(() => {
        const w = window as unknown as { __flips: number; __rolls: string[] };
        w.__flips = 0;
        w.__rolls = [];
        const orig = Element.prototype.animate;
        Element.prototype.animate = function (this: Element, kf: Keyframe[] | PropertyIndexedKeyframes | null, opts?: number | KeyframeAnimationOptions) {
          if (this.closest(".pas-sidebar") && JSON.stringify(kf ?? "").includes("translateY")) w.__flips++;
          return orig.call(this, kf, opts);
        };
        new MutationObserver((muts) => {
          for (const m of muts) for (const n of Array.from(m.addedNodes)) {
            if (n instanceof Element) for (const el of [n, ...Array.from(n.querySelectorAll(".pas-sb-num"))]) if (el.classList.contains("pas-sb-num")) w.__rolls.push(el.className);
          }
        }).observe(document.querySelector(".pas-status-bar")!, { childList: true, subtree: true });
      });

      // La fila de abajo pasa a "te necesita" y sube.
      const rows = await b.$$(".pas-sidebar .pas-ses");
      const lowerId = await rows[1].getAttribute("data-session-id");
      execFileSync(PAS_CLI_BIN, ["hook", "claude", "PermissionRequest"], {
        env: { ...process.env, PAS_SESSION_ID: lowerId, PAS_SOCKET: ctx.socketPath },
        input: "{}",
        stdio: ["pipe", "pipe", "pipe"],
      });
      await b.$(`.pas-sidebar .pas-ses[data-session-id="${lowerId}"] [data-testid='state-icon'][data-state='waiting']`).waitForExist({ timeout: 10_000 });
      await b.pause(450);
      const after = (await b.execute(() => {
        const w = window as unknown as { __flips: number; __rolls: string[] };
        return {
          flips: w.__flips,
          rolls: w.__rolls,
          transforms: Array.from(document.querySelectorAll(".pas-sidebar .pas-ses")).map((el) => getComputedStyle(el).transform),
          nums: Array.from(document.querySelectorAll(".pas-status-bar .pas-sb-pill")).map((p) => p.querySelectorAll(".pas-sb-num").length),
          pulse: getComputedStyle(document.querySelector(".pas-sidebar [data-testid='state-icon'][data-state='waiting']")!).animationName,
        };
      })) as { flips: number; rolls: string[]; transforms: string[]; nums: number[]; pulse: string };
      expect(after.flips, "las filas no se animaron con FLIP").toBeGreaterThanOrEqual(1);
      expect(after.transforms.every((t) => t === "none")).toBe(true);
      expect(after.rolls.some((c) => c.includes("is-roll-up")), "el contador no rodó hacia arriba").toBe(true);
      expect(after.nums.every((n) => n === 1)).toBe(true);
      expect(after.pulse).not.toBe("none");

      await b.execute(() => document.documentElement.classList.add("pas-reduced-motion"));
      await b.pause(50);
      expect(await b.execute(() => getComputedStyle(document.querySelector(".pas-sidebar [data-testid='state-icon'][data-state='waiting']")!).animationName)).toBe("none");
    } finally {
      await ctx.cleanup();
    }
  }, 180_000);
});
