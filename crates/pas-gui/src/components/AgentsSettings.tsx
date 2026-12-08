import { useEffect, useState } from "react";
import { ArrowClockwise } from "@phosphor-icons/react";
import { api, type AgentKind, type AgentVersionInfo, type SessionMode } from "../api/pas";
import { AgentLogo } from "./AgentLogo";
import { agentOpenMode, saveAgentOpenMode } from "../state/agentOpenMode";
import { SettingsHeader } from "./PageChrome";

const AGENT_NAMES: Record<AgentKind, string> = {
  claude: "Claude",
  codex: "Codex",
  agy: "agy",
};
const SUPPORTED_AGENTS: AgentKind[] = ["claude", "codex", "agy"];

export function AgentsSettings() {
  const [versions, setVersions] = useState<AgentVersionInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [updatingAgent, setUpdatingAgent] = useState<AgentKind | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [checkedLabel, setCheckedLabel] = useState<string>("");
  const [openModes, setOpenModes] = useState<Record<AgentKind, SessionMode>>(() => Object.fromEntries(SUPPORTED_AGENTS.map((agent) => [agent, agentOpenMode(agent)])) as Record<AgentKind, SessionMode>);
  const visibleVersions: AgentVersionInfo[] = versions.length > 0
    ? versions
    : loading
      ? SUPPORTED_AGENTS.map((agent) => ({ agent, open_sessions: 0, version: null, error: null, open_warning: null }))
      : [];

  async function refresh() {
    setLoading(true);
    try {
      const list = await api.agentsVersions();
      setVersions(list);
      setCheckedLabel("revisado recién");
    } catch (err) {
      setUpdateError(String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    void api
      .onAgentsUpdateOutput((ev) => {
        setLines((prev) => [...prev, ev.line]);
      })
      .then((u) => {
        unlisten = u;
      });
    return () => {
      unlisten?.();
    };
  }, []);

  async function handleUpdate(agent: AgentKind) {
    setUpdatingAgent(agent);
    setLines([`$ ${agent} update`]);
    setUpdateError(null);
    try {
      const res = await api.agentsUpdate(agent);
      if (res.error) {
        setUpdateError(res.error);
      }
      await refresh();
    } catch (err) {
      setUpdateError(String(err));
    } finally {
      setUpdatingAgent(null);
    }
  }

  return (
    <div className="pas-set-col">
      <SettingsHeader title="Agentes" />
      <div className="pas-set-pan">
        <h4>
          <span>Versiones</span>
          {checkedLabel && <small>{checkedLabel}</small>}
        </h4>

        {loading && versions.length === 0 && (
          <p className="pas-set-hint">Leyendo versiones instaladas…</p>
        )}

        {visibleVersions.map((v) => {
          const isUpdating = updatingAgent === v.agent;
          return (
            <div key={v.agent} className="pas-set-agv-wrap" data-agent-row>
              <div className="pas-set-agv">
                <AgentLogo
                  agent={v.agent === "agy" ? "antigravity" : v.agent}
                  size={20}
                />
                <b>{AGENT_NAMES[v.agent]}</b>
                <code>{v.version ?? "—"}</code>
                <span className={`nw${isUpdating ? "" : " mu"}`}>
                  {isUpdating ? (
                    <>
                      <span className="pas-chat-spin" aria-hidden="true" />
                      <span>actualizando</span>
                    </>
                  ) : loading && versions.length === 0 ? (
                    "consultando…"
                  ) : v.error ? (
                    "no detectado"
                  ) : (
                    "instalada"
                  )}
                </span>
                {v.error ? <span className="pas-set-hint">{v.open_sessions > 0 ? "No pude leer la versión" : "No está instalado"}</span> : null}
                <button type="button" className="pas-btn is-ghost" disabled={updatingAgent !== null} onClick={() => void handleUpdate(v.agent)}>{v.error ? "Buscar actualización" : "Actualizar"}</button>
              </div>
              <div className="pas-set-row pas-agent-open-mode" data-testid="agent-open-mode" data-agent={v.agent}>
                <div className="pas-set-row-copy"><b>Abrir nuevas sesiones</b><span>Modo preseleccionado para {AGENT_NAMES[v.agent]}.</span></div>
                <div className="pas-seg-ctrl" role="radiogroup" aria-label={`Modo de ${AGENT_NAMES[v.agent]}`}>
                  {(["chat", "terminal"] as SessionMode[]).map((mode) => (
                    <button key={mode} type="button" role="radio" aria-checked={openModes[v.agent] === mode} className={`pas-seg-opt${openModes[v.agent] === mode ? " is-selected" : ""}`} onClick={() => { saveAgentOpenMode(v.agent, mode); setOpenModes((prev) => ({ ...prev, [v.agent]: mode })); }}>
                      {mode === "chat" ? "Chat" : "Terminal"}
                    </button>
                  ))}
                </div>
              </div>
              {v.open_warning && (
                <p className="pas-set-hint" style={{ margin: "2px 0 6px 32px" }}>
                  {v.open_warning}
                </p>
              )}
            </div>
          );
        })}

        {lines.length > 0 && (
          <div className="pas-set-term" role="log" aria-live="polite">
            {lines.map((line, i) => (
              <div key={i} className={i === 0 ? "d" : undefined}>
                {line}
              </div>
            ))}
          </div>
        )}

        {updateError && <p className="pas-field-error">{updateError}</p>}

        <div className="pas-set-hint">
          Usa el comando de cada uno (<code>claude update</code>, <code>codex update</code>, <code>agy update</code>). Solo busca versiones cuando tocás &ldquo;Revisar&rdquo;. Las sesiones abiertas siguen con la versión vieja hasta que las reinicies.
        </div>

        <div className="pas-set-acts">
          <button
            type="button"
            className="pas-btn is-ghost"
            disabled={loading || updatingAgent !== null}
            onClick={() => void refresh()}
          >
            <ArrowClockwise size={16} aria-hidden="true" />
            <span>Revisar</span>
          </button>
        </div>
      </div>
    </div>
  );
}
