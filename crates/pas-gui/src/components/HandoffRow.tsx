import { ArrowUpRight } from "@phosphor-icons/react";
import type { AccountInfo, SessionInfo } from "../api/pas";
import { es } from "../i18n/es";
import type { ChatItem } from "../state/chat";
import {
  describeHandoffState,
  formatHandoffTime,
  resolveHandoffAgent,
  resolveHandoffPrompt,
} from "../state/handoffs";
import { AgentLogo } from "./AgentLogo";

export interface HandoffRowProps {
  session: SessionInfo;
  account: AccountInfo | undefined;
  childChatItems?: readonly ChatItem[];
  nowMs: number;
  onOpen: (sessionId: string) => void;
}

export function HandoffRow({
  session,
  account,
  childChatItems,
  nowMs,
  onOpen,
}: HandoffRowProps) {
  const agent = resolveHandoffAgent(session, account);
  const prompt = resolveHandoffPrompt(session, childChatItems);
  const stateDesc = describeHandoffState(session, nowMs);
  const timeText = formatHandoffTime(session.created_at);

  return (
    <div
      className="pas-handoff-row"
      data-testid="handoff-row"
      data-session-id={session.id}
    >
      <div className="pas-handoff-logo" aria-hidden="true">
        <AgentLogo agent={agent.logo} size={18} />
      </div>

      <div className="pas-handoff-head">
        <b className="pas-handoff-agent">{es.chat.handoff.transferredTo(agent.label)}</b>
        {account && (
          <span className="pas-handoff-account">{" · "}{account.name}</span>
        )}
      </div>

      <div className={`pas-handoff-state is-${stateDesc.kind}`}>
        {stateDesc.kind === "running" ? (
          <span className="pas-handoff-spin" aria-hidden="true" />
        ) : stateDesc.kind === "waiting" ? (
          <span className="pas-handoff-dot is-need" aria-hidden="true" />
        ) : stateDesc.kind === "done" ? (
          <span className="pas-handoff-dot is-ok" aria-hidden="true" />
        ) : stateDesc.kind === "error" ? (
          <span className="pas-handoff-dot is-err" aria-hidden="true" />
        ) : (
          <span className="pas-handoff-dot is-interrupted" aria-hidden="true" />
        )}
        <span>{stateDesc.label}</span>
      </div>

      <button
        type="button"
        className="pas-handoff-open"
        onClick={(e) => {
          e.stopPropagation();
          onOpen(session.id);
        }}
      >
        <ArrowUpRight size={14} aria-hidden="true" />
        <span>{es.chat.handoff.open}</span>
      </button>

      {prompt && (
        <div className="pas-handoff-quote" title={prompt.raw}>
          <span>{prompt.formatted}</span>
        </div>
      )}

      <div className="pas-handoff-time">{timeText}</div>
    </div>
  );
}
