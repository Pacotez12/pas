import { useEffect, useMemo, useRef, useState } from "react";
import { Play, X } from "@phosphor-icons/react";
import {
  api,
  type AccountInfo,
  type AgentKind,
  type ProjectInfo,
  type RecurringDraft,
  type RecurringSchedule,
  type RecurringTask,
  type SessionInfo,
  type SessionMode,
} from "../../api/pas";
import {
  AGENT_LABEL,
  ALLOWED_EVERY_HOURS,
  DAY_LABELS,
  formatPreviewLine,
  handleSheetKeyAction,
  scheduleSentence,
  submitRecurringEditor,
  wrapFocusIndex,
  type RecurringValidationErrors,
} from "../../state/recurring";

interface TaskEditorSheetProps {
  open: boolean;
  projects: ProjectInfo[];
  accounts: AccountInfo[];
  sessions: SessionInfo[];
  initialTask: RecurringTask | null;
  initialErrors?: RecurringValidationErrors;
  initialPreviewDates?: number[];
  onClose: () => void;
  onSave: (draft: RecurringDraft, editId?: string) => Promise<void>;
  onTry: (draft: RecurringDraft) => Promise<void>;
}

const DEFAULT_SCHEDULE: RecurringSchedule = {
  kind: "days_at",
  days: 31,
  time: "08:30",
};

function getFocusable(root: HTMLElement): HTMLElement[] {
  return [
    ...root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ];
}

export function TaskEditorSheet({
  open,
  projects,
  accounts,
  sessions,
  initialTask,
  initialErrors,
  initialPreviewDates,
  onClose,
  onSave,
  onTry,
}: TaskEditorSheetProps) {
  const [name, setName] = useState(initialTask?.name ?? "");
  const [prompt, setPrompt] = useState(initialTask?.prompt ?? "");
  const [schedule, setSchedule] = useState<RecurringSchedule>(
    initialTask?.schedule ?? DEFAULT_SCHEDULE,
  );
  const [projectId, setProjectId] = useState(
    initialTask?.project_id ?? projects[0]?.id ?? "",
  );
  const [agent, setAgent] = useState<AgentKind>(
    initialTask?.agent ?? accounts[0]?.agent ?? "claude",
  );
  const [accountId, setAccountId] = useState<string | null>(
    initialTask?.account_id ??
      accounts.find((a) => a.agent === (initialTask?.agent ?? "claude"))?.id ??
      null,
  );
  const [mode, setMode] = useState<SessionMode>(initialTask?.mode ?? "chat");
  const [freshSession, setFreshSession] = useState(
    initialTask?.fresh_session ?? true,
  );
  const [sessionId, setSessionId] = useState<string>(
    initialTask?.session_id ?? sessions[0]?.id ?? "",
  );
  const [notify, setNotify] = useState(initialTask?.notify ?? true);
  const [errors, setErrors] = useState<RecurringValidationErrors>(
    initialErrors ?? {},
  );
  const [serverError, setServerError] = useState<string | null>(null);
  const [previewDates, setPreviewDates] = useState<number[]>(
    initialPreviewDates ?? [],
  );
  const [busy, setBusy] = useState(false);

  const sheetRef = useRef<HTMLDivElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(initialTask?.name ?? "");
    setPrompt(initialTask?.prompt ?? "");
    setSchedule(initialTask?.schedule ?? DEFAULT_SCHEDULE);
    setProjectId(initialTask?.project_id ?? projects[0]?.id ?? "");
    const nextAgent = initialTask?.agent ?? accounts[0]?.agent ?? "claude";
    setAgent(nextAgent);
    setAccountId(
      initialTask
        ? (initialTask.account_id ?? null)
        : (accounts.find((a) => a.agent === nextAgent)?.id ?? null),
    );
    setMode(initialTask?.mode ?? "chat");
    setFreshSession(initialTask?.fresh_session ?? true);
    setSessionId(initialTask?.session_id ?? sessions[0]?.id ?? "");
    setNotify(initialTask?.notify ?? true);
    setErrors(initialErrors ?? {});
    setServerError(null);
    setPreviewDates(initialPreviewDates ?? []);
  }, [open, initialTask, projects, accounts, sessions, initialErrors, initialPreviewDates]);

  useEffect(() => {
    if (!open) return;
    const prevFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const frame = window.requestAnimationFrame(() => {
      nameInputRef.current?.focus();
    });
    const onKeyDown = (e: KeyboardEvent) => {
      const action = handleSheetKeyAction(e);
      if (action === "close") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (action === "trap-tab" && sheetRef.current) {
        const list = getFocusable(sheetRef.current);
        if (list.length === 0) return;
        const idx = list.indexOf(document.activeElement as HTMLElement);
        const nextIdx = wrapFocusIndex(idx, list.length, e.shiftKey);
        e.preventDefault();
        list[nextIdx]?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKeyDown, true);
      prevFocus?.focus?.();
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void api
      .recurringPreview(schedule, 5)
      .then((dates) => {
        if (!cancelled) setPreviewDates(dates);
      })
      .catch(() => {
        if (!cancelled) setPreviewDates([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, schedule]);

  const agentOptions = useMemo(() => {
    const opts: Array<{
      key: string;
      agent: AgentKind;
      accountId: string | null;
      label: string;
    }> = [];
    for (const acc of accounts) {
      opts.push({
        key: `${acc.agent}:${acc.id}`,
        agent: acc.agent,
        accountId: acc.id,
        label: `${AGENT_LABEL[acc.agent]} · ${acc.name}`,
      });
    }
    if (!accounts.some((a) => a.agent === "agy")) {
      opts.push({
        key: "agy:",
        agent: "agy",
        accountId: null,
        label: "agy",
      });
    }
    return opts;
  }, [accounts]);

  if (!open) return null;

  const selectedProject = projects.find((p) => p.id === projectId);
  const selectedAccount = accountId
    ? accounts.find((a) => a.id === accountId)
    : undefined;
  const sentence = scheduleSentence({
    schedule,
    projectName: selectedProject?.name ?? "este proyecto",
    agentLabel: AGENT_LABEL[agent],
    accountName: selectedAccount?.name ?? null,
    fresh_session: freshSession,
  });
  const previewLine = formatPreviewLine(previewDates);

  const buildDraft = (): RecurringDraft => ({
    name: name.trim(),
    prompt: prompt.trim(),
    schedule,
    project_id: projectId,
    agent,
    account_id: accountId,
    mode,
    fresh_session: freshSession,
    session_id: freshSession ? null : sessionId || null,
    notify,
  });

  async function handleSaveClick() {
    setServerError(null);
    const draft = buildDraft();
    setBusy(true);
    try {
      const res = await submitRecurringEditor(draft, (validDraft) =>
        onSave(validDraft, initialTask?.id),
      );
      setErrors(res.errors);
      if (res.ok) onClose();
    } catch (err) {
      setServerError(String(err).replace(/^Error:\s*/, ""));
    } finally {
      setBusy(false);
    }
  }

  async function handleTryClick() {
    setServerError(null);
    const draft = buildDraft();
    setBusy(true);
    try {
      const res = await submitRecurringEditor(draft, onTry);
      setErrors(res.errors);
    } catch (err) {
      setServerError(String(err).replace(/^Error:\s*/, ""));
    } finally {
      setBusy(false);
    }
  }

  function switchScheduleKind(kind: RecurringSchedule["kind"]) {
    setErrors((prev) => ({ ...prev, days: undefined, window: undefined }));
    if (kind === "days_at") {
      setSchedule({
        kind: "days_at",
        days: 31,
        time:
          schedule.kind === "every_hours" ? schedule.from : schedule.time,
      });
    } else if (kind === "every_hours") {
      setSchedule({ kind: "every_hours", n: 3, from: "08:00", to: "20:00" });
    } else {
      setSchedule({
        kind: "weekly",
        day: 0,
        time:
          schedule.kind === "every_hours" ? schedule.from : schedule.time,
      });
    }
  }

  const selectedWhoKey = `${agent}:${accountId ?? ""}`;

  return (
    <div
      className="rec-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={sheetRef}
        className="rec-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rec-editor-title"
        data-testid="task-editor-sheet"
      >
        <div className="rec-sheet-h">
          <h2 id="rec-editor-title">
            {initialTask ? "Editar tarea recurrente" : "Nueva tarea recurrente"}
          </h2>
          <button
            type="button"
            className="pas-icon-btn"
            aria-label="Cerrar editor"
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className={`rec-field${errors.name ? " has-err" : ""}`}>
          <label htmlFor="rec-name">Nombre</label>
          <input
            ref={nameInputRef}
            id="rec-name"
            type="text"
            value={name}
            placeholder="Revisar PRs abiertos"
            onChange={(e) => {
              setName(e.target.value);
              if (errors.name) setErrors((p) => ({ ...p, name: undefined }));
            }}
          />
          {errors.name && <span className="rec-err">{errors.name}</span>}
        </div>

        <div className={`rec-field${errors.prompt ? " has-err" : ""}`}>
          <label htmlFor="rec-prompt">Qué le pido</label>
          <textarea
            id="rec-prompt"
            value={prompt}
            placeholder="Listá los PRs abiertos de este repo con gh y decime cuáles tienen CI en rojo."
            onChange={(e) => {
              setPrompt(e.target.value);
              if (errors.prompt) {
                setErrors((p) => ({ ...p, prompt: undefined }));
              }
            }}
          />
          {errors.prompt && <span className="rec-err">{errors.prompt}</span>}
        </div>

        <div
          className={`rec-field${errors.days || errors.window ? " has-err" : ""}`}
        >
          <label>Cuándo</label>
          <div className="rec-seg" role="group" aria-label="Tipo de horario">
            <button
              type="button"
              className={schedule.kind === "every_hours" ? "is-active" : ""}
              onClick={() => switchScheduleKind("every_hours")}
            >
              Cada N horas
            </button>
            <button
              type="button"
              className={schedule.kind === "days_at" ? "is-active" : ""}
              onClick={() => switchScheduleKind("days_at")}
            >
              Días y hora
            </button>
            <button
              type="button"
              className={schedule.kind === "weekly" ? "is-active" : ""}
              onClick={() => switchScheduleKind("weekly")}
            >
              Una vez por semana
            </button>
          </div>

          {schedule.kind === "days_at" && (
            <div className="rec-days-row">
              {DAY_LABELS.map((lbl, i) => {
                const bit = 1 << i;
                const active = Boolean(schedule.days & bit);
                return (
                  <button
                    type="button"
                    key={i}
                    className={`rec-day-btn${active ? " is-on" : ""}`}
                    aria-pressed={active}
                    onClick={() => {
                      setSchedule({ ...schedule, days: schedule.days ^ bit });
                      if (errors.days) {
                        setErrors((p) => ({ ...p, days: undefined }));
                      }
                    }}
                  >
                    {lbl}
                  </button>
                );
              })}
              <input
                type="time"
                aria-label="Hora"
                className="rec-time-input"
                value={schedule.time}
                onChange={(e) =>
                  setSchedule({ ...schedule, time: e.target.value || "08:30" })
                }
              />
            </div>
          )}

          {schedule.kind === "weekly" && (
            <div className="rec-days-row">
              {DAY_LABELS.map((lbl, i) => {
                const active = schedule.day === i;
                return (
                  <button
                    type="button"
                    key={i}
                    className={`rec-day-btn${active ? " is-on" : ""}`}
                    aria-pressed={active}
                    onClick={() => setSchedule({ ...schedule, day: i })}
                  >
                    {lbl}
                  </button>
                );
              })}
              <input
                type="time"
                aria-label="Hora"
                className="rec-time-input"
                value={schedule.time}
                onChange={(e) =>
                  setSchedule({ ...schedule, time: e.target.value || "08:30" })
                }
              />
            </div>
          )}

          {schedule.kind === "every_hours" && (
            <div className="rec-hours-row">
              <select
                aria-label="Cada cuántas horas"
                value={schedule.n}
                onChange={(e) =>
                  setSchedule({ ...schedule, n: Number(e.target.value) })
                }
              >
                {ALLOWED_EVERY_HOURS.map((n) => (
                  <option key={n} value={n}>
                    Cada {n} {n === 1 ? "hora" : "horas"}
                  </option>
                ))}
              </select>
              <span>de</span>
              <input
                type="time"
                aria-label="Desde"
                className="rec-time-input"
                value={schedule.from}
                onChange={(e) => {
                  setSchedule({ ...schedule, from: e.target.value || "08:00" });
                  if (errors.window) {
                    setErrors((p) => ({ ...p, window: undefined }));
                  }
                }}
              />
              <span>a</span>
              <input
                type="time"
                aria-label="Hasta"
                className="rec-time-input"
                value={schedule.to}
                onChange={(e) => {
                  setSchedule({ ...schedule, to: e.target.value || "20:00" });
                  if (errors.window) {
                    setErrors((p) => ({ ...p, window: undefined }));
                  }
                }}
              />
            </div>
          )}

          {errors.days && <span className="rec-err">{errors.days}</span>}
          {errors.window && <span className="rec-err">{errors.window}</span>}
        </div>

        <div className="rec-say" data-testid="schedule-sentence">
          {sentence}
          {previewLine && (
            <span className="rec-say-preview" data-testid="schedule-preview">
              {previewLine}
            </span>
          )}
        </div>

        <div className="rec-field">
          <label>Dónde</label>
          <div className="rec-where-grid">
            <select
              aria-label="Proyecto"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Agente y cuenta"
              value={selectedWhoKey}
              onChange={(e) => {
                const chosen = agentOptions.find((o) => o.key === e.target.value);
                if (chosen) {
                  setAgent(chosen.agent);
                  setAccountId(chosen.accountId);
                }
              }}
            >
              {agentOptions.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))}
            </select>

            <div className="rec-where-mode">
              <div className="rec-seg" role="group" aria-label="Modo">
                <button
                  type="button"
                  className={mode === "chat" ? "is-active" : ""}
                  onClick={() => setMode("chat")}
                >
                  Chat
                </button>
                <button
                  type="button"
                  className={mode === "terminal" ? "is-active" : ""}
                  onClick={() => setMode("terminal")}
                >
                  Terminal
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="rec-opt">
          <div className="rec-opt-copy">
            Sesión nueva cada vez
            <small>se cierra sola 2 min después de terminar</small>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={freshSession}
            aria-label="Sesión nueva cada vez"
            className={`pas-set-tgl${freshSession ? " is-on" : ""}`}
            onClick={() => {
              setFreshSession((v) => !v);
              if (errors.session_id) {
                setErrors((p) => ({ ...p, session_id: undefined }));
              }
            }}
          />
        </div>

        {!freshSession && (
          <div className={`rec-field${errors.session_id ? " has-err" : ""}`}>
            <label htmlFor="rec-session">Sesión fija</label>
            <select
              id="rec-session"
              value={sessionId}
              onChange={(e) => {
                setSessionId(e.target.value);
                if (errors.session_id) {
                  setErrors((p) => ({ ...p, session_id: undefined }));
                }
              }}
            >
              <option value="">Elegí una sesión…</option>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>
            {errors.session_id && (
              <span className="rec-err">{errors.session_id}</span>
            )}
          </div>
        )}

        <div className="rec-opt">
          <div className="rec-opt-copy">
            Avisarme cuando termine
            <small>aviso de escritorio con el resumen</small>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={notify}
            aria-label="Avisarme cuando termine"
            className={`pas-set-tgl${notify ? " is-on" : ""}`}
            onClick={() => setNotify((v) => !v)}
          />
        </div>

        {serverError && (
          <div className="rec-err" role="alert">
            {serverError}
          </div>
        )}

        <div className="rec-sheet-ft">
          <button
            type="button"
            className="pas-btn is-ghost"
            onClick={onClose}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="pas-btn"
            disabled={busy}
            onClick={() => void handleTryClick()}
          >
            <Play size={14} weight="fill" aria-hidden="true" />
            <span>Probar ahora</span>
          </button>
          <button
            type="button"
            className="pas-btn is-primary"
            disabled={busy}
            onClick={() => void handleSaveClick()}
          >
            Guardar tarea
          </button>
        </div>
      </div>
    </div>
  );
}
