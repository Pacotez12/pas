// Aceptación 2026-12-07: rediseño etapa 3, Tarea 6 (base de movimiento). Escrita por el orquestador; no se cambia para que pase.
// Contrato (src/state/motion.ts):
//  - flipDeltas(before, after): Map<string, number>  before - after, solo claves en ambos, sin deltas 0.
//  - playFlip(el, dy, opts?): Animation | null  el.animate([{transform:`translateY(${dy}px)`},{transform:"none"}], {duration:250, easing:"cubic-bezier(.32,.72,0,1)"}); reduced → null sin llamar animate.
//  - prefersReducedMotion(win?): boolean
//  - rollDirection(prev, next): "up" | "down" | null
//  - installReducedMotion(win?): () => void  pone/saca .pas-reduced-motion en <html> según la media query y sigue sus cambios; devuelve la baja.
import { describe, expect, it, vi } from "vitest";
import { flipDeltas, installReducedMotion, playFlip, prefersReducedMotion, rollDirection } from "./motion";

function fakeWin(matches: boolean) {
  const listeners = new Set<(e: { matches: boolean }) => void>();
  const mql = {
    matches,
    media: "(prefers-reduced-motion: reduce)",
    addEventListener: (_: string, cb: (e: { matches: boolean }) => void) => listeners.add(cb),
    removeEventListener: (_: string, cb: (e: { matches: boolean }) => void) => listeners.delete(cb),
  };
  const classes = new Set<string>();
  const win = {
    matchMedia: vi.fn(() => mql),
    document: { documentElement: { classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c), toggle: (c: string, on?: boolean) => { if (on ?? !classes.has(c)) classes.add(c); else classes.delete(c); return classes.has(c); }, contains: (c: string) => classes.has(c) } } },
  };
  const fire = (m: boolean) => { mql.matches = m; listeners.forEach((cb) => cb({ matches: m })); };
  return { win: win as unknown as Window, classes, listeners, fire };
}

describe("motion", () => {
  it("flipDeltas devuelve before - after solo para claves comunes con delta", () => {
    const d = flipDeltas(new Map([["a", 0], ["b", 31], ["c", 5], ["gone", 9]]), new Map([["a", 31], ["b", 0], ["c", 5], ["new", 2]]));
    expect(Object.fromEntries(d)).toEqual({ a: -31, b: 31 });
  });

  it("playFlip anima con la curva de pas y respeta reduced", () => {
    const animate = vi.fn(() => ({}) as Animation);
    const el = { animate } as unknown as HTMLElement;
    expect(playFlip(el, 10, { reduced: true })).toBeNull();
    expect(animate).not.toHaveBeenCalled();
    expect(playFlip(el, -12)).not.toBeNull();
    expect(animate).toHaveBeenCalledWith(
      [{ transform: "translateY(-12px)" }, { transform: "none" }],
      expect.objectContaining({ duration: 250, easing: "cubic-bezier(.32,.72,0,1)" }),
    );
  });

  it("rollDirection", () => {
    expect(rollDirection(1, 2)).toBe("up");
    expect(rollDirection(2, 1)).toBe("down");
    expect(rollDirection(2, 2)).toBeNull();
  });

  it("prefersReducedMotion lee la media query", () => {
    expect(prefersReducedMotion(fakeWin(true).win)).toBe(true);
    expect(prefersReducedMotion(fakeWin(false).win)).toBe(false);
  });

  it("installReducedMotion pone la clase, sigue los cambios y se da de baja", () => {
    const f = fakeWin(true);
    const off = installReducedMotion(f.win);
    expect(f.classes.has("pas-reduced-motion")).toBe(true);
    f.fire(false);
    expect(f.classes.has("pas-reduced-motion")).toBe(false);
    f.fire(true);
    expect(f.classes.has("pas-reduced-motion")).toBe(true);
    off();
    expect(f.listeners.size).toBe(0);
  });
});
