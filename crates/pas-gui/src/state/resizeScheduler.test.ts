// Aceptación 2026-12-07 (terminal nivel Ghostty). Escrita por el orquestador; no se cambia para que pase.
// Hipótesis del "se rompe al cambiar el tamaño": xterm cambiaba de tamaño al instante y la sesión 50 ms
// después, así que el agente dibujaba para el tamaño viejo dentro de la grilla nueva. Regla: xterm y la
// sesión cambian de tamaño juntos, en el mismo momento, una sola vez por ráfaga.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createResizeScheduler } from "./resizeScheduler";

describe("createResizeScheduler", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("una ráfaga de cambios hace un solo fit y un solo aviso, juntos, al final", () => {
    const order: string[] = [];
    let dims = { cols: 80, rows: 24 };
    const fit = vi.fn(() => { order.push("fit"); return dims; });
    const send = vi.fn((c: number, r: number) => { order.push(`send ${c}x${r}`); });
    const s = createResizeScheduler({ fit, send, delayMs: 50 });
    s.schedule(); dims = { cols: 90, rows: 24 }; s.schedule(); dims = { cols: 100, rows: 30 }; s.schedule();
    vi.advanceTimersByTime(49);
    expect(fit).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(order).toEqual(["fit", "send 100x30"]);
  });

  it("si el tamaño no cambió no avisa de nuevo", () => {
    const fit = vi.fn(() => ({ cols: 100, rows: 30 }));
    const send = vi.fn();
    const s = createResizeScheduler({ fit, send, delayMs: 50 });
    s.schedule(); vi.advanceTimersByTime(50);
    s.schedule(); vi.advanceTimersByTime(50);
    expect(fit).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("un fit inválido (pane oculto) no avisa nada", () => {
    const send = vi.fn();
    const s = createResizeScheduler({ fit: () => null, send, delayMs: 50 });
    s.schedule(); vi.advanceTimersByTime(50);
    const z = createResizeScheduler({ fit: () => ({ cols: 0, rows: 10 }), send, delayMs: 50 });
    z.schedule(); vi.advanceTimersByTime(50);
    expect(send).not.toHaveBeenCalled();
  });

  it("dispose cancela lo pendiente", () => {
    const fit = vi.fn(() => ({ cols: 100, rows: 30 }));
    const send = vi.fn();
    const s = createResizeScheduler({ fit, send, delayMs: 50 });
    s.schedule(); s.dispose(); vi.advanceTimersByTime(100);
    expect(fit).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});
