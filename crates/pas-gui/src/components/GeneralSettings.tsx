import { useEffect, useRef, useState } from "react";
import { open as chooseDialog } from "@tauri-apps/plugin-dialog";
import { Bell, Coffee, FileText, FolderOpen, GearSix, Minus, Plus, X } from "@phosphor-icons/react";
import { api, type GeneralSettings as GeneralSettingsValue, type PowerStatus } from "../api/pas";
import { es } from "../i18n/es";
import { shouldWarnPowerUnavailable } from "../state/power";
import { setScheduledMorning } from "../state/scheduled";
import { SettingsHeader } from "./PageChrome";

const KEEP_AWAKE_MODES: Array<GeneralSettingsValue["keep_awake"]> = ["never", "working", "always"];

const DEFAULTS: GeneralSettingsValue = { notifications: true, quota_warn_percent: 80, editor: null, worktrees_dir: null, discover_dirs: null, scheduled_morning: "08:30", max_worker_depth: 2, separate_worktree_history: true, keep_awake: "working", auto_switch_account: false };
type GeneralField = keyof GeneralSettingsValue;

function normalizeTime(value: string): string { return /^\d{4}$/.test(value) ? `${value.slice(0, 2)}:${value.slice(2)}` : value; }
function fieldError(field: GeneralField, reason: unknown): string {
  if (field === "quota_warn_percent") return "La cuota tiene que estar entre 0 y 100.";
  if (field === "scheduled_morning") return "La hora tiene que tener el formato 08:30.";
  if (field === "max_worker_depth") return "Los niveles tienen que ser mayores que 0.";
  return String(reason).replace(/^Error:\s*/, "").replace(/`/g, "") || "No se pudo guardar este campo.";
}

const controlStyle = { flex: "0 0 auto" } as const;
const inputStyle = { minWidth: "94px" } as const;
const errorStyle = { display: "block", color: "var(--need)", fontSize: "12px", marginTop: "4px" } as const;

interface GeneralSettingsProps {
  initialPowerStatus?: PowerStatus | null;
  onPowerStatusChanged?: (status: PowerStatus) => void;
  onGeneralSettingsChanged?: (settings: GeneralSettingsValue) => void;
}

export function GeneralSettings({
  initialPowerStatus = null,
  onPowerStatusChanged,
  onGeneralSettingsChanged,
}: GeneralSettingsProps) {
  const [settings, setSettings] = useState(DEFAULTS);
  const [path, setPath] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<GeneralField, string>>>({});
  const [loaded, setLoaded] = useState(false);
  const [powerStatus, setPowerStatus] = useState<PowerStatus | null>(initialPowerStatus);
  const dirty = useRef(false);
  const saveQueue = useRef(Promise.resolve());
  const savedRef = useRef(DEFAULTS);

  useEffect(() => {
    let active = true;
    let stopPower: (() => void) | undefined;
    void api.generalGet().then((result) => {
      if (!active) return;
      if (!dirty.current) { setSettings(result.settings); savedRef.current = result.settings; }
      setPath(result.path); setLoaded(true);
    }).catch((reason) => active && setFieldErrors({ editor: String(reason) }));
    void api.powerStatus().then((status) => {
      if (active) setPowerStatus(status);
    }).catch(() => {});
    void api.onPowerChanged((status) => {
      if (active) setPowerStatus(status);
    }).then((unlisten) => {
      if (!active) unlisten();
      else stopPower = unlisten;
    }).catch(() => {});
    return () => {
      active = false;
      stopPower?.();
    };
  }, []);

  function saveField(field: GeneralField, value: GeneralSettingsValue[GeneralField]) {
    dirty.current = true;
    const next = { ...savedRef.current, [field]: value } as GeneralSettingsValue;
    setFieldErrors((current) => ({ ...current, [field]: undefined }));
    saveQueue.current = saveQueue.current.then(async () => {
      try {
        const result = await api.generalSet(next);
        savedRef.current = result.settings;
        setPath(result.path);
        onGeneralSettingsChanged?.(result.settings);
        if (field === "scheduled_morning") setScheduledMorning(result.settings.scheduled_morning);
        if (field === "keep_awake") {
          const nextPower = await api.powerStatus().catch(() => null);
          if (nextPower) {
            setPowerStatus(nextPower);
            onPowerStatusChanged?.(nextPower);
          }
        }
      }
      catch (reason) { setFieldErrors((current) => ({ ...current, [field]: fieldError(field, reason) })); }
    });
  }

  function changeField<K extends GeneralField>(field: K, value: GeneralSettingsValue[K]) { setSettings((current) => ({ ...current, [field]: value })); saveField(field, value); }
  async function chooseFolder(field: "worktrees_dir" | "discover_dirs") {
    const chosen = await chooseDialog({ directory: true, multiple: false });
    if (typeof chosen !== "string") return;
    if (field === "worktrees_dir") changeField(field, chosen); else changeField(field, [...(settings.discover_dirs ?? []), chosen]);
  }

  const error = (field: GeneralField) => fieldErrors[field] ? <small style={errorStyle}>{fieldErrors[field]}</small> : null;
  const dirs = settings.discover_dirs ?? [];
  return (
    <section className="pas-set-col" data-testid="settings-general">
      <SettingsHeader title="General" summary="Los cambios se guardan solos." />
      <div className="pas-set-pan"><h4><Bell size={16} aria-hidden="true" /> Avisos</h4><div className="pas-set-kv">
        <div className="pas-set-row"><div className="pas-set-row-copy"><b>Avisos de escritorio</b><span>Cuando una sesión te necesita o termina.</span></div><button type="button" role="switch" aria-checked={settings.notifications} id="general-notifications" aria-label="Avisos de escritorio" className={`pas-set-tgl${settings.notifications ? " is-on" : ""}`} style={controlStyle} onClick={() => changeField("notifications", !settings.notifications)} /></div>
        <div className="pas-set-row"><div className="pas-set-row-copy"><b>Avisar cuando la cuota pase el</b><span>Para cualquier cuenta de Claude, Codex o agy.</span>{error("quota_warn_percent")}</div><div style={{ ...controlStyle, display: "flex", alignItems: "center", gap: "6px" }}><input id="general-quota" className="pas-set-control" type="text" inputMode="numeric" value={String(settings.quota_warn_percent)} style={{ width: "54px", minWidth: "54px", textAlign: "right" }} onChange={(event) => setSettings((current) => ({ ...current, quota_warn_percent: Number(event.target.value.replace(/[^0-9.]/g, "")) }))} onBlur={() => saveField("quota_warn_percent", settings.quota_warn_percent)} /><span aria-hidden="true">%</span></div></div>
      </div></div>
      <div className="pas-set-pan"><h4><FolderOpen size={16} aria-hidden="true" /> Archivos y proyectos</h4><div className="pas-set-kv">
        <div className="pas-set-row"><div className="pas-set-row-copy"><b>Editor para abrir archivos</b><span>Rutas que tocás en el chat o la terminal.</span>{error("editor")}</div><input className="pas-set-control" style={{ ...inputStyle, ...controlStyle }} value={settings.editor ?? ""} placeholder="code -g" onChange={(event) => setSettings((current) => ({ ...current, editor: event.target.value || null }))} onBlur={() => saveField("editor", settings.editor)} /></div>
        <div className="pas-set-row"><div className="pas-set-row-copy"><b>Carpeta de worktrees</b><span>{settings.worktrees_dir || "Usar la carpeta predeterminada"}</span>{error("worktrees_dir")}</div><button type="button" className="pas-btn" style={controlStyle} onClick={() => void chooseFolder("worktrees_dir")}><FolderOpen size={16} aria-hidden="true" /> Elegir…</button></div>
        <div className="pas-set-row"><div className="pas-set-row-copy"><b>Dónde buscar proyectos</b><span>Para sugerirte repos al agregar un proyecto.</span>{error("discover_dirs")}{dirs.length > 0 && <span style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "8px" }}>{dirs.map((dir) => <button type="button" key={dir} className="pas-chip" onClick={() => changeField("discover_dirs", dirs.filter((candidate) => candidate !== dir))}>{dir}<X size={12} aria-hidden="true" /></button>)}</span>}</div><button type="button" className="pas-btn" style={controlStyle} onClick={() => void chooseFolder("discover_dirs")}><Plus size={16} aria-hidden="true" /> Agregar</button></div>
      </div></div>
      <div className="pas-set-pan"><h4><GearSix size={16} aria-hidden="true" /> Sesiones</h4><div className="pas-set-kv">
        <div className="pas-set-row"><div className="pas-set-row-copy"><b>Hora de mañana</b><span>La que se usa al programar un envío para mañana.</span>{error("scheduled_morning")}</div><input id="general-morning" className="pas-set-control" type="time" value={settings.scheduled_morning} style={{ ...inputStyle, ...controlStyle }} onChange={(event) => { const morning = normalizeTime(event.target.value); setSettings((current) => ({ ...current, scheduled_morning: morning })); saveField("scheduled_morning", morning); }} onBlur={(event) => saveField("scheduled_morning", normalizeTime(event.currentTarget.value))} /></div>
        <div className="pas-set-row"><div className="pas-set-row-copy"><b>Niveles de sub-agentes</b><span>Cuántos niveles puede abrir un agente con pas.</span>{error("max_worker_depth")}</div><div style={{ ...controlStyle, display: "inline-flex", alignItems: "center", border: "1px solid var(--field-line)", borderRadius: "8px", background: "var(--field-bg)", overflow: "hidden" }}><button type="button" className="pas-btn" aria-label="Disminuir niveles" style={{ borderRadius: 0, padding: "6px 8px" }} onClick={() => settings.max_worker_depth > 1 && changeField("max_worker_depth", settings.max_worker_depth - 1)}><Minus size={14} aria-hidden="true" /></button><input id="general-depth" type="text" readOnly aria-label="Niveles de sub-agentes" value={settings.max_worker_depth} style={{ width: "36px", border: 0, padding: "5px 10px", textAlign: "center", fontFamily: "var(--font-mono)", background: "transparent", color: "var(--tx)" }} /><button type="button" className="pas-btn" aria-label="Aumentar niveles" style={{ borderRadius: 0, padding: "6px 8px" }} onClick={() => changeField("max_worker_depth", settings.max_worker_depth + 1)}><Plus size={14} aria-hidden="true" /></button></div></div>
      </div></div>
      <div className="pas-set-pan">
        <h4><Coffee size={16} aria-hidden="true" /> {es.power.sectionTitle}</h4>
        <div className="pas-set-kv">
          <div className="pas-set-row is-stacked">
            <div className="pas-set-row-copy">
              <b>{es.power.keepAwakeTitle}</b>
              <span>{es.power.keepAwakeDesc}</span>
            </div>
            <div className="pas-seg-ctrl" role="radiogroup" aria-label={es.power.keepAwakeTitle}>
              {KEEP_AWAKE_MODES.map((mode) => {
                const selected = settings.keep_awake === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`pas-seg-opt${selected ? " is-selected" : ""}`}
                    onClick={() => changeField("keep_awake", mode)}
                  >
                    {es.power.modes[mode]}
                  </button>
                );
              })}
            </div>
            {shouldWarnPowerUnavailable(settings.keep_awake, powerStatus) && (
              <p className="pas-set-warn-line" role="status">{es.power.unavailableWarning}</p>
            )}
          </div>
        </div>
      </div>
      <p className="pas-set-hint">{es.power.note}</p>
      {loaded && <div className="pas-set-hint"><FileText size={16} aria-hidden="true" /> Se guarda en <code>{path}</code>. <button type="button" onClick={() => void api.openPath(path, "editor")}>Abrir el archivo</button></div>}
    </section>
  );
}
