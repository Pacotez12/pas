import { Fragment, useEffect, useMemo, useState } from "react";
import { Plus } from "@phosphor-icons/react";
import type { DiffFile, DiffNoteDto, NoteSide } from "../api/pas";
import { extractSideLines, parseUnified, type HunkLine } from "../state/diff";
import { anchorNote } from "../state/notes";
import { NoteCard } from "./NoteCard";

interface DiffFileViewProps {
  file: DiffFile;
  notes: readonly DiffNoteDto[];
  onCreateNote: (params: {
    path: string;
    side: NoteSide;
    start_line: number;
    end_line: number;
    quoted: string;
    body: string;
  }) => Promise<void>;
  onUpdateNote: (id: number, body: string) => Promise<void>;
  onDeleteNote: (id: number) => Promise<void>;
}

interface SelectionState {
  side: NoteSide;
  anchor: number;
  focus: number;
}

interface DraftState {
  side: NoteSide;
  startLine: number;
  endLine: number;
  quoted: string;
  body: string;
}

function statusTagLabel(status: DiffFile["status"]): string {
  switch (status) {
    case "added":
      return "nuevo";
    case "deleted":
      return "borrado";
    case "renamed":
      return "renombrado";
    case "binary":
      return "binario";
    default:
      return "modificado";
  }
}

export function DiffFileView({
  file,
  notes,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
}: DiffFileViewProps) {
  const [showLarge, setShowLarge] = useState(false);
  const [selection, setSelection] = useState<SelectionState | null>(null);
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setShowLarge(false);
    setSelection(null);
    setDraft(null);
  }, [file.path, file.unified]);

  const hunks = useMemo(() => parseUnified(file.unified), [file.unified]);
  const newLines = useMemo(() => extractSideLines(hunks, "new"), [hunks]);
  const oldLines = useMemo(() => extractSideLines(hunks, "old"), [hunks]);

  const anchored = useMemo(() => {
    const byLine = new Map<string, Array<{ note: DiffNoteDto; start: number; end: number }>>();
    const staleNotes: DiffNoteDto[] = [];

    for (const note of notes) {
      const sideLines = note.side === "old" ? oldLines : newLines;
      const res = anchorNote(note, sideLines);
      if ("stale" in res) {
        staleNotes.push(note);
        continue;
      }
      const span = Math.max(0, note.end_line - note.start_line);
      const endLine = res.line + span;
      const key = `${note.side}:${endLine}`;
      const arr = byLine.get(key) ?? [];
      arr.push({ note, start: res.line, end: endLine });
      byLine.set(key, arr);
    }

    return { byLine, staleNotes };
  }, [notes, newLines, oldLines]);

  function openDraftForRange(side: NoteSide, a: number, b: number) {
    const startLine = Math.min(a, b);
    const endLine = Math.max(a, b);
    const lines = side === "old" ? oldLines : newLines;
    const quoted = lines.slice(startLine - 1, endLine).join("\n");
    setDraft({
      side,
      startLine,
      endLine,
      quoted,
      body: "",
    });
  }

  function handleLineMarginClick(line: HunkLine, shiftKey: boolean) {
    const side: NoteSide = line.kind === "del" ? "old" : "new";
    const lineNo = side === "old" ? line.oldNo : line.newNo;
    if (!lineNo) return;

    if (shiftKey && selection && selection.side === side) {
      setSelection({ side, anchor: selection.anchor, focus: lineNo });
    } else {
      setSelection({ side, anchor: lineNo, focus: lineNo });
      openDraftForRange(side, lineNo, lineNo);
    }
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "TEXTAREA" ||
          target.tagName === "INPUT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if ((e.key === "c" || e.key === "C") && selection) {
        e.preventDefault();
        openDraftForRange(selection.side, selection.anchor, selection.focus);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  async function submitDraft() {
    if (!draft || saving) return;
    const body = draft.body.trim();
    if (!body) return;
    setSaving(true);
    try {
      await onCreateNote({
        path: file.path,
        side: draft.side,
        start_line: draft.startLine,
        end_line: draft.endLine,
        quoted: draft.quoted,
        body,
      });
      setDraft(null);
    } finally {
      setSaving(false);
    }
  }

  const selMin = selection ? Math.min(selection.anchor, selection.focus) : null;
  const selMax = selection ? Math.max(selection.anchor, selection.focus) : null;

  return (
    <div className="pas-diff-card">
      <div className="pas-diff-fh">
        <span className="pas-diff-fpath" title={file.path}>
          {file.old_path ? `${file.old_path} → ${file.path}` : file.path}
        </span>
        <span className={`pas-diff-tag is-${file.status}`}>
          {statusTagLabel(file.status)}
        </span>
      </div>

      {file.status === "binary" ? (
        <div className="pas-diff-empty">Archivo binario, sin vista de cambios</div>
      ) : file.lines > 3000 && !showLarge ? (
        <div className="pas-diff-empty">
          <span>Diff grande ({file.lines} líneas)</span>
          <button
            type="button"
            className="pas-cp-btn"
            onClick={() => setShowLarge(true)}
          >
            Mostrar igual
          </button>
        </div>
      ) : (
        <>
          {anchored.staleNotes.map((note) => (
            <NoteCard
              key={note.id}
              note={note}
              stale
              onUpdate={onUpdateNote}
              onDelete={onDeleteNote}
            />
          ))}

          {hunks.map((hunk, hIdx) => (
            <div key={`${hIdx}-${hunk.header}`} className="pas-diff-hunk-wrap">
              <div className="pas-diff-hunk">{hunk.header}</div>
              {hunk.lines.map((line, lIdx) => {
                const side: NoteSide = line.kind === "del" ? "old" : "new";
                const lineNo = side === "old" ? line.oldNo : line.newNo;
                const isSelected =
                  Boolean(selection && lineNo !== undefined && selection.side === side && selMin !== null && selMax !== null && lineNo >= selMin && lineNo <= selMax);
                const key = lineNo !== undefined ? `${side}:${lineNo}` : null;
                const lineNotes = key ? anchored.byLine.get(key) ?? [] : [];
                const showDraftHere =
                  draft !== null &&
                  lineNo !== undefined &&
                  draft.side === side &&
                  draft.endLine === lineNo;

                return (
                  <Fragment key={`${hIdx}-${lIdx}`}>
                    <div
                      className={`pas-diff-ln is-${line.kind}${isSelected ? " is-sel" : ""}`}
                      tabIndex={lineNo !== undefined ? 0 : undefined}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && lineNo !== undefined) {
                          e.preventDefault();
                          openDraftForRange(side, lineNo, lineNo);
                        }
                      }}
                    >
                      <span className="pas-diff-g">
                        {line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}
                        {lineNo !== undefined && (
                          <button
                            type="button"
                            className="pas-diff-addn"
                            aria-label={`Agregar nota en la línea ${lineNo}`}
                            title={`Agregar nota en la línea ${lineNo}`}
                            onClick={(e) => handleLineMarginClick(line, e.shiftKey)}
                          >
                            <Plus size={12} weight="bold" aria-hidden="true" />
                          </button>
                        )}
                      </span>
                      <span className="pas-diff-no">{lineNo ?? ""}</span>
                      <span className="pas-diff-code">{line.text}</span>
                    </div>

                    {lineNotes.map(({ note, start }) => (
                      <NoteCard
                        key={note.id}
                        note={note}
                        displayLine={start}
                        onUpdate={onUpdateNote}
                        onDelete={onDeleteNote}
                      />
                    ))}

                    {showDraftHere && draft && (
                      <div className="pas-note is-edit" data-testid="note-draft">
                        <div className="pas-note-h">
                          <b>Nota nueva</b> ·{" "}
                          {draft.side === "old"
                            ? draft.endLine > draft.startLine
                              ? `líneas borradas ${draft.startLine}-${draft.endLine}`
                              : `línea borrada ${draft.startLine}`
                            : draft.endLine > draft.startLine
                              ? `líneas ${draft.startLine}-${draft.endLine}`
                              : `línea ${draft.startLine}`}
                        </div>
                        <textarea
                          className="pas-note-ta"
                          rows={3}
                          autoFocus
                          placeholder="Escribí una nota para el agente…"
                          value={draft.body}
                          onChange={(e) =>
                            setDraft((prev) =>
                              prev ? { ...prev, body: e.target.value } : null,
                            )
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                              e.preventDefault();
                              void submitDraft();
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              setDraft(null);
                            }
                          }}
                        />
                        <div className="pas-note-acts">
                          <span className="pas-note-kb">
                            <kbd>Ctrl</kbd> <kbd>Enter</kbd> guarda · <kbd>Esc</kbd> cancela
                          </span>
                          <button
                            type="button"
                            className="pas-cp-btn is-ghost"
                            disabled={saving}
                            onClick={() => setDraft(null)}
                          >
                            Cancelar
                          </button>
                          <button
                            type="button"
                            className="pas-cp-btn"
                            data-testid="save-note-btn"
                            disabled={saving || draft.body.trim().length === 0}
                            onClick={() => void submitDraft()}
                          >
                            Guardar nota
                          </button>
                        </div>
                      </div>
                    )}
                  </Fragment>
                );
              })}
            </div>
          ))}
        </>
      )}
    </div>
  );
}
