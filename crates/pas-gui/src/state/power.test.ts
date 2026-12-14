import { describe, expect, it } from "vitest";
import { powerStatusTooltip, shouldWarnPowerUnavailable } from "./power";

describe("powerStatusTooltip", () => {
  it("arma el tooltip en modo working para 1 y varios agentes", () => {
    const plural = powerStatusTooltip({
      mode: "working",
      active: true,
      working_count: 2,
      available: true,
    });
    expect(plural.title).toBe("La computadora no se va a suspender");
    expect(plural.detail).toBe("2 agentes trabajando. Se libera cuando terminen.");

    const singular = powerStatusTooltip({
      mode: "working",
      active: true,
      working_count: 1,
      available: true,
    });
    expect(singular.title).toBe("La computadora no se va a suspender");
    expect(singular.detail).toBe("1 agente trabajando. Se libera cuando termine.");
  });

  it("arma el tooltip en modo always", () => {
    const always = powerStatusTooltip({
      mode: "always",
      active: true,
      working_count: 0,
      available: true,
    });
    expect(always.title).toBe("La computadora no se va a suspender");
    expect(always.detail).toContain("Siempre");
  });

  it("avisa no disponibilidad solo cuando available es false y el modo no es never", () => {
    expect(shouldWarnPowerUnavailable("never", { mode: "never", active: false, working_count: 0, available: false })).toBe(false);
    expect(shouldWarnPowerUnavailable("working", { mode: "working", active: false, working_count: 0, available: false })).toBe(true);
    expect(shouldWarnPowerUnavailable("always", { mode: "always", active: false, working_count: 0, available: false })).toBe(true);
    expect(shouldWarnPowerUnavailable("working", { mode: "working", active: true, working_count: 1, available: true })).toBe(false);
  });
});
