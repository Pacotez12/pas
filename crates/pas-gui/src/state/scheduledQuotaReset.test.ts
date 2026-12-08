import { describe, expect, it } from "vitest";
import { scheduleOptions } from "./scheduled";

describe("cuando vuelva la cuota", () => {
  it("cuando_vuelva_la_cuota_programa_con_trigger_quota_reset", () => {
    const now = new Date(2026, 11, 8, 1, 0, 0);
    const resetSec = Math.floor(now.getTime() / 1000) + 3600;

    const withKnownReset = scheduleOptions(now, "08:30", true, {
      resetsAt: resetSec,
      accountId: "acc-1",
    });
    const knownOption = withKnownReset.find((x) => x.label === "Cuando vuelva la cuota");
    expect(knownOption).toBeDefined();
    expect(knownOption?.at).toBe(resetSec * 1000);
    expect(knownOption?.trigger).toEqual({
      quota_reset: { ts: resetSec, account_id: "acc-1" },
    });
    expect(knownOption?.error).toBeUndefined();

    const withoutKnownReset = scheduleOptions(now, "08:30", true, {
      resetsAt: null,
      accountId: "acc-1",
    });
    const unknownOption = withoutKnownReset.find((x) => x.label === "Cuando vuelva la cuota");
    expect(unknownOption).toBeDefined();
    expect(unknownOption?.at).toBeUndefined();
    expect(unknownOption?.trigger).toBeUndefined();
    expect(unknownOption?.error).toBe("No sé cuándo vuelve la cuota de esta cuenta. Elegí una hora.");
  });
});
