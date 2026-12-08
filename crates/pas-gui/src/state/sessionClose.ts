import type { SessionState } from "../api/pas";

export function closeSessionNeedsConfirmation(state: SessionState): boolean {
  return state.state !== "interrupted" && state.state !== "exited";
}
