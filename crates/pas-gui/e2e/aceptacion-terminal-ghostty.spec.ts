// Aceptación 2026-12-07: terminal nivel Ghostty. Escrita por el orquestador; no se cambia para que pase.
//
// Contrato de interfaz:
//  - Sin configuración, la terminal deja un margen interno de 14 px a cada lado.
//  - En una ventana de 960 px, la cabecera de la sesión no se desborda: nada queda cortado a la derecha.
//  - Al cambiar el tamaño de la ventana, la sesión recibe el tamaño nuevo de la terminal (el agente
//    ve las mismas columnas que la grilla).
import { describe, expect, it } from "vitest";
import { E2EContext, addProjectViaUi, answerTrustIfAsked, openFakeAgentSessionViaUi, waitForPaneText } from "./helpers";

describe("Terminal nivel Ghostty", () => {
  it("letra, margen, cabecera angosta y tamaño sincronizado", async () => {
    const ctx = new E2EContext();
    try {
      const repo = ctx.createGitRepo("ghostty");
      await ctx.startPasd();
      const b = await ctx.openApp();
      await b.setWindowSize(1600, 1000);
      await addProjectViaUi(b, repo);
      await openFakeAgentSessionViaUi(b, {
        command: "/bin/sh -c 'while true; do c=$(stty size </dev/tty | cut -d\" \" -f2); printf \"COLS=%s\\n\" $c; printf \"%${c}s\\n\" \"\" | tr \" \" \"#\"; sleep 1; done'",
      });
      await answerTrustIfAsked(b);
      await waitForPaneText(b, 0, "COLS=");

      // La letra (IBM Plex Mono) la cubre src/state/terminalOptions.test.ts: xterm la dibuja en canvas y no queda en el DOM.
      const pad = await b.execute(() => {
        const el = document.querySelector(".pas-terminal-host") as HTMLElement | null;
        if (!el) return null;
        const cs = getComputedStyle(el);
        return { l: cs.paddingLeft, r: cs.paddingRight };
      });
      expect(pad).toEqual({ l: "14px", r: "14px" });

      await b.setWindowSize(960, 900);
      await b.pause(800);
      const overflow = await b.execute(() => {
        const h = document.querySelector(".pas-pane-header") as HTMLElement | null;
        if (!h) return "sin cabecera";
        if (h.scrollWidth > h.clientWidth + 1) return `scrollWidth ${h.scrollWidth} > clientWidth ${h.clientWidth}`;
        const hr = h.getBoundingClientRect();
        const cut = [...h.querySelectorAll("button, a, [role=button]")]
          .map((e) => e as HTMLElement)
          .filter((e) => e.offsetParent !== null)
          .filter((e) => e.getBoundingClientRect().right > hr.right + 1)
          .map((e) => e.textContent?.trim() || e.getAttribute("aria-label") || e.className);
        return cut.length ? `cortados: ${cut.join(", ")}` : "";
      });
      expect(overflow).toBe("");

      // La sesión ve las mismas columnas que la grilla: una línea de exactamente COLS "#" entra en una
      // sola fila. Si la sesión creyera tener más columnas que la grilla, la línea se partiría.
      const antes = (await waitForPaneText(b, 0, "COLS=")).match(/COLS=(\d+)/g) ?? [];
      await b.waitUntil(async () => {
        const txt = await waitForPaneText(b, 0, "COLS=");
        const all = [...txt.matchAll(/COLS=(\d+)/g)].map((m) => Number(m[1]));
        return all.length > 0 && all[all.length - 1] < Number(antes[0]?.slice(5) ?? 0);
      }, { timeout: 10_000, timeoutMsg: "la sesión no recibió el tamaño más chico" });
      await b.pause(1_500);
      const txt = await waitForPaneText(b, 0, "COLS=");
      const lines = txt.split("\n").map((l) => l.trimEnd());
      const last = lines.map((l, i) => [l, i] as const).filter(([l]) => /^COLS=\d+$/.test(l)).pop();
      expect(last).toBeTruthy();
      const cols = Number(last![0].slice(5));
      const next = lines[last![1] + 1] ?? "";
      const after = lines[last![1] + 2] ?? "";
      expect(next).toBe("#".repeat(cols));
      expect(after.startsWith("#")).toBe(false);
    } finally {
      await ctx.cleanup();
    }
  }, 180_000);
});
