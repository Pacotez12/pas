import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AccountInfo, ChatModelInfo, ChatModesInfo } from "../api/pas";
import { ChatModeChip, ChatModelChip } from "./ComposerChips";

const sampleModel: ChatModelInfo = {
  config_id: "model",
  current: "opus",
  options: [
    { value: "opus", name: "Opus 5.5", description: "El más capaz." },
    { value: "sonnet", name: "Sonnet 5.5", description: "Rápido y bueno." },
  ],
};

const sampleModes: ChatModesInfo = {
  current: "default",
  available: [
    { id: "default", name: "Manual" },
    { id: "acceptEdits", name: "Accept edits" },
    { id: "plan", name: "Plan" },
    { id: "bypassPermissions", name: "Bypass permissions" },
  ],
};

const sampleAccount: AccountInfo = {
  id: "acc-1",
  agent: "claude",
  name: "Trabajo",
  config_dir: "/tmp/trabajo",
  owned: false,
  created_at: 0,
  hooks_installed: false,
  identity: null,
  color: "#b98cff",
};

describe("ComposerChips", () => {
  it("renderiza etiqueta estática sin flecha cuando model o modes son null", () => {
    const modelHtml = renderToStaticMarkup(
      createElement(ChatModelChip, {
        model: null,
        agentLogoKind: "claude",
        fallbackLabel: "Claude Code · Trabajo",
        onSelectModel: vi.fn(),
        onNewSessionWithOtherAccount: vi.fn(),
      }),
    );
    expect(modelHtml).toContain("<span");
    expect(modelHtml).toContain('data-testid="chat-model-chip"');
    expect(modelHtml).toContain("Claude Code · Trabajo");
    expect(modelHtml).not.toContain('aria-haspopup="menu"');

    const modeHtml = renderToStaticMarkup(
      createElement(ChatModeChip, {
        modes: null,
        onSelectMode: vi.fn(),
      }),
    );
    expect(modeHtml).toContain("<span");
    expect(modeHtml).toContain('data-testid="chat-mode-chip"');
    expect(modeHtml).toContain("Pide permiso");
    expect(modeHtml).not.toContain('aria-haspopup="menu"');
  });

  it("renderiza chips interactivos con modelo, cuenta y tono del modo", () => {
    const modelHtml = renderToStaticMarkup(
      createElement(ChatModelChip, {
        model: sampleModel,
        account: sampleAccount,
        agentLogoKind: "claude",
        fallbackLabel: "Claude Code · Trabajo",
        onSelectModel: vi.fn(),
        onNewSessionWithOtherAccount: vi.fn(),
      }),
    );
    expect(modelHtml).toContain("<button");
    expect(modelHtml).toContain("Opus 5.5 · Trabajo");

    const modeAskHtml = renderToStaticMarkup(
      createElement(ChatModeChip, {
        modes: sampleModes,
        onSelectMode: vi.fn(),
      }),
    );
    expect(modeAskHtml).toContain('data-mode="default"');
    expect(modeAskHtml).toContain("is-tone-ask");
    expect(modeAskHtml).toContain("Pide permiso");

    const modeBypassHtml = renderToStaticMarkup(
      createElement(ChatModeChip, {
        modes: { ...sampleModes, current: "bypassPermissions" },
        onSelectMode: vi.fn(),
      }),
    );
    expect(modeBypassHtml).toContain('data-mode="bypassPermissions"');
    expect(modeBypassHtml).toContain("is-tone-all");
    expect(modeBypassHtml).toContain("Permite todo");
  });

  it("mantiene chips planos sin borde ni píldora y menú animado en 150 ms desde su origen", () => {
    const chipsCss = fs.readFileSync(path.resolve(__dirname, "./composerChips.css"), "utf8");
    const interactiveBlock = chipsCss.match(/\.pas-chat-chip\.is-interactive\s*\{[^}]*\}/)?.[0] ?? "";
    expect(interactiveBlock).not.toContain("border: 1px");

    const chatCss = fs.readFileSync(path.resolve(__dirname, "../chat.css"), "utf8");
    const chipBlock = chatCss.match(/\.pas-chat-chip\s*\{[^}]*\}/)?.[0] ?? "";
    expect(chipBlock).toContain("background: transparent");
    expect(chipBlock).not.toContain("--radius-pill");
    expect(chipsCss).toContain("transform-origin: bottom left");
    expect(chipsCss).toContain("150ms");
  });
});
