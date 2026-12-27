import type { ChatModelInfo, ChatOptions } from "../api/pas";
import type { AgentLogoKind } from "../components/AgentLogo";
import { es } from "../i18n/es";

export type ModeTone = "ask" | "edit" | "plan" | "all" | "other";

const MODE_LABELS: Record<string, string> = es.chat.modeLabels;
const MODE_DESCRIPTIONS: Record<string, string> = es.chat.modeDescriptions;
const SKIPPED_IN_CYCLE = new Set(["bypassPermissions", "auto"]);

export function modeLabel(id: string, agentName?: string | null): string {
  if (id in MODE_LABELS) {
    return MODE_LABELS[id];
  }
  return agentName && agentName.length > 0 ? agentName : id;
}

export function modeDescription(
  id: string,
  agentDescription?: string | null,
): string | undefined {
  if (id in MODE_DESCRIPTIONS) {
    return MODE_DESCRIPTIONS[id];
  }
  return agentDescription || undefined;
}

export function modeTone(id: string): ModeTone {
  switch (id) {
    case "default":
      return "ask";
    case "acceptEdits":
    case "accept-edits":
      return "edit";
    case "plan":
      return "plan";
    case "bypassPermissions":
      return "all";
    default:
      return "other";
  }
}

export function nextModeForCycle(
  available: ReadonlyArray<{ id: string }>,
  current: string | null | undefined,
): string | null {
  const cycle = available.filter((mode) => !SKIPPED_IN_CYCLE.has(mode.id));
  if (cycle.length === 0) {
    return null;
  }
  const idx = current ? cycle.findIndex((mode) => mode.id === current) : -1;
  if (idx === -1) {
    return cycle[0].id;
  }
  return cycle[(idx + 1) % cycle.length].id;
}

export function currentModelName(model: ChatModelInfo): string {
  const found = model.options.find((opt) => opt.value === model.current);
  return found ? found.name : model.current;
}

export function formatModelChipLabel(
  chatOptions: ChatOptions | null | undefined,
  accountName: string | null | undefined,
  fallbackLabel: string,
): string {
  if (!chatOptions?.model) {
    return fallbackLabel;
  }
  const model = currentModelName(chatOptions.model);
  const name = chatOptions.effort
    ? `${model} · ${effortLabel(chatOptions.effort.current, currentModelName(chatOptions.effort))}`
    : model;
  return accountName ? `${name} · ${accountName}` : name;
}

const EFFORT_LABELS: Record<string, string> = es.chat.effortLabels;

export function effortLabel(value: string, agentName?: string | null): string {
  if (value in EFFORT_LABELS) {
    return EFFORT_LABELS[value];
  }
  return agentName && agentName.length > 0 ? agentName : value;
}

/** agy ofrece modelos de otras marcas (Claude, GPT): cada uno lleva el logo de su marca. */
export function modelLogoKind(value: string, name: string, fallback: AgentLogoKind): AgentLogoKind {
  const text = `${value} ${name}`.toLowerCase();
  if (/claude|opus|sonnet|haiku/.test(text)) return "claude";
  if (/\bgpt|codex/.test(text)) return "codex";
  if (/gemini|orchestrator/.test(text)) return "antigravity";
  return fallback;
}
