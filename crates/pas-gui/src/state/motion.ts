type MotionWindow = Pick<Window, "matchMedia" | "document">;

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const REDUCED_MOTION_CLASS = "pas-reduced-motion";

export function flipDeltas(
  before: Map<string, number>,
  after: Map<string, number>,
): Map<string, number> {
  const deltas = new Map<string, number>();

  for (const [key, beforeValue] of before) {
    const afterValue = after.get(key);
    if (afterValue === undefined) continue;

    const delta = beforeValue - afterValue;
    if (delta !== 0) deltas.set(key, delta);
  }

  return deltas;
}

export function playFlip(
  el: HTMLElement,
  dy: number,
  opts?: { reduced?: boolean },
): Animation | null {
  if (opts?.reduced) return null;

  return el.animate(
    [{ transform: `translateY(${dy}px)` }, { transform: "none" }],
    { duration: 250, easing: "cubic-bezier(.32,.72,0,1)" },
  );
}

export function prefersReducedMotion(win: MotionWindow = window): boolean {
  return win.matchMedia(REDUCED_MOTION_QUERY).matches;
}

export function rollDirection(prev: number, next: number): "up" | "down" | null {
  if (next === prev) return null;
  return next > prev ? "up" : "down";
}

export function installReducedMotion(win: MotionWindow = window): () => void {
  const media = win.matchMedia(REDUCED_MOTION_QUERY);
  const root = win.document.documentElement;

  const update = (matches: boolean) => {
    root.classList.toggle(REDUCED_MOTION_CLASS, matches);
  };

  update(media.matches);
  const onChange = (event: MediaQueryListEvent) => update(event.matches);
  media.addEventListener("change", onChange);

  return () => media.removeEventListener("change", onChange);
}
