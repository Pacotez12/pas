import type {
  CheckpointChangeEffect,
  CheckpointRestorePlan,
} from "../api/pas";

export function describeEffect(effect: CheckpointChangeEffect): string {
  switch (effect) {
    case "revert":
      return "vuelve atrás";
    case "delete_new":
      return "se borra (era nuevo)";
    case "recreate":
      return "vuelve (se había borrado)";
  }
}

export function undoButtonLabel(
  plan: CheckpointRestorePlan,
  isRedo = false,
): string {
  const n = plan.changes.length;
  const word = n === 1 ? "archivo" : "archivos";
  const verb = isRedo ? "Rehacer" : "Deshacer";
  return `${verb} ${n} ${word}`;
}

export function hasManualEdits(plan: CheckpointRestorePlan): boolean {
  return plan.manual_edits.length > 0;
}

export function prependCheckpointNote(draft: string, note: string): string {
  const cleanNote = note.trim();
  if (!cleanNote) return draft;
  if (draft.startsWith(cleanNote)) return draft;
  if (!draft.trim()) return `${cleanNote}\n\n`;
  return `${cleanNote}\n\n${draft}`;
}
