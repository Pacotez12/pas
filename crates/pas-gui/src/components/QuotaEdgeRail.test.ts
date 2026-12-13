import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AccountInfo, Quota } from "../api/pas";
import { QuotaEdgePopover, QuotaEdgeRail } from "./QuotaEdgeRail";

const accounts: AccountInfo[] = [
  {
    id: "c1",
    agent: "claude",
    name: "Personal",
    config_dir: "/tmp/claude",
    owned: false,
    created_at: 100,
    hooks_installed: true,
    identity: { email: "dev@example.com", plan: "Pro" },
    color: "#e8673a",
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
    color: "#3ddc84",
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
    color: "#f2d23c",
  },
];

const nowMs = new Date(2026, 11, 13, 13, 0, 0).getTime();
const reset5h = Math.floor((nowMs + 51 * 60 * 1000) / 1000);
const reset7d = Math.floor(new Date(2026, 11, 19, 23, 46, 0).getTime() / 1000);
const updatedAt = Math.floor(nowMs / 1000) - 60;

const quotas = new Map<string, Quota | null>([
  [
    "c1",
    {
      five_h: { used_percent: 73, resets_at: reset5h },
      week: { used_percent: 7, resets_at: reset7d },
      updated_at: updatedAt,
    },
  ],
  [
    "x1",
    {
      five_h: { used_percent: 21, resets_at: reset5h },
      week: { used_percent: 12, resets_at: reset7d },
      updated_at: updatedAt - 3600,
    },
  ],
  [
    "a1",
    {
      five_h: { used_percent: 18, resets_at: reset5h },
      week: { used_percent: 52, resets_at: reset7d },
      updated_at: updatedAt,
    },
  ],
]);

describe("QuotaEdgeRail (anillos en el borde derecho)", () => {
  it("renderiza columna curva con un anillo por cuenta, logo, % y colores por agente", () => {
    const html = renderToStaticMarkup(
      createElement(QuotaEdgeRail, {
        accounts,
        quotasByAccountId: quotas,
        quotaWindow: "justa",
        quotaWarnPercent: 80,
        nowMs,
        onRefreshQuotas: vi.fn(),
      }),
    );

    expect(html).toContain('role="region"');
    expect(html).toContain("pas-qedge");
    expect(html).toContain("pas-qedge-shape");
    expect(html).toContain("73%");
    expect(html).toContain("21%");
    expect(html).toContain("52%");
    expect(html).toContain('stroke="#e8673a"');
    expect(html).toContain('stroke="#3ddc84"');
    expect(html).toContain('stroke="#f2d23c"');
    expect(html).not.toContain('stroke="var(--need)"');
    expect(html).toContain("aria-label=");
    expect(html).toContain("73 %");
    expect(html).toContain("Personal");
  });

  it("cambia el anillo y el porcentaje al color de te necesita cuando alcanza el umbral", () => {
    const hotQuotas = new Map<string, Quota | null>(quotas);
    hotQuotas.set("a1", {
      five_h: { used_percent: 8, resets_at: reset5h },
      week: { used_percent: 86, resets_at: reset7d },
      updated_at: updatedAt,
    });

    const htmlAt80 = renderToStaticMarkup(
      createElement(QuotaEdgeRail, {
        accounts,
        quotasByAccountId: hotQuotas,
        quotaWindow: "justa",
        quotaWarnPercent: 80,
        nowMs,
        onRefreshQuotas: vi.fn(),
      }),
    );
    expect(htmlAt80).toContain("86%");
    expect(htmlAt80).toContain('stroke="var(--need)"');
    expect(htmlAt80).toContain("pas-qedge-pct is-hot");

    const htmlAt90 = renderToStaticMarkup(
      createElement(QuotaEdgeRail, {
        accounts,
        quotasByAccountId: hotQuotas,
        quotaWindow: "justa",
        quotaWarnPercent: 90,
        nowMs,
        onRefreshQuotas: vi.fn(),
      }),
    );
    expect(htmlAt90).not.toContain('stroke="var(--need)"');
    expect(htmlAt90).not.toContain("pas-qedge-pct is-hot");
  });

  it("renderiza el desplegable con las dos ventanas, barra, vuelve, usado, aviso de corte y Actualizar", () => {
    const hotAgyQuota: Quota = {
      five_h: { used_percent: 8, resets_at: reset5h },
      week: { used_percent: 86, resets_at: reset7d },
      updated_at: updatedAt,
    };

    const popHtml = renderToStaticMarkup(
      createElement(QuotaEdgePopover, {
        account: accounts[2],
        quota: hotAgyQuota,
        quotaWarnPercent: 80,
        refreshing: false,
        nowMs,
        arrowTop: 38,
        onRefreshQuotas: vi.fn(),
      }),
    );

    expect(popHtml).toContain("Uso de agy · Predeterminada");
    expect(popHtml).toContain("Sesión de 5 h");
    expect(popHtml).toContain("7 días");
    expect(popHtml).toContain("vuelve");
    expect(popHtml).toContain("8 % usado");
    expect(popHtml).toContain("86 % usado");
    expect(popHtml).toContain("Se corta hasta");
    expect(popHtml).toContain("Quedan 14 % para 6 días: unos 2 % por día.");
    expect(popHtml).toContain("Actualizada hace 1 min");
    expect(popHtml).toContain(">Actualizar<");
  });

  it("estila la columna de 70 px, desenfoque del desplegable, flecha y margen del área principal solo con Anillos", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../theme.css"), "utf8");
    expect(css).toContain(".pas-qedge");
    expect(css).toContain("width: 70px");
    expect(css).toContain("backdrop-filter: blur(24px)");
    expect(css).toContain(".pas-qedge-pop::after");
    expect(css).toContain(".pas-main.has-quota-edge");
  });

  it("1a: sigue los tokens de superficie, borde, texto y pista del tema activo (sin colores fijos)", () => {
    const html = renderToStaticMarkup(
      createElement(QuotaEdgeRail, {
        accounts,
        quotasByAccountId: quotas,
        quotaWindow: "justa",
        quotaWarnPercent: 80,
        nowMs,
        onRefreshQuotas: vi.fn(),
      }),
    );
    expect(html).toContain('fill="var(--side)"');
    expect(html).toContain('stroke="var(--line)"');
    expect(html).toContain('stroke="var(--surf3)"');
    expect(html).not.toContain('fill="#050506"');
    expect(html).not.toContain("rgba(255,255,255,.09)");
    expect(html).not.toContain("rgba(255,255,255,.14)");

    const css = fs.readFileSync(path.resolve(__dirname, "../theme.css"), "utf8");
    const pctRule = css.match(/\.pas-qedge-pct\s*\{[^}]*\}/)?.[0] ?? "";
    expect(pctRule).toContain("var(--tx");
    expect(pctRule).not.toContain("#f5f5f7");
    const codexRule = css.match(/\.pas-qedge\s+\.pas-agent-logo-codex\s+path[\s\S]*?\{[^}]*\}/)?.[0] ?? "";
    expect(codexRule).toContain("var(--tx");
    expect(codexRule).not.toContain("#ffffff");
  });

  it("1b: solo el SVG del anillo se posiciona absoluto para centrar el logo del agente dentro del anillo", () => {
    const html = renderToStaticMarkup(
      createElement(QuotaEdgeRail, {
        accounts,
        quotasByAccountId: quotas,
        quotaWindow: "justa",
        quotaWarnPercent: 80,
        nowMs,
        onRefreshQuotas: vi.fn(),
      }),
    );
    expect(html).toContain('class="pas-qedge-ring-svg"');
    const css = fs.readFileSync(path.resolve(__dirname, "../theme.css"), "utf8");
    expect(css).not.toMatch(/\.pas-qedge-ring\s+svg\s*\{/);
    expect(css).toMatch(/\.pas-qedge-ring\s*>\s*\.pas-qedge-ring-svg\s*\{[^}]*position:\s*absolute/);
  });

  it("1c: separa el relleno cerrado (Z) del contorno abierto para no dibujar una línea suelta en el borde derecho", () => {
    const html = renderToStaticMarkup(
      createElement(QuotaEdgeRail, {
        accounts,
        quotasByAccountId: quotas,
        quotaWindow: "justa",
        quotaWarnPercent: 80,
        nowMs,
        onRefreshQuotas: vi.fn(),
      }),
    );
    const shapeMatch = html.match(/<svg[^>]*class="pas-qedge-shape"[^>]*>([\s\S]*?)<\/svg>/)?.[1] ?? "";
    const paths = Array.from(shapeMatch.matchAll(/<path\b([^>]*)\/?>/g)).map((m) => m[1]);
    expect(paths.length).toBe(2);
    const fillPath = paths.find((attrs) => attrs.includes('fill="var(--side)"')) ?? "";
    const strokePath = paths.find((attrs) => attrs.includes('stroke="var(--line)"')) ?? "";
    expect(fillPath).toContain('stroke="none"');
    expect(fillPath).toContain("Z");
    expect(strokePath).toContain('fill="none"');
    expect(strokePath).not.toContain("Z");
  });
});
