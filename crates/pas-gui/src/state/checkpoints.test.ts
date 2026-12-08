import { describe, expect, it } from "vitest";
import {
  describeEffect,
  hasManualEdits,
  prependCheckpointNote,
  undoButtonLabel,
} from "./checkpoints";

describe("state/checkpoints", () => {
  it("describeEffect devuelve las etiquetas exactas de la spec", () => {
    expect(describeEffect("revert")).toBe("vuelve atrás");
    expect(describeEffect("delete_new")).toBe("se borra (era nuevo)");
    expect(describeEffect("recreate")).toBe("vuelve (se había borrado)");
  });

  it("undoButtonLabel maneja singular/plural y rehacer", () => {
    expect(
      undoButtonLabel({
        seq: 1,
        label: "Turno 1",
        created_at: 100,
        changes: [{ path: "a.ts", effect: "revert" }],
        manual_edits: [],
      }),
    ).toBe("Deshacer 1 archivo");

    expect(
      undoButtonLabel({
        seq: 1,
        label: "Turno 1",
        created_at: 100,
        changes: [
          { path: "a.ts", effect: "revert" },
          { path: "b.ts", effect: "delete_new" },
          { path: "c.ts", effect: "recreate" },
        ],
        manual_edits: [],
      }),
    ).toBe("Deshacer 3 archivos");

    expect(
      undoButtonLabel(
        {
          seq: 2,
          label: "Rehacer: Turno 1",
          created_at: 100,
          changes: [{ path: "a.ts", effect: "revert" }],
          manual_edits: [],
        },
        true,
      ),
    ).toBe("Rehacer 1 archivo");
  });

  it("hasManualEdits es true solo cuando manual_edits no está vacío", () => {
    expect(
      hasManualEdits({
        seq: 1,
        label: "T1",
        created_at: 100,
        changes: [],
        manual_edits: [],
      }),
    ).toBe(false);

    expect(
      hasManualEdits({
        seq: 1,
        label: "T1",
        created_at: 100,
        changes: [],
        manual_edits: ["routes/web.php"],
      }),
    ).toBe(true);
  });

  it("prependCheckpointNote antepone la nota al draft sin duplicarla", () => {
    const note = "Nota de pas: el usuario deshizo los cambios del turno 'CSV' (1 archivo: a.ts).";
    expect(prependCheckpointNote("", note)).toBe(`${note}\n\n`);
    expect(prependCheckpointNote("Seguí con otra cosa", note)).toBe(
      `${note}\n\nSeguí con otra cosa`,
    );
    expect(prependCheckpointNote(`${note}\n\nSeguí`, note)).toBe(
      `${note}\n\nSeguí`,
    );
  });
});
