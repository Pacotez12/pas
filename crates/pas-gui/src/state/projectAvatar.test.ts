// Aceptación 2026-12-07: foto del dueño o iniciales por proyecto (mockup 2026-12-07-barra-avatar.html).
// Contrato (src/state/projectAvatar.ts):
//  - ownerAvatarUrl(owner: string | null | undefined): string | null → https://github.com/<owner>.png?size=64 (null sin dueño)
//  - projectInitials(name): 2 letras en mayúscula; dos palabras o más → inicial de las dos primeras
//    (separadores: espacio, guion, guion bajo, punto); una palabra → sus dos primeras letras; vacío → "?".
//  - projectColor(id): color fijo por proyecto, siempre el mismo para el mismo id, de una paleta de 8 colores
//    (formato #rrggbb), con texto blanco legible.
import { describe, expect, it } from "vitest";
import { ownerAvatarUrl, projectColor, projectInitials } from "./projectAvatar";

describe("projectAvatar", () => {
  it("arma la URL de la foto del dueño en GitHub", () => {
    expect(ownerAvatarUrl("pacotez12")).toBe("https://github.com/pacotez12.png?size=64");
    expect(ownerAvatarUrl(null)).toBeNull();
    expect(ownerAvatarUrl(undefined)).toBeNull();
    expect(ownerAvatarUrl("")).toBeNull();
  });
  it("iniciales", () => {
    expect(projectInitials("Sistema")).toBe("SI");
    expect(projectInitials("pedidos_rest")).toBe("PR");
    expect(projectInitials("app personal de gastos")).toBe("AP");
    expect(projectInitials("pas")).toBe("PA");
    expect(projectInitials("x")).toBe("X");
    expect(projectInitials("  ")).toBe("?");
  });
  it("color fijo por proyecto", () => {
    expect(projectColor("7a861078")).toBe(projectColor("7a861078"));
    expect(projectColor("7a861078")).toMatch(/^#[0-9a-f]{6}$/);
    const colors = new Set(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"].map(projectColor));
    expect(colors.size).toBeGreaterThan(3);
  });
});
