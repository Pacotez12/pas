import type { AgentKind, SessionMode } from "../api/pas";

export const DEFAULT_AGENT_OPEN_MODES: Record<AgentKind, SessionMode> = { claude: "terminal", codex: "terminal", agy: "terminal" };
const KEY = "pas.agentOpenModes";

function loadModes(): Record<AgentKind, SessionMode> {
  try {
    const parsed = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? "null") as Partial<Record<AgentKind, SessionMode>> | null;
    return { ...DEFAULT_AGENT_OPEN_MODES, ...(parsed && typeof parsed === "object" ? parsed : {}) };
  } catch { return { ...DEFAULT_AGENT_OPEN_MODES }; }
}

export function agentOpenMode(agent: AgentKind): SessionMode { return loadModes()[agent] ?? DEFAULT_AGENT_OPEN_MODES[agent]; }
export function saveAgentOpenMode(agent: AgentKind, mode: SessionMode): void {
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify({ ...loadModes(), [agent]: mode })); } catch { /* storage can be unavailable */ }
}
