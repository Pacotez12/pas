import { useEffect, useMemo, useState } from "react";
import { ArrowClockwise, CaretDown, ChartBar, FolderDashed, Info } from "@phosphor-icons/react";
import type { AccountInfo, AgentKind, ProjectInfo, SessionInfo, UsageDay, UsageQueryResult, UsageRow } from "../../api/pas";
import { api } from "../../api/pas";
import { AgentLogo } from "../AgentLogo";
import { PageHeader, PasEmpty } from "../PageChrome";
import { EMPTY_TEXT, delta, formatPct, formatTokens, groupUsageByProject, loadFilters, saveFilters, unreadableText, type UsageFilters, type UsageProjectGroup } from "../../state/usage";
import "./usage.css";

const AGENTS: Array<{ id: AgentKind; label: string }> = [
  { id: "claude", label: "Claude" }, { id: "codex", label: "Codex" }, { id: "agy", label: "agy" },
];
const ACCENT_SCALE = ["var(--acc)", "var(--acc2)", "color-mix(in srgb, var(--acc) 62%, var(--surf))", "color-mix(in srgb, var(--acc) 44%, var(--surf))", "color-mix(in srgb, var(--acc) 28%, var(--surf))"];

function range(period: UsageFilters["period"]): { from: number; to: number } {
  const end = new Date();
  end.setHours(24, 0, 0, 0);
  const days = period === "today" ? 1 : period === "30d" ? 30 : 7;
  return { from: Math.floor(end.getTime() / 1000) - days * 86400, to: Math.floor(end.getTime() / 1000) };
}

function projectLabel(id: string | null, projects: Map<string, ProjectInfo>): string {
  return id ? projects.get(id)?.name ?? "Proyecto desconocido" : "Fuera de proyectos";
}

function agentLogo(agent: AgentKind) {
  return <AgentLogo agent={agent === "agy" ? "antigravity" : agent} size={16} />;
}

function Kpi({ label, value, detail, change }: { label: string; value: string; detail?: string; change?: { text: string; up: boolean } | null }) {
  return <article className="usage-kpi"><span>{label}</span><strong>{value}</strong>{detail && <small>{detail}</small>}{change && <em className={change.up ? "is-up" : "is-down"}>{change.text} vs. anterior</em>}</article>;
}

function DailyChart({ days, previousDays, projects }: { days: UsageDay[]; previousDays: UsageDay[]; projects: Map<string, ProjectInfo> }) {
  const max = Math.max(1, ...days.flatMap((d, index) => [d.output, previousDays[index]?.output ?? 0]));
  return <section className="usage-panel usage-daily"><div className="usage-panel-heading"><div><h2>Por día</h2><small>tokens de salida</small></div><span className="usage-legend"><i className="usage-dot" />este período <i className="usage-dot is-muted" />anterior</span></div>
    <div className="usage-chart" aria-label="Salida por día">
      {days.length === 0 ? <p className="usage-muted">Sin datos para este período.</p> : days.map((day, index) => <div className="usage-day" key={day.ts} title={`${day.date}: ${formatTokens(day.output)} · ${day.turns} turnos · más en ${projectLabel(day.top_project_id ?? null, projects)}`}><div className="usage-bars"><i style={{ height: `${Math.max(4, (day.output / max) * 100)}%` }} /><i className="is-previous" style={{ height: `${Math.max(3, ((previousDays[index]?.output ?? 0) / max) * 100)}%` }} /></div><small>{new Date(day.ts * 1000).toLocaleDateString("es-PY", { weekday: "short" }).replace(".", "")}</small></div>)}
    </div>
  </section>;
}

function ProjectDonut({ items }: { items: UsageProjectGroup[] }) {
  const total = items.reduce((sum, item) => sum + item.output, 0);
  let cursor = 0;
  const stops = items.map((item, i) => { const start = cursor; cursor += total ? item.output / total * 100 : 0; return `${item.project_id === null ? "var(--faint)" : ACCENT_SCALE[i % ACCENT_SCALE.length]} ${start}% ${cursor}%`; }).join(", ");
  return <div className="usage-donut-wrap"><div className="usage-donut" style={{ background: total ? `conic-gradient(${stops})` : "var(--surf3)" }}><div><strong>{formatTokens(total)}</strong><small>salida</small></div></div></div>;
}

function ProjectPanel({ items, projects }: { items: UsageQueryResult["by_project"]; projects: Map<string, ProjectInfo> }) {
  const ordered = groupUsageByProject(items); const max = Math.max(1, ...ordered.map((item) => item.output));
  return <section className="usage-panel usage-projects"><div className="usage-panel-heading"><div><h2>Por proyecto</h2><small>tokens de salida</small></div></div><div className="usage-project-body"><ProjectDonut items={ordered} /><div className="usage-project-list">{ordered.map((item, i) => <div className={`usage-project-group${item.project_id === null ? " is-outside" : ""}`} key={`${item.project_id ?? "outside"}`}><div className="usage-project-row"><strong>{projectLabel(item.project_id, projects)}</strong><div className="usage-project-bar"><i style={{ width: `${item.output / max * 100}%`, background: item.project_id === null ? "var(--faint)" : ACCENT_SCALE[i % ACCENT_SCALE.length] }} /></div><b>{formatTokens(item.output)}</b></div>{item.worktrees.length > 1 && <div className="usage-worktree-list">{item.worktrees.map((worktree) => <div className="usage-worktree-row" key={`${item.project_id ?? "outside"}-${worktree.path ?? "root"}`}><span>{worktree.name}</span><div className="usage-project-bar"><i style={{ width: `${worktree.output / item.output * 100}%` }} /></div><b>{formatTokens(worktree.output)}</b></div>)}</div>}</div>)}</div></div></section>;
}

function Heatmap({ heat }: { heat: number[][] }) {
  const max = Math.max(1, ...heat.flat());
  return <section className="usage-panel"><div className="usage-panel-heading"><div><h2>Cuándo trabajás</h2><small>turnos por hora</small></div></div><div className="usage-heatmap">{heat.map((row, day) => <div className="usage-heat-row" key={day}><small>{["lun", "mar", "mié", "jue", "vie", "sáb", "dom"][day]}</small>{row.map((value, hour) => <i key={hour} title={`${hour}:00 · ${value} turnos`} style={{ opacity: value ? 0.25 + value / max * 0.75 : 0.06 }} />)}</div>)}</div><div className="usage-hours"><span>0</span><span>6</span><span>12</span><span>18</span><span>23</span></div></section>;
}

function UsageTable({ rows, projects, accounts, onRowClick }: { rows: UsageRow[]; projects: Map<string, ProjectInfo>; accounts: Map<string, AccountInfo>; onRowClick: (row: UsageRow) => void }) {
  return <section className="usage-panel usage-table-panel"><div className="usage-panel-heading"><div><h2>Detalle</h2><small>por agente y cuenta</small></div></div><div className="usage-table-wrap"><table><thead><tr><th>Proyecto</th><th>Agente y cuenta</th><th>Turnos</th><th>Salida</th><th>% caché</th></tr></thead><tbody>{rows.map((row) => <tr key={`${row.project_id}-${row.agent}-${row.account_id}`} tabIndex={0} onClick={() => onRowClick(row)} onKeyDown={(e) => { if (e.key === "Enter") onRowClick(row); }}><td>{projectLabel(row.project_id, projects)}</td><td><span className="usage-agent">{agentLogo(row.agent)}<span>{AGENTS.find((a) => a.id === row.agent)?.label}<small>{row.account_id ? accounts.get(row.account_id)?.name ?? "Cuenta" : "Sin cuenta"}</small></span></span></td><td>{row.turns.toLocaleString("es-PY")}</td><td>{formatTokens(row.output)}</td><td>{formatPct(row.cache_ratio)}</td></tr>)}</tbody></table></div></section>;
}

export function UsageView({ projects, accounts, sessions, onOpenSession }: { projects: ProjectInfo[]; accounts: AccountInfo[]; sessions: SessionInfo[]; onOpenSession: (id: string) => void }) {
  const [filters, setFilters] = useState<UsageFilters>(() => loadFilters());
  const [data, setData] = useState<UsageQueryResult | null>(null);
  const [previousDays, setPreviousDays] = useState<UsageDay[]>([]);
  const [loading, setLoading] = useState(true);
  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const accountMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const load = async (next: UsageFilters) => {
    setLoading(true);
    const r = range(next.period);
    const params = { ...r, account_id: next.account, agent: next.agent };
    let result = await api.usageQuery(params);
    if (result.scanned_at === 0 || Date.now() / 1000 - result.scanned_at > 60) {
      await api.usageRescan();
      result = await api.usageQuery(params);
    }
    const span = r.to - r.from;
    const previous = await api.usageQuery({ ...params, from: r.from - span, to: r.from });
    setData(result); setPreviousDays(previous.by_day); setLoading(false);
  };
  useEffect(() => { void load(filters).catch(() => setLoading(false)); }, [filters.period, filters.account, filters.agent]);
  const change = (patch: Partial<UsageFilters>) => { const next = { ...filters, ...patch }; setFilters(next); saveFilters(next); };
  const outside = data?.totals.turns === 0 && data?.totals.output === 0;
  const top = data ? groupUsageByProject(data.by_project)[0] : null;
  const rowClick = (row: UsageRow) => { const session = sessions.find((s) => s.project_id === row.project_id && (s.account_id === row.account_id || row.account_id === null) && (s.command.join(" ").toLowerCase().includes(row.agent) || accountMap.get(s.account_id ?? "")?.agent === row.agent)); if (session) onOpenSession(session.id); };
  return <div className="usage-view" data-testid="usage-view"><PageHeader title="Uso" summary={filters.period === "today" ? "Hoy" : filters.period === "30d" ? "Últimos 30 días" : "Últimos 7 días"} actions={<div className="usage-filters"><div className="usage-segment">{(["today", "7d", "30d"] as const).map((period) => <button key={period} className={filters.period === period ? "is-active" : ""} onClick={() => change({ period })}>{period === "today" ? "Hoy" : period}</button>)}</div><label><select value={filters.account ?? ""} onChange={(e) => change({ account: e.target.value || null })}><option value="">Todas las cuentas</option>{accounts.map((a) => <option value={a.id} key={a.id}>{a.name}</option>)}</select><CaretDown size={13} /></label><label><select value={filters.agent ?? ""} onChange={(e) => change({ agent: (e.target.value || null) as AgentKind | null })}><option value="">Todos los agentes</option>{AGENTS.map((a) => <option value={a.id} key={a.id}>{a.label}</option>)}</select><CaretDown size={13} /></label><button className="usage-refresh" onClick={() => void api.usageRescan().then(() => load(filters))} title="Actualizar uso"><ArrowClockwise size={16} /></button></div>} />
    {loading ? <div className="usage-loading">Cargando uso…</div> : outside ? <PasEmpty icon={<ChartBar />}>{EMPTY_TEXT}</PasEmpty> : data && <><div className="usage-kpis"><Kpi label="Turnos" value={data.totals.turns.toLocaleString("es-PY")} change={delta(data.totals.turns, data.previous.turns)} /><Kpi label="Tokens de salida" value={formatTokens(data.totals.output)} change={delta(data.totals.output, data.previous.output)} /><Kpi label="Tokens de entrada" value={formatTokens(data.totals.input)} detail={`${formatPct(data.totals.input ? data.totals.cached_input / data.totals.input : 0)} desde caché`} change={delta(data.totals.input, data.previous.input)} /><Kpi label="Más usado" value={projectLabel(top?.project_id ?? null, projectMap)} detail={formatPct(data.totals.output ? (top?.output ?? 0) / data.totals.output : 0) + " de la salida"} /></div><div className="usage-grid"><ProjectPanel items={data.by_project} projects={projectMap} /><div className="usage-side"><DailyChart days={data.by_day} previousDays={previousDays} projects={projectMap} /><Heatmap heat={data.heat} /></div></div><UsageTable rows={data.rows} projects={projectMap} accounts={accountMap} onRowClick={rowClick} /><footer className="usage-footer"><Info size={15} /><span>Tokens, no plata: tu plan es por suscripción. Se atribuye por la carpeta donde corrió el agente e incluye lo que usaste fuera de pas.</span><span className="usage-updated">Actualizado {data.scanned_at ? new Date(data.scanned_at * 1000).toLocaleTimeString("es-PY", { hour: "2-digit", minute: "2-digit" }) : "—"}</span>{unreadableText(data.unreadable) && <span className="usage-warning">{unreadableText(data.unreadable)}</span>}</footer></>}
  </div>;
}
