import {
  CheckCircle,
  Circle,
  CircleNotch,
  SkipForward,
  WarningCircle,
} from "@phosphor-icons/react";
import type { RecurringWeekItem, RecurringWeekResult } from "../../api/pas";
import { formatWeekRangeLabel } from "../../state/recurring";

interface WeekAgendaProps {
  week: RecurringWeekResult;
  nowSec: number;
  mode: "compact" | "grid";
  onSelectTask: (taskId: string) => void;
}

const WEEKDAY_NAMES = [
  "Domingo",
  "Lunes",
  "Martes",
  "Miércoles",
  "Jueves",
  "Viernes",
  "Sábado",
] as const;

const MONTH_SHORT = [
  "ene",
  "feb",
  "mar",
  "abr",
  "may",
  "jun",
  "jul",
  "ago",
  "sep",
  "oct",
  "nov",
  "dic",
] as const;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function ItemIcon({ status }: { status: string }) {
  if (status === "done") {
    return <CheckCircle size={13} weight="fill" style={{ color: "var(--ok)" }} aria-hidden="true" />;
  }
  if (status === "running") {
    return <CircleNotch size={13} className="rec-spin" style={{ color: "var(--acc)" }} aria-hidden="true" />;
  }
  if (status === "skipped") {
    return <SkipForward size={13} weight="fill" style={{ color: "var(--need)" }} aria-hidden="true" />;
  }
  if (status === "failed") {
    return <WarningCircle size={13} weight="fill" style={{ color: "var(--err)" }} aria-hidden="true" />;
  }
  return <Circle size={12} style={{ color: "var(--mu)" }} aria-hidden="true" />;
}

function buildDayHeaders(fromSec: number, nowSec: number) {
  const nowDate = new Date(nowSec * 1000);
  const todayKey = dayKey(nowDate);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date((fromSec + i * 86_400) * 1000);
    const key = dayKey(d);
    return {
      key,
      isToday: key === todayKey,
      weekday: WEEKDAY_NAMES[d.getDay()],
      dateNum: d.getDate(),
      monthShort: MONTH_SHORT[d.getMonth()],
    };
  });
}

export function WeekAgenda({
  week,
  nowSec,
  mode,
  onSelectTask,
}: WeekAgendaProps) {
  const days = buildDayHeaders(week.from, nowSec);
  const itemsByDay = new Map<string, RecurringWeekItem[]>();
  for (const item of week.items) {
    const k = dayKey(new Date(item.due_at * 1000));
    const list = itemsByDay.get(k) ?? [];
    list.push(item);
    itemsByDay.set(k, list);
  }

  const nowDate = new Date(nowSec * 1000);
  const nowHHMM = `${pad2(nowDate.getHours())}:${pad2(nowDate.getMinutes())}`;

  if (mode === "compact") {
    return (
      <section className="rec-pan" data-testid="week-agenda-compact">
        <div className="rec-pan-h">
          Esta semana <small>{formatWeekRangeLabel(week.from)}</small>
        </div>
        <div className="rec-up">
          {days.map((day) => {
            const list = itemsByDay.get(day.key) ?? [];
            if (list.length === 0 && !day.isToday) return null;
            const nowInserted = { done: false };
            return (
              <div key={day.key}>
                <div className="rec-day-h">
                  <b>{day.isToday ? "Hoy" : `${day.weekday} ${day.dateNum}`}</b>
                  {day.isToday && (
                    <span>
                      {day.weekday.toLowerCase()} {day.dateNum}
                    </span>
                  )}
                </div>
                {list.map((item) => {
                  const dt = new Date(item.due_at * 1000);
                  const hhmm = `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
                  const showNowBefore =
                    day.isToday && !nowInserted.done && item.due_at > nowSec;
                  if (showNowBefore) nowInserted.done = true;
                  const isPast = item.due_at < nowSec;
                  return (
                    <div key={`${item.task_id}-${item.due_at}`}>
                      {showNowBefore && (
                        <div className="rec-nowline" data-testid="week-now-line">
                          {nowHHMM}
                        </div>
                      )}
                      <button
                        type="button"
                        className={`rec-ev${isPast ? " is-past" : ""}${item.status === "skipped" ? " is-skipped" : ""}`}
                        onClick={() => onSelectTask(item.task_id)}
                      >
                        <span className="rec-ev-h">{hhmm}</span>
                        <ItemIcon status={item.status} />
                        <span className="rec-ev-t">
                          {item.task_name}
                          {item.status === "skipped" && <small> · salteada</small>}
                          {item.status === "failed" && <small> · falló</small>}
                        </span>
                      </button>
                    </div>
                  );
                })}
                {day.isToday && !nowInserted.done && (
                  <div className="rec-nowline" data-testid="week-now-line">
                    {nowHHMM}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    );
  }

  // Vista Semana completa: 7 días desde hoy con filas por hora
  const itemHours = week.items.map((it) => new Date(it.due_at * 1000).getHours());
  const minHour = Math.min(7, nowDate.getHours(), ...(itemHours.length ? itemHours : [7]));
  const maxHour = Math.max(21, nowDate.getHours(), ...(itemHours.length ? itemHours : [21]));
  const hours = Array.from(
    { length: maxHour - minHour + 1 },
    (_, i) => minHour + i,
  );
  const taskIndexMap = new Map<string, number>();
  let taskIdx = 0;
  for (const item of week.items) {
    if (!taskIndexMap.has(item.task_id)) {
      taskIndexMap.set(item.task_id, taskIdx);
      taskIdx += 1;
    }
  }
  const nowMinutesFromStart =
    (nowDate.getHours() - minHour) * 60 + nowDate.getMinutes();
  const nowTopPx = (nowMinutesFromStart / 60) * 44;

  return (
    <section className="rec-week-panel" data-testid="week-agenda-grid">
      <div className="rec-pan-h">
        Esta semana <small>{formatWeekRangeLabel(week.from)}</small>
      </div>
      <div className="rec-week-grid">
        <div className="rec-week-hours" aria-hidden="true">
          {hours.map((h) => (
            <div className="rec-week-hour-lbl" key={h}>
              {pad2(h)}:00
            </div>
          ))}
        </div>

        {days.map((day) => {
          const list = itemsByDay.get(day.key) ?? [];
          return (
            <div
              className="rec-week-col"
              key={day.key}
              data-testid="week-day-col"
            >
              <div className="rec-week-col-h">
                <b>{day.isToday ? "Hoy" : `${day.weekday.slice(0, 3)} ${day.dateNum}`}</b>
                {day.isToday && <span>{day.dateNum} {day.monthShort}</span>}
              </div>
              <div className="rec-week-col-body">
                {hours.map((h) => (
                  <div className="rec-week-slot" key={h} />
                ))}
                {day.isToday && nowTopPx >= 0 && (
                  <div
                    className="rec-week-now"
                    data-testid="week-now-line"
                    style={{ top: `${nowTopPx}px` }}
                  >
                    <span>{nowHHMM}</span>
                  </div>
                )}
                {list.map((item) => {
                  const dt = new Date(item.due_at * 1000);
                  const mins =
                    (dt.getHours() - minHour) * 60 + dt.getMinutes();
                  const top = Math.max(0, (mins / 60) * 44);
                  const hhmm = `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
                  const isAlt = (taskIndexMap.get(item.task_id) ?? 0) % 2 === 1;
                  const stateCls =
                    item.status === "skipped"
                      ? " is-skipped"
                      : item.status === "failed"
                        ? " is-failed"
                        : item.status === "done"
                          ? " is-done"
                          : isAlt
                            ? " is-alt"
                            : "";
                  return (
                    <button
                      type="button"
                      key={`${item.task_id}-${item.due_at}`}
                      className={`rec-week-block${stateCls}`}
                      style={{ top: `${top}px` }}
                      title={`${hhmm} · ${item.task_name}${item.run?.reason ? ` · ${item.run.reason}` : ""}`}
                      onClick={() => onSelectTask(item.task_id)}
                    >
                      {hhmm} {item.task_name}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
