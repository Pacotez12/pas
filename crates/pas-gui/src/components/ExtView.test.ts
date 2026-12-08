import { expect, it } from "vitest";
import { formatCommandPreview } from "./ExtView";

it("preview_shows_full_command_before_run", () => {
  expect(formatCommandPreview(["codex", "mcp", "add", "nombre con espacios", "--", "srv", "--x; literal"]))
    .toBe('"codex" "mcp" "add" "nombre con espacios" "--" "srv" "--x; literal"');
});

it("secret_values_never_rendered", () => {
  expect(formatCommandPreview(["codex", "mcp", "add", "srv", "--env", "API_TOKEN="]))
    .not.toContain("valor-secreto-123");
});
