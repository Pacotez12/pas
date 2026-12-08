// Aceptación P10 · vista Uso (spec docs/superpowers/specs/2026-12-05-pas-p10-uso.md §5). Escrita por el orquestador; no se cambia para que pase.
// Contrato de src/state/usage.ts:
//   formatTokens(n: number): string          -> es-PY: 3_812_000 "3,8 M", 812_400 "812 k", 950 "950", 0 "0"
//   formatPct(ratio: number): string          -> 0.84 "84 %", 0 "0 %", 1 "100 %"
//   delta(cur: number, prev: number | null | undefined): { text: string; up: boolean } | null
//                                             -> null sin período anterior o prev 0; 120 vs 100 -> { text: "+20 %", up: true }
//   orderProjects<T extends { project_id: string | null; output: number }>(rows: T[]): T[]
//                                             -> por salida descendente y "Fuera de proyectos" (project_id null) siempre al final
//   EMPTY_TEXT: "Todavía no hay uso registrado. pas lee los registros de Claude, Codex y agy de esta máquina."
//   unreadableText(unreadable: Record<string, number>): string | null
//                                             -> {} null; { codex: 2 } "No pude leer 2 archivos de Codex. Puede que haya cambiado su formato."
//   loadFilters(): { period: "today" | "7d" | "30d"; account: string | null; agent: string | null }  (por defecto 7d, todas, todos)
//   saveFilters(f): void   -> localStorage "pas.usage.filters"; nunca tira aunque localStorage tire
import { afterEach, describe, expect, it } from "vitest";
import { EMPTY_TEXT, delta, formatPct, formatTokens, loadFilters, orderProjects, saveFilters, unreadableText } from "./usage";

describe("uso: formatos", () => {
  it("tokens en es-PY", () => {
    expect(formatTokens(3_812_000)).toBe("3,8 M");
    expect(formatTokens(812_400)).toBe("812 k");
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(0)).toBe("0");
  });
  it("porcentaje", () => {
    expect(formatPct(0.84)).toBe("84 %");
    expect(formatPct(0)).toBe("0 %");
    expect(formatPct(1)).toBe("100 %");
  });
  it("delta oculto sin período anterior", () => {
    expect(delta(120, null)).toBeNull();
    expect(delta(120, undefined)).toBeNull();
    expect(delta(120, 0)).toBeNull();
    expect(delta(120, 100)).toEqual({ text: "+20 %", up: true });
    expect(delta(80, 100)).toEqual({ text: "−20 %", up: false });
  });
});

describe("uso: proyectos y textos", () => {
  it("Fuera de proyectos va al final", () => {
    const out = orderProjects([
      { project_id: null, output: 999 },
      { project_id: "a", output: 10 },
      { project_id: "b", output: 50 },
    ]);
    expect(out.map((r) => r.project_id)).toEqual(["b", "a", null]);
  });
  it("vacío y archivos ilegibles", () => {
    expect(EMPTY_TEXT).toBe("Todavía no hay uso registrado. pas lee los registros de Claude, Codex y agy de esta máquina.");
    expect(unreadableText({})).toBeNull();
    expect(unreadableText({ codex: 2 })).toBe("No pude leer 2 archivos de Codex. Puede que haya cambiado su formato.");
  });
});

describe("uso: filtros recordados", () => {
  const original = globalThis.localStorage;
  const setStorage = (value: unknown) => Object.defineProperty(globalThis, "localStorage", { configurable: true, value });
  afterEach(() => setStorage(original));
  it("guarda y lee", () => {
    const mem = new Map<string, string>();
    setStorage({ getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });
    saveFilters({ period: "30d", account: "acc-1", agent: "claude" });
    expect(mem.has("pas.usage.filters")).toBe(true);
    expect(loadFilters()).toEqual({ period: "30d", account: "acc-1", agent: "claude" });
  });
  it("por defecto y sin romper si localStorage falla", () => {
    setStorage({ getItem: () => { throw new Error("bloqueado"); }, setItem: () => { throw new Error("bloqueado"); } });
    expect(() => saveFilters({ period: "today", account: null, agent: null })).not.toThrow();
    expect(loadFilters()).toEqual({ period: "7d", account: null, agent: null });
  });
});
