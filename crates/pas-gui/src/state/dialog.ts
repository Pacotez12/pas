import type { AccountInfo } from "../api/pas";
import { remoteAgentDisabledReason, type RemoteAgentAvailability } from "./ssh";

export interface DialogState {
  open: boolean;
  focusTick: number;
}

export type DialogKeyAction = "close-dropdown" | "close-dialog" | "ignore";

export type AgentCardPreset = "claude" | "codex" | "agy" | "custom";

export interface AgentCardOption {
  value: AgentCardPreset;
  label: string;
  sublabel: string;
  disabled?: boolean;
}

export function buildAgentCardOptions(opts: {
  accounts: AccountInfo[];
  selectedAccountId: string;
  labels: Record<AgentCardPreset, string>;
  emptyAccountSublabel?: string;
  agySublabel: string;
  customSublabel: string;
  remoteHost?: { name: string; agents?: RemoteAgentAvailability | null } | null;
}): AgentCardOption[] {
  const resolveAccountName = (agent: "claude" | "codex"): string => {
    const selected = opts.accounts.find(
      (a) => a.id === opts.selectedAccountId && a.agent === agent,
    );
    if (selected) return selected.name;
    const first = opts.accounts.find((a) => a.agent === agent);
    return first?.name ?? opts.emptyAccountSublabel ?? "";
  };

  const missingOnRemote = (agent: "claude" | "codex" | "agy"): boolean =>
    Boolean(opts.remoteHost?.agents && opts.remoteHost.agents[agent] === false);
  const disabledReason = opts.remoteHost
    ? remoteAgentDisabledReason(opts.remoteHost.name)
    : "";

  return [
    {
      value: "claude",
      label: opts.labels.claude,
      sublabel: missingOnRemote("claude") ? disabledReason : resolveAccountName("claude"),
      ...(missingOnRemote("claude") ? { disabled: true } : {}),
    },
    {
      value: "codex",
      label: opts.labels.codex,
      sublabel: missingOnRemote("codex") ? disabledReason : resolveAccountName("codex"),
      ...(missingOnRemote("codex") ? { disabled: true } : {}),
    },
    {
      value: "agy",
      label: opts.labels.agy,
      sublabel: missingOnRemote("agy") ? disabledReason : opts.agySublabel,
      ...(missingOnRemote("agy") ? { disabled: true } : {}),
    },
    {
      value: "custom",
      label: opts.labels.custom,
      sublabel: opts.customSublabel,
    },
  ];
}

export function initialDialogState(): DialogState {
  return { open: false, focusTick: 0 };
}

export function openDialog(state: DialogState): DialogState {
  return { ...state, open: true };
}

export function closeDialog(state: DialogState): DialogState {
  if (!state.open) return state;
  return { open: false, focusTick: state.focusTick + 1 };
}

export function resolveDialogKey(
  key: string,
  dropdownOpen: boolean,
): DialogKeyAction {
  if (key !== "Escape") return "ignore";
  return dropdownOpen ? "close-dropdown" : "close-dialog";
}
