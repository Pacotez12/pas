import type { ProjectInfo, SessionInfo } from "../api/pas";
import { sessionDisplayTitle } from "../state/sidebar";
import { AgentLogo } from "./AgentLogo";
import { resolveAgentLogoKind } from "./SessionPaneHeader";

interface SessionPickerProps {
  sessions: readonly SessionInfo[];
  projects: readonly ProjectInfo[];
  currentSessionId: string;
  currentRepoRoot: string;
  onSelect: (session: SessionInfo) => void;
  onClose: () => void;
}

export function SessionPicker({
  sessions,
  projects,
  currentSessionId,
  currentRepoRoot,
  onSelect,
  onClose,
}: SessionPickerProps) {
  const projectNameById = new Map(projects.map((p) => [p.id, p.name]));

  const candidates = sessions
    .filter((s) => s.id !== currentSessionId && s.state.state !== "exited")
    .sort((a, b) => {
      const aSame = a.cwd === currentRepoRoot || a.worktree?.path === currentRepoRoot;
      const bSame = b.cwd === currentRepoRoot || b.worktree?.path === currentRepoRoot;
      if (aSame !== bSame) return aSame ? -1 : 1;
      return a.title.localeCompare(b.title);
    });

  return (
    <div
      className="pas-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Elegí una sesión destino"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="pas-picker-dlg">
        <h4>Enviar notas a otra sesión</h4>
        {candidates.length === 0 ? (
          <div className="pas-picker-empty">
            No hay otras sesiones abiertas en este momento.
          </div>
        ) : (
          <div className="pas-picker-list">
            {candidates.map((s) => {
              const proj = s.project_id ? projectNameById.get(s.project_id) : null;
              return (
                <button
                  key={s.id}
                  type="button"
                  className="pas-picker-row"
                  data-session-id={s.id}
                  onClick={() => onSelect(s)}
                >
                  <span className="pas-chat-logo-wrap is-sm">
                    <AgentLogo agent={resolveAgentLogoKind(s, undefined)} size={16} />
                  </span>
                  <span className="pas-picker-title">
                    {sessionDisplayTitle(s.title)}
                  </span>
                  <span className="pas-picker-meta">
                    {proj ?? s.cwd} · {s.mode === "chat" ? "Chat" : "Terminal"}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        <div className="pas-picker-foot">
          <button type="button" className="pas-cp-btn is-ghost" onClick={onClose}>
            Cancelar
          </button>
        </div>
      </div>
    </div>
  );
}
