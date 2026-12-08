import { describe, expect, it } from "vitest";
import {
  applyBinding,
  DEFAULT_ACTIONS,
  findConflict,
  formatBindingParts,
  isReservedBinding,
  loadKeybindings,
  matchesBinding,
  resetBinding,
  serializeKeybindingsDiff,
  type KeyBinding,
} from "./keybindings";

describe("state/keybindings", () => {
  it("defaults_when_file_missing", () => {
    const res = loadKeybindings(null);
    expect(res.warning).toBeNull();
    expect(formatBindingParts(res.bindings["new-session"])).toEqual([
      "Ctrl",
      "Shift",
      "T",
    ]);
    expect(formatBindingParts(res.bindings["palette"])).toEqual(["Ctrl", "K"]);
  });

  it("invalid_json_warns_once_uses_defaults", () => {
    const res = loadKeybindings('{\n  "new-session": \n}');
    expect(res.warning).toContain("keybindings.json tiene un error en la línea");
    expect(res.warning).toContain("uso los atajos de fábrica");
    expect(formatBindingParts(res.bindings["new-session"])).toEqual([
      "Ctrl",
      "Shift",
      "T",
    ]);
  });

  it("conflict_detected_and_other_unbound_on_confirm", () => {
    const { bindings } = loadKeybindings(null);
    const ctrlF: KeyBinding = {
      code: "KeyF",
      key: "F",
      ctrl: true,
      shift: false,
      alt: false,
      meta: false,
    };
    const conflict = findConflict(bindings, "quick-terminal", ctrlF);
    expect(conflict?.id).toBe("chat-search");

    const updated = applyBinding(bindings, "quick-terminal", ctrlF, true);
    expect(updated["quick-terminal"]).toEqual(ctrlF);
    expect(updated["chat-search"]).toBeNull();

    const json = JSON.parse(serializeKeybindingsDiff(updated));
    expect(json["chat-search"]).toBeNull();
    expect(json["quick-terminal"]).toEqual(ctrlF);
  });

  it("reserved_keys_rejected_with_message", () => {
    const ctrlC: KeyBinding = {
      code: "KeyC",
      key: "C",
      ctrl: true,
      shift: false,
      alt: false,
      meta: false,
    };
    const msg = isReservedBinding(ctrlC);
    expect(msg).toContain("Ctrl+C lo usa la terminal");
  });

  it("reset_row_to_default", () => {
    const { bindings } = loadKeybindings(null);
    const custom: KeyBinding = {
      code: "KeyY",
      key: "Y",
      ctrl: true,
      shift: true,
      alt: false,
      meta: false,
    };
    const modified = applyBinding(bindings, "new-session", custom, true);
    expect(modified["new-session"]).toEqual(custom);
    const restored = resetBinding(modified, "new-session");
    expect(restored["new-session"]).toEqual(
      DEFAULT_ACTIONS.find((a) => a.id === "new-session")?.defaultBinding,
    );
  });

  it("layout_independent_binding", () => {
    // Physical KeyZ on an AZERTY/non-US layout where `key` is "W"
    const binding: KeyBinding = {
      code: "KeyZ",
      key: "W",
      ctrl: true,
      shift: false,
      alt: false,
      meta: false,
    };
    expect(formatBindingParts(binding)).toEqual(["Ctrl", "W"]);
    expect(
      matchesBinding(
        {
          code: "KeyZ",
          key: "w",
          ctrlKey: true,
          shiftKey: false,
          altKey: false,
          metaKey: false,
        },
        binding,
      ),
    ).toBe(true);
    expect(
      matchesBinding(
        {
          code: "KeyW",
          key: "w",
          ctrlKey: true,
          shiftKey: false,
          altKey: false,
          metaKey: false,
        },
        binding,
      ),
    ).toBe(false);
  });

  it("incluye Ir a Todos con Ctrl+Shift+A en los atajos configurables", () => {
    const overview = DEFAULT_ACTIONS.find((a) => a.id === "overview");
    expect(overview?.label).toBe("Ir a Todos");
    expect(formatBindingParts(overview?.defaultBinding)).toEqual(["Ctrl", "Shift", "A"]);
  });

  it("incluye Alternar barra lateral con Ctrl+B en los atajos configurables", () => {
    const toggle = DEFAULT_ACTIONS.find((a) => a.id === "toggle-sidebar");
    expect(toggle?.label).toBe("Alternar barra lateral");
    expect(formatBindingParts(toggle?.defaultBinding)).toEqual(["Ctrl", "B"]);
  });
});
