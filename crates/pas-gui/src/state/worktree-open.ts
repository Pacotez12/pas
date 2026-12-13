export interface OpenWorktreeBranch {
  name: string;
  remote: string | null;
  current: boolean;
  worktree_path: string | null;
  last_commit_at: number | null;
}

export function filterOpenWorktreeBranches(
  branches: OpenWorktreeBranch[],
  query: string,
): OpenWorktreeBranch[] {
  const needle = query.trim().toLowerCase();
  return branches
    .filter((branch) => branch.name.toLowerCase().includes(needle))
    .sort((a, b) => Number(Boolean(a.remote)) - Number(Boolean(b.remote)) || a.name.localeCompare(b.name));
}

export function openWorktreeBranchHint(branch: OpenWorktreeBranch): string {
  if (branch.current) return es.worktreeOpen.mainFolder;
  if (branch.worktree_path) return es.worktreeOpen.existing;
  if (branch.remote) {
    return es.worktreeOpen.tracking(branch.name, branch.remote);
  }
  return "";
}
import { es } from "../i18n/es";

