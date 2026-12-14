import type { ProjectInfo, SessionInfo, SessionMode, WorktreeBranch } from "../api/pas";
import { es } from "../i18n/es";
import { parseAutoGithubRef, type AutoGithubRef } from "./githubCreateFrom";
import type { RemoteHostRuntimeData, SshHostView } from "./ssh";

export type NewSessionFolderMode = "main" | "new-worktree" | "existing-worktree";
export type CreateFromTab = "auto" | "github" | "branches" | "name";
export type AgentSelection = "none" | "claude" | "codex" | "agy" | "custom";

export interface ExecutionTarget {
  kind: "local" | "remote";
  id: string | null;
  label: string;
  enabled: boolean;
  disabledReason?: string;
}

export type ProjectComboItem =
  | { kind: "project"; key: string; group: "recent" | "all"; project: ProjectInfo }
  | { kind: "no-project"; key: "no-project" }
  | { kind: "add-project"; key: "add-project" }
  | { kind: "manage-projects"; key: "manage-projects" };

export type ComboKeyAction =
  | "move-down"
  | "move-up"
  | "open-submenu"
  | "close-submenu"
  | "close-menu"
  | "select-item"
  | "ignore";

export type AutoWorktreeTarget =
  | { kind: "suggested" }
  | { kind: "github-ref"; ref: AutoGithubRef }
  | { kind: "existing-worktree"; branch: WorktreeBranch }
  | { kind: "current-branch"; branch: WorktreeBranch }
  | { kind: "existing-branch"; branch: WorktreeBranch }
  | { kind: "new-branch"; branchName: string };

export function shortenHomePath(path: string): string {
  const match = path.match(/^\/home\/[^/]+(.*)$/);
  return match ? `~${match[1]}` : path;
}

export function projectInitials(name: string): string {
  const clean = name.replace(/[^a-zA-Z0-9]/g, "");
  if (!clean) return "PR";
  return clean.slice(0, 2).toUpperCase();
}

export function projectToneIndex(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return hash % 6;
}

export function getRecentProjects(
  projects: ProjectInfo[],
  sessions: SessionInfo[],
  limit = 3,
): ProjectInfo[] {
  const latestByProject = new Map<string, number>();
  for (const s of sessions) {
    if (!s.project_id) continue;
    const ts = s.state_changed_at ?? s.created_at ?? 0;
    const prev = latestByProject.get(s.project_id);
    if (prev === undefined || ts > prev) {
      latestByProject.set(s.project_id, ts);
    }
  }
  const byId = new Map(projects.map((p) => [p.id, p]));
  return [...latestByProject.entries()]
    .filter(([id]) => byId.has(id))
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id]) => byId.get(id)!)
    .filter(Boolean);
}

export function filterProjects(
  projects: ProjectInfo[],
  recentIds: string[],
  query: string,
): { recents: ProjectInfo[]; others: ProjectInfo[] } {
  const needle = query.trim().toLowerCase();
  const matches = (p: ProjectInfo) =>
    !needle ||
    p.name.toLowerCase().includes(needle) ||
    p.path.toLowerCase().includes(needle) ||
    shortenHomePath(p.path).toLowerCase().includes(needle);

  const recentSet = new Set(recentIds);
  const byId = new Map(projects.map((p) => [p.id, p]));
  const recents = recentIds
    .map((id) => byId.get(id))
    .filter((p): p is ProjectInfo => Boolean(p && matches(p)));
  const others = projects.filter((p) => !recentSet.has(p.id) && matches(p));
  return { recents, others };
}

export function buildProjectComboItems(opts: {
  recents: ProjectInfo[];
  others: ProjectInfo[];
  includeNoProject: boolean;
}): ProjectComboItem[] {
  const items: ProjectComboItem[] = [];
  for (const project of opts.recents) {
    items.push({ kind: "project", key: `recent:${project.id}`, group: "recent", project });
  }
  for (const project of opts.others) {
    items.push({ kind: "project", key: `all:${project.id}`, group: "all", project });
  }
  if (opts.includeNoProject) {
    items.push({ kind: "no-project", key: "no-project" });
  }
  items.push({ kind: "add-project", key: "add-project" });
  items.push({ kind: "manage-projects", key: "manage-projects" });
  return items;
}

export function nextComboIndex(current: number, delta: number, count: number): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return delta >= 0 ? 0 : count - 1;
  return (current + delta + count) % count;
}

export function resolveComboKeyAction(
  key: string,
  activeItem: ProjectComboItem | undefined,
  submenuOpen: boolean,
): ComboKeyAction {
  if (key === "ArrowDown") return "move-down";
  if (key === "ArrowUp") return "move-up";
  if (key === "Escape") return submenuOpen ? "close-submenu" : "close-menu";
  if (key === "ArrowLeft") return submenuOpen ? "close-submenu" : "ignore";
  if (key === "ArrowRight") {
    return activeItem?.kind === "add-project" && !submenuOpen ? "open-submenu" : "ignore";
  }
  if (key === "Enter") {
    if (submenuOpen) return "select-item";
    if (activeItem?.kind === "add-project") return "open-submenu";
    return activeItem ? "select-item" : "ignore";
  }
  return "ignore";
}

export function buildExecutionTargets(
  sshHosts: SshHostView[],
  remoteHostsData: ReadonlyMap<string, RemoteHostRuntimeData> | undefined,
  standaloneRemoteHost: { id: string; name: string } | null | undefined,
): ExecutionTarget[] {
  const targets: ExecutionTarget[] = [
    {
      kind: "local",
      id: null,
      label: es.newSessionDialog.thisComputer,
      enabled: true,
    },
  ];
  const seen = new Set<string>();
  for (const host of sshHosts) {
    seen.add(host.id);
    const runtime = remoteHostsData?.get(host.id);
    const connected = Boolean(runtime?.connected);
    targets.push({
      kind: "remote",
      id: host.id,
      label: host.name,
      enabled: connected,
      ...(connected
        ? {}
        : { disabledReason: es.newSessionDialog.remoteNotConnectedHint(host.name) }),
    });
  }
  if (standaloneRemoteHost && !seen.has(standaloneRemoteHost.id)) {
    targets.push({
      kind: "remote",
      id: standaloneRemoteHost.id,
      label: standaloneRemoteHost.name,
      enabled: true,
    });
  }
  return targets;
}

export function slugifyBranchInput(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function resolveAutoWorktreeTarget(
  rawInput: string,
  branches: WorktreeBranch[],
): AutoWorktreeTarget {
  const trimmed = rawInput.trim();
  if (!trimmed) return { kind: "suggested" };

  const githubRef = parseAutoGithubRef(trimmed);
  if (githubRef) return { kind: "github-ref", ref: githubRef };

  const localExact = branches.find((b) => !b.remote && b.name === trimmed);
  const remoteFullExact = branches.find(
    (b) => b.remote && `${b.remote}/${b.name}` === trimmed,
  );
  const remoteShortExact = branches.find((b) => b.remote && b.name === trimmed);
  const matched = localExact ?? remoteFullExact ?? remoteShortExact ?? null;

  if (matched) {
    if (matched.worktree_path) {
      return { kind: "existing-worktree", branch: matched };
    }
    if (matched.current) {
      return { kind: "current-branch", branch: matched };
    }
    return { kind: "existing-branch", branch: matched };
  }

  const branchName = slugifyBranchInput(trimmed);
  if (!branchName) return { kind: "suggested" };
  return { kind: "new-branch", branchName };
}

export function formatBranchAge(
  timestampSec: number | null,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  if (!timestampSec) return "";
  const elapsedHours = Math.max(0, Math.floor((nowSec - timestampSec) / 3600));
  if (elapsedHours < 1) return es.worktreeOpen.ageLessHour;
  if (elapsedHours < 24) return es.worktreeOpen.ageHours(elapsedHours);
  const days = Math.floor(elapsedHours / 24);
  return es.newSessionDialog.ageDays(days);
}

export interface FirstMessageDeps {
  sessionWait: (id: string, until: "idle" | "exited", timeoutMs: number) => Promise<unknown>;
  sessionSend: (id: string, text: string, enter: boolean) => Promise<unknown>;
  chatPrompt: (id: string, text: string) => Promise<unknown>;
  remoteRpc: (host: string, method: string, params: Record<string, unknown>) => Promise<unknown>;
}

export async function sendFirstMessageAfterReady(opts: {
  sessionId: string;
  mode: SessionMode;
  text: string;
  remoteHostId: string | null | undefined;
  deps: FirstMessageDeps;
  timeoutMs?: number;
}): Promise<void> {
  const clean = opts.text.trim();
  if (!clean) return;
  const timeoutMs = opts.timeoutMs ?? 60_000;

  if (opts.remoteHostId) {
    await opts.deps.remoteRpc(opts.remoteHostId, "session.wait", {
      id: opts.sessionId,
      until: "idle",
      timeout_ms: timeoutMs,
    });
    if (opts.mode === "chat") {
      await opts.deps.remoteRpc(opts.remoteHostId, "chat.prompt", {
        id: opts.sessionId,
        text: clean,
      });
    } else {
      await opts.deps.remoteRpc(opts.remoteHostId, "session.send", {
        id: opts.sessionId,
        text: clean,
        enter: true,
      });
    }
    return;
  }

  await opts.deps.sessionWait(opts.sessionId, "idle", timeoutMs);
  if (opts.mode === "chat") {
    await opts.deps.chatPrompt(opts.sessionId, clean);
  } else {
    await opts.deps.sessionSend(opts.sessionId, clean, true);
  }
}

export function resetForCreateAnother(_prev: {
  title: string;
  titleTouched: boolean;
  firstMessage: string;
  wtBranch: string;
  wtBranchTouched: boolean;
}) {
  return {
    title: "",
    titleTouched: false,
    firstMessage: "",
    wtBranch: "",
    wtBranchTouched: false,
    error: null,
  };
}

export function isSubmitShortcut(e: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
}): boolean {
  return e.key === "Enter" && (e.ctrlKey || e.metaKey);
}

export function formatWorktreeBranchError(err: unknown): string {
  const text = String(err ?? "");
  if (text.includes("BRANCH_EXISTS")) return es.worktreeOpen.branchExists;
  if (text.includes("DIRTY_MAIN")) return es.worktreeOpen.dirty;
  if (text.includes("INVALID")) return es.worktreeOpen.invalid;
  return es.worktreeOpen.branchError;
}

export function computeBranchDestination(
  worktreesRoot: string | null | undefined,
  branchName: string | null | undefined,
): string {
  const root = worktreesRoot?.trim();
  const branch = branchName?.trim();
  if (!root || !branch) return "";
  return `${shortenHomePath(root.replace(/\/+$/, ""))}/${branch.replace(/[\\/]/g, "-")}`;
}
