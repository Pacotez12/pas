import fs from "node:fs";
import path from "node:path";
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
    expect(html).toContain("Sin datos de cuota todavía. Tocá Actualizar cuotas.");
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

  it("muestra qué pasó y qué hacer en la tarjeta agy cuando el último intento de cuota falló", () => {
    const html = renderToStaticMarkup(
      createElement(AccountsView, {
        accounts: [
          {
            id: "a1",
            agent: "agy",
            name: "Predeterminada",
            config_dir: "/home/user/.gemini",
            owned: false,
            created_at: 100,
            hooks_installed: true,
            identity: null,
            color: "#6f9bff",
          },
        ],
        quotasByAccountId: new Map(),
        quotaErrorsByAccountId: new Map([
          ["a1", "`agy usage` falló (sesión vencida). Probá ejecutar `agy usage` en una terminal para revisar tu sesión."],
        ]),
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

    expect(html).toContain("pas-acc-q is-err");
    expect(html).toContain("No se pudo leer la cuota de agy");
    expect(html).toContain("Probá ejecutar `agy usage`");
  });

  it("aviso de hooks sin fondo rosa, con ícono de advertencia, recuadro de corte neutro 12px y rutas con elipsis al medio", () => {
    const longPath = "/home/user/.config/orca/claude-profiles/organizacion-larga/subcarpeta/perfil-trabajo-final";
    const html = renderAccounts([
      {
        id: "c1",
        agent: "claude",
        name: "Trabajo",
        config_dir: longPath,
        owned: false,
        created_at: 100,
        hooks_installed: false,
        identity: { email: "dev@ejemplo.com", plan: "Pro" },
        color: "#62d6a0",
      },
    ]);

    const warnBanner = html.match(/<div class="pas-acc-warn"[\s\S]*?<button[^>]*class="pas-acc-warn-btn"/)?.[0] ?? "";
    expect(warnBanner).toContain("pas-acc-warn-ico");
    expect(warnBanner).not.toContain("pas-dot is-need");
    expect(html).toContain("Instalar en las 2");

    const renderedPath = html.match(/data-testid="account-path">([^<]*)</)?.[1] ?? "";
    expect(renderedPath).toContain("…");
    expect(renderedPath.endsWith("perfil-trabajo-final")).toBe(true);

    const themeCss = fs.readFileSync(path.resolve(__dirname, "../theme.css"), "utf8");
    const warnBlock = themeCss.match(/\.pas-acc-warn\s*\{[^}]*\}/)?.[0] ?? "";
    expect(warnBlock).toContain("background: var(--surf)");
    expect(warnBlock).toContain("border: 1px solid var(--line)");
    expect(warnBlock).not.toContain("var(--need)");

    const cutoffBlock = themeCss.match(/\.pas-acc-cutoff\s*\{[^}]*\}/)?.[0] ?? "";
    expect(cutoffBlock).toContain("background: var(--surf)");
    expect(cutoffBlock).toContain("font-size: 12px");

    const barBlock = themeCss.match(/\.pas-acc-wbar\s*\{[^}]*\}/)?.[0] ?? "";
    expect(barBlock).toContain("height: 4px");
    expect(barBlock).toContain("border-radius: 999px");

    const winBlock = themeCss.match(/\.pas-acc-win\s*\{[^}]*\}/)?.[0] ?? "";
    expect(winBlock).not.toMatch(/grid-template-columns:[^;]*\bauto\s*;/);
  });

  it("con 3 cuentas sin hooks muestra el aviso general y en cada tarjeta una línea gris Sin hooks sin ícono ni clase de aviso", () => {
    const futureReset = Math.floor((Date.now() + 3600 * 1000) / 1000);
    const html = renderToStaticMarkup(
      createElement(AccountsView, {
        accounts: [
          {
            id: "c1",
            agent: "claude",
            name: "Personal",
            config_dir: "/tmp/perfil-a",
            owned: false,
            created_at: 100,
            hooks_installed: false,
            identity: { email: "uno@ejemplo.com", plan: "Pro" },
            color: "#6f9bff",
          },
          {
            id: "c2",
            agent: "claude",
            name: "Trabajo",
            config_dir: "/tmp/perfil-b",
            owned: false,
            created_at: 100,
            hooks_installed: false,
            identity: { email: "dos@ejemplo.com", plan: "Pro" },
            color: "#62d6a0",
          },
          {
            id: "a1",
            agent: "agy",
            name: "Predeterminada",
            config_dir: "/tmp/perfil-c",
            owned: false,
            created_at: 100,
            hooks_installed: false,
            identity: null,
            color: "#6f9bff",
          },
        ],
        quotasByAccountId: new Map([
          [
            "c2",
            {
              five_h: { used_percent: 12, resets_at: futureReset },
              week: { used_percent: 88, resets_at: futureReset },
              updated_at: Math.floor(Date.now() / 1000) - 60,
            },
          ],
        ]),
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

    expect(html).toContain("3 cuentas no tienen los hooks de pas");
    expect(html).toContain("Instalar en las 3");
    expect(html).not.toContain("pas-acc-hooks is-bad");
    expect(html).not.toContain("faltan los hooks");

    const hookBadges = html.match(/<span class="pas-acc-hooks[^"]*">[\s\S]*?<\/span><button/g) ?? [];
    expect(hookBadges).toHaveLength(3);
    for (const badge of hookBadges) {
      expect(badge).toContain("pas-acc-hooks is-muted");
      expect(badge).toContain("Sin hooks");
      expect(badge).not.toContain("<svg");
    }

    // La barra de 7 días al 88 % conserva su color de estado (is-hot -> --need).
    expect(html).toContain('class=" is-hot" style="width:88%"');
    expect(html).toContain('class="pas-acc-win-pct is-hot">88 %');
  });

  it("con 1 sola cuenta sin hooks no muestra el aviso general y la tarjeta conserva su aviso con ícono", () => {
    const html = renderAccounts([
      {
        id: "c1",
        agent: "claude",
        name: "Personal",
        config_dir: "/tmp/perfil-a",
        owned: false,
        created_at: 100,
        hooks_installed: true,
        identity: { email: "uno@ejemplo.com", plan: "Pro" },
        color: "#6f9bff",
      },
      {
        id: "a1",
        agent: "agy",
        name: "Predeterminada",
        config_dir: "/tmp/perfil-c",
        owned: false,
        created_at: 100,
        hooks_installed: false,
        identity: null,
        color: "#6f9bff",
      },
    ]);

    expect(html).not.toContain("pas-acc-warn-btn");
    expect(html).not.toContain("no tiene los hooks de pas");
    expect(html).toContain("pas-acc-hooks is-bad");
    expect(html).toContain("faltan los hooks");

    const badBadge = html.match(/<span class="pas-acc-hooks is-bad">[\s\S]*?<\/span><button/)?.[0] ?? "";
    expect(badBadge).toContain("<svg");
    expect(badBadge).toContain("faltan los hooks");
  });

  it("muestra Se vuelve a consultar a las HH:MM y bloquea refresh cuando las cuentas consultables están en espera", async () => {
    const fixedNowMs = new Date(2026, 11, 13, 13, 0, 0).getTime();
    const retryAtSec = Math.floor(new Date(2026, 11, 13, 13, 42, 0).getTime() / 1000);
    const onRefreshQuotas = vi.fn();

    const { resolveAccountsHeaderWait, triggerAccountsRefresh } = await import("./AccountsView");
    const acc = {
      id: "c1",
      agent: "claude" as const,
      name: "Personal",
      config_dir: "/tmp/perfil-c1",
      owned: false,
      created_at: 100,
      hooks_installed: true,
      identity: { email: "uno@ejemplo.com", plan: "Pro" },
      color: "#6f9bff",
    };
    const refreshStates = new Map([
      [
        "c1",
        {
          account_id: "c1",
          next_refresh_at: retryAtSec,
          source: "oauth",
          last_error: "Límite de consultas de Claude (429). Esperá hasta la próxima consulta.",
          waiting: true,
        },
      ],
    ]);

    const html = renderToStaticMarkup(
      createElement(AccountsView, {
        accounts: [acc],
        quotasByAccountId: new Map(),
        refreshStatesByAccountId: refreshStates,
        nowMs: fixedNowMs,
        defaultAgyDir: "/tmp/.gemini",
        onRefreshQuotas,
        onBack: vi.fn(),
        onAddAccount: vi.fn(),
        onRenameAccount: vi.fn(),
        onRemoveAccount: vi.fn(),
        onInstallHooks: vi.fn(),
        onInstallDefaultAgyHooks: vi.fn(),
        onUninstallHooks: vi.fn(),
      }),
    );

    expect(html).toContain("Se vuelve a consultar a las 13:42");
    expect(html).toMatch(/data-testid="accounts-refresh-quotas"[^>]*disabled=""/);

    const waitState = resolveAccountsHeaderWait([acc], refreshStates, fixedNowMs);
    expect(waitState.waiting).toBe(true);
    expect(waitState.label).toBe("Se vuelve a consultar a las 13:42");

    await triggerAccountsRefresh({
      isRefreshing: false,
      waiting: waitState.waiting,
      run: onRefreshQuotas,
    });
    expect(onRefreshQuotas).not.toHaveBeenCalled();

    const readyState = resolveAccountsHeaderWait(
      [acc],
      new Map([
        [
          "c1",
          {
            account_id: "c1",
            next_refresh_at: retryAtSec,
            source: "oauth",
            last_error: null,
            waiting: false,
          },
        ],
      ]),
      fixedNowMs,
    );
    expect(readyState.waiting).toBe(false);
    await triggerAccountsRefresh({
      isRefreshing: false,
      waiting: readyState.waiting,
      run: onRefreshQuotas,
    });
    expect(onRefreshQuotas).toHaveBeenCalledTimes(1);
  });
});
