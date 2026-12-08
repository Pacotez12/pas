import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NotePencil, WarningCircle } from "@phosphor-icons/react";
import {
  api,
  type CheckpointInfo,
  type DiffNoteDto,
  type DiffResult,
  type DiffScope,
  type ProjectInfo,
  type SessionInfo,
} from "../api/pas";
import { appendToComposer } from "../state/composer";
import { buildNotesMessage, selectForSend, SendGuard, type SendMode } from "../state/notes";
import { DiffFileView } from "./DiffFileView";
import { NoteCard } from "./NoteCard";
import { SendNotesMenu } from "./SendNotesMenu";
import { SendToDialog } from "./SendToDialog";

interface ChangesViewProps {
  sessionId: string;
  initialScope?: DiffScope;
  turnLabel?: string;
  sessions: readonly SessionInfo[];
  projects: readonly ProjectInfo[];
  onFocusSession: (targetSessionId: string) => void;
  onAfterDeliverToCurrentChat?: (nextDraft: string) => void;
}

export function ChangesView({
  sessionId,
  initialScope,
  turnLabel,
  sessions,
  projects,
  onFocusSession,
  onAfterDeliverToCurrentChat,
}: ChangesViewProps) {
  const [scope, setScope] = useState<DiffScope>(
    initialScope ?? { kind: "uncommitted" },
  );
  const [diff, setDiff] = useState<DiffResult | null>(null);
  const [notes, setNotes] = useState<DiffNoteDto[]>([]);
  const [checkpoints, setCheckpoints] = useState<CheckpointInfo[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [busySend, setBusySend] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  const guardRef = useRef(new SendGuard());

  useEffect(() => {
    if (initialScope) setScope(initialScope);
  }, [initialScope]);

  const loadDiff = useCallback(async () => {
    try {
      const res = await api.diffGet(sessionId, scope);
      setDiff(res);
      setError(null);
      setSelectedPath((prev) =>
        prev && res.files.some((f) => f.path === prev)
          ? prev
          : (res.files[0]?.path ?? null),
      );
    } catch (err) {
      setError(String(err));
      setDiff(null);
    }
  }, [sessionId, scope]);

  const loadNotes = useCallback(async () => {
    try {
      const list = await api.notesList(sessionId);
      setNotes(list);
    } catch {
      // Ignore if session has no notes yet.
    }
  }, [sessionId]);

  const loadCheckpoints = useCallback(async () => {
    try {
      const list = await api.checkpointList(sessionId);
      setCheckpoints(list);
    } catch {
      setCheckpoints([]);
    }
  }, [sessionId]);

  useEffect(() => {
    void loadDiff();
  }, [loadDiff]);

  useEffect(() => {
    void loadNotes();
    void loadCheckpoints();

    let unNotes: (() => void) | undefined;
    let unCp: (() => void) | undefined;
    void api
      .onNotesChanged((ev) => {
        if (ev.session_id === sessionId) void loadNotes();
      })
      .then((u) => {
        unNotes = u;
      });
    void api
      .onCheckpointChanged((ev) => {
        if (ev.session_id === sessionId) {
          void loadCheckpoints();
          void loadDiff();
        }
      })
      .then((u) => {
        unCp = u;
      });

    const onFocus = () => {
      void loadDiff();
      void loadNotes();
    };
    window.addEventListener("focus", onFocus);

    return () => {
      unNotes?.();
      unCp?.();
      window.removeEventListener("focus", onFocus);
    };
  }, [sessionId, loadDiff, loadNotes, loadCheckpoints]);

  const hasReadyCheckpoint = checkpoints.some(
    (c) => !c.is_redo && c.state === "ready",
  );

  const files = diff?.files ?? [];
  const selectedFile = files.find((f) => f.path === selectedPath) ?? null;

  const noteCountByPath = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of notes) {
      map.set(n.path, (map.get(n.path) ?? 0) + 1);
    }
    return map;
  }, [notes]);

  const orphanNotes = useMemo(() => {
    const paths = new Set(files.map((f) => f.path));
    return notes.filter((n) => !paths.has(n.path));
  }, [files, notes]);

  const pendingCount = notes.filter((n) => n.sent_at == null).length;
  const filePendingCount = selectedFile
    ? notes.filter((n) => n.sent_at == null && n.path === selectedFile.path).length
    : 0;

  async function deliverToSession(
    targetSessionId: string,
    mode: SendMode,
  ): Promise<void> {
    setSendError(null);
    const chosen = selectForSend(notes, mode, selectedFile?.path);
    const ids = chosen.map((n) => n.id);
    if (ids.length === 0) return;
    if (!guardRef.current.hold(ids)) return;
    setBusySend(true);

    try {
      const target = sessions.find((s) => s.id === targetSessionId);
      if (!target || target.state.state === "exited") {
        setSendError(
          "Esa sesión ya no está abierta. Elegí otra para mandar las notas.",
        );
        return;
      }
      if (target.mode === "terminal" && target.state.state === "running") {
        setSendError(
          `El agente de '${target.title}' está trabajando. Esperá a que termine para no mezclar tu mensaje con su salida.`,
        );
        return;
      }

      const filesByPath = new Map(files.map((f) => [f.path, f]));
      const text = buildNotesMessage(chosen, filesByPath);

      if (target.mode === "chat" || target.id === sessionId) {
        const nextDraft = appendToComposer(target.id, text);
        if (target.id === sessionId) {
          onAfterDeliverToCurrentChat?.(nextDraft);
        }
      } else {
        await api.sessionSend(target.id, text, false);
      }

      await api.notesMarkSent(ids);
      await loadNotes();

      if (target.id !== sessionId || target.mode !== "chat") {
        onFocusSession(target.id);
      }
    } catch (err) {
      setSendError(String(err));
    } finally {
      guardRef.current.release(ids);
      setBusySend(false);
    }
  }

  return (
    <div className="pas-changes-view" data-testid="changes-view">
      <div className="pas-changes-bar">
        <div className="pas-seg" role="tablist" aria-label="Alcance del diff">
          <button
            type="button"
            role="tab"
            aria-selected={scope.kind === "uncommitted"}
            className={scope.kind === "uncommitted" ? "is-on" : ""}
            onClick={() => setScope({ kind: "uncommitted" })}
          >
            Sin commitear
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={scope.kind === "last_turn"}
            className={scope.kind === "last_turn" ? "is-on" : ""}
            disabled={!hasReadyCheckpoint}
            title={
              hasReadyCheckpoint
                ? undefined
                : "Sin puntos de restauración en esta sesión"
            }
            onClick={() => setScope({ kind: "last_turn" })}
          >
            {hasReadyCheckpoint
              ? "Último turno"
              : "Sin puntos de restauración en esta sesión"}
          </button>
          {scope.kind === "turn" && (
            <button
              type="button"
              role="tab"
              aria-selected
              className="is-on"
            >
              Turno: {turnLabel ?? `#${scope.seq}`}
            </button>
          )}
        </div>
        <span className="pas-changes-sum">
          <b>
            {files.length} {files.length === 1 ? "archivo" : "archivos"}
          </b>
          {notes.length > 0 && (
            <>
              {" "}
              · <b>{notes.length}</b> {notes.length === 1 ? "nota" : "notas"},{" "}
              {pendingCount} sin enviar
            </>
          )}
        </span>
      </div>

      {error ? (
        <div className="pas-changes-empty" role="alert">
          <WarningCircle size={20} aria-hidden="true" />
          <span>{error}</span>
        </div>
      ) : (
        <div className="pas-dv">
          <div className="pas-flist" role="list">
            {files.length === 0 ? (
              <div className="pas-flist-empty">No hay cambios para mostrar.</div>
            ) : (
              files.map((f) => {
                const count = noteCountByPath.get(f.path) ?? 0;
                const isSel = f.path === selectedPath;
                return (
                  <button
                    key={f.path}
                    type="button"
                    role="listitem"
                    className={`pas-fl${isSel ? " is-on" : ""}`}
                    onClick={() => setSelectedPath(f.path)}
                  >
                    <span className="pas-fl-path" title={f.path}>
                      {f.path}
                    </span>
                    {count > 0 && (
                      <span className="pas-fl-nb">
                        <NotePencil size={12} weight="fill" aria-hidden="true" />
                        <span>{count}</span>
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>

          <div className="pas-diff-pane">
            {selectedFile ? (
              <DiffFileView
                file={selectedFile}
                notes={notes.filter((n) => n.path === selectedFile.path)}
                onCreateNote={async (p) => {
                  await api.notesCreate({ session_id: sessionId, ...p });
                  await loadNotes();
                }}
                onUpdateNote={async (id, body) => {
                  await api.notesUpdate(id, body);
                  await loadNotes();
                }}
                onDeleteNote={async (id) => {
                  await api.notesDelete(id);
                  await loadNotes();
                }}
              />
            ) : (
              <div className="pas-diff-empty">Seleccioná un archivo para ver sus cambios.</div>
            )}

            {orphanNotes.length > 0 && (
              <div className="pas-orphan-notes">
                <h5>Notas sin archivo en este diff</h5>
                {orphanNotes.map((note) => (
                  <NoteCard
                    key={note.id}
                    note={note}
                    stale
                    onUpdate={async (id, body) => {
                      await api.notesUpdate(id, body);
                      await loadNotes();
                    }}
                    onDelete={async (id) => {
                      await api.notesDelete(id);
                      await loadNotes();
                    }}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {sendError && (
        <div className="pas-changes-send-err" role="alert">
          <WarningCircle size={16} aria-hidden="true" />
          <span>{sendError}</span>
        </div>
      )}

      <SendNotesMenu
        totalCount={notes.length}
        pendingCount={pendingCount}
        filePendingCount={filePendingCount}
        busy={busySend}
        onSend={(mode) => void deliverToSession(sessionId, mode)}
        onOpenOtherSession={() => setPickerOpen(true)}
        onDeleteSent={() =>
          void api.notesDeleteSent(sessionId).then(() => loadNotes())
        }
      />

      <SendToDialog
        open={pickerOpen}
        sessions={sessions.filter((candidate) => candidate.id !== sessionId)}
        onClose={() => setPickerOpen(false)}
        onSelect={(target) => {
            setPickerOpen(false);
            void deliverToSession(target.id, "pending");
        }}
      />
    </div>
  );
}
