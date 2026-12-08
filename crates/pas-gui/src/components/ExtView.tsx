import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  ArrowsClockwise,
  Check,
  GitDiff,
  LinkSimple,
  MagnifyingGlass,
  WarningCircle,
} from "@phosphor-icons/react";
import {
  api,
  type ExtensionAgent,
  type ExtListResult,
  type McpRow,
  type SkillRow,
} from "../api/pas";
import { AgentLogo, type AgentLogoKind } from "./AgentLogo";
import "./ext.css";

const agents: ExtensionAgent[] = ["claude", "codex", "agy"];
const agentLogoKinds: Record<ExtensionAgent, AgentLogoKind> = {
  claude: "claude",
  codex: "codex",
  agy: "antigravity",
};
export function formatCommandPreview(argv: string[]): string {
  return argv.map((part) => JSON.stringify(part)).join(" ");
}

export function ExtView() {
  const [data, setData] = useState<ExtListResult>({ skills: [], mcp: [] });
  const [tab, setTab] = useState<"skills" | "mcp">("skills");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    api
      .extList()
      .then(setData)
      .catch((e) => setError(`No pude leer extensiones. ${String(e)}`));
  useEffect(() => {
    void load();
  }, []);
  const rows = useMemo(
    () =>
      (tab === "skills" ? data.skills : data.mcp).filter((row) =>
        row.name.toLowerCase().includes(query.toLowerCase()),
      ),
    [data, tab, query],
  );
  const shared =
    tab === "skills" ? rows.filter((row) => (row as SkillRow).shared) : rows;
  const agentOnly =
    tab === "skills" ? rows.filter((row) => !(row as SkillRow).shared) : [];
  return (
    <section className="pas-ext-view" aria-label="Skills y MCP">
      <header className="pas-ext-head">
        <div>
          <h1>Skills y MCP</h1>
          <p>
            Revisá qué conoce cada agente y compartilo sin exponer secretos.
          </p>
        </div>
        <button
          type="button"
          className="pas-pane-btn"
          onClick={() => void load()}
          aria-label="Actualizar extensiones"
        >
          <ArrowsClockwise size={20} />
        </button>
      </header>
      {error && (
        <p className="pas-ext-error" role="alert">
          {error}
        </p>
      )}
      <div className="pas-ext-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "skills"}
          onClick={() => setTab("skills")}
        >
          Skills · {data.skills.length}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "mcp"}
          onClick={() => setTab("mcp")}
        >
          MCP · {data.mcp.length}
        </button>
      </div>
      <label className="pas-ext-search">
        <MagnifyingGlass size={16} aria-hidden="true" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar skill o servidor"
          aria-label="Buscar skill o servidor"
        />
      </label>
      {rows.length === 0 ? (
        <div className="pas-ext-empty" role="status">
          <p>
            {query.trim()
              ? tab === "skills"
                ? "No encontré skills con ese nombre."
                : "No encontré servidores MCP con ese nombre."
              : tab === "skills"
                ? "Todavía no hay skills configuradas. Cuando agregues una en ~/.agents/skills o en algún agente, aparece acá."
                : "Todavía no hay servidores MCP configurados en Claude, Codex ni agy."}
          </p>
        </div>
      ) : (
        <div className="pas-ext-layout">
          <div className="pas-ext-table">
            <div className="pas-ext-grid pas-ext-agent-head">
              <strong>{tab === "skills" ? "Skill" : "Servidor"}</strong>
              {agents.map((agent) => (
                <span
                  key={agent}
                  className="pas-ext-agent-head-cell"
                  data-testid="ext-agent-head"
                  data-agent={agent}
                >
                  <AgentLogo agent={agentLogoKinds[agent]} size={20} />
                </span>
              ))}
            </div>
            {tab === "skills" && shared.length > 0 && (
              <SkillGroupLabel label="Compartidas · ~/.agents/skills" />
            )}
            {shared.map((item) => (
              <ExtRow
                key={item.name}
                item={item}
                tab={tab}
                selected={selected === item.name}
                onSelect={setSelected}
              />
            ))}
            {tab === "skills" && agentOnly.length > 0 && (
              <SkillGroupLabel label="Solo de un agente" />
            )}
            {agentOnly.map((item) => (
              <ExtRow
                key={item.name}
                item={item}
                tab={tab}
                selected={selected === item.name}
                onSelect={setSelected}
              />
            ))}
            {tab === "skills" && (
              <p className="pas-ext-legend">
                <GitDiff size={16} /> versión distinta de la compartida: tocá para
                ver qué cambia
              </p>
            )}
          </div>
          <ExtDetail
            tab={tab}
            row={rows.find((r) => r.name === selected) ?? null}
            onDone={() => void load()}
          />
        </div>
      )}
    </section>
  );
}
function SkillGroupLabel({ label }: { label: string }) {
  return <div className="pas-ext-group">{label}</div>;
}
function ExtRow({
  item,
  tab,
  selected,
  onSelect,
}: {
  item: SkillRow | McpRow;
  tab: "skills" | "mcp";
  selected: boolean;
  onSelect: (name: string) => void;
}) {
  return (
    <button
      type="button"
      className={`pas-ext-row pas-ext-grid${selected ? " is-selected" : ""}`}
      data-testid="ext-row"
      data-name={item.name}
      onClick={() => onSelect(item.name)}
    >
      <span className="pas-ext-name">
        <strong>{item.name}</strong>
        {tab === "skills" ? (
          <small>{(item as SkillRow).desc}</small>
        ) : (
          <small>{(item as McpRow).kind}</small>
        )}
      </span>
      {agents.map((agent) => (
        <ExtCell
          key={agent}
          agent={agent}
          state={
            tab === "skills"
              ? ((item as SkillRow).per_agent[agent] ?? "Missing")
              : (item as McpRow).defs[agent]
                ? "Has"
                : "Missing"
          }
        />
      ))}
    </button>
  );
}
function ExtCell({ agent, state }: { agent: ExtensionAgent; state: string }) {
  const normalized = state.toLowerCase();
  const title =
    normalized === "builtin"
      ? "incluida en el agente"
      : normalized === "plugin"
        ? "viene de un plugin"
        : normalized === "brokenlink"
          ? "enlace roto"
          : undefined;
  return (
    <span
      className="pas-ext-cell"
      data-testid="ext-cell"
      data-agent={agent}
      data-state={normalized}
      title={title}
    >
      {normalized === "has" ? (
        <Check size={16} />
      ) : normalized === "differs" ? (
        <GitDiff size={16} />
      ) : ["builtin", "plugin", "brokenlink"].includes(normalized) ? (
        <WarningCircle size={16} />
      ) : null}
    </span>
  );
}
function ExtDetail({
  tab,
  row,
  onDone,
}: {
  tab: "skills" | "mcp";
  row: SkillRow | McpRow | null;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<string[] | null>(null);
  if (!row)
    return (
      <aside className="pas-ext-detail">
        <p>Elegí una fila para ver sus acciones.</p>
      </aside>
    );
  const current = row;
  const agent =
    agents.find((a) =>
      tab === "skills"
        ? !(current as SkillRow).per_agent[a] ||
          (current as SkillRow).per_agent[a] === "Missing"
        : !(current as McpRow).defs[a],
    ) ?? "codex";
  async function act() {
    setBusy(true);
    try {
      if (tab === "skills") await api.extSkillLink(current.name, agent);
      else {
        const source = agents.find((a) => Boolean((current as McpRow).defs[a]));
        if (source) await api.extMcpCopy(current.name, source, agent);
      }
      onDone();
    } finally {
      setBusy(false);
    }
  }
  async function showPreview() {
    if (tab !== "mcp") return;
    const source = agents.find((a) => Boolean((current as McpRow).defs[a]));
    if (source)
      setPreview((await api.extMcpPreview(current.name, source, agent)).argv);
  }
  return (
    <aside className="pas-ext-detail">
      <h2>{row.name}</h2>
      <p>
        {tab === "skills"
          ? (row as SkillRow).desc
          : `Servidor ${(row as McpRow).kind}.`}
      </p>
      {preview && (
        <pre className="pas-ext-command">{formatCommandPreview(preview)}</pre>
      )}
      {tab === "mcp" && (
        <button
          type="button"
          className="pas-pane-btn"
          onClick={() => void showPreview()}
        >
          Ver comando completo
        </button>
      )}
      <button
        type="button"
        className="pas-btn-primary"
        disabled={busy}
        onClick={() => void act()}
      >
        {tab === "skills" ? <LinkSimple size={16} /> : <ArrowRight size={16} />}{" "}
        {busy ? "Actualizando…" : `Darle a ${agent}`}
      </button>
    </aside>
  );
}
