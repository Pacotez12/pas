import type { AgentKind, UsageProjectItem } from "../api/pas";

export type UsagePeriod = "today" | "7d" | "30d";
export interface UsageFilters {
  period: UsagePeriod;
  account: string | null;
  agent: AgentKind | null;
}

export const EMPTY_TEXT =
  "Todavía no hay uso registrado. pas lee los registros de Claude, Codex y agy de esta máquina.";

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

const FILTER_KEY = "pas.usage.filters";
const DEFAULT_FILTERS: UsageFilters = { period: "7d", account: null, agent: null };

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

export function unreadableText(unreadable: Record<string, number>): string | null {
  const entry = Object.entries(unreadable).find(([, count]) => count > 0);
  if (!entry) return null;
  const [agent, count] = entry;
  const name = agent === "codex" ? "Codex" : agent === "claude" ? "Claude" : "agy";
  return `No pude leer ${count} archivo${count === 1 ? "" : "s"} de ${name}. Puede que haya cambiado su formato.`;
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
