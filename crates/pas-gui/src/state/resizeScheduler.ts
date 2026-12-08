export interface ResizeSchedulerOptions {
  fit: () => { cols: number; rows: number } | null;
  send: (cols: number, rows: number) => void;
  delayMs: number;
}

export function createResizeScheduler({ fit, send, delayMs }: ResizeSchedulerOptions) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let lastSent: { cols: number; rows: number } | null = null;

  const flush = () => {
    timer = null;
    if (disposed) return;
    const size = fit();
    if (!size || size.cols <= 0 || size.rows <= 0) return;
    if (lastSent?.cols === size.cols && lastSent.rows === size.rows) return;
    lastSent = size;
    send(size.cols, size.rows);
  };

  return {
    schedule() {
      if (disposed) return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(flush, delayMs);
    },
    dispose() {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}
