import type { DiffFile, DiffNoteDto } from "../api/pas";

export type SendMode = "pending" | "file" | "all";

function normalizeNewlines(s: string): string {
  return s.replace(/\r\n/g, "\n");
}

export function anchorNote(
  note: Pick<DiffNoteDto, "start_line" | "end_line" | "quoted">,
  fileLines: readonly string[],
): { line: number } | { stale: true } {
  const quotedLines = normalizeNewlines(note.quoted).split("\n");
  const span = Math.max(1, note.end_line - note.start_line + 1);
  if (quotedLines.length !== span && quotedLines.length > 0) {
    // Compare using quotedLines directly if span differs.
  }

  const matchesAt = (start1Based: number): boolean => {
    const idx0 = start1Based - 1;
    if (idx0 < 0 || idx0 + quotedLines.length > fileLines.length) return false;
    for (let i = 0; i < quotedLines.length; i += 1) {
      if (normalizeNewlines(fileLines[idx0 + i] ?? "") !== quotedLines[i]) {
        return false;
      }
    }
    return true;
  };

  if (matchesAt(note.start_line)) {
    return { line: note.start_line };
  }

  let matchLine: number | null = null;
  for (let line = 1; line <= fileLines.length - quotedLines.length + 1; line += 1) {
    if (matchesAt(line)) {
      if (matchLine !== null) {
        return { stale: true };
      }
      matchLine = line;
    }
  }

  return matchLine !== null ? { line: matchLine } : { stale: true };
}

export function sortNotesForMessage(notes: readonly DiffNoteDto[]): DiffNoteDto[] {
  return [...notes].sort((a, b) => {
    if (a.path !== b.path) return a.path < b.path ? -1 : 1;
    if (a.start_line !== b.start_line) return a.start_line - b.start_line;
    return a.id - b.id;
  });
}

export function buildNotesMessage(
  notes: readonly DiffNoteDto[],
  _filesByPath?: ReadonlyMap<string, DiffFile>,
): string {
  const sorted = sortNotesForMessage(notes);
  if (sorted.length === 0) return "";

  const blocks = sorted.map((note) => {
    const range =
      note.end_line > note.start_line
        ? `${note.start_line}-${note.end_line}`
        : `${note.start_line}`;
    const deletedSuffix = note.side === "old" ? " (línea borrada)" : "";
    const header = `${note.path}:${range}${deletedSuffix}`;

    const rawLines = normalizeNewlines(note.quoted).split("\n");
    const prefix = note.side === "old" ? "- " : "";
    const shown = rawLines.slice(0, 12).map((l) => `${prefix}${l}`);
    if (rawLines.length > 12) {
      shown.push(`… (${rawLines.length - 12} líneas más)`);
    }

    return `${header}\n${shown.join("\n")}\n→ ${note.body.trim()}`;
  });

  return `Revisé tus cambios y dejé estas notas:\n\n${blocks.join("\n\n")}`;
}

export function selectForSend(
  notes: readonly DiffNoteDto[],
  mode: SendMode,
  path?: string,
): DiffNoteDto[] {
  if (mode === "all") return [...notes];
  if (mode === "file") {
    return notes.filter((n) => n.sent_at == null && n.path === path);
  }
  return notes.filter((n) => n.sent_at == null);
}

export class SendGuard {
  private held = new Set<number>();

  isBusy(): boolean {
    return this.held.size > 0;
  }

  hold(ids: readonly number[]): boolean {
    if (this.isBusy() || ids.length === 0) return false;
    for (const id of ids) {
      if (this.held.has(id)) return false;
    }
    for (const id of ids) {
      this.held.add(id);
    }
    return true;
  }

  release(ids: readonly number[]): void {
    for (const id of ids) {
      this.held.delete(id);
    }
  }
}
