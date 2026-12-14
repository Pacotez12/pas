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
import { SshRemoteInstallDialog } from "./SshRemoteInstallDialog";
import { NewSessionDialog } from "./NewSessionDialog";
import { AgentAccountSection } from "./newSession/AgentAccountSection";
import { AddProjectDialog } from "./ProjectDialogs";
import { StatusBar } from "./StatusBar";
import { QuotaEdgePopover, QuotaEdgeRail } from "./QuotaEdgeRail";
import type { AccountInfo, ProjectInfo, Quota, SessionInfo } from "../api/pas";
import type { RemoteHostRuntimeData, RemoteProbeResult } from "../state/ssh";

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

function makeProbe(overrides: Partial<RemoteProbeResult> = {}): RemoteProbeResult {
  return {
    os: "Linux",
    arch: "x86_64",
    supported: true,
    free_bytes: 3_328_599_654,
    local_version: "0.2.0",
    remote_version: null,
    installed: false,
    up_to_date: false,
    install_dir: "~/.local/share/pas-remote/0.2.0",
    binary_size_bytes: 9_437_184,
    agents: { claude: true, codex: false, agy: false },
    live_sessions: 0,
    ...overrides,
  };
}

describe("SshRemoteInstallDialog (pas en el servidor)", () => {
  it("muestra arquitectura, espacio libre, agentes y botones en host sin pas remoto", () => {
    const html = renderToStaticMarkup(
      createElement(SshRemoteInstallDialog, {
        open: true,
        host: makeHost({ name: "srv-alfa", state: { state: "connected" } }),
        probe: makeProbe(),
        busy: false,
        error: null,
        onClose: vi.fn(),
        onOnlySshTerminal: vi.fn(),
        onInstallOrUpdate: vi.fn(),
      }),
    );
    expect(html).toContain("pas en el servidor");
    expect(html).toContain("Linux x86_64");
    expect(html).toContain("libres en ~");
    expect(html).toContain("Agentes en el servidor");
    expect(html).toContain("Claude");
    expect(html).toContain("instalado");
    expect(html).toContain("Codex");
    expect(html).toContain("no instalado");
    expect(html).toContain("Solo terminal SSH");
    expect(html).toContain("Instalar y seguir");
  });

  it("muestra Actualizar pas en el servidor cuando hay versión distinta", () => {
    const html = renderToStaticMarkup(
      createElement(SshRemoteInstallDialog, {
        open: true,
        host: makeHost({ name: "srv-alfa", state: { state: "connected" } }),
        probe: makeProbe({
          installed: true,
          remote_version: "0.1.0",
          up_to_date: false,
          live_sessions: 0,
        }),
        busy: false,
        error: null,
        onClose: vi.fn(),
        onOnlySshTerminal: vi.fn(),
        onInstallOrUpdate: vi.fn(),
      }),
    );
    expect(html).toContain("Actualizar pas en el servidor");
    expect(html).toContain("0.1.0");
    expect(html).toContain("0.2.0");
  });

  it("pide confirmación exacta cuando hay sesiones vivas al actualizar", () => {
    const html = renderToStaticMarkup(
      createElement(SshRemoteInstallDialog, {
        open: true,
        host: makeHost({ name: "srv-alfa", state: { state: "connected" } }),
        probe: makeProbe({
          installed: true,
          remote_version: "0.1.0",
          up_to_date: false,
          live_sessions: 3,
        }),
        confirmingUpdate: true,
        busy: false,
        error: null,
        onClose: vi.fn(),
        onOnlySshTerminal: vi.fn(),
        onInstallOrUpdate: vi.fn(),
      }),
    );
    expect(html).toContain("Hay 3 sesiones corriendo en srv-alfa. Actualizar las cierra. ¿Seguir?");
  });

  it("muestra mensaje de arquitectura no soportada sin botón de instalar", () => {
    const html = renderToStaticMarkup(
      createElement(SshRemoteInstallDialog, {
        open: true,
        host: makeHost({ name: "srv-arm", state: { state: "connected" } }),
        probe: makeProbe({
          arch: "aarch64",
          supported: false,
        }),
        busy: false,
        error: null,
        onClose: vi.fn(),
        onOnlySshTerminal: vi.fn(),
        onInstallOrUpdate: vi.fn(),
      }),
    );
    expect(html).toContain(
      "pas todavía no tiene versión para aarch64. La Terminal SSH funciona igual.",
    );
    expect(html).toContain("Solo terminal SSH");
    expect(html).not.toContain("Instalar y seguir");
  });
});

describe("Sidebar lista remota bajo el host y rótulo de cuotas", () => {
  it("muestra proyectos y sesiones remotas bajo el host SSH conectado", () => {
    const remoteProj: ProjectInfo = {
      id: "rp1",
      name: "app-remota",
      path: "/home/dev/app-remota",
      group_id: "g1",
      group_pinned: false,
    };
    const remoteSession: SessionInfo = {
      id: "rs1",
      title: "claude · app-remota",
      cwd: "/home/dev/app-remota",
      command: ["claude"],
      state: { state: "running" },
      created_at: 1_700_000_000,
      project_id: "rp1",
      account_id: null,
      mode: "chat",
      worktree: null,
    };
    const remoteData: RemoteHostRuntimeData = {
      connected: true,
      probe: makeProbe({ installed: true, up_to_date: true, remote_version: "0.2.0" }),
      agents: { claude: true, codex: false, agy: false },
      projects: [remoteProj],
      sessions: [remoteSession],
      accounts: [],
      quotasByAccountId: new Map(),
    };
    const html = renderToStaticMarkup(
      createElement(Sidebar, {
        ...sidebarProps([makeHost({ id: "h1", name: "srv-alfa", state: { state: "connected" } })]),
        remoteHostsData: new Map([["h1", remoteData]]),
      }),
    );
    expect(html).toContain("app-remota");
    expect(html).toContain("claude · app-remota");
    expect(html).toContain("Nueva sesión");
    expect(html).toContain("Agregar proyecto");
  });

  it("muestra cuotas del servidor como claude · host en Sidebar, QuotaEdgeRail y StatusBar", () => {
    const remoteAccount: AccountInfo = {
      id: "ra1",
      agent: "claude",
      name: "Principal",
      config_dir: "/home/dev/.claude",
      owned: false,
      created_at: 100,
      hooks_installed: true,
      identity: null,
      color: "#e8673a",
    };
    const quota: Quota = {
      five_h: { used_percent: 42, resets_at: Math.floor(Date.now() / 1000) + 3600 },
      week: { used_percent: 18, resets_at: Math.floor(Date.now() / 1000) + 86400 },
      updated_at: Math.floor(Date.now() / 1000),
    };
    const sbHtml = renderToStaticMarkup(
      createElement(Sidebar, {
        ...sidebarProps([makeHost({ id: "h1", name: "srv-alfa", state: { state: "connected" } })]),
        quotaPrefs: { quota_style: "detalle", quota_window: "justa", quota_warn_percent: 80 },
        remoteQuotaItems: [
          {
            key: "h1:ra1",
            hostId: "h1",
            hostName: "srv-alfa",
            account: remoteAccount,
            quota,
          },
        ],
      }),
    );
    expect(sbHtml).toContain("claude · srv-alfa");

    const popHtml = renderToStaticMarkup(
      createElement(QuotaEdgePopover, {
        account: remoteAccount,
        hostName: "srv-alfa",
        quota,
        quotaWarnPercent: 80,
      }),
    );
    expect(popHtml).toContain("claude · srv-alfa");

    const railHtml = renderToStaticMarkup(
      createElement(QuotaEdgeRail, {
        accounts: [{ ...remoteAccount, id: "h1:ra1" }],
        quotasByAccountId: new Map([["h1:ra1", quota]]),
        hostNamesByAccountId: new Map([["h1:ra1", "srv-alfa"]]),
      }),
    );
    expect(railHtml).toContain("claude · srv-alfa");

    const statusHtml = renderToStaticMarkup(
      createElement(StatusBar, {
        needsCount: 0,
        workingCount: 0,
        onJumpNextWaiting: vi.fn(),
        accounts: [{ ...remoteAccount, id: "h1:ra1" }],
        quotasByAccountId: new Map([["h1:ra1", quota]]),
        hostNamesByAccountId: new Map([["h1:ra1", "srv-alfa"]]),
        showQuotas: true,
      }),
    );
    expect(statusHtml).toContain("claude · srv-alfa");
  });
});

describe("NewSessionDialog y AddProjectDialog dentro de un host SSH", () => {
  it("deshabilita agentes que faltan en el servidor con No está instalado en {host}.", () => {
    const dlgHtml = renderToStaticMarkup(
      createElement(NewSessionDialog, {
        open: true,
        projects: [],
        accounts: [],
        quotasByAccountId: new Map(),
        defaultProjectId: null,
        selectedProjectIdOverride: null,
        onConsumeProjectIdOverride: vi.fn(),
        onRequestAddProject: vi.fn(),
        canSplit: false,
        defaultOpenInSplit: false,
        defaultSplitDir: "row",
        onClose: vi.fn(),
        onSubmit: vi.fn(),
        remoteHost: {
          id: "h1",
          name: "srv-alfa",
          agents: { claude: false, codex: true, agy: false },
        },
      }),
    );
    expect(dlgHtml).toContain("Nueva sesión en srv-alfa");
    expect(dlgHtml).toContain("Codex");

    const html = renderToStaticMarkup(
      createElement(AgentAccountSection, {
        agent: "claude",
        onAgentChange: vi.fn(),
        accountId: null,
        onAccountChange: vi.fn(),
        agentAccounts: [],
        quotasByAccountId: new Map(),
        mode: "terminal",
        onModeChange: vi.fn(),
        customCmd: "",
        onCustomCmdChange: vi.fn(),
        remoteHost: {
          id: "h1",
          name: "srv-alfa",
          agents: { claude: true, codex: false, agy: false },
        },
        currentAdapter: null,
        adapterMissing: false,
        installCommand: null,
        confirmInstallAgent: null,
        onRequestInstall: vi.fn(),
        installingAdapter: false,
        installError: null,
        onInstallAdapter: vi.fn(),
        agentMenuOpen: true,
      }),
    );
    expect(html).toContain("No está instalado en srv-alfa.");
    expect(html).toMatch(/disabled=""[^>]*data-agent="codex"|data-agent="codex"[^>]*disabled=""/);
    expect(html).toMatch(/disabled=""[^>]*data-agent="agy"|data-agent="agy"[^>]*disabled=""/);
    expect(html).not.toMatch(/disabled=""[^>]*data-agent="claude"|data-agent="claude"[^>]*disabled=""/);
  });

  it("muestra navegación de carpetas del servidor en AddProjectDialog remoto", () => {
    const html = renderToStaticMarkup(
      createElement(AddProjectDialog, {
        open: true,
        onClose: vi.fn(),
        onSubmit: vi.fn(),
        remoteHost: { id: "h1", name: "srv-alfa" },
        initialRemoteListing: {
          home: "/home/tester",
          path: "/home/tester/proyectos",
          parent: "/home/tester",
          dirs: [
            { name: "api-srv", path: "/home/tester/proyectos/api-srv", is_git: true },
            { name: "docs", path: "/home/tester/proyectos/docs", is_git: false },
          ],
        },
      }),
    );
    expect(html).toContain("srv-alfa");
    expect(html).toContain("/home/tester/proyectos");
    expect(html).toContain("api-srv");
    expect(html).toContain("docs");
    expect(html).toContain("Subir");
    expect(html).not.toContain("Elegir carpeta…");
  });
});
