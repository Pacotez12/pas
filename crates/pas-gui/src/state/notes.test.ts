import { describe, expect, it } from "vitest";
import type { DiffNoteDto } from "../api/pas";
import { anchorNote, buildNotesMessage, selectForSend, SendGuard } from "./notes";

function makeNote(overrides: Partial<DiffNoteDto> = {}): DiffNoteDto {
  return {
    id: 1,
    session_id: "s-1",
    repo_root: "/tmp/repo",
    path: "src/app.ts",
    side: "new",
    start_line: 2,
    end_line: 2,
    quoted: "const b = 2;",
    body: "Revisar b",
    created_at: 100,
    updated_at: 100,
    sent_at: null,
    ...overrides,
  };
}

describe("notes", () => {
  it("anchorNote mueve con una única coincidencia y marca stale con 0 o 2", () => {
    const base = makeNote({ start_line: 2, end_line: 2, quoted: "target();" });

    expect(anchorNote(base, ["a();", "target();", "c();"])).toEqual({ line: 2 });
    expect(anchorNote(base, ["a();", "b();", "c();", "target();"])).toEqual({ line: 4 });
    expect(anchorNote(base, ["a();", "b();", "c();"])).toEqual({ stale: true });
    expect(anchorNote(base, ["target();", "b();", "target();"])).toEqual({ stale: true });
  });

  it("buildNotesMessage formatea línea borrada, corta a 12 líneas y ordena por archivo y línea", () => {
    const longQuote = Array.from({ length: 15 }, (_, i) => `l${i + 1}`).join("\n");
    const n2 = makeNote({
      id: 2,
      path: "b.ts",
      side: "old",
      start_line: 5,
      end_line: 5,
      quoted: "vieja()",
      body: "No borrar esto",
    });
    const n1 = makeNote({
      id: 1,
      path: "a.ts",
      side: "new",
      start_line: 1,
      end_line: 15,
      quoted: longQuote,
      body: "Acortar",
    });
    const n3 = makeNote({
      id: 3,
      path: "b.ts",
      side: "new",
      start_line: 2,
      end_line: 2,
      quoted: "nueva()",
      body: "Bien",
    });

    const msg = buildNotesMessage([n2, n1, n3]);
    expect(msg.startsWith("Revisé tus cambios y dejé estas notas:\n\n")).toBe(true);
    expect(msg).toContain("a.ts:1-15\nl1\n");
    expect(msg).toContain("l12\n… (3 líneas más)\n→ Acortar");
    expect(msg).toContain("b.ts:5 (línea borrada)\n- vieja()\n→ No borrar esto");
    expect(msg.indexOf("a.ts:1-15")).toBeLessThan(msg.indexOf("b.ts:2"));
    expect(msg.indexOf("b.ts:2")).toBeLessThan(msg.indexOf("b.ts:5"));
  });

  it("selectForSend filtra en los tres modos", () => {
    const p1 = makeNote({ id: 1, path: "a.ts", sent_at: null });
    const p2 = makeNote({ id: 2, path: "b.ts", sent_at: null });
    const s1 = makeNote({ id: 3, path: "a.ts", sent_at: 500 });
    const notes = [p1, p2, s1];

    expect(selectForSend(notes, "pending").map((n) => n.id)).toEqual([1, 2]);
    expect(selectForSend(notes, "file", "a.ts").map((n) => n.id)).toEqual([1]);
    expect(selectForSend(notes, "all").map((n) => n.id)).toEqual([1, 2, 3]);
  });

  it("SendGuard bloquea doble hold mientras haya ids reservados", () => {
    const guard = new SendGuard();
    expect(guard.isBusy()).toBe(false);
    expect(guard.hold([1, 2])).toBe(true);
    expect(guard.isBusy()).toBe(true);
    expect(guard.hold([1, 2])).toBe(false);
    expect(guard.hold([3])).toBe(false);
    guard.release([1, 2]);
    expect(guard.isBusy()).toBe(false);
    expect(guard.hold([1, 2])).toBe(true);
  });
});
