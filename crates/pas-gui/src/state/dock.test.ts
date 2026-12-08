// Aceptación 2026-12-07: arrastrar una pestaña al lado de otro panel (mockup 2026-12-07-chat-split-franja.html, sección 2).
// Escrita por el orquestador; no se cambia para que pase.
//
// Contrato de interfaz (src/state/layout.ts):
//  - type DockSide = "left" | "right" | "top" | "bottom"
//  - dockTab(layout, tabId, targetSessionId, side): GuiLayout
//      Mueve TODO el contenido de la pestaña `tabId` al lado del panel `targetSessionId` (otra pestaña).
//      left/right → split "row"; top/bottom → split "col". left/top quedan antes; right/bottom después. Tamaños 50/50.
//      La pestaña arrastrada desaparece; queda activa la pestaña destino, con foco en la sesión que se movió.
//      Soltar sobre la misma pestaña, o con ids que no existen → layout sin cambios (misma referencia).
//  - undockPane(layout, sessionId): GuiLayout
//      Saca el panel de su split (el split colapsa como en closePane) y lo abre en una pestaña nueva al final, activa.
//      Si la sesión ya está sola en su pestaña → layout sin cambios (misma referencia).
import { describe, expect, it } from "vitest";
import { dockTab, listTabSessions, openSessionTab, splitPane, undockPane, type GuiLayout } from "./layout";

function twoTabs(): GuiLayout {
  let l: GuiLayout = { tabs: [], activeTabId: null };
  l = openSessionTab(l, "claude");
  l = openSessionTab(l, "agy");
  return l;
}

describe("dockTab", () => {
  it("soltar a la derecha: quedan lado a lado en una sola pestaña", () => {
    const l = twoTabs();
    const agyTab = l.tabs[1].id;
    const out = dockTab(l, agyTab, "claude", "right");
    expect(out.tabs).toHaveLength(1);
    expect(out.tabs[0].root).toEqual({
      kind: "split",
      dir: "row",
      sizes: [50, 50],
      children: [
        { kind: "pane", sessionId: "claude" },
        { kind: "pane", sessionId: "agy" },
      ],
    });
    expect(out.activeTabId).toBe(out.tabs[0].id);
    expect(out.tabs[0].focusedSessionId).toBe("agy");
  });

  it("izquierda, arriba y abajo eligen dirección y orden", () => {
    const left = dockTab(twoTabs(), twoTabs().tabs[1].id, "claude", "left");
    // ids de pestaña se generan por llamada: usamos la del layout que pasamos
    const base = twoTabs();
    const l = dockTab(base, base.tabs[1].id, "claude", "left");
    expect(l.tabs[0].root).toMatchObject({ dir: "row", children: [{ sessionId: "agy" }, { sessionId: "claude" }] });
    const b2 = twoTabs();
    const t = dockTab(b2, b2.tabs[1].id, "claude", "top");
    expect(t.tabs[0].root).toMatchObject({ dir: "col", children: [{ sessionId: "agy" }, { sessionId: "claude" }] });
    const b3 = twoTabs();
    const bo = dockTab(b3, b3.tabs[1].id, "claude", "bottom");
    expect(bo.tabs[0].root).toMatchObject({ dir: "col", children: [{ sessionId: "claude" }, { sessionId: "agy" }] });
    expect(left.tabs).toHaveLength(2); // id de otra instancia: no existe en ese layout → sin cambios
  });

  it("una pestaña con split se mueve entera", () => {
    let l = twoTabs();
    l = splitPane(l, "agy", "col", "codex");
    const tabId = l.tabs.find((t) => listTabSessions(t.root).includes("agy"))!.id;
    const out = dockTab(l, tabId, "claude", "right");
    expect(out.tabs).toHaveLength(1);
    expect(listTabSessions(out.tabs[0].root).sort()).toEqual(["agy", "claude", "codex"]);
  });

  it("soltar sobre su propia pestaña o con ids inválidos no cambia nada", () => {
    const l = twoTabs();
    expect(dockTab(l, l.tabs[1].id, "agy", "right")).toBe(l);
    expect(dockTab(l, "no-existe", "claude", "right")).toBe(l);
    expect(dockTab(l, l.tabs[1].id, "no-existe", "right")).toBe(l);
  });
});

describe("undockPane", () => {
  it("saca el panel a una pestaña nueva y colapsa el split", () => {
    const l = twoTabs();
    const docked = dockTab(l, l.tabs[1].id, "claude", "right");
    const out = undockPane(docked, "agy");
    expect(out.tabs).toHaveLength(2);
    expect(out.tabs[0].root).toEqual({ kind: "pane", sessionId: "claude" });
    expect(out.tabs[1].root).toEqual({ kind: "pane", sessionId: "agy" });
    expect(out.activeTabId).toBe(out.tabs[1].id);
  });

  it("una sesión sola en su pestaña no cambia", () => {
    const l = twoTabs();
    expect(undockPane(l, "agy")).toBe(l);
  });
});
