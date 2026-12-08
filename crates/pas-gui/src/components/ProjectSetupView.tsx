import { useEffect, useState } from "react";
import {
  api,
  type SetupConfig,
  type SetupGetResult,
  type SetupSource,
  type SetupState,
} from "../api/pas";
import { canConvertOrcaYaml, stepLabel } from "../state/setup";

interface Props {
  projectId: string;
  projectName: string;
  onClose: () => void;
}

const EMPTY_CONFIG: SetupConfig = {
  copy: [],
  link: [],
  setup: [],
  teardown: [],
  wait_for_setup: true,
};

export function ProjectSetupView({ projectId, projectName, onClose }: Props) {
  const [info, setInfo] = useState<SetupGetResult | null>(null);
  const [tab, setTab] = useState<SetupSource>("repo");
  const [cfg, setCfg] = useState<SetupConfig>(EMPTY_CONFIG);
  const [copyInput, setCopyInput] = useState("");
  const [linkInput, setLinkInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<SetupState | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .setupGet(projectId)
      .then((res) => {
        if (cancelled) return;
        setInfo(res);
        if (res.repo_config) {
          setTab("repo");
          setCfg(res.repo_config);
        } else {
          setTab("local");
          setCfg(res.local_config);
        }
      })
      .catch((e) => {
        if (!cancelled) setErr(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  function switchTab(next: SetupSource) {
    setTab(next);
    setStatusMsg(null);
    setErr(null);
    if (!info) return;
    if (next === "repo") {
      setCfg(info.repo_config ?? EMPTY_CONFIG);
    } else {
      setCfg(info.local_config ?? EMPTY_CONFIG);
    }
  }

  function addChip(field: "copy" | "link", raw: string, clear: () => void) {
    const val = raw.trim();
    if (!val) return;
    if (!cfg[field].includes(val)) {
      setCfg({ ...cfg, [field]: [...cfg[field], val] });
    }
    clear();
  }

  function removeChip(field: "copy" | "link", idx: number) {
    setCfg({ ...cfg, [field]: cfg[field].filter((_, i) => i !== idx) });
  }

  function addCmd(field: "setup" | "teardown") {
    setCfg({ ...cfg, [field]: [...cfg[field], ""] });
  }

  function updateCmd(field: "setup" | "teardown", idx: number, val: string) {
    const next = [...cfg[field]];
    next[idx] = val;
    setCfg({ ...cfg, [field]: next });
  }

  function moveCmd(field: "setup" | "teardown", idx: number, dir: -1 | 1) {
    const target = idx + dir;
    if (target < 0 || target >= cfg[field].length) return;
    const next = [...cfg[field]];
    [next[idx], next[target]] = [next[target], next[idx]];
    setCfg({ ...cfg, [field]: next });
  }

  function removeCmd(field: "setup" | "teardown", idx: number) {
    setCfg({ ...cfg, [field]: cfg[field].filter((_, i) => i !== idx) });
  }

  async function onConvert() {
    setErr(null);
    try {
      const converted = await api.setupConvertOrcaYaml(projectId);
      const refreshed = await api.setupGet(projectId);
      setInfo(refreshed);
      setTab("repo");
      setCfg(converted);
      setStatusMsg("Convertido a .pas/worktree.toml");
    } catch (e) {
      setErr(String(e));
    }
  }

  async function onSave() {
    if (saving) return;
    setSaving(true);
    setErr(null);
    setStatusMsg(null);
    try {
      const cleaned: SetupConfig = {
        ...cfg,
        setup: cfg.setup.map((s) => s.trim()).filter(Boolean),
        teardown: cfg.teardown.map((s) => s.trim()).filter(Boolean),
      };
      await api.setupSave(projectId, tab, cleaned);
      const refreshed = await api.setupGet(projectId);
      setInfo(refreshed);
      setCfg(cleaned);
      setStatusMsg(
        tab === "repo"
          ? "Guardado en .pas/worktree.toml"
          : "Guardado solo en esta máquina",
      );
    } catch (e) {
      setErr(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function onTest() {
    if (testing) return;
    setTesting(true);
    setErr(null);
    setTestResult(null);
    try {
      const res = await api.setupTest(projectId);
      setTestResult(res);
    } catch (e) {
      setErr(String(e));
    } finally {
      setTesting(false);
    }
  }

  return (
    <div
      className="setup-sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="setup-sheet" role="dialog" aria-label="Preparar worktrees">
        <h2>
          <span>Preparar worktrees — {projectName}</span>
          <button
            type="button"
            className="setup-btn ghost"
            onClick={onClose}
            aria-label="Cerrar"
          >
            ×
          </button>
        </h2>

        <div className="setup-seg">
          <button
            type="button"
            className={tab === "repo" ? "on" : ""}
            onClick={() => switchTab("repo")}
          >
            Del repo (.pas/worktree.toml)
          </button>
          <button
            type="button"
            className={tab === "local" ? "on" : ""}
            onClick={() => switchTab("local")}
          >
            Solo en esta máquina
          </button>
        </div>

        {info?.error && (
          <div className="setup-trust">
            <span className="dot" />
            <div>{info.error}</div>
          </div>
        )}

        {tab === "repo" && info && canConvertOrcaYaml(info) && (
          <div className="setup-acts">
            <button type="button" className="setup-btn" onClick={onConvert}>
              Convertir orca.yaml a .pas/worktree.toml
            </button>
          </div>
        )}

        {tab === "repo" && info && !info.trusted && info.repo_hash && (
          <div className="setup-trust">
            <span className="dot" />
            <div>
              Este archivo del repo todavía no está aprobado para ejecutarse
              automáticamente en esta máquina.
            </div>
          </div>
        )}

        <div className="setup-f">
          <label>
            <b>Copiar archivos</b> desde la carpeta principal (ej. .env)
          </label>
          <div className="setup-fc">
            {cfg.copy.map((item, idx) => (
              <span className="chip" key={idx}>
                {item}
                <button
                  type="button"
                  onClick={() => removeChip("copy", idx)}
                  aria-label={`Quitar ${item}`}
                >
                  ×
                </button>
              </span>
            ))}
            <span className="add-input">
              <input
                type="text"
                placeholder=".env"
                value={copyInput}
                onChange={(e) => setCopyInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addChip("copy", copyInput, () => setCopyInput(""));
                  }
                }}
              />
              <button
                type="button"
                className="setup-btn"
                onClick={() => addChip("copy", copyInput, () => setCopyInput(""))}
              >
                + Agregar
              </button>
            </span>
          </div>
        </div>

        <div className="setup-f">
          <label>
            <b>Compartir carpetas</b> con enlace simbólico (ej. node_modules)
          </label>
          <div className="setup-fc">
            {cfg.link.map((item, idx) => (
              <span className="chip" key={idx}>
                {item}
                <button
                  type="button"
                  onClick={() => removeChip("link", idx)}
                  aria-label={`Quitar ${item}`}
                >
                  ×
                </button>
              </span>
            ))}
            <span className="add-input">
              <input
                type="text"
                placeholder="node_modules"
                value={linkInput}
                onChange={(e) => setLinkInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addChip("link", linkInput, () => setLinkInput(""));
                  }
                }}
              />
              <button
                type="button"
                className="setup-btn"
                onClick={() => addChip("link", linkInput, () => setLinkInput(""))}
              >
                + Agregar
              </button>
            </span>
          </div>
        </div>

        <div className="setup-f">
          <label>
            <b>Comandos de preparación</b> (en orden)
          </label>
          {cfg.setup.map((cmd, idx) => (
            <div className="setup-cm" key={idx}>
              <span className="n">{idx + 1}</span>
              <input
                type="text"
                value={cmd}
                placeholder="npm ci"
                onChange={(e) => updateCmd("setup", idx, e.target.value)}
              />
              <span className="r">
                <button
                  type="button"
                  onClick={() => moveCmd("setup", idx, -1)}
                  title="Subir"
                >
                  ↑
                </button>
                <button
                  type="button"
                  onClick={() => moveCmd("setup", idx, 1)}
                  title="Bajar"
                >
                  ↓
                </button>
                <button
                  type="button"
                  onClick={() => removeCmd("setup", idx)}
                  title="Quitar"
                >
                  ×
                </button>
              </span>
            </div>
          ))}
          <div>
            <button
              type="button"
              className="setup-btn"
              onClick={() => addCmd("setup")}
            >
              + Agregar comando
            </button>
          </div>
        </div>

        <div className="setup-f">
          <label>
            <b>Al borrar el worktree</b> (teardown, opcional)
          </label>
          {cfg.teardown.map((cmd, idx) => (
            <div className="setup-cm" key={idx}>
              <span className="n">{idx + 1}</span>
              <input
                type="text"
                value={cmd}
                placeholder="docker compose down"
                onChange={(e) => updateCmd("teardown", idx, e.target.value)}
              />
              <span className="r">
                <button
                  type="button"
                  onClick={() => removeCmd("teardown", idx)}
                  title="Quitar"
                >
                  ×
                </button>
              </span>
            </div>
          ))}
          <div>
            <button
              type="button"
              className="setup-btn"
              onClick={() => addCmd("teardown")}
            >
              + Agregar comando
            </button>
          </div>
        </div>

        <label className="setup-tgl">
          <div>
            Esperar a que termine antes de abrir el agente
            <small>Si lo apagás, el agente arranca mientras se prepara.</small>
          </div>
          <input
            type="checkbox"
            checked={cfg.wait_for_setup}
            onChange={(e) =>
              setCfg({ ...cfg, wait_for_setup: e.target.checked })
            }
            style={{ marginLeft: "auto" }}
          />
        </label>

        <p className="setup-hint">
          Variables disponibles: <code>$PAS_WORKTREE_PATH</code>,{" "}
          <code>$PAS_MAIN_PATH</code>, <code>$PAS_BRANCH</code>,{" "}
          <code>$PAS_WORKTREE_NAME</code>.
        </p>

        {err && <p style={{ color: "var(--err)", margin: 0 }}>{err}</p>}
        {statusMsg && <p style={{ color: "var(--ok)", margin: 0 }}>{statusMsg}</p>}
        {testResult && (
          <div className="setup-pan">
            <div className="setup-ph2">
              Prueba: {stepLabel(testResult)}
              {testResult.failed_message && (
                <small>{testResult.failed_message}</small>
              )}
            </div>
          </div>
        )}

        <div className="ft">
          <button
            type="button"
            className="setup-btn"
            disabled={testing}
            onClick={onTest}
          >
            {testing ? "Probando…" : "Probar en worktree temporal"}
          </button>
          <button type="button" className="setup-btn ghost" onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            className="setup-btn go"
            disabled={saving}
            onClick={onSave}
          >
            {saving ? "Guardando…" : "Guardar"}
          </button>
        </div>
      </div>
    </div>
  );
}
