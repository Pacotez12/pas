import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AccountInfo, ProjectInfo, WorktreeBranch } from "../api/pas";
import { OpenWorktreeDialog } from "./WorktreeDialogs";

const project: ProjectInfo = {
  id: "project-neutral",
  name: "proyecto",
  path: "/tmp/proyecto",
  group_id: "group-neutral",
  group_pinned: false,
};

const branches: WorktreeBranch[] = [
  { name: "main", remote: null, current: true, worktree_path: null, last_commit_at: 1 },
  { name: "feature/ui", remote: null, current: false, worktree_path: null, last_commit_at: 2 },
];

const branchWithExistingWorktree: WorktreeBranch = {
  name: "feature/existente",
  remote: null,
  current: false,
  worktree_path: "/tmp/worktrees/proyecto/feature-existente",
  last_commit_at: 2,
};

const accounts: AccountInfo[] = [{
  id: "account-neutral",
  agent: "claude",
  name: "Cuenta local",
  config_dir: "/tmp/config",
  owned: true,
  created_at: 0,
  hooks_installed: true,
  identity: null,
  color: "#888888",
}];

describe("OpenWorktreeDialog", () => {
  it("expone la estructura visual del diálogo aprobado", () => {
    const html = renderToStaticMarkup(createElement(OpenWorktreeDialog, {
      project,
      branches,
      loading: false,
      error: null,
      submitting: false,
      onRetry: () => {},
      onClose: () => {},
      onOpen: async () => {},
      destination: null,
      accounts,
      worktreesRoot: "/tmp/worktrees",
    }));

    expect(html).toContain('class="pas-wt-open-header"');
    expect(html).toContain('class="pas-wt-open-list"');
    expect(html).toContain('class="pas-wt-open-destination"');
    expect(html).toContain('class="pas-wt-open-footer"');
    expect(html).toContain('class="pas-wt-open-account"');
    expect(html).toContain('class="pas-wt-open-account-logo"');
    expect(html).toContain('class="pas-wt-open-account-caret"');
  });

  it("muestra el estado de la rama principal y del worktree existente", () => {
    const html = renderToStaticMarkup(createElement(OpenWorktreeDialog, {
      project,
      branches: [branches[0], branchWithExistingWorktree],
      loading: false,
      error: null,
      submitting: false,
      onRetry: () => {},
      onClose: () => {},
      onOpen: async () => {},
      destination: null,
      accounts,
      worktreesRoot: "/tmp/worktrees",
    }));

    expect(html).toContain("en la carpeta principal");
    expect(html).toContain("ya tiene worktree · Ir");
    expect(html).toContain("feature/existente");
  });
});
