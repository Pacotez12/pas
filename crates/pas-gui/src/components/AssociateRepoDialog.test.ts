import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { GhAccount, GhRepo, GroupInfo, ProjectInfo } from "../api/pas";
import { AssociateRepoDialogView } from "./AssociateRepoDialog";
import { RepoContextMenu } from "./Sidebar";
import {
  filterGhRepos,
  formatGhRepoRelativeTime,
  handleAssociateRepoKey,
} from "../state/associateRepo";

function makeProject(overrides: Partial<ProjectInfo> = {}): ProjectInfo {
  return {
    id: "p1",
    name: "mi-carpeta",
    path: "/home/tester/Proyectos/mi-carpeta",
    group_id: "g1",
    group_pinned: false,
    remote_owner: null,
    has_origin: false,
    ...overrides,
  };
}

const groups: GroupInfo[] = [{ id: "g1", name: "mi-carpeta", remote_key: null }];

const accounts: GhAccount[] = [
  { login: "usuario-personal", host: "github.com", active: true },
  { login: "org-trabajo", host: "github.com", active: false },
];

const repos: GhRepo[] = [
  {
    name_with_owner: "usuario-personal/app-gastos",
    description: "App de gastos en Flutter",
    is_private: false,
    pushed_at: "2026-12-13T16:45:00Z",
  },
  {
    name_with_owner: "usuario-personal/notas",
    description: "",
    is_private: false,
    pushed_at: "2026-12-10T18:45:00Z",
  },
  {
    name_with_owner: "usuario-personal/privado-x",
    description: "",
    is_private: true,
    pushed_at: "2026-12-04T18:45:00Z",
  },
];

function baseViewProps(overrides: Record<string, unknown> = {}) {
  return {
    project: makeProject(),
    accounts,
    selectedAccount: "usuario-personal",
    onSelectAccount: vi.fn(),
    accountsLoading: false,
    accountsError: null,
    repos,
    reposLoading: false,
    reposError: null,
    query: "",
    onChangeQuery: vi.fn(),
    selectedIndex: 0,
    onSelectIndex: vi.fn(),
    folderState: "empty" as const,
    existingOrigin: null,
    pendingReplaceConfirm: false,
    submitting: false,
    submitError: null,
    onClose: vi.fn(),
    onSubmit: vi.fn(),
    onConfirmReplaceOrigin: vi.fn(),
    nowMs: Date.parse("2026-12-13T18:45:00Z"),
    ...overrides,
  };
}

describe("Menú contextual · Asociar a repo…", () => {
  it("muestra 'Asociar a repo…' solo cuando el proyecto no tiene remoto origin", () => {
    const baseMenu = {
      groups,
      pos: { left: 10, top: 10 },
      showMoveSubmenu: false,
      onHoverItem: vi.fn(),
      onToggleMoveSubmenu: vi.fn(),
      onOpenPath: vi.fn(),
      onCopyPath: vi.fn(),
      onNewSession: vi.fn(),
      onOpenWorktrees: vi.fn(),
      onRename: vi.fn(),
      onUnpin: vi.fn(),
      onRemove: vi.fn(),
      onAssociateRepo: vi.fn(),
    };

    const sinOrigin = renderToStaticMarkup(
      createElement(RepoContextMenu, {
        ...baseMenu,
        project: makeProject({ has_origin: false, remote_owner: null }),
      }),
    );
    expect(sinOrigin).toContain("Asociar a repo…");

    const conGithubOrigin = renderToStaticMarkup(
      createElement(RepoContextMenu, {
        ...baseMenu,
        project: makeProject({ has_origin: true, remote_owner: "usuario-personal" }),
      }),
    );
    expect(conGithubOrigin).not.toContain("Asociar a repo…");

    const conOtroOrigin = renderToStaticMarkup(
      createElement(RepoContextMenu, {
        ...baseMenu,
        project: makeProject({ has_origin: true, remote_owner: null }),
      }),
    );
    expect(conOtroOrigin).not.toContain("Asociar a repo…");

    const subcarpetaDeRepo = renderToStaticMarkup(
      createElement(RepoContextMenu, {
        ...baseMenu,
        project: makeProject({
          has_origin: false,
          remote_owner: null,
          nested_in_repo: true,
        }),
      }),
    );
    expect(subcarpetaDeRepo).not.toContain("Asociar a repo…");
  });
});

describe("AssociateRepoDialog", () => {
  it("filtra repos por nombre y descripción localmente y formatea tiempo relativo", () => {
    expect(filterGhRepos(repos, "flutter").map((r) => r.name_with_owner)).toEqual([
      "usuario-personal/app-gastos",
    ]);
    expect(filterGhRepos(repos, "PRIVADO").map((r) => r.name_with_owner)).toEqual([
      "usuario-personal/privado-x",
    ]);
    expect(filterGhRepos(repos, "").length).toBe(3);

    const now = Date.parse("2026-12-13T18:45:00Z");
    expect(formatGhRepoRelativeTime("2026-12-13T16:45:00Z", now)).toBe("hace 2 h");
    expect(formatGhRepoRelativeTime("2026-12-10T18:45:00Z", now)).toBe("hace 3 d");
  });

  it("navegación por teclado mueve selección, confirma con Enter y cierra con Esc", () => {
    expect(
      handleAssociateRepoKey("ArrowDown", {
        selectedIndex: 0,
        itemCount: 3,
        canSubmit: true,
        submitting: false,
      }),
    ).toEqual({ action: "move", nextIndex: 1 });

    expect(
      handleAssociateRepoKey("ArrowUp", {
        selectedIndex: 0,
        itemCount: 3,
        canSubmit: true,
        submitting: false,
      }),
    ).toEqual({ action: "move", nextIndex: 0 });

    expect(
      handleAssociateRepoKey("ArrowDown", {
        selectedIndex: 2,
        itemCount: 3,
        canSubmit: true,
        submitting: false,
      }),
    ).toEqual({ action: "move", nextIndex: 2 });

    expect(
      handleAssociateRepoKey("Enter", {
        selectedIndex: 1,
        itemCount: 3,
        canSubmit: true,
        submitting: false,
      }),
    ).toEqual({ action: "submit", nextIndex: 1 });

    expect(
      handleAssociateRepoKey("Escape", {
        selectedIndex: 1,
        itemCount: 3,
        canSubmit: true,
        submitting: false,
      }),
    ).toEqual({ action: "close", nextIndex: 1 });

    // Si el <select> de cuenta tiene foco, flechas/Enter no roban el control
    expect(
      handleAssociateRepoKey("ArrowDown", {
        selectedIndex: 0,
        itemCount: 3,
        canSubmit: true,
        submitting: false,
        isSelectFocused: true,
      }),
    ).toEqual({ action: "none", nextIndex: 0 });
  });

  it("renderiza carpeta vacía (Clonar aquí), lista de recientes, Privado y tiempos relativos", () => {
    const html = renderToStaticMarkup(
      createElement(AssociateRepoDialogView, baseViewProps()),
    );
    expect(html).toContain("Asociar a repo");
    expect(html).toContain("mi-carpeta");
    expect(html).toContain("Elegí la cuenta de GitHub y el repo. pas lo conecta con esta carpeta.");
    expect(html).toContain("las cuentas salen de");
    expect(html).toContain("gh auth");
    expect(html).toContain('placeholder="Buscar repo…"');
    expect(html).toContain("Recientes");
    expect(html).toContain("usuario-personal/app-gastos");
    expect(html).toContain("App de gastos en Flutter");
    expect(html).toContain("—");
    expect(html).toContain("Privado");
    expect(html).toContain("hace 2 h");
    expect(html).toContain("Carpeta vacía: se clona en");
    expect(html).toContain("Clonar aquí");
  });

  it("renderiza carpeta con archivos (Conectar + nota) y sin cuentas conectadas", () => {
    const withFilesHtml = renderToStaticMarkup(
      createElement(
        AssociateRepoDialogView,
        baseViewProps({ folderState: "has_files" }),
      ),
    );
    expect(withFilesHtml).toContain("La carpeta ya tiene archivos: se conecta como");
    expect(withFilesHtml).toContain("origin");
    expect(withFilesHtml).toContain("y se trae la historia");
    expect(withFilesHtml).toContain("git init");
    expect(withFilesHtml).toContain("Nunca se borra nada.");
    expect(withFilesHtml).toContain("Conectar");

    const noAccountsHtml = renderToStaticMarkup(
      createElement(
        AssociateRepoDialogView,
        baseViewProps({
          accounts: [],
          selectedAccount: null,
          accountsError:
            "No hay cuentas de GitHub conectadas. Corré gh auth login en una terminal y volvé a abrir esto.",
        }),
      ),
    );
    expect(noAccountsHtml).toContain(
      "No hay cuentas de GitHub conectadas. Corré gh auth login en una terminal y volvé a abrir esto.",
    );
  });

  it("muestra estados de progreso, error y confirmación de origin distinto", () => {
    const cloningHtml = renderToStaticMarkup(
      createElement(
        AssociateRepoDialogView,
        baseViewProps({ folderState: "empty", submitting: true }),
      ),
    );
    expect(cloningHtml).toContain("Clonando…");

    const connectingHtml = renderToStaticMarkup(
      createElement(
        AssociateRepoDialogView,
        baseViewProps({ folderState: "has_files", submitting: true }),
      ),
    );
    expect(connectingHtml).toContain("Conectando…");

    const errorHtml = renderToStaticMarkup(
      createElement(
        AssociateRepoDialogView,
        baseViewProps({
          submitError:
            "No me pude conectar con GitHub. Revisá tu conexión a internet y volvé a intentar.",
        }),
      ),
    );
    expect(errorHtml).toContain(
      "No me pude conectar con GitHub. Revisá tu conexión a internet y volvé a intentar.",
    );

    const confirmHtml = renderToStaticMarkup(
      createElement(
        AssociateRepoDialogView,
        baseViewProps({
          folderState: "has_origin",
          existingOrigin: "https://example.test/viejo/repo.git",
          pendingReplaceConfirm: true,
        }),
      ),
    );
    expect(confirmHtml).toContain("https://example.test/viejo/repo.git");
    expect(confirmHtml).toContain("Reemplazar origin");
  });
});
