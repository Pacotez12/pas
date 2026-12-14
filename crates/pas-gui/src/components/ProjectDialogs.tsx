import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowUp,
  CaretRight,
  Check,
  Folder,
  FolderOpen,
  Globe,
  X,
} from "@phosphor-icons/react";
import { api, type DiscoveredProject, type ProjectInfo } from "../api/pas";
import { es } from "../i18n/es";
import {
  buildProjectDestination,
  deriveRepoFolderName,
  expandHomePath,
  formatCommitRelativeAge,
  normalizeCloneUrl,
  pickSuggestedParentDir,
  sanitizeProjectFolderName,
  type AddProjectTab,
} from "../state/addProject";
import { resolveDialogKey } from "../state/dialog";
import {
  buildExecutionTargets,
  isSubmitShortcut,
  shortenHomePath,
} from "../state/newSession";
import {
  sshErrorMessage,
  type RemoteDirListResult,
  type RemoteHostRuntimeData,
  type SshHostView,
} from "../state/ssh";
import { ExecutionTargetSelect } from "./newSession/ExecutionTargetSelect";
import { ProjectBadge } from "./newSession/ProjectCombobox";

interface AddProjectDialogProps {
  open: boolean;
  remoteHost?: { id: string; name: string } | null;
  sshHosts?: SshHostView[];
  remoteHostsData?: ReadonlyMap<string, RemoteHostRuntimeData>;
  initialTab?: AddProjectTab;
  initialRemoteListing?: RemoteDirListResult | null;
  initialDiscovered?: DiscoveredProject[];
  initialHomeDir?: string | null;
  onClose: () => void;
  onSubmit: (
    paths: string[],
    hostId?: string | null,
  ) => Promise<ProjectInfo | null | void>;
  onProjectCreated?: (project: ProjectInfo, hostId: string | null) => Promise<void> | void;
}

export function AddProjectDialog({
  open,
  remoteHost = null,
  sshHosts = [],
  remoteHostsData,
  initialTab = "folder",
  initialRemoteListing = null,
  initialDiscovered = [],
  initialHomeDir = null,
  onClose,
  onSubmit,
  onProjectCreated,
}: AddProjectDialogProps) {
  const [selectedHostId, setSelectedHostId] = useState<string | null>(
    remoteHost?.id ?? null,
  );
  const [livesInOpen, setLivesInOpen] = useState(false);
  const [tab, setTab] = useState<AddProjectTab>(initialTab);

  // Carpeta
  const [path, setPath] = useState("");
  const [discovered, setDiscovered] = useState<DiscoveredProject[]>(initialDiscovered);
  const [loadingDiscovered, setLoadingDiscovered] = useState(false);
  const [remoteListing, setRemoteListing] = useState<RemoteDirListResult | null>(
    initialRemoteListing,
  );
  const [loadingRemoteDirs, setLoadingRemoteDirs] = useState(false);
  const [remoteBrowseError, setRemoteBrowseError] = useState<string | null>(null);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());

  // Carpeta padre sugerida y home para Clonar / Nuevo
  const [homeDir, setHomeDir] = useState<string | null>(initialHomeDir);
  const [parentDir, setParentDir] = useState<string>(() =>
    pickSuggestedParentDir(null, initialHomeDir),
  );
  const [remoteParentOpen, setRemoteParentOpen] = useState(false);

  // Clonar
  const [cloneUrl, setCloneUrl] = useState("");
  const [cloneDest, setCloneDest] = useState("");
  const [cloneDestTouched, setCloneDestTouched] = useState(false);

  // Nuevo
  const [newName, setNewName] = useState("");
  const [newDest, setNewDest] = useState("");
  const [newDestTouched, setNewDestTouched] = useState(false);
  const [initGit, setInitGit] = useState(true);
  const [githubPrivate, setGithubPrivate] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const wasOpenRef = useRef(false);
  const activeHostId = selectedHostId;

  const executionTargets = useMemo(
    () => buildExecutionTargets(sshHosts, remoteHostsData, remoteHost),
    [sshHosts, remoteHostsData, remoteHost],
  );

  async function browseRemotePath(hostId: string, targetPath?: string) {
    setLoadingRemoteDirs(true);
    setRemoteBrowseError(null);
    try {
      const res = await api.remoteRpc<RemoteDirListResult>(
        hostId,
        "fs.list_dirs",
        targetPath ? { path: targetPath } : {},
      );
      setRemoteListing(res);
      if (res.home) setHomeDir(res.home);
    } catch (err) {
      setRemoteBrowseError(sshErrorMessage(err, "leer carpetas del servidor"));
    } finally {
      setLoadingRemoteDirs(false);
    }
  }

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;

    const initHost = remoteHost?.id ?? null;
    setSelectedHostId(initHost);
    setLivesInOpen(false);
    setTab(initialTab);
    setPath("");
    setSelectedPaths(new Set());
    setDiscovered(initialDiscovered);
    setRemoteListing(initialRemoteListing);
    setRemoteBrowseError(null);
    setHomeDir(initialHomeDir);
    setParentDir(pickSuggestedParentDir(null, initialHomeDir));
    setRemoteParentOpen(false);
    setCloneUrl("");
    setCloneDest("");
    setCloneDestTouched(false);
    setNewName("");
    setNewDest("");
    setNewDestTouched(false);
    setInitGit(true);
    setGithubPrivate(false);
    setError(null);
    setSubmitting(false);
  }, [
    open,
    remoteHost?.id,
    initialTab,
    initialRemoteListing,
    initialDiscovered,
    initialHomeDir,
  ]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    const loadDiscover = activeHostId
      ? api.remoteRpc<DiscoveredProject[]>(activeHostId, "project.discover", {})
      : api.discoverProjects();

    setLoadingDiscovered(true);
    void loadDiscover
      .then((list) => {
        if (!cancelled) setDiscovered(list);
      })
      .catch(() => {
        if (!cancelled) setDiscovered([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingDiscovered(false);
      });

    if (activeHostId) {
      if (
        initialRemoteListing &&
        remoteHost?.id === activeHostId &&
        !remoteListing
      ) {
        setRemoteListing(initialRemoteListing);
      } else {
        setLoadingRemoteDirs(true);
        setRemoteBrowseError(null);
        void api
          .remoteRpc<RemoteDirListResult>(activeHostId, "fs.list_dirs", {})
          .then((res) => {
            if (cancelled) return;
            setRemoteListing(res);
            if (res.home) setHomeDir(res.home);
          })
          .catch((err) => {
            if (!cancelled) {
              setRemoteBrowseError(sshErrorMessage(err, "leer carpetas del servidor"));
            }
          })
          .finally(() => {
            if (!cancelled) setLoadingRemoteDirs(false);
          });
      }

      void Promise.all([
        api
          .remoteRpc<{ settings?: { discover_dirs?: string[] | null } }>(
            activeHostId,
            "config.general_get",
            {},
          )
          .catch(() => null),
        api
          .remoteRpc<RemoteDirListResult>(activeHostId, "fs.list_dirs", {})
          .catch(() => null),
      ]).then(([cfg, fsRes]) => {
        if (cancelled) return;
        const h = fsRes?.home ?? null;
        if (h) setHomeDir(h);
        const suggested = pickSuggestedParentDir(
          cfg?.settings?.discover_dirs ?? null,
          h,
        );
        setParentDir(suggested);
      });
    } else {
      setRemoteListing(null);
      setRemoteBrowseError(null);
      void Promise.all([
        api.generalGet().catch(() => null),
        api.fsListDirs().catch(() => null),
      ]).then(([cfg, fsRes]) => {
        if (cancelled) return;
        const h = fsRes?.home ?? null;
        if (h) setHomeDir(h);
        const suggested = pickSuggestedParentDir(
          cfg?.settings?.discover_dirs ?? null,
          h,
        );
        setParentDir(suggested);
      });
    }

    return () => {
      cancelled = true;
    };
  }, [open, activeHostId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (isSubmitShortcut(e)) {
        e.preventDefault();
        e.stopPropagation();
        void submitCurrentTab();
        return;
      }
      const action = resolveDialogKey(e.key, livesInOpen);
      if (action === "close-dropdown") {
        e.preventDefault();
        e.stopPropagation();
        setLivesInOpen(false);
      } else if (action === "close-dialog") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  if (!open) return null;

  const derivedCloneDest = buildProjectDestination(
    parentDir,
    deriveRepoFolderName(cloneUrl),
  );
  const displayedCloneDest = cloneDestTouched
    ? cloneDest
    : shortenHomePath(derivedCloneDest);

  const derivedNewDest = buildProjectDestination(
    parentDir,
    sanitizeProjectFolderName(newName),
  );
  const displayedNewDest = newDestTouched
    ? newDest
    : shortenHomePath(derivedNewDest);

  function toggleSuggested(p: string) {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  }

  async function handleChooseFolder() {
    try {
      const chosen = await openDialog({
        directory: true,
        multiple: false,
      });
      if (typeof chosen === "string" && chosen.trim()) {
        setPath(chosen);
        setError(null);
      }
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleChangeParentDir(which: "clone" | "new") {
    if (activeHostId) {
      setRemoteParentOpen((v) => !v);
      return;
    }
    try {
      const defaultPath = expandHomePath(parentDir, homeDir) || undefined;
      const chosen = await openDialog({
        directory: true,
        multiple: false,
        ...(defaultPath ? { defaultPath } : {}),
      });
      if (typeof chosen === "string" && chosen.trim()) {
        const cleanParent = chosen.trim().replace(/\/+$/, "");
        setParentDir(cleanParent);
        if (which === "clone") setCloneDestTouched(false);
        else setNewDestTouched(false);
        setError(null);
      }
    } catch (err) {
      setError(String(err));
    }
  }

  function handleSelectHost(nextHostId: string | null) {
    setSelectedHostId(nextHostId);
    setPath("");
    setSelectedPaths(new Set());
    setRemoteListing(null);
    setRemoteBrowseError(null);
    setRemoteParentOpen(false);
    setCloneDestTouched(false);
    setNewDestTouched(false);
    setError(null);
  }

  const trimmedPath = path.trim();
  const combinedPaths = Array.from(
    new Set([
      ...(trimmedPath ? [trimmedPath] : []),
      ...Array.from(selectedPaths),
    ]),
  );

  async function submitCurrentTab() {
    if (submitting) return;
    setError(null);

    if (tab === "folder") {
      if (combinedPaths.length === 0) {
        setError(es.addProjectDialog.errorEmptyPath);
        return;
      }
      setSubmitting(true);
      try {
        const created = await onSubmit(combinedPaths, activeHostId);
        if (created && onProjectCreated) {
          await onProjectCreated(created, activeHostId);
        }
        onClose();
      } catch (err) {
        setError(String(err));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (tab === "clone") {
      const url = normalizeCloneUrl(cloneUrl);
      if (!url) {
        setError(es.addProjectDialog.errorEmptyCloneUrl);
        return;
      }
      const rawDest = (cloneDestTouched ? cloneDest : derivedCloneDest).trim();
      const resolvedDest = expandHomePath(rawDest, homeDir);
      if (!resolvedDest) {
        setError(es.addProjectDialog.errorEmptyCloneDest);
        return;
      }
      setSubmitting(true);
      try {
        const project = activeHostId
          ? await api.remoteRpc<ProjectInfo>(activeHostId, "project.clone", {
              url,
              dest: resolvedDest,
            })
          : await api.projectClone(url, resolvedDest);
        await onProjectCreated?.(project, activeHostId);
        onClose();
      } catch (err) {
        setError(String(err));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const cleanName = newName.trim();
    if (!cleanName) {
      setError(es.addProjectDialog.errorEmptyNewName);
      return;
    }
    const rawDest = (newDestTouched ? newDest : derivedNewDest).trim();
    const resolvedDest = expandHomePath(rawDest, homeDir);
    if (!resolvedDest) {
      setError(es.addProjectDialog.errorEmptyNewDest);
      return;
    }
    setSubmitting(true);
    try {
      const project = activeHostId
        ? await api.remoteRpc<ProjectInfo>(activeHostId, "project.create", {
            name: cleanName,
            dest: resolvedDest,
            git_init: initGit,
            github_private: githubPrivate,
          })
        : await api.projectCreate({
            name: cleanName,
            dest: resolvedDest,
            git_init: initGit,
            github_private: githubPrivate,
          });
      await onProjectCreated?.(project, activeHostId);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void submitCurrentTab();
  }

  const submitLabel = (() => {
    if (tab === "clone") {
      return submitting
        ? es.addProjectDialog.cloning
        : es.addProjectDialog.cloneSubmit;
    }
    if (tab === "new") {
      return submitting
        ? es.addProjectDialog.creating
        : es.addProjectDialog.createSubmit;
    }
    if (submitting) return es.addProjectDialog.submitting;
    return combinedPaths.length > 0
      ? es.addProjectDialog.submitCount(combinedPaths.length)
      : es.addProjectDialog.submit;
  })();

  function renderRemoteDirBrowser(mode: "pick-projects" | "pick-parent") {
    if (!activeHostId) return null;
    return (
      <div className="pas-ns-section">
        <div className="pas-ssh-browse-head">
          <button
            type="button"
            className="pas-btn pas-btn-sm"
            disabled={loadingRemoteDirs || !remoteListing?.parent}
            onClick={() => {
              if (remoteListing?.parent) {
                void browseRemotePath(activeHostId, remoteListing.parent);
              }
            }}
          >
            <ArrowUp size={13} aria-hidden="true" />
            <span>{es.sshRemote.remoteBrowseUp}</span>
          </button>
          <code className="pas-ssh-browse-path" title={remoteListing?.path ?? "~"}>
            {remoteListing?.path ?? "~"}
          </code>
          {remoteListing?.path && (
            <button
              type="button"
              className="pas-btn pas-btn-sm"
              onClick={() => {
                if (mode === "pick-parent") {
                  setParentDir(remoteListing.path);
                  setCloneDestTouched(false);
                  setNewDestTouched(false);
                  setRemoteParentOpen(false);
                } else {
                  setPath(remoteListing.path);
                }
                setError(null);
              }}
            >
              {mode === "pick-parent"
                ? es.addProjectDialog.pickFolderDone
                : es.sshRemote.remoteUseCurrentFolder}
            </button>
          )}
        </div>

        {loadingRemoteDirs ? (
          <div className="pas-sug-empty">{es.sshRemote.remoteBrowseLoading}</div>
        ) : remoteBrowseError ? (
          <p className="pas-field-error" role="alert">
            {remoteBrowseError}
          </p>
        ) : !remoteListing || remoteListing.dirs.length === 0 ? (
          <div className="pas-sug-empty">{es.sshRemote.remoteBrowseEmpty}</div>
        ) : (
          <div
            className="pas-sug"
            role="listbox"
            aria-multiselectable={mode === "pick-projects" ? "true" : undefined}
          >
            {remoteListing.dirs.map((dir) => {
              const isSelected = selectedPaths.has(dir.path);
              return (
                <div
                  key={dir.path}
                  role="option"
                  aria-selected={isSelected}
                  className={`pas-sug-row pas-ssh-dir-row${isSelected ? " is-selected" : ""}`}
                >
                  {mode === "pick-projects" && (
                    <button
                      type="button"
                      className="pas-ssh-dir-check"
                      aria-label={`Seleccionar ${dir.name}`}
                      onClick={() => toggleSuggested(dir.path)}
                    >
                      <span className={`pas-sug-box${isSelected ? " is-checked" : ""}`}>
                        {isSelected && <Check size={12} weight="bold" />}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="pas-ssh-dir-nav"
                    onClick={() => void browseRemotePath(activeHostId, dir.path)}
                  >
                    <Folder size={15} aria-hidden="true" />
                    <span className="pas-sug-name">{dir.name}</span>
                    {dir.is_git && (
                      <span className="pas-ssh-dir-git">{es.sshRemote.remoteGitRepoTag}</span>
                    )}
                    <CaretRight size={13} className="pas-ssh-dir-caret" aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className="pas-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-project-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form className="pas-dialog-card pas-ns-card" onSubmit={handleSubmit}>
        <div className="pas-ns-head">
          <h4 id="add-project-title">{es.addProjectDialog.title}</h4>
          <button
            type="button"
            className="pas-ns-x"
            aria-label={es.addProjectDialog.close}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <ExecutionTargetSelect
          open={livesInOpen}
          onOpenChange={setLivesInOpen}
          targets={executionTargets}
          selectedHostId={activeHostId}
          onSelectHostId={handleSelectHost}
          label={es.addProjectDialog.livesInLabel}
          labelId="ap-lives-in-label"
        />

        <div className="pas-ns-section">
          <div className="pas-ns-seg" role="tablist" aria-label={es.addProjectDialog.title}>
            {(
              [
                ["folder", es.addProjectDialog.tabs.folder],
                ["clone", es.addProjectDialog.tabs.clone],
                ["new", es.addProjectDialog.tabs.new],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={tab === value}
                className={`pas-ns-seg-btn${tab === value ? " is-on" : ""}`}
                onClick={() => {
                  setTab(value);
                  setRemoteParentOpen(false);
                  setError(null);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {tab === "folder" && (
          <>
            <div className="pas-ns-field">
              <div className="pas-ns-fld pas-ns-search-fld">
                <FolderOpen size={15} className="pas-ns-ico" aria-hidden="true" />
                <input
                  id="ap-path"
                  type="text"
                  autoFocus
                  value={path}
                  aria-label={es.addProjectDialog.pathLabel}
                  placeholder={es.addProjectDialog.pathPlaceholder}
                  onChange={(e) => {
                    setPath(e.target.value);
                    setError(null);
                  }}
                />
                {!activeHostId && (
                  <button
                    type="button"
                    className="pas-ns-inline-btn"
                    onClick={() => void handleChooseFolder()}
                  >
                    {es.addProjectDialog.chooseInline}
                  </button>
                )}
              </div>
            </div>

            {activeHostId && renderRemoteDirBrowser("pick-projects")}

            {(!activeHostId || discovered.length > 0) && (
              <div className="pas-ns-field pas-ns-mt">
                <div className="pas-ns-lbl">{es.addProjectDialog.discoveredLabel}</div>
                {loadingDiscovered ? (
                  <div className="pas-ns-res">
                    <div className="pas-ns-empty">
                      {es.addProjectDialog.discoveredLoading}
                    </div>
                  </div>
                ) : discovered.length === 0 ? (
                  <div className="pas-ns-res">
                    <div className="pas-ns-empty">
                      {es.addProjectDialog.discoveredEmpty}
                    </div>
                  </div>
                ) : (
                  <div
                    className="pas-ns-res"
                    role="listbox"
                    aria-multiselectable="true"
                    aria-label={es.addProjectDialog.discoveredLabel}
                  >
                    {discovered.map((item) => {
                      const isSelected = selectedPaths.has(item.path);
                      const meta =
                        formatCommitRelativeAge(item.last_commit_at) ||
                        shortenHomePath(item.path);
                      return (
                        <button
                          key={item.path}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          data-discovered-path={item.path}
                          className={`pas-ns-it${isSelected ? " is-hov" : ""}`}
                          onClick={() => toggleSuggested(item.path)}
                        >
                          <ProjectBadge project={item} />
                          <span className="pas-ns-it-name">{item.name}</span>
                          <span className="pas-ns-it-meta" title={item.path}>
                            {meta}
                          </span>
                          {isSelected && (
                            <Check size={14} className="pas-ns-it-chk" aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
                {!activeHostId && (
                  <p className="pas-ns-note">{es.addProjectDialog.discoveredNote}</p>
                )}
              </div>
            )}
          </>
        )}

        {tab === "clone" && (
          <>
            <div className="pas-ns-field">
              <label htmlFor="ap-clone-url">{es.addProjectDialog.cloneUrlLabel}</label>
              <div className="pas-ns-fld pas-ns-search-fld">
                <Globe size={15} className="pas-ns-ico" aria-hidden="true" />
                <input
                  id="ap-clone-url"
                  type="text"
                  autoFocus
                  value={cloneUrl}
                  placeholder={es.addProjectDialog.cloneUrlPlaceholder}
                  onChange={(e) => {
                    setCloneUrl(e.target.value);
                    setError(null);
                  }}
                />
              </div>
            </div>

            <div className="pas-ns-field">
              <label htmlFor="ap-clone-dest">{es.addProjectDialog.cloneDestLabel}</label>
              <div className="pas-ns-fld pas-ns-search-fld">
                <FolderOpen size={15} className="pas-ns-ico" aria-hidden="true" />
                <input
                  id="ap-clone-dest"
                  type="text"
                  value={displayedCloneDest}
                  placeholder={es.addProjectDialog.cloneDestPlaceholder}
                  onChange={(e) => {
                    setCloneDestTouched(true);
                    setCloneDest(e.target.value);
                    setError(null);
                  }}
                />
                <button
                  type="button"
                  className="pas-ns-inline-btn"
                  onClick={() => void handleChangeParentDir("clone")}
                >
                  {es.addProjectDialog.changeInline}
                </button>
              </div>
            </div>

            {activeHostId && remoteParentOpen && renderRemoteDirBrowser("pick-parent")}
          </>
        )}

        {tab === "new" && (
          <>
            <div className="pas-ns-field">
              <label htmlFor="ap-new-name">{es.addProjectDialog.newNameLabel}</label>
              <div className="pas-ns-fld">
                <input
                  id="ap-new-name"
                  type="text"
                  autoFocus
                  className="pas-ns-bare-input"
                  value={newName}
                  placeholder={es.addProjectDialog.newNamePlaceholder}
                  onChange={(e) => {
                    setNewName(e.target.value);
                    setError(null);
                  }}
                />
              </div>
            </div>

            <div className="pas-ns-field">
              <label htmlFor="ap-new-dest">{es.addProjectDialog.newDestLabel}</label>
              <div className="pas-ns-fld pas-ns-search-fld">
                <FolderOpen size={15} className="pas-ns-ico" aria-hidden="true" />
                <input
                  id="ap-new-dest"
                  type="text"
                  value={displayedNewDest}
                  placeholder={es.addProjectDialog.newDestPlaceholder}
                  onChange={(e) => {
                    setNewDestTouched(true);
                    setNewDest(e.target.value);
                    setError(null);
                  }}
                />
                <button
                  type="button"
                  className="pas-ns-inline-btn"
                  onClick={() => void handleChangeParentDir("new")}
                >
                  {es.addProjectDialog.changeInline}
                </button>
              </div>
            </div>

            {activeHostId && remoteParentOpen && renderRemoteDirBrowser("pick-parent")}

            <div className="pas-ns-ap-checks">
              <label className="pas-check">
                <input
                  type="checkbox"
                  checked={initGit}
                  onChange={(e) => setInitGit(e.target.checked)}
                />
                <span>{es.addProjectDialog.initGitLabel}</span>
              </label>
              <label className="pas-check">
                <input
                  type="checkbox"
                  checked={githubPrivate}
                  onChange={(e) => setGithubPrivate(e.target.checked)}
                />
                <span>{es.addProjectDialog.createGithubPrivateLabel}</span>
              </label>
            </div>
          </>
        )}

        {error && (
          <p className="pas-field-error" role="alert">
            {error}
          </p>
        )}

        <div className="pas-ns-foot">
          <button
            type="button"
            className="pas-btn"
            style={{ marginLeft: "auto" }}
            onClick={onClose}
          >
            {es.addProjectDialog.cancel}
          </button>
          <button
            type="submit"
            className="pas-btn is-primary"
            disabled={submitting}
          >
            {submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}

interface TextPromptDialogProps {
  open: boolean;
  title: string;
  initialValue: string;
  submitLabel: string;
  onClose: () => void;
  onSubmit: (value: string) => Promise<void>;
}

export function TextPromptDialog({
  open,
  title,
  initialValue,
  submitLabel,
  onClose,
  onSubmit,
}: TextPromptDialogProps) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setValue(initialValue);
    setError(null);
    setSubmitting(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, initialValue, onClose]);

  if (!open) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) {
      setError(es.renameDialog.errorEmptyName);
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit(trimmed);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="pas-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="text-prompt-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form className="pas-dialog-card" onSubmit={handleSubmit}>
        <h4 id="text-prompt-title">{title}</h4>
        <div className="pas-field">
          <label htmlFor="tp-name">{es.renameDialog.nameLabel}</label>
          <input
            id="tp-name"
            className="pas-input"
            type="text"
            autoFocus
            value={value}
            placeholder={es.renameDialog.namePlaceholder}
            onChange={(e) => setValue(e.target.value)}
          />
        </div>
        {error && <p className="pas-field-error">{error}</p>}
        <div className="pas-dialog-actions">
          <button type="button" className="pas-btn" onClick={onClose}>
            {es.renameDialog.cancel}
          </button>
          <button
            type="submit"
            className="pas-btn is-primary"
            disabled={submitting}
          >
            {submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
