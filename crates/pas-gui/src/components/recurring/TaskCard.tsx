import {
  ChatCircle,
  CheckCircle,
  CircleNotch,
  Folder,
  PencilSimple,
  Play,
  SkipForward,
  TerminalWindow,
  Trash,
  WarningCircle,
} from "@phosphor-icons/react";
import type {
  AccountInfo,
  ProjectInfo,
  RecurringRunState,
  RecurringTask,
} from "../../api/pas";
import {
  AGENT_LABEL,
  formatCountdownShort,
  formatDayTime,
  formatRunDuration,
  scheduleRuleLabel,
  summarizeRuns,
} from "../../state/recurring";
import { AgentLogo } from "../AgentLogo";
import { RunDots } from "./RunDots";

interface TaskCardProps {
  task: RecurringTask;
  project?: ProjectInfo;
  account?: AccountInfo;
  nowSec: number;
  busy?: boolean;
  onToggleEnabled: (id: string, enabled: boolean) => void;
  onRunNow: (id: string) => void;
  onEdit: (task: RecurringTask) => void;
  onDelete: (id: string) => void;
  onOpenSession: (sessionId: string) => void;
}

function LastRunIcon({ state }: { state: RecurringRunState }) {
  if (state === "done") {
    return (
      <span className="rec-last-ico is-done" aria-hidden="true">
        <CheckCircle size={15} weight="fill" />
      </span>
    );
  }
  if (state === "running") {
    return (
      <span className="rec-last-ico is-running" aria-hidden="true">
        <CircleNotch size={15} className="rec-spin" />
      </span>
    );
  }
  if (state === "skipped") {
    return (
      <span className="rec-last-ico is-skipped" aria-hidden="true">
        <SkipForward size={15} weight="fill" />
      </span>
    );
  }
  return (
    <span className="rec-last-ico is-failed" aria-hidden="true">
      <WarningCircle size={15} weight="fill" />
    </span>
  );
}

export function TaskCard({
  task,
  project,
  account,
  nowSec,
  busy = false,
  onToggleEnabled,
  onRunNow,
  onEdit,
  onDelete,
  onOpenSession,
}: TaskCardProps) {
  const stats = summarizeRuns(task.runs);
  const latest = stats.latest;
  const agentLogo = task.agent === "agy" ? "antigravity" : task.agent;
  const isSkippedNext =
    task.enabled &&
    typeof task.next_at === "number" &&
    task.skip_next_at === task.next_at;

  const summaryParts: string[] = [];
  if (stats.total > 0) {
    summaryParts.push(`${stats.done} de ${stats.total} terminaron`);
    if (stats.skipped > 0) summaryParts.push(`${stats.skipped} salteadas`);
    if (stats.failed > 0) summaryParts.push(`${stats.failed} fallaron`);
  }

  const latestDuration = latest
    ? formatRunDuration(latest.started_at, latest.finished_at)
    : null;
  const latestLabel = latest
    ? `${formatDayTime(latest.due_at, nowSec)}${latestDuration ? ` · ${latestDuration}` : ""}`
    : null;

  return (
    <article
      className={`rec-task${task.enabled ? "" : " is-off"}`}
      data-testid="recurring-task-card"
    >
      <button
        type="button"
        role="switch"
        aria-checked={task.enabled}
        aria-label={task.enabled ? `Pausar ${task.name}` : `Activar ${task.name}`}
        className={`pas-set-tgl${task.enabled ? " is-on" : ""}`}
        disabled={busy}
        onClick={() => onToggleEnabled(task.id, !task.enabled)}
      />

      <div className="rec-task-title">
        <span className="rec-nm">{task.name}</span>
        <span className="rec-when">· {scheduleRuleLabel(task.schedule)}</span>
      </div>

      {task.enabled && typeof task.next_at === "number" ? (
        <span className="rec-nx">
          {formatDayTime(task.next_at, nowSec)}
          <small className={isSkippedNext ? "is-skipped" : undefined}>
            {isSkippedNext
              ? "salteada"
              : formatCountdownShort(task.next_at, nowSec).full}
          </small>
        </span>
      ) : (
        <span className="rec-nx is-paused">pausada</span>
      )}

      <div className="rec-meta">
        <span className="rec-meta-item">
          <Folder size={13} aria-hidden="true" />
          <span>{project?.name ?? task.project_id}</span>
        </span>
        <span aria-hidden="true">·</span>
        <span className="rec-meta-item">
          <AgentLogo agent={agentLogo} size={14} />
          <span>
            {AGENT_LABEL[task.agent]}
            {account ? ` · ${account.name}` : ""}
          </span>
        </span>
        <span aria-hidden="true">·</span>
        <span className="rec-meta-item">
          {task.mode === "chat" ? (
            <ChatCircle size={13} aria-hidden="true" />
          ) : (
            <TerminalWindow size={13} aria-hidden="true" />
          )}
          <span>{task.mode}</span>
        </span>
        <span aria-hidden="true">·</span>
        <span>{task.fresh_session ? "sesión nueva" : "misma sesión"}</span>
      </div>

      <div className="rec-runs">
        <RunDots runs={task.runs} />
        <span className="rec-runs-sum">
          {stats.total === 0 ? (
            "Sin corridas todavía"
          ) : (
            <>
              <b>{stats.done} de {stats.total}</b> terminaron
              {stats.skipped > 0 ? ` · ${stats.skipped} salteada` : ""}
              {stats.failed > 0 ? ` · ${stats.failed} falló` : ""}
            </>
          )}
        </span>
      </div>

      {latest ? (
        <div className="rec-last">
          <LastRunIcon state={latest.state} />
          <div className="rec-last-copy">
            <span>{latestLabel}</span>
            {(latest.summary || latest.reason) && (
              <span className="rec-last-quote">
                {latest.summary ? `"${latest.summary}"` : latest.reason}
              </span>
            )}
          </div>
          <div className="rec-last-acts">
            {latest.session_id && (
              <button
                type="button"
                className="pas-btn pas-btn-sm is-ghost"
                onClick={() => onOpenSession(latest.session_id!)}
              >
                Ver sesión
              </button>
            )}
            <button
              type="button"
              className="pas-btn pas-btn-sm"
              disabled={busy}
              onClick={() => onRunNow(task.id)}
            >
              <Play size={12} weight="fill" aria-hidden="true" />
              <span>Correr ahora</span>
            </button>
            <button
              type="button"
              className="pas-icon-btn"
              aria-label={`Editar ${task.name}`}
              title="Editar tarea"
              onClick={() => onEdit(task)}
            >
              <PencilSimple size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="pas-icon-btn"
              aria-label={`Borrar ${task.name}`}
              title="Borrar tarea"
              disabled={busy}
              onClick={() => onDelete(task.id)}
            >
              <Trash size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : (
        <div className="rec-task-acts-only">
          <button
            type="button"
            className="pas-btn pas-btn-sm"
            disabled={busy}
            onClick={() => onRunNow(task.id)}
          >
            <Play size={12} weight="fill" aria-hidden="true" />
            <span>Correr ahora</span>
          </button>
          <button
            type="button"
            className="pas-icon-btn"
            aria-label={`Editar ${task.name}`}
            title="Editar tarea"
            onClick={() => onEdit(task)}
          >
            <PencilSimple size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="pas-icon-btn"
            aria-label={`Borrar ${task.name}`}
            title="Borrar tarea"
            disabled={busy}
            onClick={() => onDelete(task.id)}
          >
            <Trash size={14} aria-hidden="true" />
          </button>
        </div>
      )}
    </article>
  );
}
