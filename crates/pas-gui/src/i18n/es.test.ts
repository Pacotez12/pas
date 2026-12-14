// Aceptación 2026-12-07: los mensajes de error no quedan con punto doble cuando el detalle ya termina en punto.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { es } from "./es";

describe("mensajes de error", () => {
  it("actionFailed y loadFailed no duplican el punto final del detalle", () => {
    const a = es.errors.actionFailed("enviar el mensaje", "La sesión X no es de tipo chat.");
    expect(a).not.toContain("..");
    expect(a).toBe("No se pudo enviar el mensaje: La sesión X no es de tipo chat. Probá de nuevo.");
    expect(es.errors.actionFailed("guardar", "sin permiso")).toBe("No se pudo guardar: sin permiso. Probá de nuevo.");
    expect(es.errors.loadFailed("socket cerrado.")).not.toContain("..");
  });
});

describe("guardia de traducciones de ChatPane y sus componentes", () => {
  const componentsDir = path.resolve(__dirname, "../components");

  it("usa 'Tareas' en lugar de 'To-dos' en es.ts y en los componentes", () => {
    expect(es.chat.todosTitle).toBe("Tareas");
    const chatPane = fs.readFileSync(path.join(componentsDir, "ChatPane.tsx"), "utf8");
    const overviewCard = fs.readFileSync(path.join(componentsDir, "OverviewCard.tsx"), "utf8");
    expect(chatPane).not.toContain('"To-dos"');
    expect(overviewCard).not.toContain("To-dos");
  });

  it("mantiene los textos visibles de ChatPane y sus componentes en es.ts sin literales sueltos", () => {
    const chatFiles = [
      "ChatPane.tsx",
      "ChatMarkdown.tsx",
      "SendMenu.tsx",
      "FindBar.tsx",
      "QuotaOutCard.tsx",
      "ScheduledPanel.tsx",
      "SendToDialog.tsx",
      "UndoDialog.tsx",
    ];
    const sources = Object.fromEntries(
      chatFiles.map((f) => [f, fs.readFileSync(path.join(componentsDir, f), "utf8")]),
    );

    const forbiddenLiterals: Array<[string, string]> = [
      ["ChatPane.tsx", "Terminó en "],
      ["ChatPane.tsx", '"Deshacer turno"'],
      ["ChatPane.tsx", '"Ocultar cambios"'],
      ["ChatPane.tsx", '"Ver cambios"'],
      ["ChatPane.tsx", '"Programados"'],
      ["ChatPane.tsx", '"Rehacer"'],
      ["ChatPane.tsx", "Se deshicieron los cambios de un turno."],
      ["ChatPane.tsx", "Esta conversación venía de la terminal."],
      ["ChatPane.tsx", "Volver a terminal"],
      ["ChatPane.tsx", "En cola — conectando con"],
      ["ChatPane.tsx", "Conectando con "],
      ["ChatPane.tsx", 'aria-label="Coincidencias en la conversación"'],
      ["ChatMarkdown.tsx", 'aria-label="Copiar código"'],
      ["SendMenu.tsx", "Más opciones de envío"],
      ["SendMenu.tsx", "Enviar a…"],
      ["QuotaOutCard.tsx", "Se terminó la cuota"],
      ["QuotaOutCard.tsx", "Programar mensaje"],
      ["ScheduledPanel.tsx", "No hay mensajes programados."],
      ["ScheduledPanel.tsx", "Enviar ahora"],
      ["ScheduledPanel.tsx", "Cancelar mensaje programado"],
      ["SendToDialog.tsx", "Elegí una sesión abierta para continuar."],
      ["FindBar.tsx", "Buscar en la conversación"],
      ["FindBar.tsx", "Filtrar por autor"],
      ["FindBar.tsx", "Resultado anterior"],
      ["FindBar.tsx", "Siguiente resultado"],
      ["FindBar.tsx", "Cerrar búsqueda"],
      ["UndoDialog.tsx", "Estos archivos vuelven"],
      ["UndoDialog.tsx", "No hay archivos distintos para restaurar."],
      ["UndoDialog.tsx", "Restaurando..."],
    ];

    for (const [file, literal] of forbiddenLiterals) {
      expect(sources[file], `${file} todavía hardcodea ${literal}`).not.toContain(literal);
    }

    expect(es.chat.turnFinished("4 s")).toBe("Terminó en 4 s");
    expect(es.chat.undoTurn).toBe("Deshacer turno");
    expect(es.chat.viewChanges).toBe("Ver cambios");
    expect(es.chat.hideChanges).toBe("Ocultar cambios");
    expect(es.chat.redo).toBe("Rehacer");
    expect(es.md.copyCode).toBe("Copiar código");
  });

  it("mantiene los textos visibles de suspensión, orden de cuentas y franja de cambio en es.ts sin literales sueltos", () => {
    const files = [
      "QuotaSwitchBand.tsx",
      "GeneralSettings.tsx",
      "StatusBar.tsx",
      "AccountsView.tsx",
    ];
    const sources = Object.fromEntries(
      files.map((f) => [f, fs.readFileSync(path.join(componentsDir, f), "utf8")]),
    );

    const forbiddenLiterals: Array<[string, string]> = [
      ["QuotaSwitchBand.tsx", "Se terminó la cuota de"],
      ["QuotaSwitchBand.tsx", "Le pedimos que siga donde quedó"],
      ["QuotaSwitchBand.tsx", "Programar…"],
      ["QuotaSwitchBand.tsx", "Reintentar"],
      ["GeneralSettings.tsx", "Evitar que la computadora se suspenda"],
      ["GeneralSettings.tsx", "Mientras un agente trabaja"],
      ["GeneralSettings.tsx", "Cerrar la tapa de la notebook"],
      ["StatusBar.tsx", "La computadora no se va a suspender"],
      ["AccountsView.tsx", "Cuando se termina la cuota"],
      ["AccountsView.tsx", "Seguir con otra cuenta automáticamente"],
      ["AccountsView.tsx", "Con una sola cuenta no hay a dónde cambiar"],
    ];

    for (const [file, literal] of forbiddenLiterals) {
      expect(sources[file], `${file} todavía hardcodea ${literal}`).not.toContain(literal);
    }

    expect(es.power.sectionTitle).toBe("Suspensión");
    expect(es.power.tooltipTitle).toBe("La computadora no se va a suspender");
    expect(es.accounts.autoSwitchSectionTitle).toBe("Cuando se termina la cuota");
    expect(es.quotaBand.schedule).toBe("Programar…");
  });
});
