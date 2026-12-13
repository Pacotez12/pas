import { useEffect, useRef, useState } from "react";
import { CaretRight, Warning } from "@phosphor-icons/react";
import {
  api,
  type AgentKind,
  type AgentUpdateResult,
  type AgentVersionInfo,
  type SessionMode,
} from "../api/pas";
import { es } from "../i18n/es";
import { agentOpenMode, saveAgentOpenMode } from "../state/agentOpenMode";
import { AgentLogo } from "./AgentLogo";
import { SettingsHeader } from "./PageChrome";

const SUPPORTED_AGENTS: AgentKind[] = ["claude", "codex", "agy"];
const SESSION_MODES: SessionMode[] = ["chat", "terminal"];

export type AgentRowStatus =
  | { kind: "idle" }
  | { kind: "updating" }
  | { kind: "updated"; version: string }
  | { kind: "unchanged" }
  | { kind: "error"; detail: string };

export function resolveAgentUpdateResult(params: {
  agent: AgentKind;
  previousVersion: string | null;
  result?: AgentUpdateResult | null;
  refreshedVersion?: string | null;
  outputLines: string[];
  thrownError?: string | null;
}): AgentRowStatus {
  const { previousVersion, result, refreshedVersion, outputLines, thrownError } = params;
  const errorMessage =
    thrownError?.trim() ||
    result?.error?.trim() ||
    (result?.exit_code != null && result.exit_code !== 0
      ? `Código de salida ${result.exit_code}`
      : "");

  if (thrownError || result?.error || (result?.exit_code != null && result.exit_code !== 0)) {
    const lines = [...outputLines];
    if (errorMessage && lines[lines.length - 1] !== errorMessage) {
      lines.push(errorMessage);
    }
    return { kind: "error", detail: lines.join("\n") };
  }

  const nextVersion = refreshedVersion ?? result?.version ?? null;
  if (nextVersion && nextVersion !== previousVersion) {
    return { kind: "updated", version: nextVersion };
  }
  return { kind: "unchanged" };
}

export interface AgentSettingsRowProps {
  info: AgentVersionInfo;
  loading: boolean;
  status: AgentRowStatus;
  anyUpdating: boolean;
  openMode: SessionMode;
  onChangeOpenMode: (agent: AgentKind, mode: SessionMode) => void;
  onUpdate: (agent: AgentKind) => void;
}

export function AgentSettingsRow({
  info,
  loading,
  status,
  anyUpdating,
  openMode,
  onChangeOpenMode,
  onUpdate,
}: AgentSettingsRowProps) {
  const name = es.agents.names[info.agent];
  const notInstalled = Boolean(info.error) && !info.version;
  const isUpdating = status.kind === "updating";
  const subtext = notInstalled
    ? es.agents.notInstalled
    : info.version
      ? es.agents.version(info.version)
      : loading
        ? es.agents.loadingVersion
        : es.agents.notInstalled;

  return (
    <div className="pas-set-agv-wrap" data-agent-row>
      <div className="pas-set-agv">
        <span className={`pas-set-agv-logo${notInstalled ? " is-dim" : ""}`}>
          <AgentLogo
            agent={info.agent === "agy" ? "antigravity" : info.agent}
            size={28}
          />
        </span>

        <div className="pas-set-agv-info">
          <b>{name}</b>
          <span className="pas-set-agv-sub">{subtext}</span>
        </div>

        {!notInstalled && (
          <button
            type="button"
            className="pas-btn pas-set-agv-btn"
            disabled={anyUpdating || (loading && !info.version)}
            onClick={() => onUpdate(info.agent)}
          >
            {isUpdating ? (
              <>
                <span className="pas-set-agv-spin" aria-hidden="true" />
                <span>{es.agents.updating}</span>
              </>
            ) : status.kind === "error" ? (
              es.agents.retry
            ) : (
              es.agents.update
            )}
          </button>
        )}

        {!notInstalled && (
          <div
            className="pas-set-row pas-set-agv-mode pas-agent-open-mode"
            data-testid="agent-open-mode"
            data-agent={info.agent}
          >
            <span>{es.agents.openModeLabel}</span>
            <div
              className="pas-seg-ctrl"
              role="radiogroup"
              aria-label={es.agents.openModeAriaLabel(name)}
            >
              {SESSION_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={openMode === mode}
                  className={`pas-seg-opt${openMode === mode ? " is-selected" : ""}`}
                  onClick={() => onChangeOpenMode(info.agent, mode)}
                >
                  {mode === "chat" ? es.agents.modeChat : es.agents.modeTerminal}
                </button>
              ))}
            </div>
          </div>
        )}

        {isUpdating && (
          <p className="pas-set-agv-prog">{es.agents.updatingNote}</p>
        )}
        {status.kind === "updated" && (
          <p className="pas-set-agv-prog is-ok">{es.agents.updatedTo(status.version)}</p>
        )}
        {status.kind === "unchanged" && (
          <p className="pas-set-agv-prog is-ok">{es.agents.alreadyLatest}</p>
        )}
        {status.kind === "error" && (
          <div className="pas-set-agv-err" role="alert">
            <Warning
              size={14}
              weight="fill"
              className="pas-set-agv-err-ico"
              aria-hidden="true"
            />
            <div className="pas-set-agv-err-body">
              <b>{es.agents.updateFailedTitle(name)}</b>
              <span>{es.agents.updateFailedHint}</span>
              <details className="pas-set-agv-det">
                <summary>
                  <CaretRight
                    size={12}
                    weight="bold"
                    className="pas-set-agv-caret"
                    aria-hidden="true"
                  />
                  <span>{es.agents.technicalDetail}</span>
                </summary>
                <pre>{status.detail}</pre>
              </details>
            </div>
          </div>
        )}

        {info.open_warning && (
          <p className="pas-set-hint pas-set-agv-warn">{info.open_warning}</p>
        )}
      </div>
    </div>
  );
}

export function AgentsSettings() {
  const [versions, setVersions] = useState<AgentVersionInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [updatingAgent, setUpdatingAgent] = useState<AgentKind | null>(null);
  const [statusByAgent, setStatusByAgent] = useState<Partial<Record<AgentKind, AgentRowStatus>>>({});
  const [openModes, setOpenModes] = useState<Record<AgentKind, SessionMode>>(
    () =>
      Object.fromEntries(
        SUPPORTED_AGENTS.map((agent) => [agent, agentOpenMode(agent)]),
      ) as Record<AgentKind, SessionMode>,
  );
  const outputByAgentRef = useRef<Partial<Record<AgentKind, string[]>>>({});

  const visibleVersions: AgentVersionInfo[] =
    versions.length > 0
      ? versions
      : SUPPORTED_AGENTS.map((agent) => ({
          agent,
          open_sessions: 0,
          version: null,
          error: null,
          open_warning: null,
        }));

  async function refreshVersions(): Promise<AgentVersionInfo[] | null> {
    setLoading(true);
    setLoadError(false);
    try {
      const list = await api.agentsVersions();
      setVersions(list);
      return list;
    } catch {
      setLoadError(true);
      return null;
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refreshVersions();
  }, []);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    void api
      .onAgentsUpdateOutput((ev) => {
        const list = outputByAgentRef.current[ev.agent] ?? [];
        list.push(ev.line);
        outputByAgentRef.current[ev.agent] = list;
      })
      .then((u) => {
        if (!active) u();
        else unlisten = u;
      });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  async function handleUpdate(agent: AgentKind) {
    const previousVersion =
      versions.find((item) => item.agent === agent)?.version ?? null;
    outputByAgentRef.current[agent] = [`$ ${agent} update`];
    setUpdatingAgent(agent);
    setStatusByAgent((prev) => ({ ...prev, [agent]: { kind: "updating" } }));

    let result: AgentUpdateResult | null = null;
    let thrownError: string | null = null;
    try {
      result = await api.agentsUpdate(agent);
    } catch (err) {
      thrownError = String(err);
    }

    const refreshed = await refreshVersions();
    const refreshedVersion =
      refreshed?.find((item) => item.agent === agent)?.version ?? null;
    const outcome = resolveAgentUpdateResult({
      agent,
      previousVersion,
      result,
      refreshedVersion,
      outputLines: outputByAgentRef.current[agent] ?? [],
      thrownError,
    });

    setStatusByAgent((prev) => ({ ...prev, [agent]: outcome }));
    setUpdatingAgent(null);
  }

  function handleChangeOpenMode(agent: AgentKind, mode: SessionMode) {
    saveAgentOpenMode(agent, mode);
    setOpenModes((prev) => ({ ...prev, [agent]: mode }));
  }

  return (
    <section className="pas-set-col">
      <SettingsHeader title={es.agents.title} summary={es.agents.summary} />

      <div className="pas-set-pan pas-set-agv-card">
        {loadError && versions.length === 0 ? (
          <div className="pas-set-agv-load-err">
            <p className="pas-field-error" role="alert">
              {es.agents.loadError}
            </p>
          </div>
        ) : (
          visibleVersions.map((info) => (
            <AgentSettingsRow
              key={info.agent}
              info={info}
              loading={loading}
              status={statusByAgent[info.agent] ?? { kind: "idle" }}
              anyUpdating={updatingAgent !== null}
              openMode={openModes[info.agent]}
              onChangeOpenMode={handleChangeOpenMode}
              onUpdate={(agent) => void handleUpdate(agent)}
            />
          ))
        )}
      </div>

      <p className="pas-set-hint pas-set-agv-note">
        <b>{es.agents.noteModesBoldChat}</b> {es.agents.noteModesMid}{" "}
        <b>{es.agents.noteModesBoldTerminal}</b> {es.agents.noteModesEnd}
      </p>
      <p className="pas-set-hint pas-set-agv-note">{es.agents.noteUpdate}</p>
    </section>
  );
}
