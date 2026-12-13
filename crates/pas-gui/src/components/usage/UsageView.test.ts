import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AccountInfo, ProjectInfo, UsageQueryResult } from "../../api/pas";
import { UsageContent } from "./UsageView";

function makeData(): UsageQueryResult {
  return {
    totals: {
      turns: 15,
      input: 1200,
      cached_input: 300,
      cache_write: 0,
      output: 1000,
    },
    previous: {
      turns: 10,
      input: 900,
      cached_input: 200,
      cache_write: 0,
      output: 800,
    },
    by_day: [
      {
        date: "2026-12-01",
        ts: 1796083200,
        turns: 15,
        input: 1200,
        cached_input: 300,
        cache_write: 0,
        output: 1000,
        top_project_id: null,
      },
    ],
    by_project: [
      {
        project_id: null,
        worktree_path: null,
        folder_path: "/tmp/repo-alpha",
        turns: 8,
        input: 600,
        cached_input: 100,
        cache_write: 0,
        output: 600,
      },
      {
        project_id: null,
        worktree_path: null,
        folder_path: "/tmp/repo-beta",
        turns: 5,
        input: 400,
        cached_input: 100,
        cache_write: 0,
        output: 380,
      },
      {
        project_id: null,
        worktree_path: null,
        folder_path: "/tmp/chico-uno",
        turns: 1,
        input: 100,
        cached_input: 50,
        cache_write: 0,
        output: 10,
      },
      {
        project_id: null,
        worktree_path: null,
        folder_path: "/tmp/chico-dos",
        turns: 1,
        input: 100,
        cached_input: 50,
        cache_write: 0,
        output: 10,
      },
    ],
    heat: Array.from({ length: 7 }, () => Array(24).fill(0)),
    rows: [
      {
        project_id: null,
        folder_path: "/tmp/repo-alpha",
        agent: "codex",
        account_id: "cx1",
        turns: 8,
        output: 600,
        cache_ratio: 0.25,
      },
      {
        project_id: null,
        folder_path: "/tmp/repo-beta",
        agent: "claude",
        account_id: "cl1",
        turns: 5,
        output: 380,
        cache_ratio: 0.2,
      },
    ],
    scanned_at: 1796120000,
    unreadable: {},
  };
}

describe("UsageView: carpetas fuera de proyectos", () => {
  it("reemplaza Fuera de proyectos por una fila por carpeta y agrupa las menores al 2 % en Otras carpetas", () => {
    const accounts = new Map<string, AccountInfo>([
      [
        "cx1",
        {
          id: "cx1",
          agent: "codex",
          name: "Codex personal",
          config_dir: "/tmp/codex",
          owned: false,
          created_at: 1,
          hooks_installed: false,
          identity: null,
          color: "#6f9bff",
        },
      ],
      [
        "cl1",
        {
          id: "cl1",
          agent: "claude",
          name: "Claude trabajo",
          config_dir: "/tmp/claude",
          owned: false,
          created_at: 1,
          hooks_installed: false,
          identity: null,
          color: "#d97757",
        },
      ],
    ]);

    const html = renderToStaticMarkup(
      createElement(UsageContent, {
        data: makeData(),
        previousDays: [],
        projects: new Map<string, ProjectInfo>(),
        accounts,
        sessions: [],
        onOpenSession: vi.fn(),
      }),
    );

    expect(html).not.toContain("Fuera de proyectos");
    expect(html).toContain("repo-alpha");
    expect(html).toContain("/tmp/repo-alpha");
    expect(html).toContain("repo-beta");
    expect(html).toContain("/tmp/repo-beta");
    expect(html).toContain("Otras carpetas");
    expect(html).not.toContain("chico-uno");
    expect(html).not.toContain("chico-dos");
  });
});
