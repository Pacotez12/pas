// Aceptación 2026-12-07 (rediseño, etapa 1): saludo de la bienvenida.
// Escrita por el orquestador; no se cambia para que pase.
import { describe, expect, it } from "vitest";
import { greetingFor } from "./greeting";

const at = (h: number, m = 0) => new Date(2026, 11, 7, h, m);

describe("greetingFor", () => {
  it("Buen día de 05:00 a 11:59", () => {
    expect(greetingFor(at(5))).toBe("Buen día.");
    expect(greetingFor(at(9, 30))).toBe("Buen día.");
    expect(greetingFor(at(11, 59))).toBe("Buen día.");
  });
  it("Buenas tardes de 12:00 a 19:59", () => {
    expect(greetingFor(at(12))).toBe("Buenas tardes.");
    expect(greetingFor(at(19, 59))).toBe("Buenas tardes.");
  });
  it("Buenas noches de 20:00 a 04:59", () => {
    expect(greetingFor(at(20))).toBe("Buenas noches.");
    expect(greetingFor(at(0))).toBe("Buenas noches.");
    expect(greetingFor(at(4, 59))).toBe("Buenas noches.");
  });
});
