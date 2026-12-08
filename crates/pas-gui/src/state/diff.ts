import type { NoteSide } from "../api/pas";

export interface HunkLine {
  kind: "add" | "del" | "ctx";
  oldNo?: number;
  newNo?: number;
  text: string;
}

export interface Hunk {
  header: string;
  oldStart: number;
  newStart: number;
  lines: HunkLine[];
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parseUnified(unified: string): Hunk[] {
  if (!unified) return [];
  const rawLines = unified.split("\n");
  const hunks: Hunk[] = [];
  let current: Hunk | null = null;
  let oldNo = 0;
  let newNo = 0;

  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i].endsWith("\r")
      ? rawLines[i].slice(0, -1)
      : rawLines[i];

    if (raw.startsWith("@@ ")) {
      const m = HUNK_RE.exec(raw);
      oldNo = m ? Number(m[1]) : 1;
      newNo = m ? Number(m[2]) : 1;
      current = {
        header: raw,
        oldStart: oldNo,
        newStart: newNo,
        lines: [],
      };
      hunks.push(current);
      continue;
    }

    if (!current) continue;

    if (raw.startsWith("\\ No newline at end of file")) {
      continue;
    }

    if (raw.startsWith("+")) {
      current.lines.push({
        kind: "add",
        newNo,
        text: raw.slice(1),
      });
      newNo += 1;
    } else if (raw.startsWith("-")) {
      current.lines.push({
        kind: "del",
        oldNo,
        text: raw.slice(1),
      });
      oldNo += 1;
    } else if (raw.startsWith(" ")) {
      current.lines.push({
        kind: "ctx",
        oldNo,
        newNo,
        text: raw.slice(1),
      });
      oldNo += 1;
      newNo += 1;
    }
  }

  return hunks;
}

export function extractSideLines(hunks: readonly Hunk[], side: NoteSide): string[] {
  let maxNo = 0;
  const entries: Array<[number, string]> = [];
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      const no = side === "old" ? line.oldNo : line.newNo;
      if (no !== undefined) {
        if (no > maxNo) maxNo = no;
        entries.push([no, line.text]);
      }
    }
  }
  const out = new Array<string>(maxNo).fill("");
  for (const [no, text] of entries) {
    if (no >= 1) out[no - 1] = text;
  }
  return out;
}
