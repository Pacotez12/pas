import { describe, expect, it } from "vitest";
import type { SessionState } from "../api/pas";
import { closeSessionNeedsConfirmation } from "./sessionClose";

describe("closeSessionNeedsConfirmation", () => {
  it.each([
    ["starting", { state: "starting" }],
    ["running", { state: "running" }],
    ["waiting", { state: "waiting" }],
    ["idle", { state: "idle" }],
  ] satisfies Array<[string, SessionState]>) (
    "%s pide confirmación porque el proceso sigue vivo",
    (_label, state) => {
      expect(closeSessionNeedsConfirmation(state)).toBe(true);
    },
  );

  it.each([
    ["interrupted", { state: "interrupted" }],
    ["exited", { state: "exited", code: 0 }],
  ] satisfies Array<[string, SessionState]>) (
    "%s se puede cerrar directamente porque el proceso ya terminó",
    (_label, state) => {
      expect(closeSessionNeedsConfirmation(state)).toBe(false);
    },
  );
});
