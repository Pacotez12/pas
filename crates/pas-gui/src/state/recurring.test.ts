// Aceptación P11 · vista Recurrentes (spec docs/superpowers/specs/2026-12-05-pas-p11-recurrentes.md §4). Escrita por el orquestador; no se cambia para que pase.
// Contrato de src/state/recurring.ts (schedule como en crates/pasd/tests/recurrentes_aceptacion.rs):
//   DAY_LABELS = ["L","M","X","J","V","S","D"]  (bit 0 = lunes)
//   scheduleSentence(draft: { schedule, projectName, agentLabel, accountName?: string | null, fresh_session: boolean }): string
//     days_at 31 08:30, pedidos_rest, Claude, trabajo, fresh ->
//       "Corre de lunes a viernes a las 08:30 en pedidos_rest con Claude · trabajo, en una sesión nueva que se cierra sola al terminar"
//     days_at 127 -> "todos los días"; days_at 1|4 (lun y mié) -> "los lunes y miércoles"; weekly day 4 16:00 -> "los viernes a las 16:00";
//     every_hours 3 08:00-20:00 -> "cada 3 horas entre 08:00 y 20:00"; sin cuenta -> "con agy" (sin " · ");
//     fresh false -> termina en ", en la misma sesión"
//   validateDraft(d: { prompt: string; schedule }): { prompt?: string; days?: string }
//     prompt vacío o solo espacios -> prompt: "Escribí qué le pedís."; days_at sin días -> days: "Elegí al menos un día."
//   runDots(runs: { due_at: number; state: "running"|"done"|"skipped"|"failed"; reason?: string|null }[], n = 14):
//     { tone: "ok"|"bad"|"run"|"none"; title: string }[]  -> exactamente n, las más viejas primero, relleno "none" al principio;
//     done->ok, skipped/failed->bad, running->run; title = fecha "dd/MM HH:mm" + (" · " + reason si hay)
//   loadView(): "list" | "week" (por defecto "list"), saveView(v): localStorage "pas.recurring.view"; nunca tira.
import { afterEach, describe, expect, it } from "vitest";
import { DAY_LABELS, loadView, runDots, saveView, scheduleSentence, validateDraft } from "./recurring";

const base = { projectName: "pedidos_rest", agentLabel: "Claude", accountName: "trabajo", fresh_session: true };

describe("recurrentes: frase de resumen", () => {
  it("lunes a viernes", () => {
    expect(scheduleSentence({ ...base, schedule: { kind: "days_at", days: 31, time: "08:30" } })).toBe(
      "Corre de lunes a viernes a las 08:30 en pedidos_rest con Claude · trabajo, en una sesión nueva que se cierra sola al terminar",
    );
  });
  it("otros horarios", () => {
    expect(scheduleSentence({ ...base, schedule: { kind: "days_at", days: 127, time: "09:00" } })).toContain("todos los días a las 09:00");
    expect(scheduleSentence({ ...base, schedule: { kind: "days_at", days: 1 | 4, time: "09:00" } })).toContain("los lunes y miércoles a las 09:00");
    expect(scheduleSentence({ ...base, schedule: { kind: "weekly", day: 4, time: "16:00" } })).toContain("los viernes a las 16:00");
    expect(scheduleSentence({ ...base, schedule: { kind: "every_hours", n: 3, from: "08:00", to: "20:00" } })).toContain("cada 3 horas entre 08:00 y 20:00");
    expect(scheduleSentence({ ...base, agentLabel: "agy", accountName: null, schedule: { kind: "weekly", day: 0, time: "10:00" } })).toContain("con agy,");
    expect(scheduleSentence({ ...base, fresh_session: false, schedule: { kind: "weekly", day: 0, time: "10:00" } })).toMatch(/, en la misma sesión$/);
    expect(DAY_LABELS).toEqual(["L", "M", "X", "J", "V", "S", "D"]);
  });
});

describe("recurrentes: validación", () => {
  it("prompt y días", () => {
    expect(validateDraft({ prompt: "  ", schedule: { kind: "days_at", days: 0, time: "08:30" } })).toEqual({ prompt: "Escribí qué le pedís.", days: "Elegí al menos un día." });
    expect(validateDraft({ prompt: "Revisá los PRs", schedule: { kind: "days_at", days: 31, time: "08:30" } })).toEqual({});
  });
});

describe("recurrentes: últimas 14", () => {
  it("14 casillas, viejas primero, relleno al principio", () => {
    const d = (h: number) => new Date(2026, 11, 7, h, 30).getTime() / 1000;
    const dots = runDots([
      { due_at: d(10), state: "failed", reason: "Sin cuota de Claude · trabajo." },
      { due_at: d(8), state: "done" },
      { due_at: d(12), state: "running" },
      { due_at: d(9), state: "skipped", reason: "La salteaste." },
    ]);
    expect(dots).toHaveLength(14);
    expect(dots.slice(0, 10).every((x) => x.tone === "none")).toBe(true);
    expect(dots.slice(10).map((x) => x.tone)).toEqual(["ok", "bad", "bad", "run"]);
    expect(dots[12].title).toBe("07/12 10:30 · Sin cuota de Claude · trabajo.");
    expect(dots[10].title).toBe("07/12 08:30");
  });
});

describe("recurrentes: vista recordada", () => {
  const original = globalThis.localStorage;
  const setStorage = (value: unknown) => Object.defineProperty(globalThis, "localStorage", { configurable: true, value });
  afterEach(() => setStorage(original));
  it("guarda, lee y no rompe", () => {
    const mem = new Map<string, string>();
    setStorage({ getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) });
    expect(loadView()).toBe("list");
    saveView("week");
    expect(mem.get("pas.recurring.view")).toBeDefined();
    expect(loadView()).toBe("week");
    setStorage({ getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); } });
    expect(() => saveView("week")).not.toThrow();
    expect(loadView()).toBe("list");
  });
});
