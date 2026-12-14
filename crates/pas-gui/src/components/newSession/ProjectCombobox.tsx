import { useEffect, useMemo, useRef, useState } from "react";
import {
  CaretDown,
  CaretRight,
  Check,
  FolderOpen,
  FolderPlus,
  GearSix,
  Globe,
  MagnifyingGlass,
  Plus,
} from "@phosphor-icons/react";
import type { ProjectInfo } from "../../api/pas";
import { es } from "../../i18n/es";
import { ADD_PROJECT_SUBMENU_ITEMS, type AddProjectTab } from "../../state/addProject";
import {
  buildProjectComboItems,
  filterProjects,
  nextComboIndex,
  projectInitials,
  projectToneIndex,
  resolveComboKeyAction,
  shortenHomePath,
  type ProjectComboItem,
} from "../../state/newSession";

export function ProjectBadge({ project }: { project: { id?: string; name: string } }) {
  const tone = projectToneIndex(project.id || project.name);
  return (
    <span className={`pas-ns-proj-av is-tone-${tone}`} aria-hidden="true">
      {projectInitials(project.name)}
    </span>
  );
}

interface ProjectComboboxProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: ProjectInfo[];
  recentProjectIds: string[];
  selectedProjectId: string;
  remoteHostName?: string | null;
  initialSubmenuOpen?: boolean;
  onSelectProject: (projectId: string) => void;
  onRequestBrowseFolder: (tab?: AddProjectTab) => void;
  onManageProjects?: () => void;
}

function SubmenuTabIcon({ tab }: { tab: AddProjectTab }) {
  if (tab === "clone") return <Globe size={15} aria-hidden="true" />;
  if (tab === "new") return <FolderPlus size={15} aria-hidden="true" />;
  return <FolderOpen size={15} aria-hidden="true" />;
}

export function ProjectCombobox({
  open,
  onOpenChange,
  projects,
  recentProjectIds,
  selectedProjectId,
  remoteHostName = null,
  initialSubmenuOpen = false,
  onSelectProject,
  onRequestBrowseFolder,
  onManageProjects,
}: ProjectComboboxProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [submenuOpen, setSubmenuOpen] = useState(initialSubmenuOpen);
  const [submenuIndex, setSubmenuIndex] = useState(0);

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const selectedProject = projects.find((p) => p.id === selectedProjectId) ?? null;

  const { recents, others } = useMemo(
    () => filterProjects(projects, recentProjectIds, query),
    [projects, recentProjectIds, query],
  );

  const includeNoProject =
    !query.trim() ||
    es.newSessionDialog.noProjectOption.toLowerCase().includes(query.trim().toLowerCase());

  const flatItems = useMemo(
    () =>
      buildProjectComboItems({
        recents,
        others,
        includeNoProject,
      }),
    [recents, others, includeNoProject],
  );

  useEffect(() => {
    if (!open) {
      setSubmenuOpen(false);
      setSubmenuIndex(0);
      setQuery("");
      return;
    }
    setSubmenuOpen(initialSubmenuOpen);
    setSubmenuIndex(0);
    const idx = flatItems.findIndex(
      (item) =>
        (item.kind === "project" && item.project.id === selectedProjectId) ||
        (item.kind === "no-project" && selectedProjectId === ""),
    );
    setActiveIndex(idx >= 0 ? idx : 0);
    const frame = window.requestAnimationFrame(() => {
      searchRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, initialSubmenuOpen]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        onOpenChange(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [open, onOpenChange]);

  function activateItem(item: ProjectComboItem) {
    if (item.kind === "project") {
      onSelectProject(item.project.id);
      onOpenChange(false);
      triggerRef.current?.focus();
      return;
    }
    if (item.kind === "no-project") {
      onSelectProject("");
      onOpenChange(false);
      triggerRef.current?.focus();
      return;
    }
    if (item.kind === "add-project") {
      setSubmenuOpen((v) => !v);
      return;
    }
    if (item.kind === "manage-projects") {
      onOpenChange(false);
      onManageProjects?.();
    }
  }

  function handleMenuKeyDown(e: React.KeyboardEvent) {
    const activeItem = flatItems[activeIndex];
    const action = resolveComboKeyAction(e.key, activeItem, submenuOpen);
    if (action === "ignore") return;

    e.preventDefault();
    e.stopPropagation();

    if (action === "move-down") {
      if (submenuOpen) {
        setSubmenuIndex((idx) =>
          nextComboIndex(idx, 1, ADD_PROJECT_SUBMENU_ITEMS.length),
        );
        return;
      }
      setActiveIndex((idx) => nextComboIndex(idx, 1, flatItems.length));
      return;
    }
    if (action === "move-up") {
      if (submenuOpen) {
        setSubmenuIndex((idx) =>
          nextComboIndex(idx, -1, ADD_PROJECT_SUBMENU_ITEMS.length),
        );
        return;
      }
      setActiveIndex((idx) => nextComboIndex(idx, -1, flatItems.length));
      return;
    }
    if (action === "open-submenu") {
      setSubmenuOpen(true);
      setSubmenuIndex(0);
      return;
    }
    if (action === "close-submenu") {
      setSubmenuOpen(false);
      return;
    }
    if (action === "close-menu") {
      onOpenChange(false);
      triggerRef.current?.focus();
      return;
    }
    if (action === "select-item") {
      if (submenuOpen) {
        const chosen = ADD_PROJECT_SUBMENU_ITEMS[submenuIndex] ?? ADD_PROJECT_SUBMENU_ITEMS[0];
        onOpenChange(false);
        onRequestBrowseFolder(chosen.tab);
        return;
      }
      if (activeItem) activateItem(activeItem);
    }
  }

  const activeDescendantId =
    open && flatItems[activeIndex]
      ? `ns-proj-opt-${flatItems[activeIndex].key}`
      : undefined;

  return (
    <div className="pas-ns-field" ref={wrapRef}>
      <label id="ns-project-label">{es.newSessionDialog.projectLabel}</label>
      <div className="pas-select-wrap">
        <button
          ref={triggerRef}
          type="button"
          role="combobox"
          aria-labelledby="ns-project-label"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={open ? "ns-project-listbox" : undefined}
          className="pas-ns-fld"
          onClick={() => onOpenChange(!open)}
        >
          {selectedProject ? (
            <>
              <ProjectBadge project={selectedProject} />
              <span className="pas-ns-fld-val">{selectedProject.name}</span>
            </>
          ) : (
            <span className="pas-ns-fld-ph">{es.newSessionDialog.noProjectOption}</span>
          )}
          <CaretDown size={15} className="pas-ns-caret" aria-hidden="true" />
        </button>

        {open && (
          <div className="pas-ns-popover" onKeyDown={handleMenuKeyDown}>
            <div className="pas-ns-pop-search">
              <MagnifyingGlass size={14} aria-hidden="true" />
              <input
                ref={searchRef}
                type="text"
                value={query}
                aria-label={es.newSessionDialog.projectSearchPlaceholder}
                aria-activedescendant={activeDescendantId}
                placeholder={es.newSessionDialog.projectSearchPlaceholder}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActiveIndex(0);
                  setSubmenuOpen(false);
                }}
              />
            </div>

            <div
              id="ns-project-listbox"
              className="pas-ns-pop-scroll"
              role="listbox"
              aria-labelledby="ns-project-label"
            >
              {recents.length > 0 && (
                <>
                  <div className="pas-ns-grp">{es.newSessionDialog.projectRecentsGroup}</div>
                  {recents.map((p) => {
                    const idx = flatItems.findIndex(
                      (i) => i.kind === "project" && i.group === "recent" && i.project.id === p.id,
                    );
                    const isSelected = p.id === selectedProjectId;
                    const isHov = idx === activeIndex;
                    return (
                      <button
                        key={`recent-${p.id}`}
                        id={`ns-proj-opt-recent:${p.id}`}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        className={`pas-ns-it${isHov ? " is-hov" : ""}`}
                        onMouseEnter={() => {
                          setActiveIndex(idx);
                          setSubmenuOpen(false);
                        }}
                        onClick={() => activateItem(flatItems[idx])}
                      >
                        <ProjectBadge project={p} />
                        <span className="pas-ns-it-name">{p.name}</span>
                        {isSelected && (
                          <Check size={15} className="pas-ns-it-chk" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                </>
              )}

              {others.length > 0 && (
                <>
                  <div className="pas-ns-grp">{es.newSessionDialog.projectAllGroup}</div>
                  {others.map((p) => {
                    const idx = flatItems.findIndex(
                      (i) => i.kind === "project" && i.group === "all" && i.project.id === p.id,
                    );
                    const isSelected = p.id === selectedProjectId;
                    const isHov = idx === activeIndex;
                    return (
                      <button
                        key={`all-${p.id}`}
                        id={`ns-proj-opt-all:${p.id}`}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        className={`pas-ns-it${isHov ? " is-hov" : ""}`}
                        onMouseEnter={() => {
                          setActiveIndex(idx);
                          setSubmenuOpen(false);
                        }}
                        onClick={() => activateItem(flatItems[idx])}
                      >
                        <ProjectBadge project={p} />
                        <span className="pas-ns-it-name">{p.name}</span>
                        <span className="pas-ns-it-meta" title={p.path}>
                          {shortenHomePath(p.path)}
                        </span>
                        {isSelected && (
                          <Check size={15} className="pas-ns-it-chk" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                </>
              )}

              {recents.length === 0 && others.length === 0 && query.trim() && (
                <div className="pas-ns-empty">{es.newSessionDialog.projectNoMatches}</div>
              )}

              {includeNoProject && (() => {
                const idx = flatItems.findIndex((i) => i.kind === "no-project");
                const isSelected = selectedProjectId === "";
                return (
                  <button
                    id="ns-proj-opt-no-project"
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`pas-ns-it${idx === activeIndex ? " is-hov" : ""}`}
                    onMouseEnter={() => {
                      setActiveIndex(idx);
                      setSubmenuOpen(false);
                    }}
                    onClick={() => activateItem(flatItems[idx])}
                  >
                    <span className="pas-ns-it-name">{es.newSessionDialog.noProjectOption}</span>
                    {isSelected && (
                      <Check size={15} className="pas-ns-it-chk" aria-hidden="true" />
                    )}
                  </button>
                );
              })()}
            </div>

            <div className="pas-ns-sep" />

            <div className="pas-ns-add-wrap">
              {(() => {
                const addIdx = flatItems.findIndex((i) => i.kind === "add-project");
                return (
                  <button
                    id="ns-proj-opt-add-project"
                    type="button"
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={submenuOpen}
                    className={`pas-ns-it${addIdx === activeIndex || submenuOpen ? " is-hov" : ""}`}
                    onMouseEnter={() => {
                      setActiveIndex(addIdx);
                      setSubmenuOpen(true);
                    }}
                    onClick={() => setSubmenuOpen((v) => !v)}
                  >
                    <Plus size={15} aria-hidden="true" />
                    <span className="pas-ns-it-name">{es.newSessionDialog.addProjectOption}</span>
                    <CaretRight size={14} className="pas-ns-it-chk" aria-hidden="true" />
                  </button>
                );
              })()}

              {submenuOpen && (
                <div className="pas-ns-subpopover" role="menu">
                  <div className="pas-ns-grp">
                    {remoteHostName
                      ? es.newSessionDialog.addProjectRemoteHeading(remoteHostName)
                      : es.newSessionDialog.addProjectLocalHeading}
                  </div>
                  {ADD_PROJECT_SUBMENU_ITEMS.map((sub, idx) => (
                    <button
                      key={sub.tab}
                      type="button"
                      role="menuitem"
                      className={`pas-ns-it${idx === submenuIndex ? " is-hov" : ""}`}
                      onMouseEnter={() => setSubmenuIndex(idx)}
                      onClick={() => {
                        onOpenChange(false);
                        onRequestBrowseFolder(sub.tab);
                      }}
                    >
                      <SubmenuTabIcon tab={sub.tab} />
                      <span className="pas-ns-it-name">{sub.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {(() => {
              const manageIdx = flatItems.findIndex((i) => i.kind === "manage-projects");
              return (
                <button
                  id="ns-proj-opt-manage-projects"
                  type="button"
                  role="menuitem"
                  className={`pas-ns-it${manageIdx === activeIndex ? " is-hov" : ""}`}
                  onMouseEnter={() => {
                    setActiveIndex(manageIdx);
                    setSubmenuOpen(false);
                  }}
                  onClick={() => activateItem(flatItems[manageIdx])}
                >
                  <GearSix size={15} aria-hidden="true" />
                  <span className="pas-ns-it-name">{es.newSessionDialog.manageProjectsOption}</span>
                </button>
              );
            })()}
          </div>
        )}
      </div>
    </div>
  );
}
