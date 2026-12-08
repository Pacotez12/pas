import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Repeat } from "@phosphor-icons/react";
import {
  api,
  type AccountInfo,
  type ProjectInfo,
  type Quota,
  type RecurringDraft,
  type RecurringTask,
  type RecurringWeekResult,
  type SessionInfo,
} from "../../api/pas";
import {
  formatDayTime,
  loadView,
  nextActiveTask,
  saveView,
  type RecurringViewMode,
} from "../../state/recurring";
import { NextUpBanner } from "./NextUpBanner";
import { TaskCard } from "./TaskCard";
import { TaskEditorSheet } from "./TaskEditorSheet";
import { WeekAgenda } from "./WeekAgenda";
import "./recurring.css";

interface RecurringViewProps {
  projects: ProjectInfo[];
  accounts: AccountInfo[];
  quotasByAccountId: Map<string, Quota | null>;
  sessions: SessionInfo[];
  initialTasks?: RecurringTask[];
  onTasksChange?: (tasks: RecurringTask[]) => void;
  onOpenSession: (sessionId: string) => void;
}

export function RecurringView({
  projects,
  accounts,
  quotasByAccountId,
  sessions,
  initialTasks,
  onTasksChange,
  onOpenSession,
}: RecurringViewProps) {
  const [tasks, setTasks] = useState<RecurringTask[]>(initialTasks ?? []);
  const [week, setWeek] = useState<RecurringWeekResult | null>(null);
  const [view, setView] = useState<RecurringViewMode>(() => loadView());
  const [loading, setLoading] = useState(initialTasks === undefined);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<RecurringTask | null>(null);

  const projectsById = useMemo(
    () => new Map(projects.map((p) => [p.id, p])),
    [projects],
  );
  const accountsById = useMemo(
    () => new Map(accounts.map((a) => [a.id, a])),
    [accounts],
  );

  const refresh = useCallback(async () => {
    try {
      const [list, weekData] = await Promise.all([
        api.recurringList(),
        api.recurringWeek(),
      ]);
      setTasks(list);
      setWeek(weekData);
      onTasksChange?.(list);
      setError(null);
    } catch (err) {
      setError(String(err).replace(/^Error:\s*/, ""));
    } finally {
      setLoading(false);
    }
  }, [onTasksChange]);

  useEffect(() => {
    void refresh();
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void api
      .onRecurringChanged(() => {
        if (!cancelled) void refresh();
      })
      .then((u) => {
        if (cancelled) u();
        else unlisten = u;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [refresh]);

  useEffect(() => {
    const id = window.setInterval(
      () => setNowSec(Math.floor(Date.now() / 1000)),
      30_000,
    );
    return () => window.clearInterval(id);
  }, []);

  function changeView(next: RecurringViewMode) {
    setView(next);
    saveView(next);
  }

  async function handleToggleEnabled(id: string, enabled: boolean) {
    setBusyId(id);
    try {
      await api.recurringSetEnabled(id, enabled);
      await refresh();
    } catch (err) {
      setError(String(err).replace(/^Error:\s*/, ""));
    } finally {
      setBusyId(null);
    }
  }

  async function handleRunNow(id: string) {
    setBusyId(id);
    try {
      await api.recurringRunNow(id);
      await refresh();
    } catch (err) {
      setError(String(err).replace(/^Error:\s*/, ""));
    } finally {
      setBusyId(null);
    }
  }

  async function handleSkipNext(id: string) {
    setBusyId(id);
    try {
      await api.recurringSkipNext(id);
      await refresh();
    } catch (err) {
      setError(String(err).replace(/^Error:\s*/, ""));
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(id: string) {
    setBusyId(id);
    try {
      await api.recurringDelete(id);
      await refresh();
    } catch (err) {
      setError(String(err).replace(/^Error:\s*/, ""));
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaveDraft(draft: RecurringDraft, editId?: string) {
    if (editId) {
      await api.recurringUpdate({ id: editId, ...draft });
    } else {
      await api.recurringCreate(draft);
    }
    await refresh();
  }

  async function handleTryDraft(draft: RecurringDraft) {
    const res = await api.recurringTry(draft);
    if (res.session_id) {
      setEditorOpen(false);
      onOpenSession(res.session_id);
    }
  }

  const activeTasks = tasks.filter((t) => t.enabled);
  const nextTask = nextActiveTask(tasks);
  const summaryParts = [
    `${tasks.length} ${tasks.length === 1 ? "tarea" : "tareas"}`,
    `${activeTasks.length} ${activeTasks.length === 1 ? "activa" : "activas"}`,
  ];
  if (nextTask && typeof nextTask.next_at === "number") {
    summaryParts.push(`la próxima corre ${formatDayTime(nextTask.next_at, nowSec)}`);
  }

  const fallbackWeek: RecurringWeekResult = week ?? {
    from: nowSec - (nowSec % 86_400),
    to: nowSec - (nowSec % 86_400) + 7 * 86_400,
    items: [],
  };

  return (
    <div className="rec-view" data-testid="recurring-view">
      <header className="rec-top">
        <h1>Recurrentes</h1>
        {tasks.length > 0 && (
          <span className="rec-sum">{summaryParts.join(" · ")}</span>
        )}
        <div className="rec-top-r">
          <div className="rec-seg" role="group" aria-label="Vista de recurrentes">
            <button
              type="button"
              className={view === "list" ? "is-active" : ""}
              aria-pressed={view === "list"}
              onClick={() => changeView("list")}
            >
              Lista
            </button>
            <button
              type="button"
              className={view === "week" ? "is-active" : ""}
              aria-pressed={view === "week"}
              onClick={() => changeView("week")}
            >
              Semana
            </button>
          </div>
          {tasks.length > 0 && (
            <button
              type="button"
              className="pas-btn"
              onClick={() => {
                setEditingTask(null);
                setEditorOpen(true);
              }}
            >
              <Plus size={15} aria-hidden="true" />
              <span>Nueva tarea</span>
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="pas-error-bar" role="alert">
          <span>{error}</span>
        </div>
      )}

      {nextTask && (
        <NextUpBanner
          task={nextTask}
          project={projectsById.get(nextTask.project_id)}
          account={
            nextTask.account_id
              ? accountsById.get(nextTask.account_id)
              : undefined
          }
          quota={
            nextTask.account_id
              ? quotasByAccountId.get(nextTask.account_id)
              : undefined
          }
          nowSec={nowSec}
          busy={busyId === nextTask.id}
          onRunNow={(id) => void handleRunNow(id)}
          onSkipNext={(id) => void handleSkipNext(id)}
        />
      )}

      {loading ? (
        <div className="rec-empty">Cargando tareas recurrentes…</div>
      ) : tasks.length === 0 ? (
        <div className="rec-empty">
          <div className="rec-empty-ico" aria-hidden="true">
            <Repeat size={24} />
          </div>
          <p>
            Todavía no tenés tareas recurrentes. Creá una para que pas la corra
            sola, por ejemplo revisar los PRs cada mañana.
          </p>
          <button
            type="button"
            className="pas-btn is-primary"
            onClick={() => {
              setEditingTask(null);
              setEditorOpen(true);
            }}
          >
            <Plus size={15} aria-hidden="true" />
            <span>Nueva tarea</span>
          </button>
        </div>
      ) : view === "week" ? (
        <WeekAgenda
          week={fallbackWeek}
          nowSec={nowSec}
          mode="grid"
          onSelectTask={(taskId) => {
            const found = tasks.find((t) => t.id === taskId);
            if (found) {
              setEditingTask(found);
              setEditorOpen(true);
            }
          }}
        />
      ) : (
        <div className="rec-lay">
          <div className="rec-pan">
            {tasks.map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                project={projectsById.get(task.project_id)}
                account={
                  task.account_id
                    ? accountsById.get(task.account_id)
                    : undefined
                }
                nowSec={nowSec}
                busy={busyId === task.id}
                onToggleEnabled={(id, enabled) =>
                  void handleToggleEnabled(id, enabled)
                }
                onRunNow={(id) => void handleRunNow(id)}
                onEdit={(t) => {
                  setEditingTask(t);
                  setEditorOpen(true);
                }}
                onDelete={(id) => void handleDelete(id)}
                onOpenSession={onOpenSession}
              />
            ))}
          </div>
          <WeekAgenda
            week={fallbackWeek}
            nowSec={nowSec}
            mode="compact"
            onSelectTask={(taskId) => {
              const found = tasks.find((t) => t.id === taskId);
              if (found) {
                setEditingTask(found);
                setEditorOpen(true);
              }
            }}
          />
        </div>
      )}

      <TaskEditorSheet
        open={editorOpen}
        projects={projects}
        accounts={accounts}
        sessions={sessions}
        initialTask={editingTask}
        onClose={() => setEditorOpen(false)}
        onSave={handleSaveDraft}
        onTry={handleTryDraft}
      />
    </div>
  );
}
