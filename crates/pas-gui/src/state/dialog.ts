import type { AccountInfo } from "../api/pas";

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
}

export function buildAgentCardOptions(opts: {
  accounts: AccountInfo[];
  selectedAccountId: string;
  labels: Record<AgentCardPreset, string>;
  emptyAccountSublabel?: string;
  agySublabel: string;
  customSublabel: string;
}): AgentCardOption[] {
  const resolveAccountName = (agent: "claude" | "codex"): string => {
    const selected = opts.accounts.find(
      (a) => a.id === opts.selectedAccountId && a.agent === agent,
    );
    if (selected) return selected.name;
    const first = opts.accounts.find((a) => a.agent === agent);
    return first?.name ?? opts.emptyAccountSublabel ?? "";
  };

  return [
    {
      value: "claude",
      label: opts.labels.claude,
      sublabel: resolveAccountName("claude"),
    },
    {
      value: "codex",
      label: opts.labels.codex,
      sublabel: resolveAccountName("codex"),
    },
    {
      value: "agy",
      label: opts.labels.agy,
      sublabel: opts.agySublabel,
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
