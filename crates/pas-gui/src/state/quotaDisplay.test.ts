import { describe, expect, it } from "vitest";
import type { Quota } from "../api/pas";
import {
  AGY_EXTRA_RESET_NOTE,
  DEFAULT_QUOTA_APPEARANCE,
  buildQuotaCutoffNotice,
  computeDailyPace,
  formatCutoffDate,
  formatUpdatedAgo,
  isQuotaOverThreshold,
  pickQuotaWindow,
  remainingPercentOf,
  resolveQuotaAppearance,
} from "./quotaDisplay";

describe("quotaDisplay", () => {
  it("resolves default quota appearance preferences with Anillos as default", () => {
    expect(DEFAULT_QUOTA_APPEARANCE).toEqual({
      quota_style: "anillos",
      quota_window: "justa",
      quota_warn_percent: 80,
      quota_show_collapsed: true,
      quota_show_status_bar: false,
    });
    expect(resolveQuotaAppearance({ quota_style: "barras", quota_warn_percent: 70 })).toEqual({
      quota_style: "barras",
      quota_window: "justa",
      quota_warn_percent: 70,
      quota_show_collapsed: true,
      quota_show_status_bar: false,
    });
  });

  it("picks the most constrained window for 'justa' and respects explicit 5h/7d", () => {
    const quota: Quota = {
      five_h: { used_percent: 19, resets_at: 1000 },
      week: { used_percent: 50, resets_at: 2000 },
      updated_at: 900,
    };
    expect(pickQuotaWindow(quota, "justa")?.kind).toBe("7d");
    expect(pickQuotaWindow(quota, "5h")?.kind).toBe("5h");
    expect(pickQuotaWindow(quota, "7d")?.kind).toBe("7d");

    const fiveHourHot: Quota = {
      five_h: { used_percent: 73, resets_at: 1000 },
      week: { used_percent: 7, resets_at: 2000 },
      updated_at: 900,
    };
    expect(pickQuotaWindow(fiveHourHot, "justa")?.kind).toBe("5h");
    expect(pickQuotaWindow(null, "justa")).toBeNull();
  });

  it("computes remaining percentage and threshold checks", () => {
    expect(remainingPercentOf({ used_percent: 8, resets_at: 0 })).toBe(92);
    expect(remainingPercentOf({ used_percent: 86.2, resets_at: 0 })).toBe(14);
    expect(remainingPercentOf({ used_percent: 120, resets_at: 0 })).toBe(0);

    expect(isQuotaOverThreshold(79, 80)).toBe(false);
    expect(isQuotaOverThreshold(80, 80)).toBe(true);
    expect(isQuotaOverThreshold(72, 70)).toBe(true);
    expect(isQuotaOverThreshold(85, 90)).toBe(false);
  });

  it("computes floored daily pace or hours when less than 1 day remains", () => {
    const now = new Date(2026, 11, 13, 13, 0, 0).getTime();
    const reset6d = Math.floor(new Date(2026, 11, 19, 23, 46, 0).getTime() / 1000);
    expect(computeDailyPace(14, reset6d, now)).toEqual({
      kind: "days",
      days: 6,
      perDay: 2,
    });

    const reset5h = Math.floor(new Date(2026, 11, 13, 18, 30, 0).getTime() / 1000);
    expect(computeDailyPace(14, reset5h, now)).toEqual({
      kind: "hours",
      hours: 5,
    });
  });

  it("formats cutoff date and cutoff notices for normal, <1d, 100%, and agy", () => {
    const now = new Date(2026, 11, 13, 13, 0, 0).getTime();
    const resetSat = Math.floor(new Date(2026, 11, 19, 23, 46, 0).getTime() / 1000);
    expect(formatCutoffDate(resetSat)).toBe("sáb 19/12 23:46");

    // Below threshold -> null
    expect(
      buildQuotaCutoffNotice(
        { five_h: null, week: { used_percent: 79, resets_at: resetSat }, updated_at: 100 },
        { threshold: 80, nowMs: now, agent: "claude" },
      ),
    ).toBeNull();

    // 86% on Claude -> no agy extra reset note
    expect(
      buildQuotaCutoffNotice(
        { five_h: null, week: { used_percent: 86, resets_at: resetSat }, updated_at: 100 },
        { threshold: 80, nowMs: now, agent: "claude" },
      ),
    ).toEqual({
      title: "Se corta hasta sáb 19/12 23:46",
      detail: "Quedan 14 % para 6 días: unos 2 % por día.",
    });

    // 86% on agy -> includes extra reset note
    expect(
      buildQuotaCutoffNotice(
        { five_h: null, week: { used_percent: 86, resets_at: resetSat }, updated_at: 100 },
        { threshold: 80, nowMs: now, agent: "agy" },
      ),
    ).toEqual({
      title: "Se corta hasta sáb 19/12 23:46",
      detail: `Quedan 14 % para 6 días: unos 2 % por día. ${AGY_EXTRA_RESET_NOTE}`,
    });

    // < 1 day remaining
    const resetIn5h = Math.floor(new Date(2026, 11, 13, 18, 30, 0).getTime() / 1000);
    const soon = buildQuotaCutoffNotice(
      { five_h: null, week: { used_percent: 86, resets_at: resetIn5h }, updated_at: 100 },
      { threshold: 80, nowMs: now, agent: "claude" },
    );
    expect(soon?.detail).toContain("quedan 5 horas");

    // 100% -> Sin cuota hasta ... without pace
    expect(
      buildQuotaCutoffNotice(
        { five_h: null, week: { used_percent: 100, resets_at: resetSat }, updated_at: 100 },
        { threshold: 80, nowMs: now, agent: "claude" },
      ),
    ).toEqual({
      title: "Sin cuota hasta sáb 19/12 23:46",
      detail: null,
    });
    expect(
      buildQuotaCutoffNotice(
        { five_h: null, week: { used_percent: 100, resets_at: resetSat }, updated_at: 100 },
        { threshold: 80, nowMs: now, agent: "agy" },
      ),
    ).toEqual({
      title: "Sin cuota hasta sáb 19/12 23:46",
      detail: AGY_EXTRA_RESET_NOTE,
    });
  });

  it("formats updated_at age and Codex note", () => {
    const nowMs = 1_797_120_600_000;
    const nowSec = Math.floor(nowMs / 1000);
    expect(formatUpdatedAgo(nowSec - 120, nowMs, "claude")).toBe("actualizada hace 2 min");
    expect(formatUpdatedAgo(nowSec - 3 * 3600, nowMs, "codex")).toBe(
      "actualizada hace 3 h · se actualiza cuando usás Codex",
    );
    expect(formatUpdatedAgo(null, nowMs, "codex")).toBe("se actualiza cuando usás Codex");
    expect(formatUpdatedAgo(null, nowMs, "claude")).toBeNull();
  });
});
