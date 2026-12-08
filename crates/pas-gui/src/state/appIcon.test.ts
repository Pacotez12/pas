// Aceptación 2026-12-07: rediseño etapa 4, Tarea 10. Escrita por el orquestador; no se cambia para que pase.
// Contrato (src/state/appIcon.ts):
//  - APP_ICON_VARIANTS: [{id, nameKey, descKey}] en orden dorado, medianoche, azul, papel, oro (sin "custom").
//  - nextIcon(id, dir: 1 | -1): da la vuelta; desde "custom" con 1 va a "dorado" y con -1 a "oro".
//  - chooseIcon(current, next, set: (v, path?) => Promise<void>, customPath?): Promise<{ selected: AppIconVariant; error: string | null }>
//      llama set(next, customPath); si resuelve => { selected: next, error: null }; si rechaza => { selected: current, error: mensaje del error tal cual
//      (los errores de la Tarea 9 ya vienen en castellano) }. Así el selector nunca queda marcando un ícono que no se aplicó.
import { describe, expect, it, vi } from "vitest";
import { APP_ICON_VARIANTS, chooseIcon, nextIcon } from "./appIcon";

describe("appIcon", () => {
  it("variantes en orden", () => {
    expect(APP_ICON_VARIANTS.map((v) => v.id)).toEqual(["dorado", "medianoche", "azul", "papel", "oro"]);
    for (const v of APP_ICON_VARIANTS) {
      expect(v.nameKey).toBeTruthy();
      expect(v.descKey).toBeTruthy();
    }
  });

  it("nextIcon da la vuelta", () => {
    expect(nextIcon("oro", 1)).toBe("dorado");
    expect(nextIcon("dorado", -1)).toBe("oro");
    expect(nextIcon("dorado", 1)).toBe("medianoche");
    expect(nextIcon("custom", 1)).toBe("dorado");
    expect(nextIcon("custom", -1)).toBe("oro");
  });

  it("chooseIcon aplica o conserva la selección con el error", async () => {
    const ok = vi.fn(() => Promise.resolve());
    expect(await chooseIcon("dorado", "azul", ok)).toEqual({ selected: "azul", error: null });
    expect(ok).toHaveBeenCalledWith("azul", undefined);

    const msg = "La imagen tiene que ser cuadrada. Recortala y probá de nuevo.";
    const bad = vi.fn(() => Promise.reject(msg));
    expect(await chooseIcon("azul", "custom", bad, "/tmp/x.png")).toEqual({ selected: "azul", error: msg });
    expect(bad).toHaveBeenCalledWith("custom", "/tmp/x.png");

    const badErr = vi.fn(() => Promise.reject(new Error("La imagen tiene que ser PNG. Elegí un archivo .png.")));
    expect((await chooseIcon("oro", "custom", badErr, "/tmp/a.jpg")).error).toBe("La imagen tiene que ser PNG. Elegí un archivo .png.");
  });
});
