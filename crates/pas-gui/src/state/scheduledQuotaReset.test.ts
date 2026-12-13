import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { QuotaOutCard } from "../components/QuotaOutCard";
import { ScheduledPanel } from "../components/ScheduledPanel";
import { resolveQuotaReset, scheduleOptions, UNKNOWN_QUOTA_RESET_MESSAGE } from "./scheduled";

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
    expect(unknownOption?.error).toBe(UNKNOWN_QUOTA_RESET_MESSAGE);
  });

  it("rechaza reset vencido y actualiza al pasar a una segunda expiración", () => {
    const nowMs = new Date(2026, 11, 8, 1, 0, 0).getTime();
    const nowSec = Math.floor(nowMs / 1000);

    expect(
      resolveQuotaReset(nowMs, { resetsAt: nowSec - 1, accountId: "acc-1" }),
    ).toEqual({ error: UNKNOWN_QUOTA_RESET_MESSAGE });
    expect(
      resolveQuotaReset(nowMs, { resetsAt: nowSec, accountId: "acc-1" }),
    ).toEqual({ error: UNKNOWN_QUOTA_RESET_MESSAGE });

    const secondResetSec = nowSec + 7200;
    expect(
      resolveQuotaReset(nowMs, { resetsAt: secondResetSec * 1000, accountId: "acc-1" }),
    ).toEqual({
      at: secondResetSec * 1000,
      trigger: { quota_reset: { ts: secondResetSec, account_id: "acc-1" } },
    });
  });

  it("ScheduledPanel muestra el motivo cuando la cuota sigue agotada y permite reintentar", () => {
    const reason = "La cuota sigue agotada. Revisá el agente y reprogramá el mensaje.";
    const html = renderToStaticMarkup(
      createElement(ScheduledPanel, {
        items: [
          {
            id: "sched-1",
            text: "Seguir con el PR",
            due_at: 1_797_120_000,
            state: "missed",
            reason,
          },
        ],
        onCancel: vi.fn(),
        onSendNow: vi.fn(),
      }),
    );
    expect(html).toContain("Seguir con el PR");
    expect(html).toContain(`No enviado. ${reason}`);
    expect(html).toContain("Enviar ahora");

    const cardHtml = renderToStaticMarkup(
      createElement(QuotaOutCard, {
        resetLabel: "14:30",
        onSchedule: vi.fn(),
      }),
    );
    expect(cardHtml).toContain("Se terminó la cuota");
    expect(cardHtml).toContain("14:30");
    expect(cardHtml).toContain("Programar mensaje");
  });
});
