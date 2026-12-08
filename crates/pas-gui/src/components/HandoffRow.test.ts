import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import type { AccountInfo, SessionInfo } from "../api/pas";
import { HandoffRow } from "./HandoffRow";

const baseSec = Math.floor(new Date(2026, 11, 7, 8, 29, 0).getTime() / 1000);
const baseMs = baseSec * 1000;

function makeSession(overrides: Partial<SessionInfo> & { id: string }): SessionInfo {
  return {
    title: "Implementá Ajustes Apariencia y temas según el mockup aprobado con tarjetas de vista previa",
    cwd: "/repo",
    command: ["/bin/sh", "-c", "echo trabajando; sleep 3; exit 0"],
    state: { state: "exited", code: 0 },
    created_at: baseSec,
    state_changed_at: baseMs + 530_000,
    project_id: null,
    account_id: "acc-ag",
    mode: "terminal",
    parent_id: "parent-1",
    ...overrides,
  };
}

const agyAccount: AccountInfo = {
  id: "acc-ag",
  agent: "agy",
  name: "Ag",
  config_dir: "/tmp/ag",
  owned: false,
  created_at: baseSec,
  hooks_installed: false,
  identity: null,
  color: "#6f9bff",
};

describe("HandoffRow", () => {
  it("renderiza data-testid, data-session-id, logo, agente, cuenta, pedido, estado terminado, hora y botón Abrir", () => {
    const html = renderToStaticMarkup(
      createElement(HandoffRow, {
        session: makeSession({ id: "child-1" }),
        account: agyAccount,
        nowMs: baseMs + 600_000,
        onOpen: () => {},
      }),
    );

    expect(html).toContain('data-testid="handoff-row"');
    expect(html).toContain('data-session-id="child-1"');
    expect(html).toContain("<img");
    expect(html).toContain("Traspasado a agy");
    expect(html).toContain("Ag");
    expect(html).toContain("Implementá Ajustes Apariencia");
    expect(html).toContain("…»");
    expect(html).toContain("terminó · 8 min 50 s");
    expect(html).toContain("08:29");
    expect(html).toContain("Abrir");
    expect(html).toContain("pas-handoff-dot is-ok");
  });

  it("muestra color solo para te necesita y terminó, y spinner neutro para trabajando", () => {
    const runningHtml = renderToStaticMarkup(
      createElement(HandoffRow, {
        session: makeSession({
          id: "child-run",
          state: { state: "running" },
          state_changed_at: undefined,
        }),
        account: { ...agyAccount, agent: "codex", name: "Trabajo" },
        nowMs: baseMs + 14 * 60_000,
        onOpen: () => {},
      }),
    );

    expect(runningHtml).toContain("Traspasado a Codex");
    expect(runningHtml).toContain("Trabajo");
    expect(runningHtml).toContain("trabajando · 14 min");
    expect(runningHtml).toContain("pas-handoff-spin");
    expect(runningHtml).not.toContain("pas-handoff-dot");

    const waitingHtml = renderToStaticMarkup(
      createElement(HandoffRow, {
        session: makeSession({
          id: "child-wait",
          state: { state: "waiting" },
        }),
        account: { ...agyAccount, agent: "claude", name: "Personal" },
        nowMs: baseMs + 60_000,
        onOpen: () => {},
      }),
    );

    expect(waitingHtml).toContain("Traspasado a Claude");
    expect(waitingHtml).toContain("Personal");
    expect(waitingHtml).toContain("te necesita");
    expect(waitingHtml).toContain("pas-handoff-dot is-need");
  });

  it("usa bloques separados para cabecera, estado, pedido y hora y da ancho completo al pedido en CSS", () => {
    const html = renderToStaticMarkup(
      createElement(HandoffRow, {
        session: makeSession({ id: "child-sep", state: { state: "running" } }),
        account: agyAccount,
        nowMs: baseMs + 1_000,
        onOpen: () => {},
      }),
    );

    expect(html).toContain('<div class="pas-handoff-head"');
    expect(html).toContain('<div class="pas-handoff-state is-running"');
    expect(html).toContain('<div class="pas-handoff-quote"');
    expect(html).toContain('<div class="pas-handoff-time"');

    const chatCss = readFileSync(path.resolve(__dirname, "../chat.css"), "utf8");
    const rowBlock = chatCss.match(/\.pas-handoff-row\s*\{[^}]+\}/)?.[0] ?? "";
    const quoteBlock = chatCss.match(/\.pas-handoff-quote\s*\{[^}]+\}/)?.[0] ?? "";
    expect(rowBlock).toContain("width: 100%");
    expect(quoteBlock).toContain("display: block");
    expect(quoteBlock).toContain("grid-row: 2");
  });
});
