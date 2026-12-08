// Aceptación 2026-12-07: los mensajes de error no quedan con punto doble cuando el detalle ya termina en punto.
import { describe, expect, it } from "vitest";
import { es } from "./es";

describe("mensajes de error", () => {
  it("actionFailed y loadFailed no duplican el punto final del detalle", () => {
    const a = es.errors.actionFailed("enviar el mensaje", "La sesión X no es de tipo chat.");
    expect(a).not.toContain("..");
    expect(a).toBe("No se pudo enviar el mensaje: La sesión X no es de tipo chat. Probá de nuevo.");
    expect(es.errors.actionFailed("guardar", "sin permiso")).toBe("No se pudo guardar: sin permiso. Probá de nuevo.");
    expect(es.errors.loadFailed("socket cerrado.")).not.toContain("..");
  });
});
