import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AccountInfo, ProjectInfo, SessionInfo, WorktreeBranch } from "../api/pas";
import { NewSessionDialog } from "./NewSessionDialog";
import { AdvancedSection } from "./newSession/AdvancedSection";
import { AgentAccountSection } from "./newSession/AgentAccountSection";
import { CreateFromSection } from "./newSession/CreateFromSection";
import { ProjectCombobox } from "./newSession/ProjectCombobox";

const projects: ProjectInfo[] = [
  { id: "p1", name: "pas", path: "/home/tester/code/pas", group_id: "g1", group_pinned: false },
  { id: "p2", name: "nota", path: "/home/tester/docs/nota", group_id: "g1", group_pinned: false },
];

const accounts: AccountInfo[] = [
  {
    id: "acc-1",
    agent: "claude",
    name: "personal",
    config_dir: "/tmp/claude-personal",
    owned: true,
    created_at: 100,
    hooks_installed: true,
    identity: { email: "dev@example.com", plan: "Pro" },
    color: "#e3b341",
  },
];

const sessions: SessionInfo[] = [
  {
    id: "s1",
    title: "claude · pas",
    cwd: "/home/tester/code/pas",
    command: ["claude"],
    state: { state: "idle" },
    created_at: 1_700_000_000,
    project_id: "p1",
    account_id: "acc-1",
    mode: "terminal",
  },
];

const branches: WorktreeBranch[] = [
  { name: "master", remote: null, current: true, worktree_path: null, last_commit_at: 1_700_000_000 },
  { name: "feat/abc", remote: null, current: false, worktree_path: "/tmp/wt/feat-abc", last_commit_at: 1_700_000_000 },
  { name: "remota-1", remote: "origin", current: false, worktree_path: null, last_commit_at: 1_700_000_000 },
];

function renderDialog(overrides: Partial<Parameters<typeof NewSessionDialog>[0]> = {}) {
  return renderToStaticMarkup(
    createElement(NewSessionDialog, {
      open: true,
      projects,
      sessions,
      accounts,
      quotasByAccountId: new Map(),
      defaultProjectId: "p1",
      defaultAccountId: "acc-1",
      selectedProjectIdOverride: null,
      onConsumeProjectIdOverride: vi.fn(),
      onRequestAddProject: vi.fn(),
      onManageProjects: vi.fn(),
      canSplit: true,
      defaultOpenInSplit: false,
      defaultSplitDir: "row",
      onClose: vi.fn(),
      onSubmit: vi.fn(),
      ...overrides,
    }),
  );
}

describe("NewSessionDialog (F1)", () => {
  it("muestra Proyecto, Ejecutar en, Dónde (3 opciones), Agente opcional, Avanzado y Crear otra después", () => {
    const html = renderDialog();
    expect(html).toContain("Nueva sesión");
    expect(html).toContain("Proyecto");
    expect(html).toContain("Ejecutar en");
    expect(html).toContain("Esta computadora");
    expect(html).toContain("Dónde");
    expect(html).toContain("Carpeta principal");
    expect(html).toContain("Worktree nuevo");
    expect(html).toContain("Worktree existente");
    expect(html).toContain("Agente");
    expect(html).toContain("opcional");
    expect(html).toContain("Abrir como");
    expect(html).toContain("Terminal");
    expect(html).toContain("Chat");
    expect(html).toContain("Avanzado");
    expect(html).toContain("Crear otra después");
    expect(html).toContain("Cancelar");
    expect(html).toContain("Crear");
    expect(html).toContain("Ctrl Enter");
  });

  it("muestra el combobox de proyectos con RECIENTES, TODOS, Agregar proyecto y Gestionar proyectos", () => {
    const html = renderToStaticMarkup(
      createElement(ProjectCombobox, {
        open: true,
        onOpenChange: vi.fn(),
        projects,
        recentProjectIds: ["p1"],
        selectedProjectId: "p1",
        onSelectProject: vi.fn(),
        onRequestBrowseFolder: vi.fn(),
        onManageProjects: vi.fn(),
      }),
    );

    expect(html).toContain("RECIENTES");
    expect(html).toContain("TODOS");
    expect(html).toContain("~/docs/nota");
    expect(html).toContain("Agregar proyecto");
    expect(html).toContain("Gestionar proyectos");
  });

  it("abre en Worktree nuevo con Crear desde (Auto, Ramas, Nombre y sin GitHub en F1)", () => {
    const dlgHtml = renderDialog({
      initialFolderMode: "new-worktree",
      initialCreateFromTab: "branches",
    });
    expect(dlgHtml).toContain("Crear desde");
    expect(dlgHtml).toContain("Auto");
    expect(dlgHtml).toContain("Ramas");
    expect(dlgHtml).toContain("Nombre");
    expect(dlgHtml).not.toContain(">GitHub<");

    const ramasHtml = renderToStaticMarkup(
      createElement(CreateFromSection, {
        tab: "branches",
        onTabChange: vi.fn(),
        baseBranch: "origin/master",
        availableBaseBranches: ["master", "origin/master"],
        onBaseBranchChange: vi.fn(),
        autoInput: "",
        onAutoInputChange: vi.fn(),
        nameInput: "",
        onNameInputChange: vi.fn(),
        branches,
        branchesLoading: false,
        branchesError: "No pude actualizar las ramas de origin (sin conexión). Te muestro las últimas que conozco.",
        onRetryBranches: vi.fn(),
        selectedBranch: branches[2],
        onSelectBranch: vi.fn(),
        onGoToExistingWorktree: vi.fn(),
        branchQuery: "",
        onBranchQueryChange: vi.fn(),
        destinationPath: "/home/tester/.local/share/pas/worktrees/pas/remota-1",
      }),
    );

    expect(ramasHtml).toContain("origin/master");
    expect(ramasHtml).toContain("LOCALES");
    expect(ramasHtml).toContain("REMOTAS · ORIGIN");
    expect(ramasHtml).toContain("en la carpeta principal");
    expect(ramasHtml).toContain("feat/abc");
    expect(ramasHtml).toContain("ya tiene worktree · Ir");
    expect(ramasHtml).toContain("remota-1");
    expect(ramasHtml).toContain("sin conexión");
    expect(ramasHtml).toContain("Reintentar");
    expect(ramasHtml).toContain("Crea la rama local remota-1 siguiendo a origin/remota-1.");
    expect(ramasHtml).toContain("Se crea en");
    expect(ramasHtml).toContain("~/.local/share/pas/worktrees/pas/remota-1");
  });

  it("muestra los campos avanzados cuando Avanzado está desplegado", () => {
    const html = renderToStaticMarkup(
      createElement(AdvancedSection, {
        expanded: true,
        onToggle: vi.fn(),
        showNewBranchField: true,
        wtBranch: "pas/menu",
        wtBranchPlaceholder: "pas/auto",
        onWtBranchChange: vi.fn(),
        title: "",
        titlePlaceholder: "menu",
        onTitleChange: vi.fn(),
        firstMessage: "",
        onFirstMessageChange: vi.fn(),
        canSplit: true,
        openInSplit: false,
        onOpenInSplitChange: vi.fn(),
        showConversationPicker: false,
        conversations: [],
        conversationId: null,
        loadingConvs: false,
        onConversationChange: vi.fn(),
      }),
    );

    expect(html).toContain("Rama nueva");
    expect(html).toContain("Nombre de la sesión");
    expect(html).toContain("Primer mensaje para el agente");
    expect(html).toContain("Abrir al lado de la sesión actual");
  });

  it("permite elegir Sin agente (terminal vacía) y oculta Abrir como", () => {
    const html = renderToStaticMarkup(
      createElement(AgentAccountSection, {
        agent: "none",
        onAgentChange: vi.fn(),
        accountId: null,
        onAccountChange: vi.fn(),
        agentAccounts: [],
        quotasByAccountId: new Map(),
        mode: "terminal",
        onModeChange: vi.fn(),
        customCmd: "",
        onCustomCmdChange: vi.fn(),
        currentAdapter: null,
        adapterMissing: false,
        installCommand: null,
        confirmInstallAgent: null,
        onRequestInstall: vi.fn(),
        installingAdapter: false,
        installError: null,
        onInstallAdapter: vi.fn(),
      }),
    );
    expect(html).toContain("Sin agente");
    expect(html).not.toContain("Abrir como");
  });

  it("las entradas viejas de Abrir worktree abren este diálogo en la pestaña Ramas y no queda OpenWorktreeDialog", () => {
    const appSrc = fs.readFileSync(path.resolve(__dirname, "../App.tsx"), "utf8");
    const worktreeDialogsSrc = fs.readFileSync(path.resolve(__dirname, "./WorktreeDialogs.tsx"), "utf8");

    expect(appSrc).not.toContain("<OpenWorktreeDialog");
    expect(appSrc).not.toMatch(/import\s*\{[^}]*\bOpenWorktreeDialog\b/);
    expect(appSrc).toContain("handleOpenWorktreeDialog");
    expect(appSrc).toContain('createFromTab: "branches"');
    expect(worktreeDialogsSrc).not.toContain("export function OpenWorktreeDialog");
  });

  it("mantiene la transición 150ms --ease-pas de .pas-btn en .pas-ns-foot y enfoca Buscar rama al abrir en Ramas", () => {
    const themeCss = fs.readFileSync(path.resolve(__dirname, "../theme.css"), "utf8");
    const footBtnRule = themeCss.match(/\.pas-ns-foot\s+\.pas-btn\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(footBtnRule).not.toMatch(/transition\s*:/);
    expect(themeCss).not.toMatch(/\.pas-ns-foot\s+\.pas-btn:active/);

    const createFromSrc = fs.readFileSync(
      path.resolve(__dirname, "./newSession/CreateFromSection.tsx"),
      "utf8",
    );
    const dialogSrc = fs.readFileSync(
      path.resolve(__dirname, "./NewSessionDialog.tsx"),
      "utf8",
    );
    expect(createFromSrc).toMatch(/branchSearchRef[\s\S]*\.focus\(\)/);
    expect(dialogSrc).toContain('initialCreateFromTab ?? "auto") === "branches"');
  });

  it("muestra nombre, correo y plan en las opciones abiertas del selector Cuenta (sin franja de color)", () => {
    const claudeAccounts: AccountInfo[] = [
      {
        id: "acc-t",
        agent: "claude",
        name: "Trabajo",
        config_dir: "/tmp/claude-trabajo",
        owned: true,
        created_at: 100,
        hooks_installed: true,
        identity: { email: "trabajo.claro@ejemplo.com", plan: "Pro" },
        color: "#7aa2f7",
      },
      {
        id: "acc-p",
        agent: "claude",
        name: "Personal",
        config_dir: "/tmp/claude-personal",
        owned: true,
        created_at: 101,
        hooks_installed: true,
        identity: { email: "personal.claro@ejemplo.com", plan: "Max" },
        color: "#e3b341",
      },
    ];
    const html = renderToStaticMarkup(
      createElement(AgentAccountSection, {
        agent: "claude",
        onAgentChange: vi.fn(),
        accountId: "acc-t",
        onAccountChange: vi.fn(),
        agentAccounts: claudeAccounts,
        quotasByAccountId: new Map(),
        mode: "terminal",
        onModeChange: vi.fn(),
        customCmd: "",
        onCustomCmdChange: vi.fn(),
        currentAdapter: null,
        adapterMissing: false,
        installCommand: null,
        confirmInstallAgent: null,
        onRequestInstall: vi.fn(),
        installingAdapter: false,
        installError: null,
        onInstallAdapter: vi.fn(),
        accountMenuOpen: true,
      }),
    );

    expect(html).toContain("Trabajo");
    expect(html).toContain("trabajo.claro@ejemplo.com");
    expect(html).toContain("Pro");
    expect(html).toContain("Personal");
    expect(html).toContain("personal.claro@ejemplo.com");
    expect(html).toContain("Max");
    expect(html).toContain("pas-ns-it-meta");
    expect(html).not.toContain("pas-acc-stripe");
  });
});
