import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AccountInfo, GithubItem, ProjectInfo, WorktreeBranch } from "../api/pas";
import { NewSessionDialog } from "./NewSessionDialog";
import { CreateFromSection } from "./newSession/CreateFromSection";

const projects: ProjectInfo[] = [
  { id: "p1", name: "pas", path: "/home/tester/code/pas", group_id: "g1", group_pinned: false },
];

const accounts: AccountInfo[] = [
  {
    id: "acc-1",
    agent: "claude",
    name: "personal",
    config_dir: "/tmp/claude-personal",
    owned: true,
    created_at: 100,
    hooks_installed: true,
    identity: { email: "dev@example.com", plan: "Pro" },
    color: "#e3b341",
  },
];

const branches: WorktreeBranch[] = [
  { name: "master", remote: null, current: true, worktree_path: null, last_commit_at: 1_700_000_000 },
];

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

describe("F3: pestaña GitHub y reconocimiento en Auto", () => {
  it("muestra la pestaña GitHub con buscador, PRs e issues abiertos", () => {
    const html = renderToStaticMarkup(
      createElement(CreateFromSection, {
        tab: "github",
        onTabChange: vi.fn(),
        baseBranch: "origin/master",
        availableBaseBranches: ["master", "origin/master"],
        onBaseBranchChange: vi.fn(),
        autoInput: "",
        onAutoInputChange: vi.fn(),
        nameInput: "",
        onNameInputChange: vi.fn(),
        branches,
        branchesLoading: false,
        branchesError: null,
        onRetryBranches: vi.fn(),
        selectedBranch: null,
        onSelectBranch: vi.fn(),
        onGoToExistingWorktree: vi.fn(),
        branchQuery: "",
        onBranchQueryChange: vi.fn(),
        githubPrs: prs,
        githubIssues: issues,
        githubQuery: "",
        onGithubQueryChange: vi.fn(),
        githubLoading: false,
        githubError: null,
        onRetryGithub: vi.fn(),
        selectedGithub: { kind: "pr", number: 142, title: "Parser de notificaciones", branch: "pas/parser-notif" },
        onSelectGithub: vi.fn(),
      }),
    );

    expect(html).toContain("GitHub");
    expect(html).toContain("Buscar PRs e issues");
    expect(html).toContain("#142 Parser de notificaciones");
    expect(html).toContain("PR · abierto · pas/parser-notif");
    expect(html).toContain("#138 Anillos que se superponen en 960 px");
    expect(html).toContain("issue · abierto");
  });

  it("muestra el error del backend cuando gh falta o no tiene sesión y mantiene el diálogo usable", () => {
    const ghError =
      "No encontré gh. Instalalo y corré gh auth login; después volvé a intentar.";
    const html = renderToStaticMarkup(
      createElement(CreateFromSection, {
        tab: "github",
        onTabChange: vi.fn(),
        baseBranch: "origin/master",
        availableBaseBranches: ["master", "origin/master"],
        onBaseBranchChange: vi.fn(),
        autoInput: "",
        onAutoInputChange: vi.fn(),
        nameInput: "",
        onNameInputChange: vi.fn(),
        branches,
        branchesLoading: false,
        branchesError: null,
        onRetryBranches: vi.fn(),
        selectedBranch: null,
        onSelectBranch: vi.fn(),
        onGoToExistingWorktree: vi.fn(),
        branchQuery: "",
        onBranchQueryChange: vi.fn(),
        githubPrs: [],
        githubIssues: [],
        githubQuery: "",
        onGithubQueryChange: vi.fn(),
        githubLoading: false,
        githubError: ghError,
        onRetryGithub: vi.fn(),
        selectedGithub: null,
        onSelectGithub: vi.fn(),
      }),
    );

    expect(html).toContain(ghError);
    expect(html).toContain("Reintentar");

    const fullDialogHtml = renderToStaticMarkup(
      createElement(NewSessionDialog, {
        open: true,
        projects,
        accounts,
        quotasByAccountId: new Map(),
        defaultProjectId: "p1",
        initialFolderMode: "new-worktree",
        initialCreateFromTab: "github",
        selectedProjectIdOverride: null,
        onConsumeProjectIdOverride: vi.fn(),
        onRequestAddProject: vi.fn(),
        canSplit: false,
        defaultOpenInSplit: false,
        defaultSplitDir: "row",
        onClose: vi.fn(),
        onSubmit: vi.fn(),
      }),
    );

    expect(fullDialogHtml).toContain("Buscar PRs e issues");
    expect(fullDialogHtml).toContain("Crear");
    expect(fullDialogHtml).toContain("Carpeta principal");

    const autoDialogHtml = renderToStaticMarkup(
      createElement(NewSessionDialog, {
        open: true,
        projects,
        accounts,
        quotasByAccountId: new Map(),
        defaultProjectId: "p1",
        initialFolderMode: "new-worktree",
        initialCreateFromTab: "auto",
        selectedProjectIdOverride: null,
        onConsumeProjectIdOverride: vi.fn(),
        onRequestAddProject: vi.fn(),
        canSplit: false,
        defaultOpenInSplit: false,
        defaultSplitDir: "row",
        onClose: vi.fn(),
        onSubmit: vi.fn(),
      }),
    );
    expect(autoDialogHtml).toContain("Nombre, #142, rama o URL de GitHub");
  });

  it("en Auto ofrece la opción de GitHub arriba al escribir #142 o URL de PR/issue", () => {
    const html = renderToStaticMarkup(
      createElement(CreateFromSection, {
        tab: "auto",
        onTabChange: vi.fn(),
        baseBranch: "origin/master",
        availableBaseBranches: ["master", "origin/master"],
        onBaseBranchChange: vi.fn(),
        autoInput: "#142",
        onAutoInputChange: vi.fn(),
        nameInput: "",
        onNameInputChange: vi.fn(),
        branches,
        branchesLoading: false,
        branchesError: null,
        onRetryBranches: vi.fn(),
        selectedBranch: null,
        onSelectBranch: vi.fn(),
        onGoToExistingWorktree: vi.fn(),
        branchQuery: "",
        onBranchQueryChange: vi.fn(),
        githubPrs: prs,
        githubIssues: issues,
        githubQuery: "",
        onGithubQueryChange: vi.fn(),
        githubLoading: false,
        githubError: null,
        onRetryGithub: vi.fn(),
        selectedGithub: null,
        onSelectGithub: vi.fn(),
      }),
    );

    expect(html).toContain("#142");
    expect(html).toContain("Parser de notificaciones");
    expect(html).toContain("PR · abierto");
  });
});
