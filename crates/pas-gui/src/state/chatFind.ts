import type { ChatItem } from "./chat";

export type ChatFindWho = "any" | "user" | "agent" | "tool";

export interface ItemHighlightRange {
  start: number;
  end: number;
  hitIndex: number;
}

export interface ChatFindOccurrence {
  id: string;
  itemKey: string;
  start: number;
  end: number;
  hitIndex: number;
  railPct: number;
}

export interface HighlightSegment {
  text: string;
  hitIndex: number | null;
  isCurrent: boolean;
}

const COMBINING_RE = /[\u0300-\u036f]/g;

/**
 * Pliega un texto a minúsculas sin tildes manteniendo el mapa de índices UTF-16
 * al texto original para poder resaltar con <mark> sin perder acentos ni mayúsculas.
 */
function foldWithMap(text: string): { folded: string; starts: number[]; ends: number[] } {
  let folded = "";
  const starts: number[] = [];
  const ends: number[] = [];

  let i = 0;
  while (i < text.length) {
    const cp = text.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    let end = i + step;
    // Consume trailing combining marks attached to this base character.
    while (end < text.length) {
      const nextChar = text[end];
      if (!COMBINING_RE.test(nextChar)) break;
      COMBINING_RE.lastIndex = 0;
      end += 1;
    }
    COMBINING_RE.lastIndex = 0;

    const cluster = text.slice(i, end);
    const norm = cluster
      .normalize("NFD")
      .replace(COMBINING_RE, "")
      .toLowerCase();

    for (let k = 0; k < norm.length; k += 1) {
      folded += norm[k];
      starts.push(i);
      ends.push(end);
    }
    i = end;
  }

  return { folded, starts, ends };
}

export function foldSearchText(text: string): string {
  return text.normalize("NFD").replace(COMBINING_RE, "").toLowerCase();
}

export function findTextRanges(text: string, query: string): [number, number][] {
  const needle = foldSearchText(query.trim());
  if (!needle || !text) return [];

  const { folded, starts, ends } = foldWithMap(text);
  const ranges: [number, number][] = [];
  let from = 0;
  while (from <= folded.length - needle.length) {
    const idx = folded.indexOf(needle, from);
    if (idx === -1) break;
    const origStart = starts[idx];
    const origEnd = ends[idx + needle.length - 1];
    ranges.push([origStart, origEnd]);
    from = idx + needle.length;
  }
  return ranges;
}

function itemSearchableText(item: ChatItem, who: ChatFindWho): string | null {
  switch (item.kind) {
    case "user":
      return who === "any" || who === "user" ? item.text : null;
    case "agent":
      return who === "any" || who === "agent" ? item.text : null;
    case "tool":
      return who === "any" || who === "tool" ? (item.title || item.id) : null;
    case "error":
      return who === "any" ? item.message : null;
    default:
      return null;
  }
}

export function collectChatMatches(
  items: readonly ChatItem[],
  query: string,
  who: ChatFindWho,
): {
  occurrences: ChatFindOccurrence[];
  byItemKey: Map<string, ItemHighlightRange[]>;
} {
  const occurrences: ChatFindOccurrence[] = [];
  const byItemKey = new Map<string, ItemHighlightRange[]>();
  const trimmed = query.trim();
  if (!trimmed || items.length === 0) {
    return { occurrences, byItemKey };
  }

  const totalItems = Math.max(items.length, 1);
  let hitIndex = 0;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const text = itemSearchableText(item, who);
    if (!text) continue;
    const ranges = findTextRanges(text, trimmed);
    if (ranges.length === 0) continue;

    const itemRanges: ItemHighlightRange[] = [];
    for (let r = 0; r < ranges.length; r += 1) {
      const [start, end] = ranges[r];
      const frac = (i + (r + 0.5) / ranges.length) / totalItems;
      const railPct = Math.max(2, Math.min(98, Math.round(frac * 1000) / 10));
      itemRanges.push({ start, end, hitIndex });
      occurrences.push({
        id: `${item.key}:${hitIndex}`,
        itemKey: item.key,
        start,
        end,
        hitIndex,
        railPct,
      });
      hitIndex += 1;
    }
    byItemKey.set(item.key, itemRanges);
  }

  return { occurrences, byItemKey };
}

export function findHitIndexForEventId(
  items: readonly ChatItem[],
  occurrences: readonly ChatFindOccurrence[],
  eventId: number,
): number {
  const targetItem = items.find((item) => item.eventIds?.includes(eventId));
  if (!targetItem) return 0;
  const found = occurrences.find((occ) => occ.itemKey === targetItem.key);
  return found ? found.hitIndex : 0;
}

export function splitTextWithHighlights(
  text: string,
  ranges: readonly ItemHighlightRange[] | undefined,
  currentHitIndex: number,
): HighlightSegment[] {
  if (!ranges || ranges.length === 0) {
    return [{ text, hitIndex: null, isCurrent: false }];
  }

  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const r of ranges) {
    const s = Math.max(cursor, Math.min(r.start, text.length));
    const e = Math.max(s, Math.min(r.end, text.length));
    if (s > cursor) {
      segments.push({ text: text.slice(cursor, s), hitIndex: null, isCurrent: false });
    }
    if (e > s) {
      segments.push({
        text: text.slice(s, e),
        hitIndex: r.hitIndex,
        isCurrent: r.hitIndex === currentHitIndex,
      });
    }
    cursor = e;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), hitIndex: null, isCurrent: false });
  }
  return segments;
}

export function buildSnippetAroundQuery(
  text: string,
  query: string,
  radius = 60,
): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= radius * 2 + 20) return clean;

  const ranges = findTextRanges(clean, query);
  let anchorStart = 0;
  let anchorEnd = Math.min(clean.length, radius);
  if (ranges.length > 0) {
    anchorStart = ranges[0][0];
    anchorEnd = ranges[0][1];
  } else {
    const terms = query.trim().split(/\s+/).filter(Boolean);
    for (const term of terms) {
      const termRanges = findTextRanges(clean, term);
      if (termRanges.length > 0) {
        anchorStart = termRanges[0][0];
        anchorEnd = termRanges[0][1];
        break;
      }
    }
  }

  const start = Math.max(0, anchorStart - radius);
  const end = Math.min(clean.length, anchorEnd + radius);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < clean.length ? "…" : "";
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}
