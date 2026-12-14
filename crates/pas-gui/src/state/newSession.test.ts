import { describe, expect, it, vi } from "vitest";
import type { ProjectInfo, SessionInfo, WorktreeBranch } from "../api/pas";
import type { RemoteHostRuntimeData, SshHostView } from "./ssh";
import {
  buildExecutionTargets,
  buildProjectComboItems,
  computeBranchDestination,
  filterProjects,
  formatBranchAge,
  formatWorktreeBranchError,
  getRecentProjects,
  isSubmitShortcut,
  nextComboIndex,
  projectInitials,
  projectToneIndex,
  resetForCreateAnother,
  resolveAutoWorktreeTarget,
  resolveComboKeyAction,
  sendFirstMessageAfterReady,
} from "./newSession";

function makeProject(id: string, name: string, path = `/home/tester/proj/${name}`): ProjectInfo {
  return {
    id,
    name,
    path,
    group_id: "g1",
    group_pinned: false,
  };
}

function makeSession(
  id: string,
  projectId: string | null,
  createdAt: number,
  stateChangedAt?: number,
): SessionInfo {
  return {
    id,
    title: `ses-${id}`,
    cwd: "/home/tester/proj/demo",
    command: ["claude"],
    state: { state: "idle" },
    created_at: createdAt,
    state_changed_at: stateChangedAt,
    project_id: projectId,
    account_id: null,
    mode: "terminal",
  };
}

describe("proyecto: iniciales, recientes y filtro del combobox", () => {
  it("calcula los 3 proyectos usados más recientemente según las sesiones existentes", () => {
    const projects = [
      makeProject("p1", "alfa"),
      makeProject("p2", "beta"),
      makeProject("p3", "gamma"),
      makeProject("p4", "delta"),
      makeProject("p5", "epsilon"),
    ];
    const sessions = [
      makeSession("s1", "p1", 100),
      makeSession("s2", "p3", 300),
      makeSession("s3", "p2", 200, 500),
      makeSession("s4", "p4", 400),
      makeSession("s5", "p3", 350),
      makeSession("s6", "missing-proj", 999),
    ];

    const recents = getRecentProjects(projects, sessions, 3);
    expect(recents.map((p) => p.id)).toEqual(["p2", "p4", "p3"]);
  });

  it("filtra recientes y todos por nombre o ruta sin duplicar los recientes en todos", () => {
    const projects = [
      makeProject("p1", "pas", "/home/tester/code/pas"),
      makeProject("p2", "pockt", "/home/tester/code/pockt"),
      makeProject("p3", "nota", "/home/tester/docs/nota"),
      makeProject("p4", "agenda", "/home/tester/code/agenda"),
    ];

    const all = filterProjects(projects, ["p1", "p2"], "");
    expect(all.recents.map((p) => p.id)).toEqual(["p1", "p2"]);
    expect(all.others.map((p) => p.id)).toEqual(["p3", "p4"]);

    const byName = filterProjects(projects, ["p1", "p2"], "ag");
    expect(byName.recents).toEqual([]);
    expect(byName.others.map((p) => p.id)).toEqual(["p4"]);

    const byPath = filterProjects(projects, ["p1", "p2"], "~/docs");
    expect(byPath.recents).toEqual([]);
    expect(byPath.others.map((p) => p.id)).toEqual(["p3"]);
  });

  it("genera iniciales de 2 letras y tono determinístico", () => {
    expect(projectInitials("pas")).toBe("PA");
    expect(projectInitials("a")).toBe("A");
    expect(projectToneIndex("pas")).toBe(projectToneIndex("pas"));
    expect(projectToneIndex("pas")).toBeGreaterThanOrEqual(0);
    expect(projectToneIndex("pas")).toBeLessThan(6);
  });
});

describe("combobox de proyecto: navegación por teclado", () => {
  it("arma la lista plana ordenada y navega con flechas, Enter, submenú y Esc", () => {
    const items = buildProjectComboItems({
      recents: [makeProject("p1", "pas")],
      others: [makeProject("p2", "nota")],
      includeNoProject: true,
    });
    expect(items.map((i) => i.kind)).toEqual([
      "project",
      "project",
      "no-project",
      "add-project",
      "manage-projects",
    ]);

    expect(nextComboIndex(0, 1, items.length)).toBe(1);
    expect(nextComboIndex(0, -1, items.length)).toBe(items.length - 1);
    expect(nextComboIndex(items.length - 1, 1, items.length)).toBe(0);

    expect(resolveComboKeyAction("ArrowDown", items[0], false)).toBe("move-down");
    expect(resolveComboKeyAction("ArrowUp", items[0], false)).toBe("move-up");
    expect(resolveComboKeyAction("ArrowRight", items[3], false)).toBe("open-submenu");
    expect(resolveComboKeyAction("Enter", items[3], false)).toBe("open-submenu");
    expect(resolveComboKeyAction("ArrowLeft", items[3], true)).toBe("close-submenu");
    expect(resolveComboKeyAction("Escape", items[3], true)).toBe("close-submenu");
    expect(resolveComboKeyAction("Escape", items[0], false)).toBe("close-menu");
    expect(resolveComboKeyAction("Enter", items[1], false)).toBe("select-item");
  });
});

describe("Ejecutar en: local y hosts SSH", () => {
  it("lista Esta computadora y diferencia hosts conectados de desconectados", () => {
    const hosts: SshHostView[] = [
      {
        id: "h1",
        name: "srv-uno",
        source: "config",
        hostname: "10.0.0.1",
        user: "dev",
        port: 22,
        state: { state: "connected" },
        tunnels: [],
        terminal_session_ids: [],
      },
      {
        id: "h2",
        name: "srv-dos",
        source: "config",
        hostname: "10.0.0.2",
        user: "dev",
        port: 22,
        state: { state: "disconnected" },
        tunnels: [],
        terminal_session_ids: [],
      },
    ];
    const runtime = new Map<string, RemoteHostRuntimeData>([
      [
        "h1",
        {
          connected: true,
          probe: null,
          agents: { claude: true, codex: true, agy: false },
          projects: [],
          sessions: [],
          accounts: [],
          quotasByAccountId: new Map(),
        },
      ],
    ]);

    const targets = buildExecutionTargets(hosts, runtime, null);
    expect(targets[0]).toMatchObject({ kind: "local", id: null, enabled: true });
    expect(targets[1]).toMatchObject({ kind: "remote", id: "h1", label: "srv-uno", enabled: true });
    expect(targets[2]).toMatchObject({ kind: "remote", id: "h2", label: "srv-dos", enabled: false });
    expect(targets[2].disabledReason).toBeTruthy();
  });
});

describe("Crear desde Auto: rama nueva vs rama existente", () => {
  const branches: WorktreeBranch[] = [
    { name: "master", remote: null, current: true, worktree_path: null, last_commit_at: 100 },
    { name: "feat/menu", remote: null, current: false, worktree_path: null, last_commit_at: 200 },
    { name: "copilot-cli", remote: "origin", current: false, worktree_path: null, last_commit_at: 300 },
    {
      name: "pas/wt-activo",
      remote: null,
      current: false,
      worktree_path: "/tmp/wt/wt-activo",
      last_commit_at: 400,
    },
  ];

  it("crea rama nueva si no coincide con ninguna rama", () => {
    expect(resolveAutoWorktreeTarget("menu terminal", branches)).toEqual({
      kind: "new-branch",
      branchName: "menu-terminal",
    });
    expect(resolveAutoWorktreeTarget("pas/nueva-cosa", branches)).toEqual({
      kind: "new-branch",
      branchName: "pas/nueva-cosa",
    });
  });

  it("usa la rama existente si coincide con local, remota o worktree existente", () => {
    expect(resolveAutoWorktreeTarget("feat/menu", branches)).toMatchObject({
      kind: "existing-branch",
      branch: { name: "feat/menu", remote: null },
    });
    expect(resolveAutoWorktreeTarget("origin/copilot-cli", branches)).toMatchObject({
      kind: "existing-branch",
      branch: { name: "copilot-cli", remote: "origin" },
    });
    expect(resolveAutoWorktreeTarget("copilot-cli", branches)).toMatchObject({
      kind: "existing-branch",
      branch: { name: "copilot-cli", remote: "origin" },
    });
    expect(resolveAutoWorktreeTarget("pas/wt-activo", branches)).toMatchObject({
      kind: "existing-worktree",
      branch: { name: "pas/wt-activo", worktree_path: "/tmp/wt/wt-activo" },
    });
    expect(resolveAutoWorktreeTarget("master", branches)).toMatchObject({
      kind: "current-branch",
      branch: { name: "master", current: true },
    });
  });

  it("devuelve suggested si está vacío", () => {
    expect(resolveAutoWorktreeTarget("   ", branches)).toEqual({ kind: "suggested" });
  });

  it("formatea edades relativas de commits en horas y días", () => {
    const nowSec = 1_700_000_000;
    expect(formatBranchAge(nowSec - 1800, nowSec)).toBe("hace menos de 1 h");
    expect(formatBranchAge(nowSec - 7200, nowSec)).toBe("hace 2 h");
    expect(formatBranchAge(nowSec - 2 * 86400, nowSec)).toBe("hace 2 d");
  });
});

describe("Primer mensaje programado, Ctrl+Enter y Crear otra después", () => {
  it("espera a que la sesión quede idle y envía el primer mensaje en terminal y en chat", async () => {
    const calls: string[] = [];
    await sendFirstMessageAfterReady({
      sessionId: "s-term",
      mode: "terminal",
      text: "  Hola agente  ",
      remoteHostId: null,
      deps: {
        sessionWait: async (id, until, timeoutMs) => {
          calls.push(`wait:${id}:${until}:${timeoutMs}`);
        },
        sessionSend: async (id, text, enter) => {
          calls.push(`send:${id}:${text}:${enter}`);
        },
        chatPrompt: async (id, text) => {
          calls.push(`chat:${id}:${text}`);
        },
        remoteRpc: async () => {
          throw new Error("should not call remoteRpc");
        },
      },
    });
    expect(calls).toEqual(["wait:s-term:idle:60000", "send:s-term:Hola agente:true"]);

    const chatCalls: string[] = [];
    await sendFirstMessageAfterReady({
      sessionId: "s-chat",
      mode: "chat",
      text: "Revisá el diff",
      remoteHostId: "h1",
      deps: {
        sessionWait: async () => {},
        sessionSend: async () => {},
        chatPrompt: async () => {},
        remoteRpc: async (host, method, params) => {
          chatCalls.push(`${host}:${method}:${JSON.stringify(params)}`);
        },
      },
    });
    expect(chatCalls).toEqual([
      'h1:session.wait:{"id":"s-chat","until":"idle","timeout_ms":60000}',
      'h1:chat.prompt:{"id":"s-chat","text":"Revisá el diff"}',
    ]);
  });

  it("limpia nombre y primer mensaje al usar Crear otra después sin cerrar", () => {
    const next = resetForCreateAnother({
      title: "mi sesión",
      titleTouched: true,
      firstMessage: "arrancá con los tests",
      wtBranch: "feat/x",
      wtBranchTouched: true,
    });
    expect(next).toEqual({
      title: "",
      titleTouched: false,
      firstMessage: "",
      wtBranch: "",
      wtBranchTouched: false,
      error: null,
    });
  });

  it("detecta Ctrl+Enter y Cmd+Enter para crear", () => {
    expect(isSubmitShortcut({ key: "Enter", ctrlKey: true, metaKey: false })).toBe(true);
    expect(isSubmitShortcut({ key: "Enter", ctrlKey: false, metaKey: true })).toBe(true);
    expect(isSubmitShortcut({ key: "Enter", ctrlKey: false, metaKey: false })).toBe(false);
    expect(isSubmitShortcut({ key: "a", ctrlKey: true, metaKey: false })).toBe(false);
  });

  it("mapea errores de rama (BRANCH_EXISTS, DIRTY_MAIN, INVALID, genérico) y calcula el destino del worktree", () => {
    expect(formatWorktreeBranchError("BRANCH_EXISTS: feat/x")).toContain("ya tiene un worktree");
    expect(formatWorktreeBranchError("DIRTY_MAIN: uncommitted")).toContain("cambios sin commitear");
    expect(formatWorktreeBranchError("INVALID: bad ref")).toContain("no es válido");
    expect(formatWorktreeBranchError("otro fallo")).toContain("No se pudo abrir la rama");

    expect(computeBranchDestination("/home/tester/.pas/worktrees/pas", "feat/menu")).toBe(
      "~/pas/feat-menu".replace("~/pas", "~/.pas/worktrees/pas"),
    );
    expect(computeBranchDestination(null, "feat/menu")).toBe("");
  });
});
