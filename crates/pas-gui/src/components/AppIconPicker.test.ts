import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AppIconPicker } from "./AppIconPicker";
import { AppearanceSettings } from "./AppearanceSettings";

describe("AppIconPicker", () => {
  it("renderiza el ícono grande, las flechas, los 5 chicos, Personalizado… y las vistas previas", () => {
    const html = renderToStaticMarkup(
      createElement(AppIconPicker, {
        value: "dorado",
        onApply: vi.fn(() => Promise.resolve()),
      }),
    );

    expect(html).toContain('data-testid="app-icon-card"');
    expect(html).toContain('data-testid="app-icon-big"');
    expect(html).toContain('data-testid="app-icon-prev"');
    expect(html).toContain('data-testid="app-icon-next"');
    expect(html).toContain('data-testid="app-icon-name"');
    expect(html).toContain('data-testid="app-icon-custom"');
    expect(html).toContain("Personalizado…");
    expect(html).toContain("Dorado");
    expect(html).toContain("Así se ve en el dock");
    expect(html).toContain("Así se ve en la ventana");

    const variants = [...html.matchAll(/data-variant="([^"]+)"/g)].map((m) => m[1]);
    expect(variants).toEqual(["dorado", "medianoche", "azul", "papel", "oro"]);
  });

  it("marca el ícono activo con aria-pressed y muestra su nombre", () => {
    const html = renderToStaticMarkup(
      createElement(AppIconPicker, {
        value: "medianoche",
        onApply: vi.fn(() => Promise.resolve()),
      }),
    );

    expect(html).toContain("Medianoche");
    expect(html).toMatch(/data-variant="medianoche"[^>]*aria-pressed="true"/);
    expect(html).toMatch(/data-variant="dorado"[^>]*aria-pressed="false"/);
  });

  it("muestra estado personalizado sin marcar ninguno de los 5 chicos", () => {
    const html = renderToStaticMarkup(
      createElement(AppIconPicker, {
        value: "custom",
        onApply: vi.fn(() => Promise.resolve()),
      }),
    );

    expect(html).toContain("Personalizado");
    expect(html).toContain("Tu imagen");
    expect(html).not.toContain('aria-pressed="true"');
  });
});

describe("AppearanceSettings con selector de ícono", () => {
  it("incluye la tarjeta del ícono y la nota de reabrir pas", () => {
    const html = renderToStaticMarkup(createElement(AppearanceSettings));
    expect(html).toContain('data-testid="app-icon-card"');
    expect(html).toContain("Se ve al reabrir pas.");
  });

  it("define las reglas CSS de intercambio y movimiento reducido", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../theme.css"), "utf8");
    expect(css).toMatch(/\.pas-icon-tile\s*\{[^}]*250ms[^}]*--ease-pas/);
    expect(css).toMatch(/\.pas-icon-tile\.is-swapping\s*\{[^}]*scale\(0\.9\)/);
    expect(css).toMatch(/\.pas-icon-tile\.is-swapping\s*\{[^}]*opacity:\s*0?\.3/);
  });
});
