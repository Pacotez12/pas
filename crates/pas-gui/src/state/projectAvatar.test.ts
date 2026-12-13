// Contrato (src/state/projectAvatar.ts): ownerAvatarUrl(owner) → https://github.com/<owner>.png?size=64, null sin dueño.
// Sin foto, la barra muestra la carpeta gris (ver components/Sidebar.test.ts).
import { describe, expect, it } from "vitest";
import { ownerAvatarUrl } from "./projectAvatar";

describe("projectAvatar", () => {
  it("arma la URL de la foto del dueño en GitHub", () => {
    expect(ownerAvatarUrl("pacotez12")).toBe("https://github.com/pacotez12.png?size=64");
    expect(ownerAvatarUrl(null)).toBeNull();
    expect(ownerAvatarUrl(undefined)).toBeNull();
    expect(ownerAvatarUrl("")).toBeNull();
  });
});
