import { describe, expect, it } from "vitest";
import { colorForPr } from "./PrPill";

describe("estado del PR", () => {
  it("prioriza un check fallado sobre comentarios y trabajo", () => {
    expect(colorForPr({ state: "open", checks: [{ name: "build", state: "running" }, { name: "tests", state: "failed" }], unresolved_comments: 1 })).toBe("err");
  });
  it("muestra mergeado en verde", () => {
    expect(colorForPr({ state: "merged", checks: [{ name: "tests", state: "failed" }], unresolved_comments: 1 })).toBe("ok");
  });
});
