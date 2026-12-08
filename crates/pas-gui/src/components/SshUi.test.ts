import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SshHostView, SshPromptEvent } from "../state/ssh";
import { ReconnectStrip } from "./ReconnectStrip";
import { Sidebar } from "./Sidebar";
import { SshHostSettings } from "./SshHostSettings";
import { HostKeyChangedConfirmActions, SshPromptDialog } from "./SshPromptDialog";

function makeHost(overrides: Partial<SshHostView> = {}): SshHostView {
  return {
    id: "h1",
    name: "srv-alfa",
    source: "config",
    alias: "srv-alfa",
    hostname: "10.0.0.5",
    user: "root",
    port: 22,
    pre_connect: null,
    config_error: null,
    state: { state: "disconnected" },
    tunnels: [],
    terminal_session_ids: [],
    ...overrides,
  };
}

function sidebarProps(sshHosts: SshHostView[]) {
  return {
    groups: [],
    projects: [],
    sessions: [],
    accounts: [],
    accountsById: new Map(),
    quotasByAccountId: new Map(),
    lastActivityBySessionId: new Map(),
    activeSessionId: null,
    viewMode: "state" as const,
    onChangeViewMode: vi.fn(),
    overviewOpen: false,
    onOpenOverview: vi.fn(),
    paletteOpen: false,
    accountsViewOpen: false,
    settingsViewOpen: false,
    onOpenPalette: vi.fn(),
    onOpenAccounts: vi.fn(),
    onOpenSettings: vi.fn(),
    onNewSession: vi.fn(),
    onNewSessionForProject: vi.fn(),
    onSelectSession: vi.fn(),
    onAddProject: vi.fn(),
    onOpenProjectPath: vi.fn(),
    onCopyPath: vi.fn(),
    onRenameProject: vi.fn(),
    onMoveProject: vi.fn(),
    onCreateGroupAndMove: vi.fn(),
    onUnpinProject: vi.fn(),
    onRemoveProject: vi.fn(),
    onOpenWorktrees: vi.fn(),
    onRenameGroup: vi.fn(),
    sshHosts,
  };
}

describe("Sidebar sección Hosts SSH", () => {
  it("oculta la sección Hosts SSH cuando no hay hosts", () => {
    const html = renderToStaticMarkup(createElement(Sidebar, sidebarProps([])));
    expect(html).not.toContain("Hosts SSH");
  });

  it("muestra la sección Hosts SSH con StateIcon y sin puntitos ni píldoras de color", () => {
    const hosts: SshHostView[] = [
      makeHost({ id: "h1", name: "srv-alfa", state: { state: "reconnecting", attempt: 2, retry_in_secs: 4 } }),
      makeHost({ id: "h2", name: "srv-beta", state: { state: "connected" } }),
      makeHost({ id: "h3", name: "srv-gamma", state: { state: "auth_failed", message: "permiso denegado" } }),
      makeHost({ id: "h4", name: "hp-notebook", state: { state: "disconnected" } }),
    ];
    const html = renderToStaticMarkup(createElement(Sidebar, sidebarProps(hosts)));
    expect(html).toContain("Hosts SSH");
    expect(html).toContain("srv-alfa");
    expect(html).toContain("reconectando");
    expect(html).toContain("srv-beta");
    expect(html).toContain("conectado");
    expect(html).toContain("srv-gamma");
    expect(html).toContain("falló la autenticación");
    expect(html).toContain("hp-notebook");
    expect(html).toContain("sin conectar");
    expect(html).not.toContain("pas-dot");
  });
});

describe("SshPromptDialog", () => {
  it("renderiza contraseña, passphrase y OTP con input adecuado y aviso de no guardado", () => {
    const passPrompt: SshPromptEvent = {
      request_id: "r1",
      host: "h1",
      text: "root@srv-alfa's password:",
      kind: "Password",
    };
    const htmlPass = renderToStaticMarkup(
      createElement(SshPromptDialog, {
        prompt: passPrompt,
        host: makeHost(),
        onAnswer: vi.fn(),
      }),
    );
    expect(htmlPass).toContain('type="password"');
    expect(htmlPass).toContain("no se guarda");
    expect(htmlPass).toContain("Conectar");
    expect(htmlPass).toContain("Cancelar");

    const otpPrompt: SshPromptEvent = {
      request_id: "r2",
      host: "h1",
      text: "Verification code:",
      kind: "Otp",
    };
    const htmlOtp = renderToStaticMarkup(
      createElement(SshPromptDialog, {
        prompt: otpPrompt,
        host: makeHost(),
        onAnswer: vi.fn(),
      }),
    );
    expect(htmlOtp).not.toContain('type="password"');
    expect(htmlOtp).toContain("Verification code:");
    expect(htmlOtp).toContain("Conectar");
  });

  it("en clave cambiada pone No conectar como acción principal y Confío, reemplazar la clave como peligro", () => {
    const prompt: SshPromptEvent = {
      request_id: "r3",
      host: "h2",
      text: "WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! SHA256:abc123",
      kind: "HostKeyChanged",
    };
    const html = renderToStaticMarkup(
      createElement(SshPromptDialog, {
        prompt,
        host: makeHost({ id: "h2", name: "srv-beta" }),
        onAnswer: vi.fn(),
      }),
    );
    expect(html).toContain("No conectar");
    expect(html).toContain("Confío, reemplazar la clave");
    expect(html).toContain("SHA256:abc123");
    expect(html).toContain("is-danger");
    expect(html).toContain("is-primary");
  });

  it("en clave nueva ofrece Conectar y recordar como principal", () => {
    const prompt: SshPromptEvent = {
      request_id: "r4",
      host: "h2",
      text: "The authenticity of host can't be established. SHA256:xyz789",
      kind: "HostKeyNew",
    };
    const html = renderToStaticMarkup(
      createElement(SshPromptDialog, {
        prompt,
        host: makeHost({ id: "h2", name: "srv-beta" }),
        onAnswer: vi.fn(),
      }),
    );
    expect(html).toContain("Conectar y recordar");
    expect(html).toContain("Cancelar");
    expect(html).toContain("SHA256:xyz789");
  });

  it("en clave cambiada exige un segundo paso de confirmación antes de mandar replace", () => {
    const htmlConfirm = renderToStaticMarkup(
      createElement(HostKeyChangedConfirmActions, {
        hostName: "srv-beta",
        submitting: false,
        onBack: vi.fn(),
        onConfirmReplace: vi.fn(),
      }),
    );
    expect(htmlConfirm).toContain(
      "Esto borra la clave guardada de srv-beta y confía en la nueva. Hacelo solo si sabés por qué cambió.",
    );
    expect(htmlConfirm).toContain("Sí, reemplazar");
    expect(htmlConfirm).toContain("Volver");
    expect(htmlConfirm).toContain("is-danger");
    expect(htmlConfirm).toContain("is-primary");

    const src = fs.readFileSync(
      path.resolve(__dirname, "SshPromptDialog.tsx"),
      "utf8",
    );
    expect(src).toContain("setConfirmReplace(true)");
    expect(src).toContain('"replace"');
  });

  it("no persiste contraseñas en localStorage ni logs", () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, "SshPromptDialog.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/localStorage|sessionStorage|console\.log/);
    expect(src).toContain('setInputValue("")');
  });
});

describe("ReconnectStrip", () => {
  it("muestra el texto Reintento N en S s, escalera y botones", () => {
    const host = makeHost({
      state: { state: "reconnecting", attempt: 3, retry_in_secs: 8 },
    });
    const html = renderToStaticMarkup(
      createElement(ReconnectStrip, {
        host,
        onRetryNow: vi.fn(),
        onDisconnect: vi.fn(),
      }),
    );
    expect(html).toContain("Reconectando con srv-alfa");
    expect(html).toContain("Reintento 3 en 8 s");
    expect(html).toContain("Reintentar ya");
    expect(html).toContain("Desconectar");
    expect(html).toContain("30 s × 10");
  });

  it("muestra Reintentar cuando pasó a reconnect_failed", () => {
    const host = makeHost({
      state: { state: "reconnect_failed", message: "No se pudo reconectar después de 10 intentos." },
    });
    const html = renderToStaticMarkup(
      createElement(ReconnectStrip, {
        host,
        onRetryNow: vi.fn(),
        onDisconnect: vi.fn(),
      }),
    );
    expect(html).toContain("No se pudo reconectar");
    expect(html).toContain("Reintentar");
  });
});

describe("SshHostSettings", () => {
  it("muestra antes de conectar, túneles, subir archivo y abrir en VS Code", () => {
    const host = makeHost({
      state: { state: "connected" },
      pre_connect: "sudo -n openfortivpn",
      tunnels: [
        {
          id: "t1",
          local_port: 8080,
          remote_host: "127.0.0.1",
          remote_port: 80,
          is_web: true,
          enabled: true,
          state: { state: "active" },
          open_url: "http://localhost:8080",
        },
      ],
    });
    const html = renderToStaticMarkup(
      createElement(SshHostSettings, {
        open: true,
        host,
        mode: "edit",
        onClose: vi.fn(),
        onHostUpdated: vi.fn(),
        onHostAdded: vi.fn(),
        onHostRemoved: vi.fn(),
        onRefreshHosts: vi.fn(),
        onOpenTerminal: vi.fn(),
      }),
    );
    expect(html).toContain("Antes de conectar");
    expect(html).toContain("sudo -n openfortivpn");
    expect(html).toContain("Túneles");
    expect(html).toContain(":8080 → :80");
    expect(html).toContain("Subir archivo");
    expect(html).toContain("Abrir en VS Code");
  });
});
