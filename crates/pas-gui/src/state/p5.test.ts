import { describe, expect, it } from "vitest";
import { scheduleOptions, scheduledStatusLabel, canRefreshAgy, sendContextOptions, targetLabel } from "./scheduled";

describe("P5 tarea 4", () => {
  it("opciones del menú de programar según la hora actual y scheduled.morning", () => {
    const options = scheduleOptions(new Date(2026, 11, 6, 23, 45), "07:15", false);
    expect(options[3].label).toBe("Mañana a las 07:15");
  });
  it("Cuando vuelva la cuota solo aparece con quota_out", () => {
    expect(scheduleOptions(new Date(), "08:30", true).some((x) => x.label === "Cuando vuelva la cuota")).toBe(true);
    expect(scheduleOptions(new Date(), "08:30", false).some((x) => x.label === "Cuando vuelva la cuota")).toBe(false);
  });
  it("etiquetas de estado de los programados", () => {
    expect(scheduledStatusLabel("pending")).toBe("Pendiente");
    expect(scheduledStatusLabel("sent")).toBe("Enviado");
    expect(scheduledStatusLabel("missed")).toBe("No enviado");
  });
  it("destinos deshabilitados muestran su motivo", () => {
    expect(targetLabel({ enabled: false, reason: "Está trabajando" })).toBe("Está trabajando");
  });
  it("Conversación completa se deshabilita sin transcript", () => {
    expect(sendContextOptions(false).find((x) => x.value === "full")?.disabled).toBe(true);
  });
  it("Actualizar queda deshabilitado cinco minutos después de usarlo", () => {
    expect(canRefreshAgy(100, 100 + 5 * 60_000 - 1)).toBe(false);
    expect(canRefreshAgy(100, 100 + 5 * 60_000)).toBe(true);
  });
});
