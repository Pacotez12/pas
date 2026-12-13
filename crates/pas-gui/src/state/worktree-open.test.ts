import { describe, expect, it } from "vitest";
import { filterOpenWorktreeBranches, openWorktreeBranchHint } from "./worktree-open";

const branches = [
  { name: "main", remote: null, current: true, worktree_path: null, last_commit_at: 1 },
  { name: "fix/ui", remote: null, current: false, worktree_path: "/tmp/fix-ui", last_commit_at: 2 },
  { name: "docs/guide", remote: "origin", current: false, worktree_path: null, last_commit_at: 3 },
];

describe("abrir worktree", () => {
  it("filtra por nombre y mantiene locales antes que remotas", () => {
    expect(filterOpenWorktreeBranches([...branches].reverse(), "/").map((b) => b.name)).toEqual(["fix/ui", "docs/guide"]);
  });

  it("describe la rama principal, el worktree existente y el tracking remoto", () => {
    expect(openWorktreeBranchHint(branches[0])).toBe("en la carpeta principal");
    expect(openWorktreeBranchHint(branches[1])).toBe("ya tiene worktree · Ir");
    expect(openWorktreeBranchHint(branches[2])).toBe("Crea la rama local docs/guide siguiendo a origin/docs/guide.");
  });
});
