const drafts = new Map<string, string>();
const listeners = new Map<string, Set<(next: string) => void>>();
const programmaticLoadAt = new Map<string, number>();
const PROGRAMMATIC_LOAD_GRACE_MS = 400;

export function getComposerDraft(sessionId: string): string {
  return drafts.get(sessionId) ?? "";
}

export function setComposerDraft(sessionId: string, text: string): void {
  if (text.length === 0) {
    drafts.delete(sessionId);
  } else {
    drafts.set(sessionId, text);
  }
}

export function markComposerProgrammaticLoad(sessionId: string): void {
  programmaticLoadAt.set(sessionId, Date.now());
}

export function markComposerUserEdit(sessionId: string): void {
  programmaticLoadAt.delete(sessionId);
}

export function isComposerSendBlocked(sessionId: string, now = Date.now()): boolean {
  const loadedAt = programmaticLoadAt.get(sessionId);
  if (loadedAt === undefined) return false;
  if (now - loadedAt < PROGRAMMATIC_LOAD_GRACE_MS) return true;
  programmaticLoadAt.delete(sessionId);
  return false;
}

export function appendToComposer(sessionId: string, text: string): string {
  const clean = text.trim();
  if (!clean) return getComposerDraft(sessionId);
  const current = getComposerDraft(sessionId);
  const next = current.trim().length > 0 ? `${current}\n\n${clean}` : clean;
  setComposerDraft(sessionId, next);
  markComposerProgrammaticLoad(sessionId);
  const subs = listeners.get(sessionId);
  if (subs) {
    for (const cb of subs) cb(next);
  }
  return next;
}

export function subscribeComposer(
  sessionId: string,
  cb: (next: string) => void,
): () => void {
  let set = listeners.get(sessionId);
  if (!set) {
    set = new Set();
    listeners.set(sessionId, set);
  }
  set.add(cb);
  return () => {
    set?.delete(cb);
    if (set && set.size === 0) listeners.delete(sessionId);
  };
}
