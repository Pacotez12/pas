import { describe, expect, it, vi } from "vitest";
import { canUndoTurnCheckpoint, formatAgentLabel, resumeAndSendChatPrompt } from "./ChatPane";
import { es } from "../i18n/es";

describe("etiqueta del agente en el composer", () => {
  it("prefiere el modelo conocido y conserva la cuenta", () => {
    const session = { command: ["claude"], model: "Opus 5.5" } as never;
    const account = { agent: "claude", name: "Trabajo" } as never;
    expect(formatAgentLabel(session, account)).toBe("Opus 5.5 · Trabajo");
  });
});

describe("retomar chat interrumpido al enviar", () => {
  it("retoma primero y entrega el mensaje a la sesión nueva sin enviarlo a la vieja", async () => {
    const calls: string[] = [];
    const onResumeInterrupted = vi.fn(async () => {
      calls.push("resume");
      return "new-session-id";
    });
    const sendPrompt = vi.fn(async (targetId: string, text: string) => {
      calls.push(`prompt:${targetId}:${text}`);
    });
    const onClearOldDraft = vi.fn(() => {
      calls.push("clear");
    });

    const ok = await resumeAndSendChatPrompt({
      text: "segundo mensaje",
      onResumeInterrupted,
      sendPrompt,
      onClearOldDraft,
    });

    expect(ok).toBe(true);
    expect(calls).toEqual([
      "resume",
      "clear",
      "prompt:new-session-id:segundo mensaje",
    ]);
  });

  it("no envía el mensaje ni limpia el borrador si falla retomar", async () => {
    const sendPrompt = vi.fn();
    const onClearOldDraft = vi.fn();

    const ok = await resumeAndSendChatPrompt({
      text: "segundo mensaje",
      onResumeInterrupted: async () => undefined,
      sendPrompt,
      onClearOldDraft,
    });

    expect(ok).toBe(false);
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(onClearOldDraft).not.toHaveBeenCalled();
    expect(es.chat.resumingConversation).toBe("Retomando la conversación…");
  });
});

describe("deshacer turno", () => {
  it("solo lo habilita para un checkpoint listo con archivos y turno terminado", () => {
    expect(canUndoTurnCheckpoint(undefined, false)).toBe(false);
    expect(canUndoTurnCheckpoint({ state: "ready", files: 0 } as never, false)).toBe(false);
    expect(canUndoTurnCheckpoint({ state: "ready", files: 1 } as never, true)).toBe(false);
    expect(canUndoTurnCheckpoint({ state: "ready", files: 1 } as never, false)).toBe(true);
  });
});
