import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type {
  AccountInfo,
  ProjectInfo,
  Quota,
  RecurringTask,
  RecurringWeekResult,
} from "../../api/pas";
import {
  formatPreviewLine,
  handleSheetKeyAction,
  submitRecurringEditor,
  wrapFocusIndex,
} from "../../state/recurring";
import { Sidebar } from "../Sidebar";
import { NextUpBanner } from "./NextUpBanner";
import { RecurringView } from "./RecurringView";
import { RunDots } from "./RunDots";
import { TaskCard } from "./TaskCard";
import { TaskEditorSheet } from "./TaskEditorSheet";
import { WeekAgenda } from "./WeekAgenda";

const project: ProjectInfo = {
  id: "p1",
  name: "pedidos_rest",
  path: "/tmp/pedidos_rest",
  group_id: "g1",
  group_pinned: false,
};

const account: AccountInfo = {
  id: "a1",
  agent: "claude",
  name: "trabajo",
  config_dir: "/tmp/claude",
  owned: false,
  created_at: 100,
  hooks_installed: true,
  identity: null,
  color: "#5e8bff",
};

const quota: Quota = {
  five_h: { used_percent: 38, resets_at: 2_000_000_000 },
  week: { used_percent: 20, resets_at: 2_000_500_000 },
  updated_at: 1_900_000_000,
};

function makeTask(overrides: Partial<RecurringTask> = {}): RecurringTask {
  return {
    id: "t1",
    name: "Revisar PRs abiertos",
    prompt: "Listá los PRs abiertos.",
    schedule: { kind: "days_at", days: 31, time: "08:30" },
    project_id: "p1",
    worktree_path: null,
    agent: "claude",
    account_id: "a1",
    mode: "chat",
    fresh_session: true,
    session_id: null,
    notify: true,
    enabled: true,
    skip_next_at: null,
    created_at: 1_764_900_000,
    updated_at: 1_764_900_000,
    next_at: 1_765_000_000,
    runs: [
      {
        id: "r1",
        task_id: "t1",
        due_at: 1_764_920_000,
        state: "done",
        session_id: "s-run-1",
        summary: "3 PRs con CI en rojo",
        started_at: 1_764_920_000,
        finished_at: 1_764_920_240,
      },
    ],
    ...overrides,
  };
}

describe("P11 Recurrentes · componentes", () => {
  it("NextUpBanner muestra cuenta regresiva, proyecto, agente, % libre y acciones; sin activas no aparece", () => {
    const nowSec = 1_764_960_000;
    const html = renderToStaticMarkup(
      createElement(NextUpBanner, {
        task: makeTask({ next_at: nowSec + 3600 * 5 }),
        project,
        account,
        quota,
        nowSec,
        onRunNow: vi.fn(),
        onSkipNext: vi.fn(),
      }),
    );
    expect(html).toContain("Revisar PRs abiertos");
    expect(html).toContain("pedidos_rest");
    expect(html).toContain("Claude");
    expect(html).toContain("trabajo");
    expect(html).toContain("62 % libre");
    expect(html).toContain("Correr ahora");
    expect(html).toContain("Saltear la próxima");
    expect(html).toContain("<svg");

    const emptyViewHtml = renderToStaticMarkup(
      createElement(RecurringView, {
        projects: [project],
        accounts: [account],
        quotasByAccountId: new Map([[account.id, quota]]),
        sessions: [],
        initialTasks: [makeTask({ enabled: false, next_at: null })],
        onOpenSession: vi.fn(),
      }),
    );
    expect(emptyViewHtml).toContain('data-testid="recurring-view"');
    expect(emptyViewHtml).not.toContain('data-testid="next-up-banner"');
  });

  it("RunDots renderiza exactamente 14 casillas con tono y tooltip", () => {
    const d = (h: number) => new Date(2026, 11, 7, h, 30).getTime() / 1000;
    const html = renderToStaticMarkup(
      createElement(RunDots, {
        runs: [
          { id: "1", task_id: "t1", due_at: d(8), state: "done" },
          { id: "2", task_id: "t1", due_at: d(9), state: "skipped", reason: "La salteaste." },
          { id: "3", task_id: "t1", due_at: d(10), state: "running" },
        ],
      }),
    );
    const dots = [...html.matchAll(/data-testid="run-dot"/g)];
    expect(dots).toHaveLength(14);
    expect(html).toContain('data-tone="ok"');
    expect(html).toContain('data-tone="bad"');
    expect(html).toContain('data-tone="run"');
    expect(html).toContain('data-tone="none"');
    expect(html).toContain('title="07/12 09:30 · La salteaste."');
  });

  it("TaskCard muestra pausada en gris cuando está desactivada y chips como texto tenue con ícono sin píldoras", () => {
    const pausedHtml = renderToStaticMarkup(
      createElement(TaskCard, {
        task: makeTask({ enabled: false, next_at: null }),
        project,
        account,
        nowSec: 1_764_960_000,
        onToggleEnabled: vi.fn(),
        onRunNow: vi.fn(),
        onEdit: vi.fn(),
        onDelete: vi.fn(),
        onOpenSession: vi.fn(),
      }),
    );
    expect(pausedHtml).toContain("rec-nx is-paused");
    expect(pausedHtml).toContain("pausada");
    expect(pausedHtml).toContain('role="switch"');
    expect(pausedHtml).toContain('aria-checked="false"');
    expect(pausedHtml).not.toContain("pas-pill");

    const activeHtml = renderToStaticMarkup(
      createElement(TaskCard, {
        task: makeTask(),
        project,
        account,
        nowSec: 1_764_960_000,
        onToggleEnabled: vi.fn(),
        onRunNow: vi.fn(),
        onEdit: vi.fn(),
        onDelete: vi.fn(),
        onOpenSession: vi.fn(),
      }),
    );
    expect(activeHtml).toContain("Ver sesión");
    expect(activeHtml).toContain("Correr ahora");
    expect(activeHtml).toContain("3 PRs con CI en rojo");
  });

  it("WeekAgenda muestra 7 días desde hoy, línea de ahora y marca salteados", () => {
    const nowSec = Math.floor(new Date(2026, 11, 7, 11, 42).getTime() / 1000);
    const midnight = Math.floor(new Date(2026, 11, 7, 0, 0).getTime() / 1000);
    const week: RecurringWeekResult = {
      from: midnight,
      to: midnight + 7 * 86400,
      items: [
        {
          task_id: "t1",
          task_name: "Revisar PRs abiertos",
          agent: "claude",
          account_id: "a1",
          mode: "chat",
          enabled: true,
          due_at: midnight + 8 * 3600 + 30 * 60,
          status: "skipped",
          run: null,
        },
        {
          task_id: "t2",
          task_name: "Resumen nocturno",
          agent: "codex",
          account_id: null,
          mode: "terminal",
          enabled: true,
          due_at: midnight + 86400 + 7 * 3600,
          status: "scheduled",
          run: null,
        },
      ],
    };
    const html = renderToStaticMarkup(
      createElement(WeekAgenda, {
        week,
        nowSec,
        mode: "grid",
        onSelectTask: vi.fn(),
      }),
    );
    const dayCols = [...html.matchAll(/data-testid="week-day-col"/g)];
    expect(dayCols).toHaveLength(7);
    expect(html).toContain('data-testid="week-now-line"');
    expect(html).toContain("is-skipped");
    expect(html).toContain("Revisar PRs abiertos");
    expect(html).toContain("Resumen nocturno");
  });

  it("TaskEditorSheet muestra frase de resumen, próximas fechas, errores bajo el campo y bloquea envío si es inválido", async () => {
    const now = new Date(2026, 11, 7, 12, 0).getTime() / 1000;
    const previewHtml = formatPreviewLine([
      new Date(2026, 11, 8, 8, 30).getTime() / 1000,
      new Date(2026, 11, 9, 8, 30).getTime() / 1000,
    ]);
    expect(previewHtml).toContain("Próximas:");
    expect(previewHtml).toContain("08:30");

    const html = renderToStaticMarkup(
      createElement(TaskEditorSheet, {
        open: true,
        projects: [project],
        accounts: [account],
        sessions: [],
        initialTask: null,
        initialErrors: { prompt: "Escribí qué le pedís.", days: "Elegí al menos un día." },
        initialPreviewDates: [now + 86400],
        onClose: vi.fn(),
        onSave: vi.fn(),
        onTry: vi.fn(),
      }),
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain("Escribí qué le pedís.");
    expect(html).toContain("Elegí al menos un día.");
    expect(html).toContain("Guardar tarea");
    expect(html).toContain("Probar ahora");
    expect(html).toContain("Corre de lunes a viernes a las 08:30 en pedidos_rest con Claude · trabajo, en una sesión nueva que se cierra sola al terminar");

    const onSave = vi.fn();
    const blocked = await submitRecurringEditor(
      {
        name: "PRs",
        prompt: "   ",
        schedule: { kind: "days_at", days: 0, time: "08:30" },
        project_id: "p1",
        agent: "claude",
        account_id: "a1",
        mode: "chat",
        fresh_session: true,
        notify: true,
      },
      onSave,
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.errors.prompt).toBe("Escribí qué le pedís.");
    expect(blocked.errors.days).toBe("Elegí al menos un día.");
    expect(onSave).not.toHaveBeenCalled();

    const valid = await submitRecurringEditor(
      {
        name: "PRs",
        prompt: "Revisá los PRs",
        schedule: { kind: "days_at", days: 31, time: "08:30" },
        project_id: "p1",
        agent: "claude",
        account_id: "a1",
        mode: "chat",
        fresh_session: true,
        notify: true,
      },
      onSave,
    );
    expect(valid.ok).toBe(true);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("editor atrapa foco (Tab/Shift+Tab) y Esc cierra", () => {
    expect(handleSheetKeyAction({ key: "Escape" })).toBe("close");
    expect(wrapFocusIndex(0, 5, true)).toBe(4);
    expect(wrapFocusIndex(4, 5, false)).toBe(0);
    expect(wrapFocusIndex(1, 5, false)).toBe(2);
  });

  it("RecurringView vacío muestra texto de especificación y Sidebar muestra ítem Recurrentes con contador tenue", () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(RecurringView, {
        projects: [project],
        accounts: [account],
        quotasByAccountId: new Map(),
        sessions: [],
        initialTasks: [],
        onOpenSession: vi.fn(),
      }),
    );
    expect(emptyHtml).toContain(
      "Todavía no tenés tareas recurrentes. Creá una para que pas la corra sola, por ejemplo revisar los PRs cada mañana.",
    );

    const sidebarHtml = renderToStaticMarkup(
      createElement(Sidebar, {
        groups: [],
        projects: [],
        sessions: [],
        accounts: [],
        accountsById: new Map(),
        quotasByAccountId: new Map(),
        lastActivityBySessionId: new Map(),
        activeSessionId: null,
        viewMode: "state",
        onChangeViewMode: vi.fn(),
        overviewOpen: false,
        onOpenOverview: vi.fn(),
        paletteOpen: false,
        accountsViewOpen: false,
        settingsViewOpen: false,
        recurringViewOpen: true,
        recurringActiveCount: 2,
        onOpenRecurring: vi.fn(),
        onOpenPalette: vi.fn(),
        onOpenAccounts: vi.fn(),
        onOpenSettings: vi.fn(),
        onNewSession: vi.fn(),
        onNewSessionForProject: vi.fn(),
        onSelectSession: vi.fn(),
        onAddProject: vi.fn(),
        onOpenProjectPath: vi.fn(),
        onCopyPath: vi.fn(),
        onRenameProject: vi.fn(),
        onMoveProject: vi.fn(),
        onCreateGroupAndMove: vi.fn(),
        onUnpinProject: vi.fn(),
        onRemoveProject: vi.fn(),
        onOpenWorktrees: vi.fn(),
        onRenameGroup: vi.fn(),
      }),
    );
    expect(sidebarHtml).toContain('data-testid="sidebar-recurring-nav"');
    expect(sidebarHtml).toContain("Recurrentes");
    expect(sidebarHtml).toContain(">2<");
  });
});
