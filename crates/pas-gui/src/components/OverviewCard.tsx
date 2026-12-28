import {
  ArrowCounterClockwise,
  ArrowRight,
  ChatCircle,
  TerminalWindow,
} from "@phosphor-icons/react";
import type { PermissionChoice } from "../api/pas";
import { es } from "../i18n/es";
import type { OverviewCard as OverviewCardModel } from "../state/overview";
import { formatCountdown } from "../state/sidebar";
import { AgentLogo } from "./AgentLogo";
import { SessionStateIndicator, StateIcon } from "./SessionStateIndicator";

interface OverviewCardProps {
  card: OverviewCardModel;
  showStateDot?: boolean;
  onOpen: (sessionId: string) => void;
  onPermission: (
    sessionId: string,
    requestId: string,
    choice: PermissionChoice,
  ) => void;
  onReopen: (sessionId: string) => void;
  onAnswerInInbox?: (sessionId: string) => void;
}

export function OverviewCard({
  card,
  showStateDot = false,
  onOpen,
  onPermission,
  onReopen,
  onAnswerInInbox,
}: OverviewCardProps) {
  const isNeed = card.session.state.state === "waiting";
  const isInterrupted = card.session.state.state === "interrupted";
  const isErr = Boolean(card.error);
  const autoClose = card.session.auto_close;
  const countdownText =
    autoClose && !autoClose.kept && autoClose.closes_at
      ? `Se cierra en ${formatCountdown(autoClose.closes_at, Date.now())}`
      : null;
  const sublineText = countdownText
    ? card.subline
      ? `${card.subline} · ${countdownText}`
      : countdownText
    : card.subline;

  return (
    <div
      role="button"
      tabIndex={0}
      className={`pas-ov-card${isNeed ? " is-need" : ""}`}
      data-session-id={card.sessionId}
      onClick={() => onOpen(card.sessionId)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(card.sessionId);
        }
      }}
    >
      <div className="pas-ov-card-h">
        {isErr ? <StateIcon state={{ state: "exited", code: 1 }} hasWorked /> : showStateDot ? <SessionStateIndicator session={card.session} /> : null}
        {!isErr && card.agent && (
          <span className="pas-ov-av">
            <AgentLogo agent={card.agent} size={16} />
          </span>
        )}
        <span className="pas-ov-tt" title={card.rawTitle}>
          {card.title}
        </span>
        <span className="pas-ov-tm">{card.timeLabel}</span>
      </div>

      <div className="pas-ov-sub" title={sublineText}>
        <span>{sublineText}</span>
        {card.session.scheduled_at && <span>Programado {new Date(card.session.scheduled_at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>}
        {isNeed && (
          <span className="pas-ov-mode">
            {card.isChat ? (
              <ChatCircle size={12} />
            ) : (
              <TerminalWindow size={12} />
            )}
            <span>{card.isChat ? "chat" : "terminal"}</span>
          </span>
        )}
      </div>

      {card.error ? (
        <>
          {card.error.line && (
            <div className="pas-ov-say is-err">{card.error.line}</div>
          )}
          <div className="pas-ov-acts" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="pas-ov-btn"
              onClick={() => onReopen(card.sessionId)}
            >
              <ArrowCounterClockwise size={16} />
              <span>Reabrir</span>
            </button>
            <button
              type="button"
              className="pas-ov-btn is-ghost"
              onClick={() => onOpen(card.sessionId)}
            >
              <span>Ver salida</span>
            </button>
          </div>
        </>
      ) : isInterrupted ? (
        <div className="pas-ov-acts" onClick={(e) => e.stopPropagation()}>
          <button type="button" className="pas-ov-btn is-primary" onClick={() => onReopen(card.sessionId)}>
            <ArrowCounterClockwise size={16} /><span>Abrir de nuevo</span>
          </button>
          <button type="button" className="pas-ov-btn is-ghost" onClick={() => onOpen(card.sessionId)}>Cerrar</button>
        </div>
      ) : card.summary.kind === "permission" ? (
        <>
          <div className="pas-ov-say">{card.summary.title}</div>
          {card.summary.command && (
            <code className="pas-ov-code">{card.summary.command}</code>
          )}
          <div className="pas-ov-acts" onClick={(e) => e.stopPropagation()}>
            {onAnswerInInbox ? (
              <button
                type="button"
                className="pas-ov-btn is-primary"
                data-testid="overview-answer-in-inbox"
                onClick={() => onAnswerInInbox(card.sessionId)}
              >
                {es.inbox.answerInInbox}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="pas-ov-btn is-primary"
                  onClick={() =>
                    onPermission(card.sessionId, card.summary.kind === "permission" ? card.summary.requestId : "", "allow")
                  }
                >
                  Permitir una vez
                </button>
                <button
                  type="button"
                  className="pas-ov-btn"
                  onClick={() =>
                    onPermission(card.sessionId, card.summary.kind === "permission" ? card.summary.requestId : "", "allow_session")
                  }
                >
                  En esta sesión
                </button>
                <button
                  type="button"
                  className="pas-ov-btn"
                  onClick={() =>
                    onPermission(card.sessionId, card.summary.kind === "permission" ? card.summary.requestId : "", "deny")
                  }
                >
                  Rechazar
                </button>
                <button
                  type="button"
                  className="pas-ov-btn is-ghost"
                  onClick={() => onOpen(card.sessionId)}
                >
                  Abrir
                </button>
              </>
            )}
          </div>
        </>
      ) : card.summary.kind === "ask" ? (
        <>
          <div className="pas-ov-say">{card.summary.text}</div>
          <div className="pas-ov-acts" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="pas-ov-btn"
              onClick={() => onOpen(card.sessionId)}
            >
              <ArrowRight size={16} />
              <span>Abrir para responder</span>
            </button>
          </div>
        </>
      ) : card.summary.kind === "activity" ? (
        <>
          <div className="pas-ov-say">
            <span
              className="pas-st-spin"
              style={{ verticalAlign: "-1px", marginRight: 6 }}
              aria-hidden="true"
            />
            <span>{card.summary.text}</span>
          </div>
          {card.summary.todos && (
            <div className="pas-ov-bar">
              <i
                style={{
                  width: `${Math.round(
                    (card.summary.todos.done / card.summary.todos.total) * 100,
                  )}%`,
                }}
              />
            </div>
          )}
          {(card.summary.todos || card.summary.files) && (
            <div className="pas-ov-sub">
              {card.summary.todos && (
                <span>
                  {es.chat.todosTitle} {es.chat.todosProgress(card.summary.todos.done, card.summary.todos.total)}
                </span>
              )}
              {card.summary.todos && card.summary.files && <span>·</span>}
              {card.summary.files && (
                <span>
                  {card.summary.files.files}{" "}
                  {card.summary.files.files === 1 ? "archivo" : "archivos"}{" "}
                  <span style={{ color: "var(--ok)" }}>
                    +{card.summary.files.added}
                  </span>{" "}
                  <span style={{ color: "var(--err)" }}>
                    −{card.summary.files.removed}
                  </span>
                </span>
              )}
            </div>
          )}
        </>
      ) : card.summary.kind === "line" ? (
        card.summary.text ? (
          <div className="pas-ov-say is-mono">{card.summary.text}</div>
        ) : null
      ) : card.summary.text ? (
        <div className="pas-ov-say">{card.summary.text}</div>
      ) : null}
    </div>
  );
}
