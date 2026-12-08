import { describe, expect, it } from "vitest";
import { DEFAULT_AGENT_OPEN_MODES, agentOpenMode, saveAgentOpenMode } from "./agentOpenMode";

describe("agentOpenMode", () => {
  it("usa terminal como default para los tres agentes", () => {
    expect(DEFAULT_AGENT_OPEN_MODES).toEqual({ claude: "terminal", codex: "terminal", agy: "terminal" });
    expect(agentOpenMode("claude")).toBe("terminal");
    expect(agentOpenMode("codex")).toBe("terminal");
    expect(agentOpenMode("agy")).toBe("terminal");
  });

  it("guarda y lee el modo por agente", () => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
    } });
    saveAgentOpenMode("agy", "chat");
    expect(agentOpenMode("agy")).toBe("chat");
  });
});
