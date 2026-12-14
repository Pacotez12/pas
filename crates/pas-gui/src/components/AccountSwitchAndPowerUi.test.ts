import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AccountInfo, GeneralSettings as GeneralSettingsValue, PowerStatus, SessionInfo } from "../api/pas";
import { dispatchAccountOrderKeyMove } from "../state/accountSwitch";
import { AccountsView } from "./AccountsView";
import { GeneralSettings } from "./GeneralSettings";
import { QuotaSwitchBand } from "./QuotaSwitchBand";
import { StatusBar } from "./StatusBar";

const twoClaudeAccounts: AccountInfo[] = [
  {
    id: "c1",
    agent: "claude",
    name: "personal",
    config_dir: "/tmp/c1",
    owned: true,
    created_at: 100,
    hooks_installed: true,
    identity: null,
    color: "#6f9bff",
  },
  {
    id: "c2",
    agent: "claude",
    name: "trabajo",
    config_dir: "/tmp/c2",
    owned: true,
    created_at: 101,
    hooks_installed: true,
    identity: null,
    color: "#62d6a0",
  },
];

describe("AccountsView · cambio automático y orden de cuentas", () => {
  it("muestra la sección Cuando se termina la cuota y Orden para Claude cuando hay 2+ cuentas", () => {
    const general: GeneralSettingsValue = {
      notifications: true,
      quota_warn_percent: 80,
      editor: null,
      worktrees_dir: null,
      discover_dirs: null,
      scheduled_morning: "08:30",
      max_worker_depth: 2,
      separate_worktree_history: true,
      keep_awake: "working",
      auto_switch_account: true,
    };
    const html = renderToStaticMarkup(
      createElement(AccountsView, {
        accounts: twoClaudeAccounts,
        defaultAgyDir: "/tmp/.gemini",
        initialGeneralSettings: general,
        initialOrdersByAgent: { claude: ["c2", "c1"] },
        onBack: vi.fn(),
        onAddAccount: vi.fn(),
        onRenameAccount: vi.fn(),
        onRemoveAccount: vi.fn(),
        onInstallHooks: vi.fn(),
        onInstallDefaultAgyHooks: vi.fn(),
        onUninstallHooks: vi.fn(),
      }),
    );

    expect(html).toContain("Cuando se termina la cuota");
    expect(html).toContain("Seguir con otra cuenta automáticamente");
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain("Orden para Claude");
    const orderHtml = html.slice(html.indexOf("Orden para Claude"));
    const posTrabajo = orderHtml.indexOf(">trabajo<");
    const posPersonal = orderHtml.indexOf(">personal<");
    expect(posTrabajo).toBeGreaterThan(-1);
    expect(posPersonal).toBeGreaterThan(posTrabajo);
    expect(html).toContain("Con una sola cuenta no hay a dónde cambiar");
  });

  it("envía el orden actualizado a accountOrderSet al mover con Alt+Flecha", () => {
    const saveOrder = vi.fn();
    const next = dispatchAccountOrderKeyMove({
      agent: "claude",
      ids: ["c1", "c2"],
      index: 1,
      event: { key: "ArrowUp", altKey: true },
      saveOrder,
    });
    expect(next).toEqual(["c2", "c1"]);
    expect(saveOrder).toHaveBeenCalledWith("claude", ["c2", "c1"]);
  });

  it("no muestra lista Orden para un agente con menos de 2 cuentas", () => {
    const html = renderToStaticMarkup(
      createElement(AccountsView, {
        accounts: [twoClaudeAccounts[0]],
        defaultAgyDir: "/tmp/.gemini",
        onBack: vi.fn(),
        onAddAccount: vi.fn(),
        onRenameAccount: vi.fn(),
        onRemoveAccount: vi.fn(),
        onInstallHooks: vi.fn(),
        onInstallDefaultAgyHooks: vi.fn(),
        onUninstallHooks: vi.fn(),
      }),
    );

    expect(html).toContain("Cuando se termina la cuota");
    expect(html).not.toContain("Orden para Claude");
    expect(html).toContain("Con una sola cuenta no hay a dónde cambiar");
  });
});

describe("GeneralSettings · Suspensión", () => {
  it("muestra el control segmentado de Suspensión con Mientras un agente trabaja activo por defecto y la nota", () => {
    const html = renderToStaticMarkup(createElement(GeneralSettings));
    expect(html).toContain("Suspensión");
    expect(html).toContain("Evitar que la computadora se suspenda");
    expect(html).toContain("Nunca");
    expect(html).toContain("Mientras un agente trabaja");
    expect(html).toContain("Siempre");
    expect(html).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>Mientras un agente trabaja/);
    expect(html).toContain("Cerrar la tapa de la notebook la suspende igual: eso lo decide el sistema.");
  });

  it("avisa cuando el sistema no permite evitar la suspensión y el modo no es Nunca", () => {
    const unavailable: PowerStatus = {
      mode: "working",
      active: false,
      working_count: 1,
      available: false,
    };
    const html = renderToStaticMarkup(
      createElement(GeneralSettings, { initialPowerStatus: unavailable }),
    );
    expect(html).toContain("no permite evitar la suspensión");
  });
});

describe("StatusBar · ícono de suspensión", () => {
  it("muestra la taza gris solo cuando active es true y el tooltip según el modo", () => {
    const offHtml = renderToStaticMarkup(
      createElement(StatusBar, {
        needsCount: 0,
        workingCount: 0,
        onJumpNextWaiting: vi.fn(),
        powerStatus: { mode: "working", active: false, working_count: 0, available: true },
      }),
    );
    expect(offHtml).not.toContain("La computadora no se va a suspender");
    expect(offHtml).not.toContain("pas-sb-power");

    const workingHtml = renderToStaticMarkup(
      createElement(StatusBar, {
        needsCount: 0,
        workingCount: 2,
        onJumpNextWaiting: vi.fn(),
        powerStatus: { mode: "working", active: true, working_count: 2, available: true },
      }),
    );
    expect(workingHtml).toContain("pas-sb-power");
    expect(workingHtml).toContain("La computadora no se va a suspender");
    expect(workingHtml).toContain("2 agentes trabajando. Se libera cuando terminen.");
  });
});

describe("QuotaSwitchBand · 5 estados en sesión", () => {
  const session: SessionInfo = {
    id: "s1",
    title: "Parser",
    cwd: "/tmp/repo",
    command: ["claude"],
    state: { state: "idle" },
    created_at: 100,
    project_id: "p1",
    account_id: "c1",
    mode: "terminal",
    quota_out: { account_id: "c1", resets_at: 1_700_003_600 },
    next_account: "c2",
  };

  it("renderiza los 4 casos del mockup y el caso failed", () => {
    const manual = renderToStaticMarkup(
      createElement(QuotaSwitchBand, {
        session,
        accounts: twoClaudeAccounts,
        autoSwitchEnabled: false,
        onSwitchAccount: vi.fn(),
        onCancelAutoSwitch: vi.fn(),
        onSchedule: vi.fn(),
        onDismissDone: vi.fn(),
      }),
    );
    expect(manual).toContain("Se terminó la cuota de");
    expect(manual).toContain("Seguir con trabajo");
    expect(manual).toContain("Programar…");

    const nowMs = 1_700_000_000_000;
    const pending = renderToStaticMarkup(
      createElement(QuotaSwitchBand, {
        session,
        accounts: twoClaudeAccounts,
        autoSwitchEnabled: true,
        pending: { session_id: "s1", from: "c1", to: "c2", deadline_ms: nowMs + 5000 },
        nowMs,
        onSwitchAccount: vi.fn(),
        onCancelAutoSwitch: vi.fn(),
        onSchedule: vi.fn(),
        onDismissDone: vi.fn(),
      }),
    );
    expect(pending).toContain("Seguimos con");
    expect(pending).toContain("en 5 s.");
    expect(pending).toContain("Cancelar");

    const done = renderToStaticMarkup(
      createElement(QuotaSwitchBand, {
        session: { ...session, quota_out: null, account_id: "c2", next_account: null },
        accounts: twoClaudeAccounts,
        autoSwitchEnabled: true,
        done: { session_id: "s0", account: "c2", new_session_id: "s1" },
        onSwitchAccount: vi.fn(),
        onCancelAutoSwitch: vi.fn(),
        onSchedule: vi.fn(),
        onDismissDone: vi.fn(),
      }),
    );
    expect(done).toContain("Esta conversación sigue con");
    expect(done).toContain("trabajo");
    expect(done).toContain("Le pedimos que siga donde quedó.");

    const exhausted = renderToStaticMarkup(
      createElement(QuotaSwitchBand, {
        session: { ...session, next_account: null },
        accounts: twoClaudeAccounts,
        autoSwitchEnabled: false,
        onSwitchAccount: vi.fn(),
        onCancelAutoSwitch: vi.fn(),
        onSchedule: vi.fn(),
        onDismissDone: vi.fn(),
      }),
    );
    expect(exhausted).toContain("Se terminó la cuota de todas tus cuentas de Claude");
    expect(exhausted).toContain("Programar…");
    expect(exhausted).not.toContain("Seguir con");

    const failed = renderToStaticMarkup(
      createElement(QuotaSwitchBand, {
        session,
        accounts: twoClaudeAccounts,
        autoSwitchEnabled: true,
        failed: { session_id: "s1", reason: "No pude reabrir la sesión en la cuenta nueva." },
        onSwitchAccount: vi.fn(),
        onCancelAutoSwitch: vi.fn(),
        onSchedule: vi.fn(),
        onDismissDone: vi.fn(),
      }),
    );
    expect(failed).toContain("No pude reabrir la sesión en la cuenta nueva.");
    expect(failed).toContain("Reintentar");
    expect(failed).toContain("Programar…");
  });
});

describe("CSS · sin recortes ni desbordes en franja, orden y suspensión", () => {
  it("usa flex-wrap, min-width: 0 y ellipsis en los nuevos bloques", () => {
    const themeCss = fs.readFileSync(path.resolve(__dirname, "../theme.css"), "utf8");
    const band = themeCss.match(/\.pas-quota-band\s*\{[^}]*\}/)?.[0] ?? "";
    expect(band).toContain("flex-wrap: wrap");
    expect(band).toContain("min-width: 0");

    const orderName = themeCss.match(/\.pas-acc-order-name\s*\{[^}]*\}/)?.[0] ?? "";
    expect(orderName).toContain("min-width: 0");
    expect(orderName).toContain("text-overflow: ellipsis");

    const stacked = themeCss.match(/\.pas-set-row\.is-stacked\s*\{[^}]*\}/)?.[0] ?? "";
    expect(stacked).toContain("flex-direction: column"); // el control va debajo del texto: con flex-wrap quedaba al costado y se salía (e2e 2026-12-13)
  });
});
