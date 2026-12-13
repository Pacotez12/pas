import { useCallback, useEffect, useRef, useState } from "react";
import {
  CaretDown,
  CircleNotch,
  FolderSimple,
  LockKey,
  MagnifyingGlass,
} from "@phosphor-icons/react";
import {
  api,
  type GhAccount,
  type GhRepo,
  type ProjectInfo,
  type RepoFolderState,
} from "../api/pas";
import { es } from "../i18n/es";
import {
  extractExistingOrigin,
  filterGhRepos,
  formatGhRepoRelativeTime,
  handleAssociateRepoKey,
  isOriginExistsError,
  shortenHomePath,
} from "../state/associateRepo";

export function GithubMark({ size = 15 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

export interface AssociateRepoDialogViewProps {
  project: ProjectInfo;
  accounts: GhAccount[];
  selectedAccount: string | null;
  onSelectAccount: (account: string) => void;
  accountsLoading: boolean;
  accountsError: string | null;
  repos: GhRepo[];
  reposLoading: boolean;
  reposError: string | null;
  query: string;
  onChangeQuery: (query: string) => void;
  selectedIndex: number;
  onSelectIndex: (index: number) => void;
  folderState: RepoFolderState;
  existingOrigin: string | null;
  pendingReplaceConfirm: boolean;
  submitting: boolean;
  submitError: string | null;
  inspectBlocked?: boolean;
  onClose: () => void;
  onSubmit: () => void;
  onConfirmReplaceOrigin: () => void;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  selectRef?: React.RefObject<HTMLSelectElement | null>;
  nowMs?: number;
}

export function AssociateRepoDialogView({
  project,
  accounts,
  selectedAccount,
  onSelectAccount,
  accountsLoading,
  accountsError,
  repos,
  reposLoading,
  reposError,
  query,
  onChangeQuery,
  selectedIndex,
  onSelectIndex,
  folderState,
  existingOrigin,
  pendingReplaceConfirm,
  submitting,
  submitError,
  inspectBlocked = false,
  onClose,
  onSubmit,
  onConfirmReplaceOrigin,
  inputRef,
  selectRef,
  nowMs,
}: AssociateRepoDialogViewProps) {
  const filtered = filterGhRepos(repos, query);
  const clampedIndex =
    filtered.length > 0 ? Math.min(selectedIndex, filtered.length - 1) : 0;
  const selectedRepo = filtered[clampedIndex] ?? null;
  const [titleHead, titleProject] = es.associateRepo
    .title(project.name)
    .split(" · ");

  const hasAccounts = accounts.length > 0 && !accountsError;
  const isEmptyFolder = folderState === "empty";
  const canPrimarySubmit = Boolean(
    hasAccounts && selectedRepo && !submitting && !inspectBlocked,
  );

  const primaryLabel = submitting
    ? pendingReplaceConfirm
      ? es.associateRepo.replacing
      : isEmptyFolder
        ? es.associateRepo.cloning
        : es.associateRepo.connecting
    : pendingReplaceConfirm
      ? es.associateRepo.confirmOriginAction
      : isEmptyFolder
        ? es.associateRepo.cloneHere
        : es.associateRepo.connect;

  return (
    <div
      className="pas-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="associate-repo-title"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
    >
      <div className="pas-dialog-card is-worktrees pas-assoc-card">
        <div className="pas-wt-open-header">
          <div className="pas-dialog-title">
            <GithubMark size={15} />
            <h4 id="associate-repo-title">
              <span>{titleHead}</span>
              <span className="pas-wt-open-project">· {titleProject}</span>
            </h4>
          </div>
          <button
            type="button"
            className="pas-wt-open-close"
            disabled={submitting}
            onClick={onClose}
            aria-label="Cerrar"
          >
            ×
          </button>
        </div>

        <p className="pas-wt-dialog-note">{es.associateRepo.subtitle}</p>

        <div className="pas-assoc-account-row">
          <label className="pas-assoc-lbl" htmlFor="assoc-account-select">
            {es.associateRepo.accountLabel}
          </label>
          <span className="pas-wt-open-account pas-assoc-account">
            <GithubMark size={13} />
            <select
              id="assoc-account-select"
              ref={selectRef}
              className="pas-wt-open-account-select"
              value={selectedAccount ?? ""}
              disabled={accountsLoading || accounts.length === 0 || submitting}
              onChange={(event) => onSelectAccount(event.target.value)}
              aria-label={es.associateRepo.accountLabel}
            >
              {accounts.length === 0 ? (
                <option value="">
                  {accountsLoading ? es.associateRepo.loadingAccounts : "—"}
                </option>
              ) : (
                accounts.map((acc) => (
                  <option key={`${acc.host}:${acc.login}`} value={acc.login}>
                    {acc.login}
                  </option>
                ))
              )}
            </select>
            <CaretDown
              className="pas-wt-open-account-caret"
              size={11}
              aria-hidden="true"
            />
          </span>
          <span className="pas-assoc-help">
            {es.associateRepo.accountHelpPrefix}{" "}
            <code>{es.associateRepo.accountHelpCode}</code>
          </span>
        </div>

        {accountsError ? (
          <div className="pas-wt-warn" role="alert">
            {accountsError}
          </div>
        ) : (
          <>
            <label className="pas-wt-branch-search">
              <MagnifyingGlass size={14} aria-hidden="true" />
              <input
                ref={inputRef}
                value={query}
                disabled={submitting || accountsLoading}
                onChange={(event) => {
                  onChangeQuery(event.target.value);
                  onSelectIndex(0);
                }}
                placeholder={es.associateRepo.searchPlaceholder}
                aria-label={es.associateRepo.searchPlaceholder}
              />
            </label>

            {reposLoading && (
              <p className="pas-wt-empty">{es.associateRepo.loadingRepos}</p>
            )}
            {reposError && (
              <div className="pas-wt-warn" role="alert">
                {reposError}
              </div>
            )}
            {!reposLoading && !reposError && filtered.length === 0 && (
              <p className="pas-wt-empty">
                {repos.length === 0
                  ? es.associateRepo.emptyRepos
                  : es.associateRepo.noMatches}
              </p>
            )}

            {!reposLoading && !reposError && filtered.length > 0 && (
              <div className="pas-wt-open-list" role="listbox" aria-label={es.associateRepo.recentHeading}>
                <div className="pas-wt-open-heading">
                  {es.associateRepo.recentHeading}
                </div>
                {filtered.map((repo, index) => {
                  const isSelected = clampedIndex === index;
                  const rel = formatGhRepoRelativeTime(repo.pushed_at, nowMs);
                  return (
                    <button
                      key={repo.name_with_owner}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      disabled={submitting}
                      className={`pas-wt-open-row pas-assoc-row${isSelected ? " is-selected" : ""}`}
                      onMouseEnter={() => onSelectIndex(index)}
                      onClick={() => {
                        onSelectIndex(index);
                        if (!submitting) {
                          if (pendingReplaceConfirm) onConfirmReplaceOrigin();
                          else onSubmit();
                        }
                      }}
                    >
                      {repo.is_private && (
                        <LockKey
                          size={13}
                          className="pas-assoc-lock"
                          aria-hidden="true"
                        />
                      )}
                      <code>{repo.name_with_owner}</code>
                      <span className="pas-assoc-desc">
                        {repo.description.trim()
                          ? repo.description
                          : es.associateRepo.emptyDescription}
                      </span>
                      {repo.is_private && (
                        <span className="pas-assoc-priv">
                          {es.associateRepo.privateLabel}
                        </span>
                      )}
                      {rel && <span className="pas-assoc-time">{rel}</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}

        <div className="pas-wt-open-footer">
          {isEmptyFolder ? (
            <div className="pas-wt-open-destination">
              <FolderSimple size={13} aria-hidden="true" />
              <span>{es.associateRepo.footerEmptyPrefix}</span>
              <code title={project.path}>{shortenHomePath(project.path)}</code>
            </div>
          ) : (
            <>
              <div className="pas-wt-open-destination">
                <FolderSimple size={13} aria-hidden="true" />
                <span className="pas-assoc-dest-copy">
                  {es.associateRepo.footerHasFilesBefore}{" "}
                  <code>origin</code> {es.associateRepo.footerHasFilesAfter}
                </span>
              </div>
              <div className="pas-assoc-note">
                {es.associateRepo.footerHasFilesNoteBefore}{" "}
                <code>git init</code>
                {es.associateRepo.footerHasFilesNoteMid}{" "}
                <code>origin</code> {es.associateRepo.footerHasFilesNoteAfter}
              </div>
            </>
          )}

          {pendingReplaceConfirm && existingOrigin && selectedRepo && (
            <div className="pas-wt-warn" role="alert">
              {es.associateRepo.confirmOriginBefore} <code>origin</code>{" "}
              {es.associateRepo.confirmOriginMid}
              <code>{existingOrigin}</code>
              {es.associateRepo.confirmOriginBetween}{" "}
              <code>{selectedRepo.name_with_owner}</code>
              {es.associateRepo.confirmOriginAfter}
            </div>
          )}

          {submitError && (
            <p className="pas-field-error" role="alert">
              {submitError}
            </p>
          )}

          <div className="pas-dialog-actions">
            <button
              type="button"
              className="pas-btn"
              disabled={submitting}
              onClick={onClose}
            >
              {es.associateRepo.cancel}
            </button>
            <button
              type="button"
              className="pas-btn is-primary"
              disabled={!canPrimarySubmit}
              onClick={
                pendingReplaceConfirm ? onConfirmReplaceOrigin : onSubmit
              }
            >
              {submitting && (
                <CircleNotch
                  size={14}
                  className="pas-assoc-spin"
                  aria-hidden="true"
                />
              )}
              <span>{primaryLabel}</span>
              {!submitting && <kbd>Enter</kbd>}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface AssociateRepoDialogProps {
  project: ProjectInfo | null;
  onClose: () => void;
  onAssociated: () => Promise<void>;
}

export function AssociateRepoDialog({
  project,
  onClose,
  onAssociated,
}: AssociateRepoDialogProps) {
  const [accounts, setAccounts] = useState<GhAccount[]>([]);
  const [selectedAccount, setSelectedAccount] = useState<string | null>(null);
  const [accountsLoading, setAccountsLoading] = useState(false);
  const [accountsError, setAccountsError] = useState<string | null>(null);
  const [repos, setRepos] = useState<GhRepo[]>([]);
  const [reposLoading, setReposLoading] = useState(false);
  const [reposError, setReposError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [folderState, setFolderState] = useState<RepoFolderState>("empty");
  const [existingOrigin, setExistingOrigin] = useState<string | null>(null);
  const [pendingReplaceConfirm, setPendingReplaceConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [inspectBlocked, setInspectBlocked] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    if (!project) return;
    let cancelled = false;

    setAccounts([]);
    setSelectedAccount(null);
    setAccountsLoading(true);
    setAccountsError(null);
    setRepos([]);
    setReposLoading(false);
    setReposError(null);
    setQuery("");
    setSelectedIndex(0);
    setFolderState("empty");
    setExistingOrigin(null);
    setPendingReplaceConfirm(false);
    setSubmitting(false);
    setSubmitError(null);
    setInspectBlocked(false);

    void api
      .repoInspect(project.id)
      .then((inspected) => {
        if (cancelled) return;
        setFolderState(inspected.folder_state);
        setExistingOrigin(inspected.origin_url);
        if (inspected.folder_state === "has_origin") {
          setPendingReplaceConfirm(true);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setInspectBlocked(true);
        setSubmitError(String(err));
      });

    void api
      .repoGhAccounts()
      .then((list) => {
        if (cancelled) return;
        if (list.length === 0) {
          setAccountsError(es.associateRepo.noAccounts);
          return;
        }
        setAccounts(list);
        const preferred = list.find((a) => a.active) ?? list[0];
        setSelectedAccount(preferred.login);
        window.setTimeout(() => inputRef.current?.focus(), 0);
      })
      .catch((err) => {
        if (cancelled) return;
        setAccountsError(String(err));
      })
      .finally(() => {
        if (!cancelled) setAccountsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [project]);

  useEffect(() => {
    if (!project || !selectedAccount) return;
    let cancelled = false;
    setReposLoading(true);
    setReposError(null);
    setSelectedIndex(0);

    void api
      .repoGhRepos(selectedAccount)
      .then((list) => {
        if (cancelled) return;
        setRepos(list);
      })
      .catch((err) => {
        if (cancelled) return;
        setRepos([]);
        setReposError(String(err));
      })
      .finally(() => {
        if (!cancelled) setReposLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [project, selectedAccount]);

  const filtered = filterGhRepos(repos, query);
  const clampedIndex =
    filtered.length > 0 ? Math.min(selectedIndex, filtered.length - 1) : 0;
  const selectedRepo = filtered[clampedIndex] ?? null;

  const runAssociate = useCallback(
    async (replaceOrigin: boolean) => {
      if (!project || !selectedRepo || submitting) return;
      setSubmitting(true);
      setSubmitError(null);
      try {
        await api.repoAssociate({
          projectId: project.id,
          repo: selectedRepo.name_with_owner,
          replaceOrigin,
        });
        await onAssociated();
        onClose();
      } catch (err) {
        const msg = String(err);
        if (!replaceOrigin && isOriginExistsError(msg)) {
          setFolderState("has_origin");
          setExistingOrigin(extractExistingOrigin(msg) ?? existingOrigin);
          setPendingReplaceConfirm(true);
        } else {
          setSubmitError(msg);
        }
      } finally {
        setSubmitting(false);
      }
    },
    [existingOrigin, onAssociated, onClose, project, selectedRepo, submitting],
  );

  useEffect(() => {
    if (!project) return;
    const onKey = (event: KeyboardEvent) => {
      const isSelectFocused = document.activeElement === selectRef.current;
      const result = handleAssociateRepoKey(event.key, {
        selectedIndex: clampedIndex,
        itemCount: filtered.length,
        canSubmit: Boolean(
          accounts.length > 0 && !accountsError && selectedRepo && !inspectBlocked,
        ),
        submitting,
        isSelectFocused,
      });
      if (result.action === "none") return;
      event.preventDefault();
      event.stopPropagation();
      if (result.action === "close") {
        onClose();
      } else if (result.action === "move") {
        setSelectedIndex(result.nextIndex);
      } else if (result.action === "submit") {
        void runAssociate(pendingReplaceConfirm);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [
    accounts.length,
    accountsError,
    clampedIndex,
    filtered.length,
    onClose,
    pendingReplaceConfirm,
    project,
    runAssociate,
    selectedRepo,
    submitting,
  ]);

  if (!project) return null;

  return (
    <AssociateRepoDialogView
      project={project}
      accounts={accounts}
      selectedAccount={selectedAccount}
      onSelectAccount={(account) => {
        setSelectedAccount(account);
        setSubmitError(null);
      }}
      accountsLoading={accountsLoading}
      accountsError={accountsError}
      repos={repos}
      reposLoading={reposLoading}
      reposError={reposError}
      query={query}
      onChangeQuery={setQuery}
      selectedIndex={clampedIndex}
      onSelectIndex={setSelectedIndex}
      folderState={folderState}
      existingOrigin={existingOrigin}
      pendingReplaceConfirm={pendingReplaceConfirm}
      submitting={submitting}
      submitError={submitError}
      inspectBlocked={inspectBlocked}
      onClose={onClose}
      onSubmit={() => void runAssociate(false)}
      onConfirmReplaceOrigin={() => void runAssociate(true)}
      inputRef={inputRef}
      selectRef={selectRef}
    />
  );
}
