import { describe, expect, it } from "vitest";
import { scheduleOptions } from "./scheduled";

describe("scheduleOptions", () => {
  it("uses the configured morning on the next calendar day", () => {
    const now = new Date(2026, 11, 6, 23, 45);
    const options = scheduleOptions(now, "07:15", false);
    expect(options.map(x => x.label)).toEqual(["Enviar ahora", "En 30 minutos", "En 2 horas", "Mañana a las 07:15", "Elegir fecha y hora…"]);
    expect(options[3].at).toEqual(new Date(2026, 11, 7, 7, 15).getTime());
  });
  it("offers quota reset only when the session is out", () => {
    expect(scheduleOptions(new Date(), "08:30", true).map(x => x.label)).toContain("Cuando vuelva la cuota");
    expect(scheduleOptions(new Date(), "08:30", false).map(x => x.label)).not.toContain("Cuando vuelva la cuota");
  });
});
