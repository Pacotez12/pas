import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AccountInfo, ExternalConversation, ProjectInfo, SessionInfo, WorktreeInfo } from "../api/pas";
import { AdoptConversationDialog, resolveAdoptDialogKey } from "./AdoptConversationDialog";

const projectsById = new Map<string, ProjectInfo>([
  [
    "proj-1",
    {
      id: "proj-1",
      name: "app-ejemplo",
      path: "/home/dev/proyectos/app-ejemplo",
      group_id: "g1",
      group_pinned: false,
    },
  ],
]);

const accountsById = new Map<string, AccountInfo>([
  [
    "acc-claude",
    {
      id: "acc-claude",
      agent: "claude",
      name: "Trabajo",
      config_dir: "/tmp/claude-trabajo",
      owned: true,
      created_at: 1000,
      hooks_installed: true,
      identity: null,
      color: "#6f9bff",
    },
  ],
]);

const worktreesByProject = new Map<string, WorktreeInfo[]>([
  [
    "proj-1",
    [
      {
        id: "wt-1",
        project_id: "proj-1",
        branch: "feat/resumen",
        base: "main",
        path: "/home/dev/.local/share/pas/worktrees/app-ejemplo/feat-resumen",
        created_at: 1000,
        session_id: null,
        state: "active",
      },
    ],
  ],
]);

function makeItem(overrides: Partial<ExternalConversation> = {}): ExternalConversation {
  return {
    agent: "claude",
    id: "conv-neutral-1",
    title: "Refactorizar vista principal",
    last_message: "Listo, dejé la validación andando y los tests en verde con un mensaje largo para probar elipsis.",
    cwd: "/home/dev/.local/share/pas/worktrees/app-ejemplo/feat-resumen",
    project_id: "proj-1",
    account_id: "acc-claude",
    modified_at: 1_700_000_000,
    ...overrides,
  };
}

function makeOwnerSession(overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id: "ses-owner-1",
    title: "Sesión principal de pas",
    cwd: "/home/dev/proyectos/app-ejemplo",
    command: ["claude", "--resume", "conv-neutral-1"],
    state: { state: "idle" },
    created_at: 1_700_000_000,
    project_id: "proj-1",
    account_id: "acc-claude",
    mode: "chat",
    conversation_id: "conv-neutral-1",
    ...overrides,
  };
}

describe("AdoptConversationDialog", () => {
  it("muestra datos completos: agente con logo, cuenta, carpeta/worktree, último mensaje en una línea con ellipsis y botones alineados", () => {
    const html = renderToStaticMarkup(
      createElement(AdoptConversationDialog, {
        item: makeItem(),
        projectsById,
        accountsById,
        sessions: [],
        worktreesByProject,
        existingSessionId: null,
        submitting: false,
        error: null,
        onCancel: vi.fn(),
        onConfirm: vi.fn(),
        onGoToSession: vi.fn(),
      }),
    );

    expect(html).toContain("pas-dialog-card");
    expect(html).toContain("pas-adopt-dialog");
    expect(html).toContain("Refactorizar vista principal");
    expect(html).toContain("Claude");
    expect(html).toContain("<svg");
    expect(html).toContain("Trabajo");
    expect(html).toContain("feat/resumen");
    expect(html).toContain("~/");
    expect(html).toContain("Listo, dejé la validación andando");

    const cancelIdx = html.indexOf(">Cancelar<");
    const primaryIdx = html.indexOf("Seguir en pas<kbd>Enter</kbd>");
    expect(cancelIdx).toBeGreaterThan(-1);
    expect(primaryIdx).toBeGreaterThan(cancelIdx);
    expect(html).toContain('class="pas-btn is-primary"');

    const css = fs.readFileSync(path.resolve(__dirname, "../theme.css"), "utf8");
    const msgRule = css.match(/\.pas-adopt-last-msg\s*\{[^}]*\}/)?.[0] ?? "";
    expect(msgRule).toContain("white-space: nowrap");
    expect(msgRule).toContain("overflow: hidden");
    expect(msgRule).toContain("text-overflow: ellipsis");

    const kbdRule = css.match(/\.pas-adopt-actions\s+\.pas-btn\.is-primary\s+kbd\s*\{[^}]*\}/)?.[0] ?? "";
    expect(kbdRule).toContain("min-height: 0");
    expect(kbdRule).toContain("line-height: 1");
  });

  it("con dueño existente explica que ya existe y ofrece 'Ir a esa sesión' como acción principal", () => {
    const owner = makeOwnerSession();
    const html = renderToStaticMarkup(
      createElement(AdoptConversationDialog, {
        item: makeItem(),
        projectsById,
        accountsById,
        sessions: [owner],
        worktreesByProject,
        existingSessionId: owner.id,
        submitting: false,
        error: null,
        onCancel: vi.fn(),
        onConfirm: vi.fn(),
        onGoToSession: vi.fn(),
      }),
    );

    expect(html).toContain("Ya hay una sesión de pas con esta conversación");
    expect(html).toContain("Sesión principal de pas");
    expect(html).toContain('class="pas-btn is-primary"');
    expect(html).toContain("Ir a esa sesión<kbd>Enter</kbd>");
    expect(html).not.toContain(">Seguir en pas<");
  });

  it("Esc cierra, Enter confirma y respeta el estado ocupado o el botón Cancelar", () => {
    expect(resolveAdoptDialogKey({ key: "Escape", submitting: false })).toBe("close");
    expect(resolveAdoptDialogKey({ key: "Enter", submitting: false })).toBe("confirm");
    expect(resolveAdoptDialogKey({ key: "Enter", submitting: false, isCancelButton: true })).toBe("ignore");
    expect(resolveAdoptDialogKey({ key: "Escape", submitting: true })).toBe("ignore");
    expect(resolveAdoptDialogKey({ key: "Enter", submitting: true })).toBe("ignore");
    expect(resolveAdoptDialogKey({ key: "a", submitting: false })).toBe("ignore");
  });
});
