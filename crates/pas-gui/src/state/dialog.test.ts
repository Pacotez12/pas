import { describe, expect, it } from "vitest";
import {
  buildAgentCardOptions,
  closeDialog,
  initialDialogState,
  openDialog,
  resolveDialogKey,
} from "./dialog";
import type { AccountInfo } from "../api/pas";

describe("state/dialog", () => {
  it("closing dialog increments focusTick so the active pane regains focus", () => {
    let state = initialDialogState();
    expect(state.open).toBe(false);
    expect(state.focusTick).toBe(0);

    state = openDialog(state);
    expect(state.open).toBe(true);
    expect(state.focusTick).toBe(0);

    state = closeDialog(state);
    expect(state.open).toBe(false);
    expect(state.focusTick).toBe(1);

    // Closing again when already closed does not bump focusTick unnecessarily.
    const unchanged = closeDialog(state);
    expect(unchanged.focusTick).toBe(1);
  });

  it("Escape closes open dropdown first, then closes dialog", () => {
    expect(resolveDialogKey("Escape", true)).toBe("close-dropdown");
    expect(resolveDialogKey("Escape", false)).toBe("close-dialog");
    expect(resolveDialogKey("Enter", false)).toBe("ignore");
  });

  it("buildAgentCardOptions devuelve las 4 tarjetas con su subetiqueta de cuenta, sin cuenta o sistema", () => {
    const accounts: AccountInfo[] = [
      { id: "c1", agent: "claude", name: "Trabajo", config_dir: "/tmp/c1", owned: true, created_at: 1, hooks_installed: true, identity: null, color: "#6f9bff" },
      { id: "c2", agent: "claude", name: "Personal", config_dir: "/tmp/c2", owned: true, created_at: 1, hooks_installed: true, identity: null, color: "#62d6a0" },
    ];
    const cards = buildAgentCardOptions({
      accounts,
      selectedAccountId: "c2",
      labels: {
        claude: "Claude",
        codex: "Codex",
        agy: "agy",
        custom: "Comando",
      },
      emptyAccountSublabel: "sin cuenta",
      agySublabel: "sistema",
      customSublabel: "otro programa",
    });

    expect(cards).toEqual([
      { value: "claude", label: "Claude", sublabel: "Personal" },
      { value: "codex", label: "Codex", sublabel: "sin cuenta" },
      { value: "agy", label: "agy", sublabel: "sistema" },
      { value: "custom", label: "Comando", sublabel: "otro programa" },
    ]);
  });
});
