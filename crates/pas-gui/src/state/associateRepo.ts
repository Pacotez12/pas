import type { GhRepo, ProjectInfo } from "../api/pas";

export function projectHasOrigin(
  project: Pick<ProjectInfo, "has_origin" | "remote_owner">,
): boolean {
  return project.has_origin ?? Boolean(project.remote_owner);
}

export function canAssociateRepo(
  project: Pick<ProjectInfo, "has_origin" | "remote_owner" | "nested_in_repo">,
): boolean {
  return !projectHasOrigin(project) && !project.nested_in_repo;
}

export function filterGhRepos(
  repos: readonly GhRepo[],
  query: string,
): GhRepo[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...repos];
  return repos.filter(
    (repo) =>
      repo.name_with_owner.toLowerCase().includes(needle) ||
      repo.description.toLowerCase().includes(needle),
  );
}

export function formatGhRepoRelativeTime(
  isoDate: string,
  nowMs = Date.now(),
): string {
  const parsed = Date.parse(isoDate);
  if (!Number.isFinite(parsed)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 60) return "hace unos seg";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `hace ${diffMin} min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `hace ${diffHours} h`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `hace ${diffDays} d`;
  const diffMonths = Math.floor(diffDays / 30);
  if (diffMonths < 12) return `hace ${diffMonths} mes`;
  const diffYears = Math.floor(diffMonths / 12);
  return `hace ${diffYears} a`;
}

export function shortenHomePath(path: string): string {
  const match = path.match(/^\/home\/[^/]+(.*)$/);
  return match ? `~${match[1] || ""}` : path;
}

export function isOriginExistsError(message: string): boolean {
  return message.includes("ya tiene un remoto origin");
}

export function extractExistingOrigin(message: string): string | null {
  const match = message.match(/ya tiene un remoto origin distinto \(([^)]+)\)/);
  return match?.[1] ?? null;
}

export interface AssociateRepoKeyContext {
  selectedIndex: number;
  itemCount: number;
  canSubmit: boolean;
  submitting: boolean;
  isSelectFocused?: boolean;
}

export interface AssociateRepoKeyResult {
  action: "close" | "submit" | "move" | "none";
  nextIndex: number;
}

export function handleAssociateRepoKey(
  key: string,
  ctx: AssociateRepoKeyContext,
): AssociateRepoKeyResult {
  if (key === "Escape") {
    return {
      action: ctx.submitting ? "none" : "close",
      nextIndex: ctx.selectedIndex,
    };
  }
  if (ctx.isSelectFocused) {
    return { action: "none", nextIndex: ctx.selectedIndex };
  }
  if (key === "ArrowDown" || key === "ArrowUp") {
    if (ctx.itemCount <= 0) {
      return { action: "move", nextIndex: 0 };
    }
    const delta = key === "ArrowDown" ? 1 : -1;
    const nextIndex = Math.max(
      0,
      Math.min(ctx.itemCount - 1, ctx.selectedIndex + delta),
    );
    return { action: "move", nextIndex };
  }
  if (key === "Enter" && ctx.canSubmit && !ctx.submitting) {
    return { action: "submit", nextIndex: ctx.selectedIndex };
  }
  return { action: "none", nextIndex: ctx.selectedIndex };
}
