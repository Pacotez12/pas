import { describe, expect, it } from "vitest";
import { sessionIndicatorSpec } from "./SessionStateIndicator";

describe("sessionIndicatorSpec", () => {
  it("elige el icono correcto para cada estado trabajado", () => {
    expect(sessionIndicatorSpec({ state: "running" }, true)).toMatchObject({ icon: "running", state: "running" });
    expect(sessionIndicatorSpec({ state: "waiting" })).toEqual({
      icon: "waiting",
      state: "waiting",
    });
    expect(sessionIndicatorSpec({ state: "idle" }, true)).toMatchObject({ icon: "done", state: "done" });
    expect(sessionIndicatorSpec({ state: "exited", code: 0 }, true)).toMatchObject({ icon: "done", state: "done" });
    expect(sessionIndicatorSpec({ state: "exited", code: 3 }, true)).toMatchObject({ icon: "failed", state: "failed" });
    expect(sessionIndicatorSpec({ state: "interrupted" }, true)).toMatchObject({ icon: "interrupted", state: "interrupted" });
  });

  it("no muestra nada si la sesión nunca trabajó", () => {
    expect(sessionIndicatorSpec({ state: "idle" }, false)).toEqual({ icon: null, state: null });
    expect(sessionIndicatorSpec(undefined, false)).toEqual({ icon: null, state: null });
  });
});
