import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AccountInfo } from "../api/pas";
import { AccountsView } from "./AccountsView";

function renderAccounts(accounts: AccountInfo[]) {
  return renderToStaticMarkup(
    createElement(AccountsView, {
      accounts,
      quotasByAccountId: new Map(),
      defaultAgyDir: "/home/user/.gemini",
      onBack: vi.fn(),
      onAddAccount: vi.fn(),
      onRenameAccount: vi.fn(),
      onRemoveAccount: vi.fn(),
      onInstallHooks: vi.fn(),
      onInstallDefaultAgyHooks: vi.fn(),
      onUninstallHooks: vi.fn(),
    }),
  );
}

describe("AccountsView (tarjeta de cuenta)", () => {
  it("renderiza nombre, plan, correo, cuota sin datos, ruta y color oculto hasta abrirlo", () => {
    const html = renderAccounts([
      {
        id: "c1",
        agent: "claude",
        name: "Trabajo",
        config_dir: "/home/user/.config/orca/claude-profiles/abc/home",
        owned: false,
        created_at: 100,
        hooks_installed: true,
        identity: { email: "dev@ejemplo.com", plan: "Pro" },
        color: "#62d6a0",
      },
      {
        id: "x1",
        agent: "codex",
        name: "Cx",
        config_dir: "/home/user/.codex",
        owned: false,
        created_at: 100,
        hooks_installed: true,
        identity: null,
        color: "#f28bb3",
      },
      {
        id: "a1",
        agent: "agy",
        name: "Predeterminada",
        config_dir: "/home/user/.gemini",
        owned: false,
        created_at: 100,
        hooks_installed: false,
        identity: null,
        color: "#6f9bff",
      },
    ]);

    expect(html).toContain("3 cuentas · 3 agentes");
    expect(html).toContain('data-testid="account-name"');
    expect(html).toContain('data-testid="account-email"');
    expect(html).toContain('data-testid="account-path"');
    expect(html).toContain('data-testid="account-color-button"');
    expect(html).not.toContain('data-testid="account-color"');
    expect(html).toContain("sin datos de cuota todavía");
    expect(html).toContain("uso: abrí agy y escribí /usage");
    expect(html).toContain("hooks al día");
    expect(html).toContain("faltan los hooks");
    expect(html).toContain('data-testid="account-email-add"');
    expect(html).toContain("Agregar correo");
    expect(html).toContain("pas-acc-note");
    expect(html).toContain("agy usa una sola cuenta por ahora.");
    expect(html).not.toContain("pas-acc-add");
  });

  it("oculta la explicación de tokens cuando Codex/agy ya tienen correo", () => {
    const html = renderAccounts([
      {
        id: "x1",
        agent: "codex",
        name: "Cx",
        config_dir: "/home/user/.codex",
        owned: false,
        created_at: 100,
        hooks_installed: true,
        identity: { email: "cx@ejemplo.com", plan: null },
        color: "#f28bb3",
      },
      {
        id: "a1",
        agent: "agy",
        name: "Predeterminada",
        config_dir: "/home/user/.gemini",
        owned: false,
        created_at: 100,
        hooks_installed: true,
        identity: { email: "ag@ejemplo.com", plan: null },
        color: "#6f9bff",
      },
    ]);

    expect(html).not.toContain("pas-acc-note");
    expect(html).not.toContain('data-testid="account-email-add"');
    expect(html).toContain("cx@ejemplo.com");
    expect(html).toContain("ag@ejemplo.com");
  });
});
