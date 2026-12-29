import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { QuickInfo, SessionInfo, WorktreeListItem, WorktreeStatus } from "../api/pas";
import { getWorktreeTableActions, worktreeHasLoss } from "../state/worktree";

let hookSlots: unknown[] = [];
let hookIdx = 0;

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useState: (initial: unknown) => {
      const idx = hookIdx++;
      if (!(idx in hookSlots)) {
        hookSlots[idx] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      }
      const setState = (next: unknown) => {
        hookSlots[idx] = typeof next === "function" ? (next as (prev: unknown) => unknown)(hookSlots[idx]) : next;
      };
      return [hookSlots[idx], setState];
    },
    useEffect: () => {},
  };
});

import { WorktreeRemoveConfirmDialog } from "./WorktreeDialogs";

function resetHooks() {
  hookSlots = [];
  hookIdx = 0;
}

function renderTree(props: Parameters<typeof WorktreeRemoveConfirmDialog>[0]): ReactNode {
  hookIdx = 0;
  return WorktreeRemoveConfirmDialog(props);
}

function collectElements(node: ReactNode, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) {
    for (const child of node) collectElements(child, out);
  } else if (isValidElement<{ children?: ReactNode }>(node)) {
    out.push(node);
    if (node.props.children !== undefined) {
      collectElements(node.props.children, out);
    }
  }
  return out;
}

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
}

function makeItem(status: WorktreeStatus, overrides: Partial<WorktreeListItem> = {}): WorktreeListItem {
  return {
    id: "wt-1",
    project_id: "p-1",
    branch: "feat/test",
    base: "main",
    path: "/tmp/wt/feat-test",
    session_id: null,
    state: "active",
    created_at: 1,
    branch_owned: true,
    status,
    ...overrides,
  };
}

const cleanStatus: WorktreeStatus = {
  uncommitted: [],
  ahead: 0,
  merged: true,
  missing: false,
};

const quickItem: QuickInfo = {
  session_id: "q-1",
  place: { project_id: "p-1", worktree_id: "wt-1", index: 1 },
  ordinal: 1,
  state: { state: "running" },
  has_child: true,
  child_cmd: "npm run dev",
};

describe("WorktreeRemoveConfirmDialog", () => {
  it("cerrar_y_borrar_llama_a_onConfirm", () => {
    resetHooks();
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const tree = renderTree({
      item: makeItem(cleanStatus),
      quickItems: [quickItem],
      submitting: false,
      error: null,
      onCancel: vi.fn(),
      onConfirm,
    });
    const buttons = collectElements(tree).filter((el) => el.type === "button");
    const closeBtn = buttons.find((b) => textOf(b).includes("Cerrar y borrar"));
    expect(closeBtn).toBeDefined();
    expect((closeBtn!.props as { disabled?: boolean }).disabled).toBe(false);
    (closeBtn!.props as { onClick: () => void }).onClick();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith(false);
  });

  it("con_riesgo_exige_casilla", () => {
    resetHooks();
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const risky: WorktreeStatus = {
      ...cleanStatus,
      ignored_files: [".env"],
      at_risk: true,
    };
    const props = {
      item: makeItem(risky),
      quickItems: [],
      submitting: false,
      error: null,
      onCancel: vi.fn(),
      onConfirm,
    };

    const tree1 = renderTree(props);
    const els1 = collectElements(tree1);
    const checkbox = els1.find((el) => el.type === "input" && (el.props as { type?: string }).type === "checkbox");
    expect(checkbox).toBeDefined();
    const submit1 = els1
      .filter((el) => el.type === "button")
      .find((b) => textOf(b).includes("Borrar igual"));
    expect(submit1).toBeDefined();
    expect((submit1!.props as { disabled?: boolean }).disabled).toBe(true);
    (submit1!.props as { onClick: () => void }).onClick();
    expect(onConfirm).not.toHaveBeenCalled();

    // Marcar la casilla y re-renderizar.
    (checkbox!.props as { onChange: (e: { target: { checked: boolean } }) => void }).onChange({
      target: { checked: true },
    });
    const tree2 = renderTree(props);
    const submit2 = collectElements(tree2)
      .filter((el) => el.type === "button")
      .find((b) => textOf(b).includes("Borrar igual"));
    expect((submit2!.props as { disabled?: boolean }).disabled).toBe(false);
    (submit2!.props as { onClick: () => void }).onClick();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith(true);
  });

  it("muestra_env_y_commits_sueltos", () => {
    resetHooks();
    const risky: WorktreeStatus = {
      ...cleanStatus,
      ignored_files: [".env"],
      detached_commits: 2,
      check_error: "No existe la rama base `main`.",
      at_risk: true,
    };
    const tree = renderTree({
      item: makeItem(risky, { branch_owned: false }),
      quickItems: [],
      submitting: false,
      error: null,
      onCancel: vi.fn(),
      onConfirm: vi.fn().mockResolvedValue(undefined),
    });
    const text = textOf(tree);
    expect(text).toContain("1 archivo que git ignora y no está igual en el proyecto");
    expect(text).toContain(".env");
    expect(text).toContain("2 commits que no están en ninguna rama");
    expect(text).toContain("No existe la rama base `main`.");
    expect(text).toContain("La rama se conserva: no la creó pas.");
  });

  it("error_de_teardown_habilita_casilla_y_muestra_motivo", () => {
    resetHooks();
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const props = {
      item: makeItem(cleanStatus),
      quickItems: [quickItem],
      submitting: false,
      error: "Falló el paso de cierre (exit 1). Marcá la casilla para confirmar que se pierden o revisalo primero.",
      onCancel: vi.fn(),
      onConfirm,
    };
    const tree1 = renderTree(props);
    const els1 = collectElements(tree1);
    expect(textOf(tree1)).toContain("Falló el paso de cierre (exit 1).");
    const checkbox = els1.find((el) => el.type === "input" && (el.props as { type?: string }).type === "checkbox");
    expect(checkbox).toBeDefined();
    (checkbox!.props as { onChange: (e: { target: { checked: boolean } }) => void }).onChange({
      target: { checked: true },
    });
    const tree2 = renderTree(props);
    const submit2 = collectElements(tree2)
      .filter((el) => el.type === "button")
      .find((b) => textOf(b).includes("Borrar igual"));
    expect(submit2).toBeDefined();
    expect((submit2!.props as { disabled?: boolean }).disabled).toBe(false);
    (submit2!.props as { onClick: () => void }).onClick();
    expect(onConfirm).toHaveBeenCalledWith(true);
  });

  it("sesion_interrumpida_muestra_borrar", () => {
    const item = makeItem(cleanStatus);
    const interrupted: SessionInfo = {
      id: "s-1",
      title: "vieja",
      command: ["bash"],
      cwd: item.path,
      created_at: 1,
      project_id: "p-1",
      account_id: null,
      mode: "terminal",
      state: { state: "interrupted" },
    };
    expect(getWorktreeTableActions(item, interrupted).showRemove).toBe(true);
  });

  it("pasd_viejo_sin_at_risk", () => {
    expect(worktreeHasLoss({ uncommitted: [], ahead: 0, merged: true, missing: false })).toBe(false);
    expect(worktreeHasLoss({ uncommitted: ["a.ts"], ahead: 0, merged: true, missing: false })).toBe(true);
    expect(worktreeHasLoss({ uncommitted: [], ahead: 2, merged: false, missing: false })).toBe(true);
    expect(worktreeHasLoss({ uncommitted: [], ahead: 2, merged: false, missing: false, at_risk: false })).toBe(false);
  });
});
