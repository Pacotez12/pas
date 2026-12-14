import { describe, expect, it } from "vitest";
import type { GithubItem, WorktreeBranch } from "../api/pas";
import {
  createInitialGithubTabState,
  githubTabResolve,
  githubTabStartLoading,
  mergeGithubItems,
  parseAutoGithubRef,
  resolveAutoGithubCandidates,
} from "./githubCreateFrom";
import { resolveAutoWorktreeTarget } from "./newSession";

describe("githubCreateFrom: parseo de #n y URLs de PR/issue", () => {
  it("reconoce #n y URLs de pull request e issue de GitHub", () => {
    expect(parseAutoGithubRef("#142")).toEqual({
      kind: "number",
      number: 142,
      raw: "#142",
    });
    expect(parseAutoGithubRef("  #7  ")).toEqual({
      kind: "number",
      number: 7,
      raw: "#7",
    });
    expect(parseAutoGithubRef("https://github.com/usuario-demo/app-ejemplo/pull/142")).toEqual({
      kind: "pr",
      number: 142,
      raw: "https://github.com/usuario-demo/app-ejemplo/pull/142",
    });
    expect(
      parseAutoGithubRef("github.com/usuario-demo/app-ejemplo/pull/142/files?w=1"),
    ).toEqual({
      kind: "pr",
      number: 142,
      raw: "github.com/usuario-demo/app-ejemplo/pull/142/files?w=1",
    });
    expect(
      parseAutoGithubRef("https://github.com/usuario-demo/app-ejemplo/issues/138#issuecomment-5"),
    ).toEqual({
      kind: "issue",
      number: 138,
      raw: "https://github.com/usuario-demo/app-ejemplo/issues/138#issuecomment-5",
    });
  });

  it("ignora entradas que no son referencias válidas de GitHub", () => {
    expect(parseAutoGithubRef("")).toBeNull();
    expect(parseAutoGithubRef("#0")).toBeNull();
    expect(parseAutoGithubRef("#abc")).toBeNull();
    expect(parseAutoGithubRef("feat/142-algo")).toBeNull();
    expect(parseAutoGithubRef("https://ejemplo.local/repo/pull/12")).toBeNull();
  });

  it("en Auto reconoce #n o URL de GitHub antes de crear rama nueva", () => {
    const branches: WorktreeBranch[] = [
      { name: "master", remote: null, current: true, worktree_path: null, last_commit_at: 100 },
    ];
    expect(resolveAutoWorktreeTarget("#142", branches)).toEqual({
      kind: "github-ref",
      ref: { kind: "number", number: 142, raw: "#142" },
    });
    expect(
      resolveAutoWorktreeTarget("https://github.com/usuario-demo/pas/issues/138", branches),
    ).toEqual({
      kind: "github-ref",
      ref: {
        kind: "issue",
        number: 138,
        raw: "https://github.com/usuario-demo/pas/issues/138",
      },
    });
  });
});

describe("githubCreateFrom: estado de la pestaña GitHub, mezcla y error de gh", () => {
  const prs: GithubItem[] = [
    {
      number: 142,
      title: "Parser de notificaciones",
      author: "dev-uno",
      branch: "pas/parser-notif",
      url: "https://github.com/usuario-demo/pas/pull/142",
      updated: "2026-12-13T20:00:00Z",
    },
  ];
  const issues: GithubItem[] = [
    {
      number: 138,
      title: "Anillos que se superponen en 960 px",
      author: "dev-dos",
      url: "https://github.com/usuario-demo/pas/issues/138",
      updated: "2026-12-13T21:00:00Z",
    },
  ];

  it("mezcla PRs e issues ordenados por fecha de actualización descendente", () => {
    const merged = mergeGithubItems(prs, issues);
    expect(merged.map((i) => `${i.kind}:${i.item.number}`)).toEqual([
      "issue:138",
      "pr:142",
    ]);
  });

  it("maneja estado de carga y error del backend cuando falta gh o no hay sesión", () => {
    const init = createInitialGithubTabState();
    const loading = githubTabStartLoading(init);
    expect(loading.loading).toBe(true);
    expect(loading.error).toBeNull();

    const ghMissing =
      "No encontré gh. Instalalo y corré gh auth login; después volvé a intentar.";
    const failed = githubTabResolve(loading, {
      prError: ghMissing,
      issueError: ghMissing,
    });
    expect(failed.loading).toBe(false);
    expect(failed.error).toBe(ghMissing);
    expect(failed.prs).toEqual([]);
    expect(failed.issues).toEqual([]);
  });

  it("conserva los resultados que sí respondieron si solo falla uno de los dos listados", () => {
    const loading = githubTabStartLoading(createInitialGithubTabState());
    const partial = githubTabResolve(loading, {
      prs,
      issueError: "gh falló al listar issues. Revisá gh auth status y volvé a intentar.",
    });
    expect(partial.loading).toBe(false);
    expect(partial.prs).toHaveLength(1);
    expect(partial.issues).toEqual([]);
    expect(partial.error).toContain("gh falló al listar issues");
  });

  it("resuelve candidatos en Auto para #n según los items cargados o ambos si aún no aparece", () => {
    const fromLoaded = resolveAutoGithubCandidates(
      { kind: "number", number: 142, raw: "#142" },
      prs,
      issues,
    );
    expect(fromLoaded).toEqual([
      {
        kind: "pr",
        number: 142,
        title: "Parser de notificaciones",
        branch: "pas/parser-notif",
      },
    ]);

    const unknownNumber = resolveAutoGithubCandidates(
      { kind: "number", number: 999, raw: "#999" },
      prs,
      issues,
    );
    expect(unknownNumber.map((c) => c.kind)).toEqual(["pr", "issue"]);
  });
});
