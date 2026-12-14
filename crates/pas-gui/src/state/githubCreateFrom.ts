import type { GithubItem } from "../api/pas";
import { es } from "../i18n/es";

export type AutoGithubRef =
  | { kind: "pr"; number: number; raw: string }
  | { kind: "issue"; number: number; raw: string }
  | { kind: "number"; number: number; raw: string };

export type GithubSelection =
  | { kind: "pr"; number: number; title?: string; branch?: string | null }
  | { kind: "issue"; number: number; title?: string };

export type GithubUnifiedItem =
  | { kind: "pr"; item: GithubItem }
  | { kind: "issue"; item: GithubItem };

export interface GithubTabState {
  loading: boolean;
  error: string | null;
  prs: GithubItem[];
  issues: GithubItem[];
  selected: GithubSelection | null;
}

export interface AutoGithubCandidate {
  kind: "pr" | "issue";
  number: number;
  title: string | null;
  branch?: string | null;
}

const GITHUB_URL_RE =
  /^(?:https?:\/\/)?(?:www\.)?github\.com\/[^/\s]+\/[^/\s]+\/(pull|issues)\/(\d+)(?:[/?#].*)?$/i;

export function parseAutoGithubRef(rawInput: string): AutoGithubRef | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const numMatch = trimmed.match(/^#(\d+)$/);
  if (numMatch) {
    const number = Number(numMatch[1]);
    if (Number.isInteger(number) && number > 0) {
      return { kind: "number", number, raw: trimmed };
    }
    return null;
  }

  const urlMatch = trimmed.match(GITHUB_URL_RE);
  if (urlMatch) {
    const type = urlMatch[1].toLowerCase();
    const number = Number(urlMatch[2]);
    if (!Number.isInteger(number) || number <= 0) return null;
    return {
      kind: type === "pull" ? "pr" : "issue",
      number,
      raw: trimmed,
    };
  }

  return null;
}

export function createInitialGithubTabState(): GithubTabState {
  return {
    loading: false,
    error: null,
    prs: [],
    issues: [],
    selected: null,
  };
}

export function githubTabStartLoading(prev: GithubTabState): GithubTabState {
  return {
    ...prev,
    loading: true,
    error: null,
  };
}

export function githubTabResolve(
  prev: GithubTabState,
  outcome: {
    prs?: GithubItem[];
    issues?: GithubItem[];
    prError?: string | null;
    issueError?: string | null;
  },
): GithubTabState {
  const errors = [outcome.prError, outcome.issueError]
    .map((e) => e?.trim())
    .filter((e): e is string => Boolean(e));
  const uniqueErrors = Array.from(new Set(errors));

  return {
    ...prev,
    loading: false,
    prs: outcome.prs ?? prev.prs,
    issues: outcome.issues ?? prev.issues,
    error: uniqueErrors.length > 0 ? uniqueErrors.join(" ") : null,
  };
}

export function mergeGithubItems(
  prs: GithubItem[],
  issues: GithubItem[],
): GithubUnifiedItem[] {
  const merged: GithubUnifiedItem[] = [
    ...prs.map((item) => ({ kind: "pr" as const, item })),
    ...issues.map((item) => ({ kind: "issue" as const, item })),
  ];
  return merged.sort((a, b) => {
    const timeCmp = b.item.updated.localeCompare(a.item.updated);
    if (timeCmp !== 0) return timeCmp;
    return b.item.number - a.item.number;
  });
}

export function filterGithubItems(
  items: GithubUnifiedItem[],
  query: string,
): GithubUnifiedItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  const numNeedle = q.startsWith("#") ? q.slice(1) : q;
  return items.filter(({ item }) => {
    if (String(item.number) === numNeedle) return true;
    return (
      `#${item.number}`.includes(q) ||
      item.title.toLowerCase().includes(q) ||
      item.author.toLowerCase().includes(q) ||
      (item.branch ? item.branch.toLowerCase().includes(q) : false)
    );
  });
}

export function resolveAutoGithubCandidates(
  ref: AutoGithubRef,
  prs: GithubItem[],
  issues: GithubItem[],
): AutoGithubCandidate[] {
  if (ref.kind === "pr") {
    const match = prs.find((p) => p.number === ref.number) ?? null;
    return [
      {
        kind: "pr",
        number: ref.number,
        title: match?.title ?? null,
        branch: match?.branch ?? null,
      },
    ];
  }
  if (ref.kind === "issue") {
    const match = issues.find((i) => i.number === ref.number) ?? null;
    return [
      {
        kind: "issue",
        number: ref.number,
        title: match?.title ?? null,
      },
    ];
  }

  const matchedPr = prs.find((p) => p.number === ref.number) ?? null;
  const matchedIssue = issues.find((i) => i.number === ref.number) ?? null;
  if (matchedPr && !matchedIssue) {
    return [
      {
        kind: "pr",
        number: matchedPr.number,
        title: matchedPr.title,
        branch: matchedPr.branch ?? null,
      },
    ];
  }
  if (matchedIssue && !matchedPr) {
    return [
      {
        kind: "issue",
        number: matchedIssue.number,
        title: matchedIssue.title,
      },
    ];
  }
  return [
    {
      kind: "pr",
      number: ref.number,
      title: matchedPr?.title ?? null,
      branch: matchedPr?.branch ?? null,
    },
    {
      kind: "issue",
      number: ref.number,
      title: matchedIssue?.title ?? null,
    },
  ];
}

export function formatGithubItemMeta(
  kind: "pr" | "issue",
  branch?: string | null,
): string {
  const base =
    kind === "pr"
      ? `${es.newSessionDialog.githubPrLabel} · ${es.newSessionDialog.githubOpenTag}`
      : `${es.newSessionDialog.githubIssueLabel} · ${es.newSessionDialog.githubOpenTag}`;
  return kind === "pr" && branch ? `${base} · ${branch}` : base;
}
