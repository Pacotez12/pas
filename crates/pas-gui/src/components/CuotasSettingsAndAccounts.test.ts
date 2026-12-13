import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AccountInfo, Quota } from "../api/pas";
import { AccountsView } from "./AccountsView";
import { AppearanceSettings } from "./AppearanceSettings";

describe("AppearanceSettings · sección Cuotas", () => {
  it("muestra las opciones de Cuotas con Anillos y 80 % por defecto", () => {
    const html = renderToStaticMarkup(createElement(AppearanceSettings));
    expect(html).toContain("Cuotas");
    for (const label of [
      "La más justa",
      "Lo que queda",
      "Barras",
      "Detalle",
      "Solo avisos",
      "Anillos en el borde",
      "5 horas",
      "7 días",
      "70 %",
      "80 %",
      "90 %",
      "Mostrar cuotas",
      "Repetir cuotas ahí",
    ]) {
      expect(html).toContain(label);
    }
    expect(html).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>Anillos en el borde/);
    expect(html).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>80 %/);
    expect(html).toMatch(/aria-label="Barra plegada"[^>]*aria-checked="true"/);
    expect(html).toMatch(/aria-label="Barra de estado"[^>]*aria-checked="false"/);
  });
});

describe("AccountsView · Cuotas claras panel 3", () => {
  const accounts: AccountInfo[] = [
    {
      id: "c1",
      agent: "claude",
      name: "Personal",
      config_dir: "/tmp/claude",
      owned: false,
      created_at: 100,
      hooks_installed: true,
      identity: { email: "dev@ejemplo.com", plan: "Pro" },
      color: "#62d6a0",
    },
    {
      id: "x1",
      agent: "codex",
      name: "Trabajo",
      config_dir: "/tmp/codex",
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
      config_dir: "/tmp/.gemini",
      owned: false,
      created_at: 100,
      hooks_installed: true,
      identity: null,
      color: "#6f9bff",
    },
  ];

  const futureReset5h = Math.floor((Date.now() + 3 * 3600 * 1000) / 1000);
  const futureReset7d = Math.floor((Date.now() + (6 * 86400 + 5 * 3600) * 1000) / 1000);
  const updatedRecent = Math.floor(Date.now() / 1000) - 60;

  const quotas = new Map<string, Quota | null>([
    [
      "c1",
      {
        five_h: { used_percent: 19, resets_at: futureReset5h },
        week: { used_percent: 50, resets_at: futureReset7d },
        updated_at: updatedRecent,
      },
    ],
    [
      "x1",
      {
        five_h: { used_percent: 4, resets_at: futureReset5h },
        week: { used_percent: 44, resets_at: futureReset7d },
        updated_at: updatedRecent - 3 * 3600,
      },
    ],
    [
      "a1",
      {
        five_h: { used_percent: 8, resets_at: futureReset5h },
        week: { used_percent: 86, resets_at: futureReset7d },
        updated_at: updatedRecent,
      },
    ],
  ]);

  it("muestra las dos ventanas con barra, actualización, botón Actualizar cuotas, sin número suelto y aviso de corte en agy", () => {
    const html = renderToStaticMarkup(
      createElement(AccountsView, {
        accounts,
        quotasByAccountId: quotas,
        quotaWarnPercent: 80,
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

    expect(html).not.toContain("pas-acc-q-number");
    expect(html).toContain("Actualizar cuotas");
    expect(html).toContain("5 horas");
    expect(html).toContain("7 días");
    expect(html).toContain("19 %");
    expect(html).toContain("50 %");
    expect(html).toContain("86 %");
    expect(html).toContain("vuelve");
    expect(html).toContain("actualizada hace 1 min");
    expect(html).toContain("se actualiza cuando usás Codex");
    expect(html).toContain("Se corta hasta");
    expect(html).toContain("Quedan 14 % para 6 días: unos 2 % por día.");
    expect(html).toContain("reinicio extra");
  });

  it("respeta el umbral configurable (70/80/90) y muestra actualizando…", () => {
    const htmlAt90 = renderToStaticMarkup(
      createElement(AccountsView, {
        accounts,
        quotasByAccountId: quotas,
        quotaWarnPercent: 90,
        refreshingQuotas: true,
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
    expect(htmlAt90).not.toContain("Se corta hasta");
    expect(htmlAt90).toContain("actualizando…");
    expect(htmlAt90).toContain("Actualizando…");
  });
});
