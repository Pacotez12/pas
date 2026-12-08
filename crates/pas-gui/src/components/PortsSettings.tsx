import { useEffect, useMemo, useState } from "react";
import { X } from "@phosphor-icons/react";
import {
  api,
  type ProjectInfo,
  type SessionInfo,
  type WorktreeListItem,
} from "../api/pas";
import { es } from "../i18n/es";
import {
  buildPortVarsPreview,
  portPillKind,
  validatePortCfg,
  type PlacePortsSnapshot,
  type PortsGetResult,
} from "../state/ports";

interface PortsSettingsProps {
  project: ProjectInfo | null;
  worktrees: WorktreeListItem[];
  sessionsById: Map<string, SessionInfo>;
  livePlaces?: PlacePortsSnapshot[] | null;
  onUpdated?: (projectId: string, res: PortsGetResult) => void;
  onClose: () => void;
}

export function PortsSettings({
  project,
  worktrees,
  sessionsById,
  livePlaces,
  onUpdated,
  onClose,
}: PortsSettingsProps) {
  const visibleProject = project;
  const [data, setData] = useState<PortsGetResult | null>(null);
  const [baseInput, setBaseInput] = useState("8000");
  const [sizeInput, setSizeInput] = useState("10");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState<number>(1);

  useEffect(() => {
    if (!project) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSavedNotice(false);
    api
      .portsGet(project.id)
      .then((res) => {
        if (cancelled) return;
        setData(res);
        setBaseInput(String(res.base));
        setSizeInput(String(res.size));
        const hasWt1 = res.places.some((p) => p.place.index === 1);
        setSelectedIndex(hasWt1 ? 1 : (res.places[0]?.place.index ?? 0));
      })
      .catch((err) => {
        if (cancelled) return;
        setError(es.ports.loadError(String(err)));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [project]);

  useEffect(() => {
    if (!project) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [project, onClose]);

  const places = useMemo(() => {
    const basePlaces = data?.places ?? [];
    if (!livePlaces || livePlaces.length === 0) return basePlaces;
    const byKey = new Map<string, PlacePortsSnapshot>();
    for (const p of livePlaces) {
      byKey.set(p.place.worktree_id ?? "__main__", p);
    }
    return basePlaces.map((p) => byKey.get(p.place.worktree_id ?? "__main__") ?? p);
  }, [data, livePlaces]);

  const worktreeById = useMemo(() => {
    const map = new Map<string, WorktreeListItem>();
    for (const wt of worktrees) {
      map.set(wt.id, wt);
    }
    return map;
  }, [worktrees]);

  const sessionsByPlace = useMemo(() => {
    const map = new Map<string, SessionInfo[]>();
    if (!project) return map;
    for (const s of sessionsById.values()) {
      if (s.project_id !== project.id) continue;
      const key = s.worktree?.id ?? "__main__";
      const arr = map.get(key) ?? [];
      arr.push(s);
      map.set(key, arr);
    }
    return map;
  }, [project, sessionsById]);

  if (!visibleProject) return null;

  const baseNum = Number(baseInput);
  const sizeNum = Number(sizeInput);
  const validationError = validatePortCfg(baseNum, sizeNum);
  const previewVars = !validationError
    ? buildPortVarsPreview(baseNum, sizeNum, selectedIndex)
    : null;

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!project || validationError || saving) return;
    setSaving(true);
    setError(null);
    setSavedNotice(false);
    try {
      const updated = await api.portsSet(project.id, baseNum, sizeNum);
      setData(updated);
      setBaseInput(String(updated.base));
      setSizeInput(String(updated.size));
      setSavedNotice(true);
      onUpdated?.(project.id, updated);
    } catch (err) {
      setError(es.ports.saveError(String(err)));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="pas-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ports-settings-title"
      data-dialog="ports-settings"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="pas-dialog-card is-ports">
        <div className="pas-ports-head">
          <div>
            <h4 id="ports-settings-title">{es.ports.settingsTitle(visibleProject.name)}</h4>
            <p className="pas-ports-sub">{es.ports.settingsSub}</p>
          </div>
          <button
            type="button"
            className="pas-icon-btn"
            aria-label="Cerrar"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="pas-ports-tbl" role="table" aria-label={es.ports.settingsTitle(visibleProject.name)}>
          <div className="pas-ports-tr head" role="row">
            <div role="columnheader">{es.ports.colFolder}</div>
            <div role="columnheader">{es.ports.colBlock}</div>
            <div role="columnheader">{es.ports.colListening}</div>
            <div role="columnheader">{es.ports.colSessions}</div>
          </div>
          {loading && places.length === 0 ? (
            <div className="pas-ports-empty">{es.ports.loading}</div>
          ) : (
            places.map((item) => {
              const wt = item.place.worktree_id
                ? worktreeById.get(item.place.worktree_id)
                : undefined;
              const folderLabel =
                item.place.worktree_id === null
                  ? es.ports.mainFolder
                  : wt?.branch || item.place.worktree_id;
              const folderPath =
                item.place.worktree_id === null
                  ? visibleProject.path
                  : wt?.path ?? "";
              const placeKey = item.place.worktree_id ?? "__main__";
              const placeSessions = sessionsByPlace.get(placeKey) ?? [];
              const isSelected = selectedIndex === item.place.index;

              return (
                <div
                  key={placeKey}
                  role="row"
                  className={`pas-ports-tr${isSelected ? " is-selected" : ""}`}
                  onClick={() => setSelectedIndex(item.place.index)}
                >
                  <div className="pas-ports-place" role="cell">
                    <b>{folderLabel}</b>
                    {folderPath && <small>{folderPath}</small>}
                  </div>
                  <div className="pas-ports-blk" role="cell">
                    {item.block ? `${item.block[0]}–${item.block[1]}` : "—"}
                  </div>
                  <div className="pas-ports-list" role="cell">
                    {item.listening.length === 0 ? (
                      <span className="pas-ports-none">{es.ports.nothingListening}</span>
                    ) : (
                      item.listening.map((l) => (
                        <span
                          key={`${l.port}-${l.pid}`}
                          className={`pas-pt${portPillKind(l) === "need" ? " bad" : ""}`}
                        >
                          <i aria-hidden="true" />
                          <span className="pas-pt-port">:{l.port}</span>
                          <span>{l.comm}</span>
                        </span>
                      ))
                    )}
                  </div>
                  <div className="pas-ports-sess" role="cell">
                    {placeSessions.length === 0 ? (
                      <span className="pas-ports-none">{es.ports.noSessions}</span>
                    ) : (
                      <span>
                        {placeSessions
                          .map((s) => s.title || s.command[0] || "Sesión")
                          .join(", ")}
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="pas-ports-cfg">
          <form className="pas-ports-pan" onSubmit={handleSave}>
            <h3>{es.ports.rangeTitle}</h3>
            <label className="pas-ports-fld" htmlFor="ports-base-input">
              <span>{es.ports.firstPort}</span>
              <input
                id="ports-base-input"
                type="number"
                className="pas-ports-in"
                value={baseInput}
                min={1024}
                max={65535}
                onChange={(e) => {
                  setBaseInput(e.target.value);
                  setSavedNotice(false);
                }}
              />
            </label>
            <label className="pas-ports-fld" htmlFor="ports-size-input">
              <span>{es.ports.portsPerFolder}</span>
              <input
                id="ports-size-input"
                type="number"
                className="pas-ports-in"
                value={sizeInput}
                min={1}
                max={100}
                onChange={(e) => {
                  setSizeInput(e.target.value);
                  setSavedNotice(false);
                }}
              />
            </label>
            {validationError && (
              <p className="pas-field-error" role="alert">
                {validationError}
              </p>
            )}
            {error && (
              <p className="pas-field-error" role="alert">
                {error}
              </p>
            )}
            <div className="pas-ports-actions">
              {savedNotice && <span className="pas-ports-saved">{es.ports.saved}</span>}
              <button
                type="submit"
                className="pas-btn pas-ports-save"
                disabled={Boolean(validationError) || saving}
              >
                {saving ? es.ports.saving : es.ports.save}
              </button>
            </div>
          </form>

          <div className="pas-ports-pan">
            <h3>{es.ports.envTitle(selectedIndex)}</h3>
            <div className="pas-ports-env">
              {previewVars ? (
                <>
                  <div>PAS_PORT={previewVars.first}</div>
                  <div>PAS_PORT_2={previewVars.second}</div>
                  {sizeNum > 3 && <div>…</div>}
                  {sizeNum >= 3 && (
                    <div>
                      {previewVars.lastName}={previewVars.last}
                    </div>
                  )}
                  <div>PAS_PORT_RANGE={previewVars.range}</div>
                </>
              ) : (
                <div>—</div>
              )}
            </div>
            <p className="pas-ports-hint">{es.ports.envHint}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
