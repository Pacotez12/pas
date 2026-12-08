import { describe, expect, it } from "vitest";
import { groupUsageByProject } from "./usage";

describe("uso: desglose por worktree", () => {
  it("agrupa por proyecto y worktree, suma métricas y nombra la última carpeta", () => {
    const groups = groupUsageByProject([
      { project_id: "pas", worktree_path: null, turns: 2, input: 20, cached_input: 4, cache_write: 1, output: 100 },
      { project_id: "pas", worktree_path: "/home/me/pas/.worktrees/p10", turns: 3, input: 30, cached_input: 6, cache_write: 2, output: 250 },
      { project_id: "pas", worktree_path: "/home/me/pas/.worktrees/p10", turns: 1, input: 10, cached_input: 2, cache_write: 1, output: 50 },
      { project_id: "otro", worktree_path: "/home/me/otro", turns: 1, input: 10, cached_input: 0, cache_write: 0, output: 20 },
    ]);

    expect(groups).toEqual([
      {
        project_id: "pas",
        turns: 6,
        input: 60,
        cached_input: 12,
        cache_write: 4,
        output: 400,
        worktrees: [
          { path: "/home/me/pas/.worktrees/p10", name: "p10", turns: 4, input: 40, cached_input: 8, cache_write: 3, output: 300 },
          { path: null, name: "carpeta principal", turns: 2, input: 20, cached_input: 4, cache_write: 1, output: 100 },
        ],
      },
      {
        project_id: "otro",
        turns: 1,
        input: 10,
        cached_input: 0,
        cache_write: 0,
        output: 20,
        worktrees: [{ path: "/home/me/otro", name: "otro", turns: 1, input: 10, cached_input: 0, cache_write: 0, output: 20 }],
      },
    ]);
  });

  it("marca si un proyecto tiene más de un worktree para decidir el desglose", () => {
    const [single, multiple] = [
      groupUsageByProject([{ project_id: "single", worktree_path: null, turns: 1, input: 0, cached_input: 0, cache_write: 0, output: 10 }])[0],
      groupUsageByProject([
        { project_id: "many", worktree_path: null, turns: 1, input: 0, cached_input: 0, cache_write: 0, output: 10 },
        { project_id: "many", worktree_path: "/tmp/feature", turns: 1, input: 0, cached_input: 0, cache_write: 0, output: 10 },
      ])[0],
    ];

    expect(single.worktrees).toHaveLength(1);
    expect(multiple.worktrees).toHaveLength(2);
  });
});
