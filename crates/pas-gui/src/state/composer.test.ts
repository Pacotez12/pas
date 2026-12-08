import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appendToComposer,
  isComposerSendBlocked,
  markComposerProgrammaticLoad,
  markComposerUserEdit,
} from "./composer";

describe("state/composer send grace period", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("bloquea Enviar y Enter durante los 400 ms posteriores a cargar texto", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);

    appendToComposer("session-grace", "notas cargadas");

    expect(isComposerSendBlocked("session-grace", 1_399)).toBe(true);
    expect(isComposerSendBlocked("session-grace", 1_400)).toBe(false);
  });

  it("cancela la ventana de gracia cuando el usuario edita", () => {
    vi.useFakeTimers();
    vi.setSystemTime(2_000);

    markComposerProgrammaticLoad("session-edit");
    markComposerUserEdit("session-edit");

    expect(isComposerSendBlocked("session-edit", 2_001)).toBe(false);
  });

  it("permite enviar después de que vencen los 400 ms", () => {
    vi.useFakeTimers();
    vi.setSystemTime(3_000);

    markComposerProgrammaticLoad("session-expired");

    expect(isComposerSendBlocked("session-expired", 3_400)).toBe(false);
  });
});
