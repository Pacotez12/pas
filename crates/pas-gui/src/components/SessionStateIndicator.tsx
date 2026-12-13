import { CheckCircle, Circle, CircleNotch, HandPalm, PauseCircle, WarningCircle } from "@phosphor-icons/react";
import type { PresenceState, SessionInfo, SessionState } from "../api/pas";

export type StateIconName = "starting" | "running" | "waiting" | "done" | "failed" | "interrupted";
export interface SessionIndicatorSpec { icon: StateIconName | null; state: StateIconName | null; }

export function sessionHasWorked(session: Pick<SessionInfo, "state" | "created_at" | "state_changed_at" | "last_line" | "conversation_id">): boolean {
  if (session.state.state !== "idle") return true;
  return Boolean(session.conversation_id || session.last_line?.trim() || (typeof session.state_changed_at === "number" && session.state_changed_at > session.created_at * 1000));
}

export function sessionIndicatorSpec(
  state: SessionState | undefined,
  hasWorked = state?.state !== "idle",
  presence?: PresenceState,
): SessionIndicatorSpec {
  if (!state || !hasWorked) return { icon: null, state: null };
  if (presence === "working") return { icon: "running", state: "running" };
  if (presence === "blocked" || presence === "waiting") return { icon: "waiting", state: "waiting" };
  if (presence === "done") return { icon: "done", state: "done" };
  if (state.state === "starting") return { icon: "starting", state: "starting" };
  if (state.state === "running") return { icon: "running", state: "running" };
  if (state.state === "waiting") return { icon: "waiting", state: "waiting" };
  if (state.state === "exited") return state.code === 0 ? { icon: "done", state: "done" } : { icon: "failed", state: "failed" };
  if (state.state === "interrupted") return { icon: "interrupted", state: "interrupted" };
  return { icon: "done", state: "done" };
}

const ICONS = { starting: Circle, running: CircleNotch, waiting: HandPalm, done: CheckCircle, failed: WarningCircle, interrupted: PauseCircle } as const;

export function StateIcon({ state, presence, hasWorked, size = 16, className }: { state: SessionState | undefined; presence?: PresenceState; hasWorked?: boolean; size?: number; className?: string }) {
  const spec = sessionIndicatorSpec(state, hasWorked, presence);
  if (!spec.icon) return null;
  const Icon = ICONS[spec.icon];
  return <Icon data-testid="state-icon" data-state={spec.state ?? undefined} size={size} weight={spec.icon === "waiting" || spec.icon === "done" || spec.icon === "failed" ? "fill" : "regular"} className={`pas-state-icon is-${spec.icon}${className ? ` ${className}` : ""}`} aria-hidden="true" />;
}

export function SessionStateIndicator({
  session,
  state,
  hasWorked,
}: {
  session?: Pick<SessionInfo, "state" | "created_at" | "state_changed_at" | "last_line" | "conversation_id">;
  state?: SessionState;
  hasWorked?: boolean;
}) {
  return <StateIcon state={state ?? session?.state} hasWorked={hasWorked ?? (session ? sessionHasWorked(session) : undefined)} />;
}
