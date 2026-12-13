import type { AgentKind, ProjectInfo, UsageProjectItem } from "../api/pas";
import { es } from "../i18n/es";

export type UsagePeriod = "today" | "7d" | "30d";
export interface UsageFilters {
  period: UsagePeriod;
  account: string | null;
  agent: AgentKind | null;
}

export const EMPTY_TEXT = es.usage.empty;

export interface UsageWorktreeGroup {
  path: string | null;
  name: string;
  turns: number;
  input: number;
  cached_input: number;
  cache_write: number;
  output: number;
}

export interface UsageProjectGroup {
  project_id: string | null;
  turns: number;
  input: number;
  cached_input: number;
  cache_write: number;
  output: number;
  worktrees: UsageWorktreeGroup[];
}

export interface UsageDisplayItem {
  key: string;
  project_id: string | null;
  folder_path: string | null;
  label: string;
  tooltip?: string;
  isOutside: boolean;
  isOtherFolders: boolean;
  turns: number;
  input: number;
  cached_input: number;
  cache_write: number;
  output: number;
  worktrees: UsageWorktreeGroup[];
}

const FILTER_KEY = "pas.usage.filters";
const DEFAULT_FILTERS: UsageFilters = { period: "7d", account: null, agent: null };
const SMALL_FOLDER_SHARE_THRESHOLD = 0.02;

export function formatTokens(n: number): string {
  const value = Math.max(0, n);
  if (value >= 1_000_000) return `${(value / 1_000_000).toLocaleString("es-PY", { maximumFractionDigits: 1 })} M`;
  if (value >= 1_000) return `${Math.round(value / 1_000).toLocaleString("es-PY")} k`;
  return Math.round(value).toLocaleString("es-PY");
}

export function formatPct(ratio: number): string {
  return `${Math.round(Math.max(0, Math.min(1, ratio)) * 100)} %`;
}

export function delta(cur: number, prev: number | null | undefined): { text: string; up: boolean } | null {
  if (prev == null || prev === 0) return null;
  const amount = Math.round(((cur - prev) / prev) * 100);
  return { text: `${amount >= 0 ? "+" : "−"}${Math.abs(amount)} %`, up: amount >= 0 };
}

export function orderProjects<T extends { project_id: string | null; output: number }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    if (a.project_id === null) return 1;
    if (b.project_id === null) return -1;
    return b.output - a.output;
  });
}

function emptyUsageGroup(project_id: string | null): UsageProjectGroup {
  return { project_id, turns: 0, input: 0, cached_input: 0, cache_write: 0, output: 0, worktrees: [] };
}

function worktreeName(path: string | null): string {
  if (path === null) return "carpeta principal";
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "carpeta principal";
}

export function folderDisplayName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  if (!trimmed) return "/";
  return trimmed.split(/[\\/]/).pop() || trimmed;
}

export function groupUsageByProject(rows: UsageProjectItem[]): UsageProjectGroup[] {
  const projects = new Map<string | null, UsageProjectGroup>();
  const worktrees = new Map<string | null, Map<string | null, UsageWorktreeGroup>>();

  for (const row of rows) {
    let project = projects.get(row.project_id);
    if (!project) {
      project = emptyUsageGroup(row.project_id);
      projects.set(row.project_id, project);
      worktrees.set(row.project_id, new Map());
    }

    project.turns += row.turns;
    project.input += row.input;
    project.cached_input += row.cached_input;
    project.cache_write += row.cache_write;
    project.output += row.output;

    const projectWorktrees = worktrees.get(row.project_id)!;
    let worktree = projectWorktrees.get(row.worktree_path);
    if (!worktree) {
      worktree = { path: row.worktree_path, name: worktreeName(row.worktree_path), turns: 0, input: 0, cached_input: 0, cache_write: 0, output: 0 };
      projectWorktrees.set(row.worktree_path, worktree);
    }
    worktree.turns += row.turns;
    worktree.input += row.input;
    worktree.cached_input += row.cached_input;
    worktree.cache_write += row.cache_write;
    worktree.output += row.output;
  }

  return orderProjects([...projects.values()]).map((project) => ({
    ...project,
    worktrees: [...worktrees.get(project.project_id)!.values()].sort((a, b) => b.output - a.output),
  }));
}

export function groupUsageForDisplay(
  items: UsageProjectItem[],
  projects: Map<string, ProjectInfo>,
): UsageDisplayItem[] {
  const totalOutput = items.reduce((sum, item) => sum + item.output, 0);
  const projectRows = items.filter((item) => item.project_id !== null);
  const outsideRows = items.filter((item) => item.project_id === null);

  const displayItems: UsageDisplayItem[] = groupUsageByProject(projectRows).map((group) => ({
    key: `proj:${group.project_id}`,
    project_id: group.project_id,
    folder_path: null,
    label: group.project_id ? (projects.get(group.project_id)?.name ?? es.usage.labels.unknownProject) : es.usage.labels.noProject,
    isOutside: false,
    isOtherFolders: false,
    turns: group.turns,
    input: group.input,
    cached_input: group.cached_input,
    cache_write: group.cache_write,
    output: group.output,
    worktrees: group.worktrees,
  }));

  const outsideByFolder = new Map<string, UsageDisplayItem>();
  for (const row of outsideRows) {
    const folder = row.folder_path ?? null;
    const key = folder ?? "__none__";
    let entry = outsideByFolder.get(key);
    if (!entry) {
      entry = {
        key: `folder:${key}`,
        project_id: null,
        folder_path: folder,
        label: folder ? folderDisplayName(folder) : es.usage.labels.noFolder,
        tooltip: folder ?? undefined,
        isOutside: true,
        isOtherFolders: false,
        turns: 0,
        input: 0,
        cached_input: 0,
        cache_write: 0,
        output: 0,
        worktrees: [],
      };
      outsideByFolder.set(key, entry);
    }
    entry.turns += row.turns;
    entry.input += row.input;
    entry.cached_input += row.cached_input;
    entry.cache_write += row.cache_write;
    entry.output += row.output;
  }

  let otherCount = 0;
  let otherBucket: UsageDisplayItem | null = null;
  for (const entry of outsideByFolder.values()) {
    const isSmall = totalOutput > 0 && entry.output / totalOutput < SMALL_FOLDER_SHARE_THRESHOLD;
    if (isSmall) {
      otherCount += 1;
      if (!otherBucket) {
        otherBucket = {
          key: "other-folders",
          project_id: null,
          folder_path: null,
          label: es.usage.labels.otherFolders,
          isOutside: true,
          isOtherFolders: true,
          turns: 0,
          input: 0,
          cached_input: 0,
          cache_write: 0,
          output: 0,
          worktrees: [],
        };
      }
      otherBucket.turns += entry.turns;
      otherBucket.input += entry.input;
      otherBucket.cached_input += entry.cached_input;
      otherBucket.cache_write += entry.cache_write;
      otherBucket.output += entry.output;
    } else {
      displayItems.push(entry);
    }
  }

  displayItems.sort((a, b) => b.output - a.output || a.label.localeCompare(b.label, "es"));
  if (otherBucket) {
    otherBucket.tooltip = es.usage.labels.otherFoldersTitle(otherCount);
    displayItems.push(otherBucket);
  }
  return displayItems;
}

export function unreadableText(unreadable: Record<string, number>): string | null {
  const entry = Object.entries(unreadable).find(([, count]) => count > 0);
  if (!entry) return null;
  const [agent, count] = entry;
  const name = agent === "codex" ? "Codex" : agent === "claude" ? "Claude" : "agy";
  return es.usage.unreadable(name, count);
}

export function loadFilters(): UsageFilters {
  try {
    const raw = globalThis.localStorage?.getItem(FILTER_KEY);
    if (!raw) return { ...DEFAULT_FILTERS };
    const parsed = JSON.parse(raw) as Partial<UsageFilters>;
    if (!parsed || !["today", "7d", "30d"].includes(parsed.period ?? "")) return { ...DEFAULT_FILTERS };
    return {
      period: parsed.period as UsagePeriod,
      account: typeof parsed.account === "string" ? parsed.account : null,
      agent: parsed.agent === "claude" || parsed.agent === "codex" || parsed.agent === "agy" ? parsed.agent : null,
    };
  } catch {
    return { ...DEFAULT_FILTERS };
  }
}

export function saveFilters(filters: UsageFilters): void {
  try {
    globalThis.localStorage?.setItem(FILTER_KEY, JSON.stringify(filters));
  } catch {
    // localStorage puede estar bloqueado en ventanas privadas o embebidas.
  }
}
