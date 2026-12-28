import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WorktreeProgress } from "./WorktreeProgress";

describe("components/newSession/WorktreeProgress", () => {
  it("renderiza pasos, barra con progressbar, archivos, aria-live y testids requeridos", () => {
    const html = renderToStaticMarkup(
      createElement(WorktreeProgress, {
        projectName: "cuaderno-api",
        targetLabel: "PR nº 128",
        prNumber: 128,
        steps: [
          { kind: "read_pr", state: "done", ms: 600 },
          { kind: "fetch", state: "done", ms: 3100 },
          { kind: "create", state: "running", ms: 4800 },
          { kind: "open", state: "pending" },
        ],
        progress: { done: 3120, total: 8400 },
        logTail: ["$ git worktree add ..."],
        onCancel: vi.fn(),
        onBackToForm: vi.fn(),
        onRetry: vi.fn(),
      }),
    );

    expect(html).toContain('data-testid="worktree-progress"');
    expect(html).toContain('data-kind="read_pr"');
    expect(html).toContain('data-kind="fetch"');
    expect(html).toContain('data-kind="create"');
    expect(html).toContain('data-kind="open"');
    expect(html).toContain('data-state="done"');
    expect(html).toContain('data-state="running"');
    expect(html).toContain('data-state="pending"');
    expect(html).toContain('data-testid="worktree-progress-files"');
    expect(html).toContain("3.120 de 8.400 archivos");
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Leyendo el PR nº 128 en GitHub");
    expect(html).toContain("Trayendo la rama del remoto");
    expect(html).toContain("Creando el worktree");
    expect(html).toContain("Abriendo la sesión");
    expect(html).toContain("Cancelar");
  });

  it("muestra Abrir ese worktree cuando hay existingWorktreePath y Reintentar si no", () => {
    const htmlExisting = renderToStaticMarkup(
      createElement(WorktreeProgress, {
        projectName: "cuaderno-api",
        steps: [{ kind: "create", state: "failed", ms: 200 }, { kind: "open", state: "pending" }],
        logTail: [],
        errorTitle: "Esa rama ya está abierta en otro worktree",
        errorMessage: "Abrí ese worktree.",
        existingWorktreePath: "/tmp/wt/feat-x",
        onCancel: vi.fn(),
        onBackToForm: vi.fn(),
        onRetry: vi.fn(),
        onOpenExisting: vi.fn(),
      }),
    );
    expect(htmlExisting).toContain("Abrir ese worktree");
    expect(htmlExisting).toContain("Volver al formulario");
    expect(htmlExisting).not.toContain("Reintentar");

    const htmlRetry = renderToStaticMarkup(
      createElement(WorktreeProgress, {
        projectName: "cuaderno-api",
        steps: [{ kind: "fetch", state: "failed", ms: 500 }, { kind: "open", state: "pending" }],
        logTail: [],
        errorTitle: "No se pudo traer la rama del remoto",
        errorMessage: "Revisá tu conexión.",
        onCancel: vi.fn(),
        onBackToForm: vi.fn(),
        onRetry: vi.fn(),
      }),
    );
    expect(htmlRetry).toContain("Reintentar");
    expect(htmlRetry).toContain("Volver al formulario");
  });

  it("deshabilita Cancelar mientras corre el paso open (paso 4)", () => {
    const html = renderToStaticMarkup(
      createElement(WorktreeProgress, {
        projectName: "cuaderno-api",
        steps: [
          { kind: "create", state: "done", ms: 400 },
          { kind: "open", state: "running" },
        ],
        logTail: [],
        onCancel: vi.fn(),
        onBackToForm: vi.fn(),
        onRetry: vi.fn(),
      }),
    );
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Cancelar<\/button>/);
  });

  it("muestra el agente con su logo en la cabecera", () => {
    const html = renderToStaticMarkup(
      createElement(WorktreeProgress, {
        projectName: "cuaderno-api",
        targetLabel: "PR nº 128",
        agent: "claude",
        prNumber: 128,
        steps: [{ kind: "read_pr", state: "running" }, { kind: "open", state: "pending" }],
        logTail: [],
        onCancel: vi.fn(),
        onBackToForm: vi.fn(),
        onRetry: vi.fn(),
      }),
    );
    expect(html).toContain("Claude");
    expect(html).toContain("pas-wt-agent");
    expect(html).toContain("<svg");
  });

  it("renderiza rama ya abierta con <code> y distingue carpeta principal del proyecto", () => {
    const htmlMain = renderToStaticMarkup(
      createElement(WorktreeProgress, {
        projectName: "cuaderno-api",
        projectPath: "/tmp/cuaderno-api",
        branchName: "feat/x",
        steps: [{ kind: "create", state: "failed", ms: 120 }, { kind: "open", state: "pending" }],
        logTail: [],
        errorTitle: "Esa rama ya está abierta en otro worktree",
        errorMessage: "La rama `feat/x` ya está abierta en /tmp/cuaderno-api.",
        existingWorktreePath: "/tmp/cuaderno-api",
        onCancel: vi.fn(),
        onBackToForm: vi.fn(),
        onRetry: vi.fn(),
        onOpenExisting: vi.fn(),
      }),
    );
    expect(htmlMain).toContain("Esa rama está abierta en la carpeta principal del proyecto");
    expect(htmlMain).toContain("Abrir esa carpeta");
    expect(htmlMain).toContain("<code>feat/x</code>");
    expect(htmlMain).toContain("<code>/tmp/cuaderno-api</code>");
    expect(htmlMain).not.toContain("`feat/x`");
  });

  it("muestra la rama real del backend y nunca targetLabel cuando es un PR", () => {
    const html = renderToStaticMarkup(
      createElement(WorktreeProgress, {
        projectName: "cuaderno-api",
        projectPath: "/tmp/cuaderno-api",
        targetLabel: "PR nº 128",
        branchName: null,
        prNumber: 128,
        steps: [
          { kind: "read_pr", state: "done", ms: 200 },
          { kind: "fetch", state: "done", ms: 300 },
          { kind: "create", state: "failed", ms: 100 },
          { kind: "open", state: "pending" },
        ],
        logTail: [],
        errorTitle: "Esa rama ya está abierta en otro worktree",
        errorMessage: "La rama `feat/validar-fechas` ya está abierta en /tmp/wt/validar-fechas.",
        existingWorktreePath: "/tmp/wt/validar-fechas",
        onCancel: vi.fn(),
        onBackToForm: vi.fn(),
        onRetry: vi.fn(),
        onOpenExisting: vi.fn(),
      }),
    );

    expect(html).toContain('<span class="mono">PR nº 128</span>');
    expect(html).toContain("<code>feat/validar-fechas</code>");
    expect(html).not.toContain("<code>PR nº 128</code>");

    const htmlNoBackticks = renderToStaticMarkup(
      createElement(WorktreeProgress, {
        projectName: "cuaderno-api",
        projectPath: "/tmp/cuaderno-api",
        targetLabel: "PR nº 128",
        branchName: null,
        prNumber: 128,
        steps: [
          { kind: "create", state: "failed", ms: 100 },
          { kind: "open", state: "pending" },
        ],
        logTail: [],
        errorTitle: "Esa rama ya está abierta en otro worktree",
        errorMessage: "Esa rama ya está abierta en /tmp/wt/validar-fechas.",
        existingWorktreePath: "/tmp/wt/validar-fechas",
        onCancel: vi.fn(),
        onBackToForm: vi.fn(),
        onRetry: vi.fn(),
        onOpenExisting: vi.fn(),
      }),
    );
    expect(htmlNoBackticks).not.toContain("<code>PR nº 128</code>");
  });
});
