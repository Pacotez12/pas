import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AgentVersionInfo } from "../api/pas";
import { es } from "../i18n/es";
import {
  AgentSettingsRow,
  AgentsSettings,
  resolveAgentUpdateResult,
} from "./AgentsSettings";

const srcRoot = path.resolve(__dirname, "..");

function makeInfo(overrides: Partial<AgentVersionInfo> = {}): AgentVersionInfo {
  return {
    agent: "claude",
    version: "2.1.345",
    error: null,
    open_sessions: 0,
    open_warning: null,
    ...overrides,
  };
}

describe("Ajustes · Agentes (versión simple)", () => {
  it("muestra encabezado, bajada, notas al pie y quita textos y controles viejos", () => {
    const html = renderToStaticMarkup(createElement(AgentsSettings));

    expect(html).toContain(es.agents.title);
    expect(html).toContain(es.agents.summary);
    expect(html).toContain("muestra la conversación con el diseño de pas.");
    expect(html).toContain("muestra el asistente tal como es, en una consola.");
    expect(html).toContain(
      "Actualizar no corta lo que estés haciendo. Las sesiones abiertas usan la versión nueva cuando las cerrás y las volvés a abrir.",
    );

    expect(html).not.toContain("instalada");
    expect(html).not.toContain("consultando…");
    expect(html).not.toContain("Versiones");
    expect(html).not.toContain("revisado recién");
    expect(html).not.toContain("Revisar");
    expect(html).not.toContain("claude update");
    expect(html).not.toContain("codex update");
    expect(html).not.toContain("agy update");
    expect(html).not.toContain("pas-set-term");
  });

  it("estado normal: logo 28px, nombre, versión en gris, botón Actualizar y selector de modo", () => {
    const html = renderToStaticMarkup(
      createElement(AgentSettingsRow, {
        info: makeInfo({ agent: "claude", version: "2.1.345" }),
        loading: false,
        status: { kind: "idle" },
        anyUpdating: false,
        openMode: "terminal",
        onChangeOpenMode: vi.fn(),
        onUpdate: vi.fn(),
      }),
    );

    expect(html).toContain('width="28"');
    expect(html).toContain('height="28"');
    expect(html).not.toContain("is-dim");
    expect(html).toContain("<b>Claude</b>");
    expect(html).toContain("Versión 2.1.345");
    expect(html).toMatch(/<button[^>]*>Actualizar<\/button>/);
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Actualizar<\/button>/);
    expect(html).toContain("Abrir sesiones nuevas como");
    expect(html).toContain('data-testid="agent-open-mode"');
    expect(html).toContain('data-agent="claude"');
    expect(html).toContain("Chat");
    expect(html).toContain("Terminal");
    expect(html).not.toContain("instalada");
  });

  it("estado actualizando: botón con ruedita deshabilitado, mensaje de descarga y otros botones deshabilitados", () => {
    const updatingHtml = renderToStaticMarkup(
      createElement(AgentSettingsRow, {
        info: makeInfo({ agent: "claude", version: "2.1.345" }),
        loading: false,
        status: { kind: "updating" },
        anyUpdating: true,
        openMode: "terminal",
        onChangeOpenMode: vi.fn(),
        onUpdate: vi.fn(),
      }),
    );

    expect(updatingHtml).toContain("pas-set-agv-spin");
    expect(updatingHtml).toContain("Actualizando…");
    expect(updatingHtml).toMatch(/<button[^>]*disabled[^>]*>.*Actualizando….*<\/button>/);
    expect(updatingHtml).toContain("Descargando la versión nueva. Puede tardar un minuto.");

    const siblingHtml = renderToStaticMarkup(
      createElement(AgentSettingsRow, {
        info: makeInfo({ agent: "codex", version: "0.177.4" }),
        loading: false,
        status: { kind: "idle" },
        anyUpdating: true,
        openMode: "terminal",
        onChangeOpenMode: vi.fn(),
        onUpdate: vi.fn(),
      }),
    );

    expect(siblingHtml).toMatch(/<button[^>]*disabled[^>]*>Actualizar<\/button>/);
  });

  it("estado error: caja roja con qué hacer, botón Reintentar y salida escondida en details", () => {
    const html = renderToStaticMarkup(
      createElement(AgentSettingsRow, {
        info: makeInfo({ agent: "codex", version: "0.177.4" }),
        loading: false,
        status: {
          kind: "error",
          detail: "$ codex update\nerror: request to registry failed (ETIMEDOUT)",
        },
        anyUpdating: false,
        openMode: "terminal",
        onChangeOpenMode: vi.fn(),
        onUpdate: vi.fn(),
      }),
    );

    expect(html).toContain("pas-set-agv-err");
    expect(html).toContain("No se pudo actualizar Codex.");
    expect(html).toContain("Revisá tu conexión a internet y tocá Reintentar.");
    expect(html).toMatch(/<button[^>]*>Reintentar<\/button>/);
    expect(html).toContain("<details");
    expect(html).not.toMatch(/<details[^>]*\bopen\b/);
    expect(html).toContain("Ver detalle técnico");
    expect(html).toContain("<pre>$ codex update\nerror: request to registry failed (ETIMEDOUT)</pre>");
  });

  it("estado éxito: distingue versión nueva de versión sin cambio", () => {
    const updatedHtml = renderToStaticMarkup(
      createElement(AgentSettingsRow, {
        info: makeInfo({ agent: "agy", version: "1.5.31" }),
        loading: false,
        status: { kind: "updated", version: "1.5.31" },
        anyUpdating: false,
        openMode: "chat",
        onChangeOpenMode: vi.fn(),
        onUpdate: vi.fn(),
      }),
    );

    expect(updatedHtml).toContain("pas-set-agv-prog is-ok");
    expect(updatedHtml).toContain("Actualizado a 1.5.31.");

    const unchangedHtml = renderToStaticMarkup(
      createElement(AgentSettingsRow, {
        info: makeInfo({ agent: "agy", version: "1.5.30" }),
        loading: false,
        status: { kind: "unchanged" },
        anyUpdating: false,
        openMode: "chat",
        onChangeOpenMode: vi.fn(),
        onUpdate: vi.fn(),
      }),
    );

    expect(unchangedHtml).toContain("pas-set-agv-prog is-ok");
    expect(unchangedHtml).toContain("Ya tenías la última versión.");

    expect(
      resolveAgentUpdateResult({
        agent: "agy",
        previousVersion: "1.5.30",
        result: { agent: "agy", version: "1.5.31", exit_code: 0, error: null },
        refreshedVersion: "1.5.31",
        outputLines: ["$ agy update", "updated"],
      }),
    ).toEqual({ kind: "updated", version: "1.5.31" });

    expect(
      resolveAgentUpdateResult({
        agent: "agy",
        previousVersion: "1.5.30",
        result: { agent: "agy", version: "1.5.30", exit_code: 0, error: null },
        refreshedVersion: "1.5.30",
        outputLines: ["$ agy update", "already up to date"],
      }),
    ).toEqual({ kind: "unchanged" });

    expect(
      resolveAgentUpdateResult({
        agent: "codex",
        previousVersion: "0.177.4",
        result: { agent: "codex", version: null, exit_code: 1, error: "ETIMEDOUT" },
        refreshedVersion: "0.177.4",
        outputLines: ["$ codex update"],
      }),
    ).toEqual({
      kind: "error",
      detail: "$ codex update\nETIMEDOUT",
    });
  });

  it("estado no instalado: logo atenuado, sin botón ni control de modo, y conserva open_warning", () => {
    const html = renderToStaticMarkup(
      createElement(AgentSettingsRow, {
        info: makeInfo({
          agent: "claude",
          version: null,
          error: "No se pudo ejecutar claude",
          open_sessions: 1,
          open_warning: "Hay 1 sesión de Claude abierta. Sigue con la versión vieja hasta que la reinicies.",
        }),
        loading: false,
        status: { kind: "idle" },
        anyUpdating: false,
        openMode: "terminal",
        onChangeOpenMode: vi.fn(),
        onUpdate: vi.fn(),
      }),
    );

    expect(html).toContain("pas-set-agv-logo is-dim");
    expect(html).toContain("No está instalado en esta computadora");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Abrir sesiones nuevas como");
    expect(html).not.toContain('data-testid="agent-open-mode"');
    expect(html).toContain("Hay 1 sesión de Claude abierta. Sigue con la versión vieja hasta que la reinicies.");
  });

  it("layout CSS: .pas-set-agv ya no tiene columnas fijas para versión/estado y usa el texto en i18n", () => {
    const themeCss = fs.readFileSync(path.join(srcRoot, "theme.css"), "utf8");
    const agvMatch = themeCss.match(/\.pas-set-agv\s*\{([^}]*)\}/);
    expect(agvMatch).not.toBeNull();
    const agvBody = agvMatch![1];
    expect(agvBody).toMatch(/grid-template-columns:\s*28px\s+minmax\(0,\s*1fr\)\s+auto/);
    expect(agvBody).not.toContain("120px");
    expect(agvBody).not.toContain("150px");

    const source = fs.readFileSync(path.join(srcRoot, "components/AgentsSettings.tsx"), "utf8");
    expect(source).not.toContain("instalada");
    expect(source).not.toContain("Revisar");
    expect(source).not.toContain("codex update");
    expect(source).toContain("es.agents.");
  });
});
