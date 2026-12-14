import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CloudArrowDown,
  FolderSimple,
  GitBranch,
  LockKey,
  MagnifyingGlass,
  Sparkle,
  TextAa,
} from "@phosphor-icons/react";
import type { WorktreeBranch } from "../../api/pas";
import { es } from "../../i18n/es";
import {
  formatBranchAge,
  resolveAutoWorktreeTarget,
  shortenHomePath,
  type CreateFromTab,
} from "../../state/newSession";
import { filterOpenWorktreeBranches, openWorktreeBranchHint } from "../../state/worktree-open";

interface CreateFromSectionProps {
  tab: CreateFromTab;
  onTabChange: (tab: CreateFromTab) => void;
  baseBranch: string;
  availableBaseBranches: string[];
  onBaseBranchChange: (base: string) => void;
  autoInput: string;
  onAutoInputChange: (value: string) => void;
  nameInput: string;
  onNameInputChange: (value: string) => void;
  branches: WorktreeBranch[];
  branchesLoading: boolean;
  branchesError: string | null;
  onRetryBranches: () => void;
  selectedBranch: WorktreeBranch | null;
  onSelectBranch: (branch: WorktreeBranch) => void;
  onGoToExistingWorktree: (branch: WorktreeBranch) => void;
  branchQuery: string;
  onBranchQueryChange: (q: string) => void;
  destinationPath?: string;
}

export function CreateFromSection({
  tab,
  onTabChange,
  baseBranch,
  availableBaseBranches,
  onBaseBranchChange,
  autoInput,
  onAutoInputChange,
  nameInput,
  onNameInputChange,
  branches,
  branchesLoading,
  branchesError,
  onRetryBranches,
  selectedBranch,
  onSelectBranch,
  onGoToExistingWorktree,
  branchQuery,
  onBranchQueryChange,
  destinationPath = "",
}: CreateFromSectionProps) {
  const [baseOpen, setBaseOpen] = useState(false);
  const [baseQuery, setBaseQuery] = useState("");
  const baseWrapRef = useRef<HTMLDivElement | null>(null);
  const branchSearchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (tab !== "branches") return;
    const frame = window.requestAnimationFrame(() => {
      branchSearchRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [tab]);

  useEffect(() => {
    if (!baseOpen) {
      setBaseQuery("");
      return;
    }
    const onMouseDown = (e: MouseEvent) => {
      if (baseWrapRef.current && !baseWrapRef.current.contains(e.target as Node)) {
        setBaseOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [baseOpen]);

  const filteredBaseBranches = useMemo(() => {
    const q = baseQuery.trim().toLowerCase();
    return availableBaseBranches.filter((b) => !q || b.toLowerCase().includes(q));
  }, [availableBaseBranches, baseQuery]);

  const filteredBranches = useMemo(
    () => filterOpenWorktreeBranches(branches, branchQuery),
    [branches, branchQuery],
  );
  const localBranches = filteredBranches.filter((b) => !b.remote);
  const remoteBranches = filteredBranches.filter((b) => b.remote);

  const autoResolution = useMemo(
    () => resolveAutoWorktreeTarget(autoInput, branches),
    [autoInput, branches],
  );

  const baseDisplay = baseBranch || es.newSessionDialog.baseBranchPlaceholder;

  return (
    <div className="pas-ns-create-from">
      <div className="pas-ns-row pas-ns-cf-head">
        <div className="pas-ns-lbl">
          <span>{es.newSessionDialog.createFromLabel}</span>
          <span className="pas-ns-opt">{es.newSessionDialog.optionalTag}</span>
        </div>

        <div className="pas-select-wrap" ref={baseWrapRef}>
          <button
            type="button"
            className="pas-ns-base"
            aria-expanded={baseOpen}
            aria-haspopup="listbox"
            aria-label={es.newSessionDialog.baseBranchLabel}
            disabled={availableBaseBranches.length === 0 && !baseBranch}
            onClick={() => setBaseOpen((v) => !v)}
          >
            <GitBranch size={13} aria-hidden="true" />
            <span>{baseDisplay}</span>
          </button>

          {baseOpen && availableBaseBranches.length > 0 && (
            <div className="pas-ns-popover pas-ns-popover-right" role="listbox">
              <div className="pas-ns-pop-search">
                <MagnifyingGlass size={14} aria-hidden="true" />
                <input
                  type="text"
                  autoFocus
                  value={baseQuery}
                  aria-label={es.newSessionDialog.baseBranchSearchPlaceholder}
                  placeholder={es.newSessionDialog.baseBranchSearchPlaceholder}
                  onChange={(e) => setBaseQuery(e.target.value)}
                />
              </div>
              <div className="pas-ns-pop-scroll">
                {filteredBaseBranches.map((br) => {
                  const isSel = br === baseBranch;
                  return (
                    <button
                      key={br}
                      type="button"
                      role="option"
                      aria-selected={isSel}
                      className={`pas-ns-it${isSel ? " is-hov" : ""}`}
                      onClick={() => {
                        onBaseBranchChange(br);
                        setBaseOpen(false);
                      }}
                    >
                      <GitBranch size={14} aria-hidden="true" />
                      <span className="pas-ns-it-name">{br}</span>
                      {isSel && <Check size={14} className="pas-ns-it-chk" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="pas-ns-tabs" role="tablist" aria-label={es.newSessionDialog.createFromLabel}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "auto"}
          className={`pas-ns-tab${tab === "auto" ? " is-on" : ""}`}
          onClick={() => onTabChange("auto")}
        >
          <Sparkle size={14} aria-hidden="true" />
          <span>{es.newSessionDialog.createFromTabs.auto}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "branches"}
          className={`pas-ns-tab${tab === "branches" ? " is-on" : ""}`}
          onClick={() => onTabChange("branches")}
        >
          <GitBranch size={14} aria-hidden="true" />
          <span>{es.newSessionDialog.createFromTabs.branches}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "name"}
          className={`pas-ns-tab${tab === "name" ? " is-on" : ""}`}
          onClick={() => onTabChange("name")}
        >
          <TextAa size={14} aria-hidden="true" />
          <span>{es.newSessionDialog.createFromTabs.name}</span>
        </button>
      </div>

      {tab === "auto" && (
        <div>
          <label className="pas-ns-fld pas-ns-search-fld">
            <MagnifyingGlass size={15} className="pas-ns-ico" aria-hidden="true" />
            <input
              type="text"
              value={autoInput}
              aria-label={es.newSessionDialog.autoPlaceholder}
              placeholder={es.newSessionDialog.autoPlaceholder}
              onChange={(e) => onAutoInputChange(e.target.value)}
            />
          </label>

          {autoInput.trim() && (
            <div className="pas-ns-auto-hint">
              {autoResolution.kind === "new-branch" && (
                <span>
                  {es.newSessionDialog.autoHintNew(autoResolution.branchName, baseDisplay)}
                </span>
              )}
              {autoResolution.kind === "existing-branch" && (
                <span>
                  {es.newSessionDialog.autoHintExistingBranch(
                    autoResolution.branch.remote
                      ? `${autoResolution.branch.remote}/${autoResolution.branch.name}`
                      : autoResolution.branch.name,
                  )}
                </span>
              )}
              {autoResolution.kind === "existing-worktree" && (
                <span className="pas-ns-row">
                  <span>
                    {es.newSessionDialog.autoHintExistingWorktree(autoResolution.branch.name)}
                  </span>
                  <button
                    type="button"
                    className="pas-link-btn"
                    onClick={() => onGoToExistingWorktree(autoResolution.branch)}
                  >
                    {es.newSessionDialog.goToWorktree}
                  </button>
                </span>
              )}
              {autoResolution.kind === "current-branch" && (
                <span className="is-warn">
                  {es.newSessionDialog.autoHintCurrentBranch(autoResolution.branch.name)}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {tab === "branches" && (
        <div>
          <label className="pas-ns-fld pas-ns-search-fld">
            <MagnifyingGlass size={15} className="pas-ns-ico" aria-hidden="true" />
            <input
              ref={branchSearchRef}
              type="text"
              value={branchQuery}
              aria-label={es.worktreeOpen.search}
              placeholder={es.worktreeOpen.search}
              onChange={(e) => onBranchQueryChange(e.target.value)}
            />
          </label>

          {branchesError && (
            <div className="pas-wt-warn" role="alert">
              <span>{branchesError}</span>{" "}
              <button type="button" className="pas-link-btn" onClick={onRetryBranches}>
                {es.worktreeOpen.retry}
              </button>
            </div>
          )}

          <div className="pas-ns-res" role="listbox" aria-label={es.newSessionDialog.createFromTabs.branches}>
            {branchesLoading && branches.length === 0 ? (
              <div className="pas-ns-empty">{es.worktreeOpen.loading}</div>
            ) : filteredBranches.length === 0 ? (
              <div className="pas-ns-empty">{es.worktreeOpen.noBranches}</div>
            ) : (
              <>
                {localBranches.length > 0 && (
                  <section>
                    <div className="pas-ns-grp">{es.worktreeOpen.locals.toUpperCase()}</div>
                    {localBranches.map((branch) => {
                      const isSel =
                        selectedBranch?.name === branch.name &&
                        selectedBranch?.remote === branch.remote;
                      const hint = branch.current
                        ? es.worktreeOpen.mainFolder
                        : branch.worktree_path
                          ? es.worktreeOpen.existing
                          : formatBranchAge(branch.last_commit_at);
                      return (
                        <button
                          key={`local:${branch.name}`}
                          type="button"
                          role="option"
                          aria-selected={isSel}
                          disabled={branch.current}
                          className={`pas-ns-it${isSel ? " is-hov" : ""}${branch.current ? " is-disabled" : ""}`}
                          onClick={() => {
                            if (branch.current) return;
                            if (branch.worktree_path) {
                              onGoToExistingWorktree(branch);
                              return;
                            }
                            onSelectBranch(branch);
                          }}
                        >
                          {branch.current ? (
                            <LockKey size={14} aria-hidden="true" />
                          ) : (
                            <GitBranch size={14} aria-hidden="true" />
                          )}
                          <code className="pas-ns-branch-code">{branch.name}</code>
                          <span className="pas-ns-it-meta">{hint}</span>
                        </button>
                      );
                    })}
                  </section>
                )}

                {remoteBranches.length > 0 && (
                  <section>
                    <div className="pas-ns-grp">
                      {es.worktreeOpen
                        .remotes(remoteBranches[0]?.remote ?? "origin")
                        .toUpperCase()}
                    </div>
                    {remoteBranches.map((branch) => {
                      const isSel =
                        selectedBranch?.name === branch.name &&
                        selectedBranch?.remote === branch.remote;
                      const label = `${branch.remote}/${branch.name}`;
                      const hint = branch.worktree_path
                        ? es.worktreeOpen.existing
                        : formatBranchAge(branch.last_commit_at);
                      return (
                        <button
                          key={`remote:${label}`}
                          type="button"
                          role="option"
                          aria-selected={isSel}
                          className={`pas-ns-it${isSel ? " is-hov" : ""}`}
                          onClick={() => {
                            if (branch.worktree_path) {
                              onGoToExistingWorktree(branch);
                              return;
                            }
                            onSelectBranch(branch);
                          }}
                        >
                          <CloudArrowDown size={14} aria-hidden="true" />
                          <code className="pas-ns-branch-code">{label}</code>
                          <span className="pas-ns-it-meta">{hint}</span>
                        </button>
                      );
                    })}
                  </section>
                )}
              </>
            )}
          </div>
          {selectedBranch?.remote && (
            <p className="pas-ns-auto-hint">{openWorktreeBranchHint(selectedBranch)}</p>
          )}
          {destinationPath && (
            <div className="pas-ns-dest">
              <FolderSimple size={13} aria-hidden="true" />
              <span>{es.newSessionDialog.worktreeDestinationHint}</span>
              <code title={destinationPath}>{shortenHomePath(destinationPath)}</code>
            </div>
          )}
        </div>
      )}

      {tab === "name" && (
        <div className="pas-ns-fld">
          <input
            id="ns-wt-branch-tab"
            type="text"
            className="pas-ns-bare-input pas-ns-mono"
            value={nameInput}
            aria-label={es.newSessionDialog.branchNewLabel}
            placeholder={es.newSessionDialog.nameTabPlaceholder}
            onChange={(e) => onNameInputChange(e.target.value)}
          />
        </div>
      )}
    </div>
  );
}
