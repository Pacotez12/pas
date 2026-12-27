// Aceptación 2026-12-07: chips del compositor (mockup 2026-12-07-chips-compositor.html). Escrita por el orquestador; no se cambia para que pase.
// Contrato (src/state/chatOptions.ts):
//  - modeLabel(id, agentName): "default"→"Pide permiso", "acceptEdits"→"Acepta ediciones", "plan"→"Planifica",
//    "bypassPermissions"→"Permite todo", "auto"→"Decide el agente"; otro id → agentName tal cual.
//  - modeTone(id): "ask" | "edit" | "plan" | "all" | "other" (color del chip: all = rosa).
//  - nextModeForCycle(available, current): orden de available, saltando bypassPermissions y auto (Shift+Tab nunca llega a "Permite todo"
//    sin querer); da la vuelta. Si current no está, el primero. Lista vacía → null.
import { describe, expect, it } from "vitest";
import { modeLabel, modeTone, nextModeForCycle } from "./chatOptions";

const avail = ["default", "acceptEdits", "plan", "bypassPermissions"].map((id) => ({ id, name: id }));

describe("chatOptions", () => {
  it("modeLabel en castellano y fallback del agente", () => {
    expect(modeLabel("default", "Manual")).toBe("Pide permiso");
    expect(modeLabel("acceptEdits", "Accept edits")).toBe("Acepta ediciones");
    expect(modeLabel("accept-edits", "Accept edits")).toBe("Acepta ediciones");
    expect(modeTone("accept-edits")).toBe("edit");
    expect(modeLabel("plan", "Plan")).toBe("Planifica");
    expect(modeLabel("bypassPermissions", "Bypass permissions")).toBe("Permite todo");
    expect(modeLabel("auto", "Auto")).toBe("Decide el agente");
    expect(modeLabel("yolo", "Yolo mode")).toBe("Yolo mode");
  });

  it("modeTone", () => {
    expect(modeTone("default")).toBe("ask");
    expect(modeTone("acceptEdits")).toBe("edit");
    expect(modeTone("plan")).toBe("plan");
    expect(modeTone("bypassPermissions")).toBe("all");
    expect(modeTone("yolo")).toBe("other");
  });

  it("Shift+Tab rota sin pasar por Permite todo", () => {
    expect(nextModeForCycle(avail, "default")).toBe("acceptEdits");
    expect(nextModeForCycle(avail, "acceptEdits")).toBe("plan");
    expect(nextModeForCycle(avail, "plan")).toBe("default");
    expect(nextModeForCycle(avail, "bypassPermissions")).toBe("default");
    expect(nextModeForCycle(avail, "nada")).toBe("default");
    expect(nextModeForCycle([], "default")).toBeNull();
  });
});
