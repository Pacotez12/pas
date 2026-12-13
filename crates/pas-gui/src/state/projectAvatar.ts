export function ownerAvatarUrl(owner: string | null | undefined): string | null {
  const trimmed = owner?.trim();
  if (!trimmed) return null;
  return `https://github.com/${encodeURIComponent(trimmed)}.png?size=64`;
}
