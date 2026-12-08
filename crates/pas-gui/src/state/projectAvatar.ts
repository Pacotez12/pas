const PROJECT_PALETTE = [
  "#b3364a",
  "#2f5fd0",
  "#2d7a53",
  "#8b4cb8",
  "#b55d1d",
  "#1e7585",
  "#9e4476",
  "#4e5d94",
] as const;

export function ownerAvatarUrl(owner: string | null | undefined): string | null {
  const trimmed = owner?.trim();
  if (!trimmed) return null;
  return `https://github.com/${encodeURIComponent(trimmed)}.png?size=64`;
}

export function projectInitials(name: string): string {
  const parts = name.trim().split(/[\s\-_.]+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) {
    const chars = Array.from(parts[0]);
    return chars.slice(0, 2).join("").toUpperCase();
  }
  const first = Array.from(parts[0])[0] ?? "";
  const second = Array.from(parts[1])[0] ?? "";
  return `${first}${second}`.toUpperCase();
}

export function projectColor(id: string): string {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return PROJECT_PALETTE[(hash >>> 0) % PROJECT_PALETTE.length];
}
