import { expect, it } from "vitest";
import { shouldRefreshPr } from "./PrControls";

it("solo consulta un PR abierto mientras la ventana está visible", () => {
  expect(shouldRefreshPr("open", true)).toBe(true);
  expect(shouldRefreshPr("open", false)).toBe(false);
  expect(shouldRefreshPr("merged", true)).toBe(false);
  expect(shouldRefreshPr("closed", true)).toBe(false);
});
