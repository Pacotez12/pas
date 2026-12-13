import { useEffect, useRef, useState } from "react";
import { CaretDown, CloudArrowDown, FolderSimple, GitBranch, LockKey, MagnifyingGlass } from "@phosphor-icons/react";
import type {
  ProjectInfo,
  AccountInfo,
  QuickInfo,
  SessionInfo,
  SessionState,
  WorktreeInfo,
  WorktreeListItem,
  WorktreeBranch,
} from "../api/pas";
import { es } from "../i18n/es";
import {
  formatLossDetails,
  getWorktreeTableActions,
  getWorktreeTableStatusBadge,
} from "../state/worktree";
import { filterOpenWorktreeBranches, openWorktreeBranchHint } from "../state/worktree-open";
import { AgentLogo } from "./AgentLogo";

interface OpenWorktreeDialogProps {
  project: ProjectInfo | null;
  branches: WorktreeBranch[];
  loading: boolean;
  error: string | null;
  submitting: boolean;
  onRetry: () => void;
  onClose: () => void;
  onOpen: (branch: WorktreeBranch, accountId: string) => Promise<void>;
  destination?: string | null;
  accounts: AccountInfo[];
  worktreesRoot?: string | null;
}

export function OpenWorktreeDialog({ project, branches, loading, error, submitting, onRetry, onClose, onOpen, destination, accounts, worktreesRoot }: OpenWorktreeDialogProps) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [accountId, setAccountId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!project) return; setQuery(""); setSelected(0); const remembered = globalThis.localStorage?.getItem(`pas.worktree-open-account.${project.id}`); setAccountId(remembered && accounts.some((account) => account.id === remembered) ? remembered : accounts[0]?.id ?? null); inputRef.current?.focus(); }, [project, accounts]);
  useEffect(() => {
    if (!project) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); onClose(); }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault(); const delta = event.key === "ArrowDown" ? 1 : -1;
        setSelected((value) => Math.max(0, Math.min(filtered.length - 1, value + delta)));
      }
      if (event.key === "Enter" && filtered[selected] && !filtered[selected].current && accountId) { event.preventDefault(); void onOpen(filtered[selected], accountId); }
    };
    window.addEventListener("keydown", onKey, true); return () => window.removeEventListener("keydown", onKey, true);
  });
  if (!project) return null;
  const filtered = filterOpenWorktreeBranches(branches, query);
  const local = filtered.filter((branch) => !branch.remote);
  const remote = filtered.filter((branch) => branch.remote);
  const selectedBranch = filtered[selected];
  const hint = selectedBranch ? openWorktreeBranchHint(selectedBranch) : "";
  const selectedDestination = selectedBranch && worktreesRoot ? `${worktreesRoot}/${selectedBranch.name.replace(/[\\/]/g, "-")}` : destination ?? "";
  const age = (timestamp: number | null) => {
    if (!timestamp) return "";
    const hours = Math.max(0, Math.floor((Date.now() / 1000 - timestamp) / 3600));
    return hours < 1 ? es.worktreeOpen.ageLessHour : es.worktreeOpen.ageHours(hours);
  };
  const [dialogTitle, dialogProject] = es.worktreeOpen.title(project.name).split(" · ");
  const selectedAccount = accounts.find((account) => account.id === accountId);
  return <div className="pas-dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="open-wt-title">
    <div className="pas-dialog-card is-worktrees">
      <div className="pas-wt-open-header"><div className="pas-dialog-title"><GitBranch size={15} /><h4 id="open-wt-title"><span>{dialogTitle}</span><span className="pas-wt-open-project">· {dialogProject}</span></h4></div><button type="button" className="pas-wt-open-close" onClick={onClose} aria-label="Cerrar">×</button></div>
      <p className="pas-wt-dialog-note">{es.worktreeOpen.subtitle}</p>
      <label className="pas-wt-branch-search"><MagnifyingGlass size={14} /><input ref={inputRef} value={query} onChange={(event) => { setQuery(event.target.value); setSelected(0); }} placeholder={es.worktreeOpen.search} aria-label={es.worktreeOpen.search} /></label>
      {loading && <p className="pas-wt-empty">{es.worktreeOpen.loading}</p>}
      {error && <div className="pas-wt-warn">{error} <button type="button" className="pas-link-btn" onClick={onRetry}>{es.worktreeOpen.retry}</button></div>}
      {!loading && filtered.length === 0 && <p className="pas-wt-empty">{es.worktreeOpen.noBranches}</p>}
      <div className="pas-wt-open-list">
        {([ [es.worktreeOpen.locals, local], [es.worktreeOpen.remotes(remote[0]?.remote ?? "origin"), remote] ] as const).map(([title, rows]) => <section key={title}><div className="pas-wt-open-heading">{title}</div>{rows.map((branch) => {
          const index = filtered.indexOf(branch); const branchHint = openWorktreeBranchHint(branch);
          return <button key={`${branch.remote ?? "local"}:${branch.name}`} type="button" className={`pas-wt-open-row${selected === index ? " is-selected" : ""}${branch.current ? " is-disabled" : ""}`} disabled={branch.current || submitting || !accountId} onMouseEnter={() => setSelected(index)} onClick={() => accountId && void onOpen(branch, accountId)}>
            {branch.current ? <LockKey size={14} /> : branch.remote ? <CloudArrowDown size={14} /> : <GitBranch size={14} />}<code>{branch.name}</code><span className="pas-wt-open-hint">{branch.current || branch.worktree_path ? branchHint : age(branch.last_commit_at)}</span>
          </button>;
        })}</section>)}
      </div>
      {selectedBranch?.remote && <p className="pas-wt-dialog-note">{hint}</p>}
      <div className="pas-wt-open-footer">
        <div className="pas-wt-open-destination"><FolderSimple size={13} aria-hidden="true" /><span>{es.worktreeOpen.destination("").replace(/\s+$/, "")}</span><code title={selectedDestination}>{selectedDestination}</code></div>
        <div className="pas-wt-open-footer-row"><label className="pas-wt-open-account-label">{es.worktreeOpen.openWith}</label><span className="pas-wt-open-account"><span className="pas-wt-open-account-logo"><AgentLogo agent={selectedAccount?.agent === "agy" ? "antigravity" : selectedAccount?.agent ?? "claude"} size={14} /></span><select className="pas-wt-open-account-select" value={accountId ?? ""} onChange={(event) => { setAccountId(event.target.value); globalThis.localStorage?.setItem(`pas.worktree-open-account.${project.id}`, event.target.value); }} aria-label={es.worktreeOpen.openWith}>{accounts.map((account) => <option key={account.id} value={account.id}>{account.agent} · {account.name}</option>)}</select><CaretDown className="pas-wt-open-account-caret" size={11} aria-hidden="true" /></span><span className="pas-wt-open-footer-spacer" /><button type="button" className="pas-btn" onClick={onClose}>{es.worktreeOpen.cancel}</button><button type="button" className="pas-btn is-primary" disabled={!selectedBranch || selectedBranch.current || submitting || !accountId} onClick={() => selectedBranch && accountId && void onOpen(selectedBranch, accountId)}>{es.worktreeOpen.open}<kbd>Enter</kbd></button></div>
      </div>
    </div>
  </div>;
}

function sessionStateShort(state: SessionState): string {
  if (state.state === "running") return es.sessionState.running;
  if (state.state === "waiting") return es.sessionState.waiting;
  if (state.state === "idle") return es.sessionState.idle;
  return "terminó";
}

interface WorktreeRemoveConfirmDialogProps {
  item: WorktreeListItem | null;
  quickItems: QuickInfo[];
  submitting: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}

export function WorktreeRemoveConfirmDialog({
  item,
  quickItems,
  submitting,
  error,
  onCancel,
  onConfirm,
}: WorktreeRemoveConfirmDialogProps) {
  const visibleItem = item;
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    setConfirmed(false);
  }, [item?.id, item]);

  useEffect(() => {
    if (!item) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [item, submitting, onCancel]);

  if (!visibleItem) return null;

  const details = formatLossDetails(visibleItem.base, visibleItem.status);

  return (
    <div
      className="pas-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="wt-confirm-remove-title"
      data-dialog="worktree-confirm-remove"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onCancel();
      }}
    >
      <div className="pas-dialog-card is-worktree-confirm">
        <h4 id="wt-confirm-remove-title">
          {es.worktrees.confirmRemoveTitle(visibleItem.branch)}
        </h4>

        <div className="pas-wt-danger">
          <div>{es.worktrees.confirmRemoveIntro}</div>
          <div className="pas-wt-files">
            {details.uncommittedLabel && (
              <>
                <div>{details.uncommittedLabel}</div>
                {details.uncommittedFiles.map((file, idx) => (
                  <div key={`${file}-${idx}`} className="pas-wt-file-line">
                    {file}
                  </div>
                ))}
              </>
            )}
            {details.unmergedLabel && <div>{details.unmergedLabel}</div>}
            {quickItems.map((quick) => (
              <div key={quick.session_id}>
                Su terminal rápida tiene un proceso corriendo{quick.child_cmd ? `: ${quick.child_cmd}` : ""}. Se va a cerrar junto con el worktree.
              </div>
            ))}
          </div>
        </div>

        {(details.uncommittedLabel || details.unmergedLabel) && <label className="pas-check" htmlFor="wt-confirm-loss">
          <input
            id="wt-confirm-loss"
            type="checkbox"
            checked={confirmed}
            disabled={submitting}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          <span>{es.worktrees.confirmRemoveCheckbox}</span>
        </label>}

        {error && <p className="pas-field-error">{error}</p>}

        <div className="pas-dialog-actions">
          <button
            type="button"
            className="pas-btn"
            disabled={submitting}
            onClick={onCancel}
          >
            {es.worktrees.confirmRemoveCancel}
          </button>
          <button
            type="button"
            className="pas-btn is-danger"
            disabled={((details.uncommittedLabel || details.unmergedLabel) ? !confirmed : quickItems.length === 0) || submitting}
            onClick={() => {
              if (!confirmed) return;
              void onConfirm();
            }}
          >
            {submitting
              ? es.worktrees.removing
              : quickItems.length > 0 && !details.uncommittedLabel && !details.unmergedLabel
                ? "Cerrar y borrar"
                : es.worktrees.confirmRemoveSubmit}
          </button>
        </div>
      </div>
    </div>
  );
}

interface WorktreeMergeErrorDialogProps {
  target: { worktree: WorktreeInfo; message: string } | null;
  onClose: () => void;
  onOpenSessionInWorktree: (worktree: WorktreeInfo) => void;
}

export function WorktreeMergeErrorDialog({
  target,
  onClose,
  onOpenSessionInWorktree,
}: WorktreeMergeErrorDialogProps) {
  const visibleTarget = target;
  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [target, onClose]);

  if (!visibleTarget) return null;

  const isConflict = visibleTarget.message.toLowerCase().includes("conflict");

  return (
    <div
      className="pas-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="wt-merge-error-title"
      data-dialog="worktree-merge-error"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="pas-dialog-card is-worktree-confirm">
        <h4 id="wt-merge-error-title">
          {es.worktrees.mergeErrorTitle(visibleTarget.worktree.branch)}
        </h4>

        <div className="pas-wt-warn">{visibleTarget.message}</div>

        <p className="pas-wt-dialog-note">
          {isConflict
            ? es.worktrees.mergeErrorConflictHint(visibleTarget.worktree.base)
            : es.worktrees.mergeErrorGenericHint}
        </p>

        <div className="pas-dialog-actions">
          <button
            type="button"
            className="pas-btn"
            onClick={() => onOpenSessionInWorktree(visibleTarget.worktree)}
          >
            {es.worktrees.mergeErrorOpenWorktree}
          </button>
          <button
            type="button"
            className="pas-btn is-primary"
            onClick={onClose}
          >
            {es.worktrees.mergeErrorUnderstood}
          </button>
        </div>
      </div>
    </div>
  );
}

interface WorktreesDialogProps {
  project: ProjectInfo | null;
  items: WorktreeListItem[];
  loading: boolean;
  busyId: string | null;
  sessionsById: Map<string, SessionInfo>;
  suppressed?: boolean;
  onClose: () => void;
  onGoToSession: (sessionId: string) => void;
  onOpenSession: (item: WorktreeListItem) => void;
  onMerge: (item: WorktreeListItem) => Promise<void>;
  onRemove: (item: WorktreeListItem) => Promise<void>;
}

export function WorktreesDialog({
  project,
  items,
  loading,
  busyId,
  sessionsById,
  suppressed = false,
  onClose,
  onGoToSession,
  onOpenSession,
  onMerge,
  onRemove,
}: WorktreesDialogProps) {
  const visibleProject = project;
  useEffect(() => {
    if (!project || suppressed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [project, suppressed, onClose]);

  if (!visibleProject) return null;

  return (
    <div
      className="pas-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="wt-table-title"
      data-dialog="worktrees-list"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !suppressed) onClose();
      }}
    >
      <div className="pas-dialog-card is-worktrees">
        <h4 id="wt-table-title">{es.worktrees.tableTitle(visibleProject.name)}</h4>

        {loading && items.length === 0 ? (
          <p className="pas-wt-empty">{es.worktrees.tableLoading}</p>
        ) : items.length === 0 ? (
          <p className="pas-wt-empty">{es.worktrees.tableEmpty}</p>
        ) : (
          <div className="pas-wt-table-wrap">
            <table className="pas-wt-tbl">
              <thead>
                <tr>
                  <th>{es.worktrees.colBranch}</th>
                  <th>{es.worktrees.colStatus}</th>
                  <th>{es.worktrees.colSession}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const session = item.session_id
                    ? sessionsById.get(item.session_id)
                    : undefined;
                  const badge = getWorktreeTableStatusBadge(item);
                  const actions = getWorktreeTableActions(item, session);
                  const isBusy = busyId === item.id;
                  const sessionText = session
                    ? `${session.title} (${sessionStateShort(session.state)})`
                    : es.worktrees.noSession;

                  return (
                    <tr key={item.id} data-worktree-branch={item.branch}>
                      <td>
                        <span className="pas-br">
                          <GitBranch size={12} />
                          <span>{item.branch}</span>
                        </span>
                      </td>
                      <td>
                        <span
                          className={`pas-wt-tag${
                            badge.tone === "ok"
                              ? " is-ok"
                              : badge.tone === "warn"
                                ? " is-warn"
                                : ""
                          }`}
                        >
                          {badge.label}
                        </span>
                      </td>
                      <td className="pas-wt-session-cell">{sessionText}</td>
                      <td className="pas-wt-actions-cell">
                        <div className="pas-wt-row-actions">
                          {actions.showGoToSession && session && (
                            <button
                              type="button"
                              className="pas-btn pas-btn-sm"
                              onClick={() => onGoToSession(session.id)}
                            >
                              {es.worktrees.goToSession}
                            </button>
                          )}
                          {actions.showOpenSession && (
                            <button
                              type="button"
                              className="pas-btn pas-btn-sm"
                              disabled={isBusy}
                              onClick={() => onOpenSession(item)}
                            >
                              {es.worktrees.openSession}
                            </button>
                          )}
                          {actions.showRemove && (
                            <button
                              type="button"
                              className="pas-btn pas-btn-sm"
                              disabled={isBusy}
                              onClick={() => void onRemove(item)}
                            >
                              {es.worktrees.remove}
                            </button>
                          )}
                          {actions.showMerge && (
                            <button
                              type="button"
                              className="pas-btn pas-btn-sm is-primary"
                              disabled={isBusy}
                              onClick={() => void onMerge(item)}
                            >
                              {es.worktrees.merge}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="pas-dialog-actions">
          <button
            type="button"
            className="pas-btn is-primary"
            onClick={onClose}
          >
            {es.worktrees.close}
          </button>
        </div>
      </div>
    </div>
  );
}
