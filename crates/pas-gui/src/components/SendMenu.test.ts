import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SendMenu } from "./SendMenu";

describe("SendMenu Linear", () => {
  it("renderiza el botón reloj de opciones a la izquierda de Enviar sin desplegable pegado", () => {
    const html = renderToStaticMarkup(
      createElement(SendMenu, {
        disabled: false,
        onSend: vi.fn(),
        onSchedule: vi.fn(),
        onSendTo: vi.fn(),
      }),
    );
    expect(html).toContain('aria-label="Más opciones de envío"');
    expect(html).toContain('aria-label="Enviar"');
    expect(html).not.toContain("pas-chat-send-caret");
    expect(html).not.toContain(">Enviar<");

    const optsIdx = html.indexOf('aria-label="Más opciones de envío"');
    const sendIdx = html.indexOf('aria-label="Enviar"');
    expect(optsIdx).toBeGreaterThan(-1);
    expect(sendIdx).toBeGreaterThan(optsIdx);
  });

  it("muestra el botón Detener solo ícono en el lugar de Enviar mientras el agente trabaja", () => {
    const html = renderToStaticMarkup(
      createElement(SendMenu, {
        disabled: false,
        isRunning: true,
        onCancel: vi.fn(),
        onSend: vi.fn(),
        onSchedule: vi.fn(),
        onSendTo: vi.fn(),
      }),
    );
    expect(html).toContain('aria-label="Más opciones de envío"');
    expect(html).toContain('aria-label="Detener"');
    expect(html).toContain("pas-chat-stop");
    expect(html).not.toContain('aria-label="Enviar"');
    expect(html).not.toContain(">Detener<");
  });

  it("usa botones de 28 px sin píldoras y compositor centrado de máx. 760 px en chat.css", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../chat.css"), "utf8");
    const composerBlock = css.match(/\.pas-chat-pane\s+\.pas-chat-composer\s*\{[^}]*\}/)?.[0] ?? "";
    expect(composerBlock).toContain("760px");
    expect(composerBlock).toContain("margin-inline: auto");

    const sendBlock = css.match(/\.pas-chat-send\s*\{[^}]*\}/)?.[0] ?? "";
    expect(sendBlock).toContain("width: 28px");
    expect(sendBlock).toContain("height: 28px");
    expect(sendBlock).not.toContain("999px");

    const stopBlock = css.match(/\.pas-chat-stop\s*\{[^}]*\}/)?.[0] ?? "";
    expect(stopBlock).toContain("width: 28px");
    expect(stopBlock).toContain("height: 28px");
    expect(stopBlock).not.toContain("50%");

    const optsBlock = css.match(/\.pas-chat-send-opts\s*\{[^}]*\}/)?.[0] ?? "";
    expect(optsBlock).toContain("width: 28px");
    expect(optsBlock).toContain("height: 28px");
  });
});
