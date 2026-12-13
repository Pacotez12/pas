import { useEffect, useRef } from "react";
import { GitBranch } from "@phosphor-icons/react";
import type {
  AccountInfo,
  ExternalConversation,
  ProjectInfo,
  SessionInfo,
  WorktreeInfo,
} from "../api/pas";
import { es } from "../i18n/es";
import { buildAdoptDialogSummary } from "../state/overview";
import { AgentLogo } from "./AgentLogo";

export type AdoptDialogKeyAction = "close" | "confirm" | "ignore";

export function resolveAdoptDialogKey(input: {
  key: string;
  submitting: boolean;
  isCancelButton?: boolean;
}): AdoptDialogKeyAction {
  if (input.submitting) return "ignore";
  if (input.key === "Escape") return "close";
  if (input.key === "Enter" && !input.isCancelButton) return "confirm";
  return "ignore";
}

export interface AdoptConversationDialogProps {
  item: ExternalConversation | null;
  projectsById: ReadonlyMap<string, ProjectInfo>;
  accountsById: ReadonlyMap<string, AccountInfo>;
  sessions: readonly SessionInfo[];
  worktreesByProject?: ReadonlyMap<string, WorktreeInfo[]>;
  existingSessionId: string | null;
  submitting: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
  onGoToSession: (sessionId: string) => void;
}

export function AdoptConversationDialog({
  item,
  projectsById,
  accountsById,
  sessions,
  worktreesByProject,
  existingSessionId,
  submitting,
  error,
  onCancel,
  onConfirm,
  onGoToSession,
}: AdoptConversationDialogProps) {
  const primaryBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!item) return;
    primaryBtnRef.current?.focus();
  }, [item, existingSessionId]);

  useEffect(() => {
    if (!item) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const isCancelButton =
        event.target instanceof HTMLElement &&
        event.target.dataset.adoptAction === "cancel";
      const action = resolveAdoptDialogKey({
        key: event.key,
        submitting,
        isCancelButton,
      });
      if (action === "close") {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      } else if (action === "confirm") {
        event.preventDefault();
        event.stopPropagation();
        if (existingSessionId) {
          onGoToSession(existingSessionId);
        } else {
          onConfirm();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [item, submitting, existingSessionId, onCancel, onConfirm, onGoToSession]);

  if (!item) return null;

  const summary = buildAdoptDialogSummary({
    item,
    projectsById,
    accountsById,
    sessions,
    worktreesByProject,
  });
  const existingOwner = existingSessionId
    ? sessions.find((session) => session.id === existingSessionId) ?? null
    : null;

  return (
    <div
      className="pas-dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) {
          onCancel();
        }
      }}
    >
      <section
        className="pas-dialog-card pas-adopt-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="adopt-conv-title"
      >
        <div className="pas-adopt-header">
          <h4 id="adopt-conv-title">
            {existingSessionId ? es.adoptDialog.existingTitle : es.adoptDialog.title}
          </h4>
          {item.title && (
            <p className="pas-adopt-conv-title" title={item.title}>
              {item.title}
            </p>
          )}
        </div>

        {existingSessionId && (
          <div className="pas-wt-warn pas-adopt-existing" role="status">
            {es.adoptDialog.existingNotice(existingOwner?.title)}
          </div>
        )}

        <dl className="pas-adopt-meta">
          <div className="pas-adopt-row">
            <dt>{es.adoptDialog.agentLabel}</dt>
            <dd className="pas-adopt-agent">
              <AgentLogo agent={summary.agentLogo} size={14} />
              <span>{summary.agentLabel}</span>
            </dd>
          </div>
          <div className="pas-adopt-row">
            <dt>{es.adoptDialog.accountLabel}</dt>
            <dd className="pas-adopt-value" title={summary.accountName}>
              {summary.accountName}
            </dd>
          </div>
          <div className="pas-adopt-row">
            <dt>
              {summary.worktreeBranch
                ? es.adoptDialog.worktreeLabel
                : es.adoptDialog.folderLabel}
            </dt>
            <dd className="pas-adopt-folder" title={summary.folderFull || undefined}>
              {summary.worktreeBranch && (
                <span className="pas-adopt-wt">
                  <GitBranch size={12} aria-hidden="true" />
                  <span>{summary.worktreeBranch}</span>
                </span>
              )}
              <code className="pas-adopt-path">{summary.folderDisplay}</code>
            </dd>
          </div>
          <div className="pas-adopt-row">
            <dt>{es.adoptDialog.lastMessageLabel}</dt>
            <dd
              className={`pas-adopt-last-msg${summary.lastMessage ? "" : " is-empty"}`}
              title={summary.lastMessage ?? undefined}
            >
              {summary.lastMessage ?? es.adoptDialog.noLastMessage}
            </dd>
          </div>
        </dl>

        {error && (
          <p className="pas-field-error" role="alert">
            {error}
          </p>
        )}

        <div className="pas-dialog-actions pas-adopt-actions">
          <button
            type="button"
            className="pas-btn"
            data-adopt-action="cancel"
            disabled={submitting}
            onClick={onCancel}
          >
            {es.adoptDialog.cancel}
          </button>
          {existingSessionId ? (
            <button
              ref={primaryBtnRef}
              type="button"
              className="pas-btn is-primary"
              data-adopt-action="go-to-session"
              onClick={() => onGoToSession(existingSessionId)}
            >
              {es.adoptDialog.goToSession}
              <kbd>Enter</kbd>
            </button>
          ) : (
            <button
              ref={primaryBtnRef}
              type="button"
              className="pas-btn is-primary"
              data-adopt-action="confirm"
              disabled={submitting}
              onClick={onConfirm}
            >
              {submitting ? es.adoptDialog.confirming : es.adoptDialog.confirm}
              {!submitting && <kbd>Enter</kbd>}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
