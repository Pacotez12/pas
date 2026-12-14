import { es } from "../i18n/es";
import { formatBranchAge } from "./newSession";

export type AddProjectTab = "folder" | "clone" | "new";

export const ADD_PROJECT_SUBMENU_ITEMS: ReadonlyArray<{
  tab: AddProjectTab;
  label: string;
}> = [
  { tab: "folder", label: es.newSessionDialog.browseFolderOption },
  { tab: "clone", label: es.newSessionDialog.cloneFromUrlOption },
  { tab: "new", label: es.newSessionDialog.newProjectOption },
];

export function expandHomePath(
  rawPath: string,
  homeDir: string | null | undefined,
): string {
  const path = rawPath.trim();
  const home = homeDir?.trim().replace(/\/+$/, "");
  if (!home) return path;
  if (path === "~") return home;
  if (path.startsWith("~/")) return `${home}${path.slice(1)}`;
  return path;
}

export function deriveRepoFolderName(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/[?#].*$/, "").replace(/\/+$/, "");
  if (!trimmed) return "";

  let tail = "";
  const colonIdx = trimmed.indexOf(":");
  if (
    !trimmed.includes("://") &&
    colonIdx > 0 &&
    !trimmed.startsWith("/") &&
    !trimmed.startsWith("~")
  ) {
    tail = trimmed.slice(colonIdx + 1);
  } else if (trimmed.includes("://")) {
    const withoutScheme = trimmed.slice(trimmed.indexOf("://") + 3);
    const slashIdx = withoutScheme.indexOf("/");
    if (slashIdx < 0) return "";
    tail = withoutScheme.slice(slashIdx + 1);
  } else {
    tail = trimmed;
  }

  const lastSegment = tail
    .replace(/\/+$/, "")
    .split("/")
    .filter(Boolean)
    .pop();
  if (!lastSegment) return "";
  const withoutGit = lastSegment.replace(/\.git$/i, "");
  return sanitizeProjectFolderName(withoutGit);
}

export function normalizeCloneUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (
    trimmed.includes("://") ||
    trimmed.startsWith("git@") ||
    trimmed.startsWith("ssh:") ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("~/") ||
    trimmed.startsWith("./") ||
    trimmed.startsWith("../")
  ) {
    return trimmed;
  }
  return `https://${trimmed}`;
}

export function sanitizeProjectFolderName(rawName: string): string {
  const cleaned = rawName
    .trim()
    .replace(/[\\/]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/\.{2,}/g, "")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned || cleaned === "." || cleaned === "..") return "";
  return cleaned;
}

export function pickSuggestedParentDir(
  discoverDirs: string[] | null | undefined,
  homeDir: string | null | undefined,
): string {
  const first = discoverDirs?.find((d) => Boolean(d?.trim()))?.trim();
  if (first) {
    return expandHomePath(first, homeDir).replace(/\/+$/, "");
  }
  const home = homeDir?.trim().replace(/\/+$/, "");
  if (home) return `${home}/Proyectos`;
  return "~/Proyectos";
}

export function buildProjectDestination(
  parentDir: string,
  folderName: string,
): string {
  const cleanFolder = sanitizeProjectFolderName(folderName);
  const cleanParent = parentDir.trim().replace(/\/+$/, "");
  if (!cleanFolder || !cleanParent) return "";
  return `${cleanParent}/${cleanFolder}`;
}

export function formatCommitRelativeAge(
  timestampSec: number | null | undefined,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  if (!timestampSec) return "";
  const age = formatBranchAge(timestampSec, nowSec);
  return age ? es.addProjectDialog.commitAge(age) : "";
}
