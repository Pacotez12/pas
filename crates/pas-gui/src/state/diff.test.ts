import { describe, expect, it } from "vitest";
import { parseUnified } from "./diff";

describe("parseUnified", () => {
  it("maneja CRLF y '\\ No newline at end of file' sin correr los números de línea", () => {
    const unified = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -10,4 +10,5 @@ function demo() {",
      " const a = 1;\r",
      "-const b = 2;\r",
      "+const b = 3;\r",
      "+const c = 4;\r",
      " return a + b;\r",
      "\\ No newline at end of file",
    ].join("\n");

    const hunks = parseUnified(unified);
    expect(hunks).toHaveLength(1);
    expect(hunks[0].header).toBe("@@ -10,4 +10,5 @@ function demo() {");
    expect(hunks[0].lines).toEqual([
      { kind: "ctx", oldNo: 10, newNo: 10, text: "const a = 1;" },
      { kind: "del", oldNo: 11, text: "const b = 2;" },
      { kind: "add", newNo: 11, text: "const b = 3;" },
      { kind: "add", newNo: 12, text: "const c = 4;" },
      { kind: "ctx", oldNo: 12, newNo: 13, text: "return a + b;" },
    ]);
  });

  it("numera vieja y nueva línea correctamente entre múltiples hunks", () => {
    const unified = [
      "@@ -2,2 +2,2 @@",
      " uno",
      "-dos",
      "+DOS",
      "@@ -20,2 +20,3 @@",
      " veinte",
      "+veintiuno",
      " veintidós",
    ].join("\n");

    const hunks = parseUnified(unified);
    expect(hunks).toHaveLength(2);
    expect(hunks[0].lines[1]).toEqual({ kind: "del", oldNo: 3, text: "dos" });
    expect(hunks[0].lines[2]).toEqual({ kind: "add", newNo: 3, text: "DOS" });
    expect(hunks[1].lines[0]).toEqual({ kind: "ctx", oldNo: 20, newNo: 20, text: "veinte" });
    expect(hunks[1].lines[1]).toEqual({ kind: "add", newNo: 21, text: "veintiuno" });
    expect(hunks[1].lines[2]).toEqual({ kind: "ctx", oldNo: 21, newNo: 22, text: "veintidós" });
  });
});
