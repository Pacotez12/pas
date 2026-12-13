import { useEffect, useMemo, useState } from "react";
import { ArrowClockwise, CaretDown, ChartBar, Info } from "@phosphor-icons/react";
import type { AccountInfo, AgentKind, ProjectInfo, SessionInfo, UsageDay, UsageQueryResult, UsageRow } from "../../api/pas";
import { api } from "../../api/pas";
import { es } from "../../i18n/es";
import { AgentLogo } from "../AgentLogo";
import { PageHeader, PasEmpty } from "../PageChrome";
import {
  EMPTY_TEXT,
  delta,
  folderDisplayName,
  formatPct,
  formatTokens,
  groupUsageForDisplay,
  loadFilters,
  saveFilters,
  unreadableText,
  type UsageDisplayItem,
  type UsageFilters,
} from "../../state/usage";
import "./usage.css";

const AGENTS: Array<{ id: AgentKind; label: string }> = [
  { id: "claude", label: "Claude" },
  { id: "codex", label: "Codex" },
  { id: "agy", label: "agy" },
];
const ACCENT_SCALE = [
  "var(--acc)",
  "var(--acc2)",
  "color-mix(in srgb, var(--acc) 62%, var(--surf))",
  "color-mix(in srgb, var(--acc) 44%, var(--surf))",
  "color-mix(in srgb, var(--acc) 28%, var(--surf))",
];
const WEEKDAYS = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"] as const;

function range(period: UsageFilters["period"]): { from: number; to: number } {
  const end = new Date();
  end.setHours(24, 0, 0, 0);
  const days = period === "today" ? 1 : period === "30d" ? 30 : 7;
  return { from: Math.floor(end.getTime() / 1000) - days * 86400, to: Math.floor(end.getTime() / 1000) };
}

function projectLabel(id: string | null, projects: Map<string, ProjectInfo>, folderPath?: string | null): string {
  if (id) return projects.get(id)?.name ?? es.usage.labels.unknownProject;
  if (folderPath) return folderDisplayName(folderPath);
  return es.usage.labels.noFolder;
}

function agentLogo(agent: AgentKind) {
  return <AgentLogo agent={agent === "agy" ? "antigravity" : agent} size={16} />;
}

function Kpi({ label, value, detail, change }: { label: string; value: string; detail?: string; change?: { text: string; up: boolean } | null }) {
  return (
    <article className="usage-kpi">
      <span>{label}</span>
      <strong>{value}</strong>
      {detail && <small>{detail}</small>}
      {change && <em className={change.up ? "is-up" : "is-down"}>{change.text} {es.usage.kpis.vsPrevious}</em>}
    </article>
  );
}

function DailyChart({ days, previousDays, projects }: { days: UsageDay[]; previousDays: UsageDay[]; projects: Map<string, ProjectInfo> }) {
  const max = Math.max(1, ...days.flatMap((d, index) => [d.output, previousDays[index]?.output ?? 0]));
  return (
    <section className="usage-panel usage-daily">
      <div className="usage-panel-heading">
        <div>
          <h2>{es.usage.panels.byDay}</h2>
          <small>{es.usage.panels.outputTokensSmall}</small>
        </div>
        <span className="usage-legend">
          <i className="usage-dot" />
          {es.usage.panels.thisPeriod} <i className="usage-dot is-muted" />
          {es.usage.panels.previousPeriod}
        </span>
      </div>
      <div className="usage-chart" aria-label={es.usage.panels.dailyAriaLabel}>
        {days.length === 0 ? (
          <p className="usage-muted">{es.usage.panels.noDataPeriod}</p>
        ) : (
          days.map((day, index) => {
            const topLabel = day.top_project_id ? projectLabel(day.top_project_id, projects) : es.usage.labels.noProject;
            return (
              <div
                className="usage-day"
                key={day.ts}
                title={es.usage.labels.dayTooltip(day.date, formatTokens(day.output), day.turns, topLabel)}
              >
                <div className="usage-bars">
                  <i style={{ height: `${Math.max(4, (day.output / max) * 100)}%` }} />
                  <i className="is-previous" style={{ height: `${Math.max(3, ((previousDays[index]?.output ?? 0) / max) * 100)}%` }} />
                </div>
                <small>{dayAxisLabel(index, days.length, day.ts)}</small>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}

/** Rótulo del eje: día de la semana si entran; con muchos días, el número cada 5 desde el último. */
export function dayAxisLabel(index: number, count: number, ts: number): string {
  const date = new Date(ts * 1000);
  if (count <= 14) return date.toLocaleDateString("es-PY", { weekday: "short" }).replace(".", "");
  return (count - 1 - index) % 5 === 0 ? String(date.getDate()) : "";
}

function ProjectDonut({ items }: { items: UsageDisplayItem[] }) {
  const total = items.reduce((sum, item) => sum + item.output, 0);
  let cursor = 0;
  const stops = items
    .map((item, i) => {
      const start = cursor;
      cursor += total ? (item.output / total) * 100 : 0;
      const color = item.isOtherFolders ? "var(--faint)" : ACCENT_SCALE[i % ACCENT_SCALE.length];
      return `${color} ${start}% ${cursor}%`;
    })
    .join(", ");
  return (
    <div className="usage-donut-wrap">
      <div className="usage-donut" style={{ background: total ? `conic-gradient(${stops})` : "var(--surf3)" }}>
        <div>
          <strong>{formatTokens(total)}</strong>
          <small>{es.usage.labels.outputDonut}</small>
        </div>
      </div>
    </div>
  );
}

function ProjectPanel({ items }: { items: UsageDisplayItem[] }) {
  const max = Math.max(1, ...items.map((item) => item.output));
  return (
    <section className="usage-panel usage-projects">
      <div className="usage-panel-heading">
        <div>
          <h2>{es.usage.panels.byProject}</h2>
          <small>{es.usage.panels.outputTokensSmall}</small>
        </div>
      </div>
      <div className="usage-project-body">
        <ProjectDonut items={items} />
        <div className="usage-project-list">
          {items.map((item, i) => (
            <div className={`usage-project-group${item.isOutside ? " is-outside" : ""}`} key={item.key}>
              <div className="usage-project-row" title={item.tooltip ?? item.folder_path ?? undefined}>
                <span className="usage-project-label">
                  <strong>{item.label}</strong>
                  {item.folder_path && <small className="usage-folder-path">{item.folder_path}</small>}
                </span>
                <div className="usage-project-bar">
                  <i
                    style={{
                      width: `${(item.output / max) * 100}%`,
                      background: item.isOtherFolders ? "var(--faint)" : ACCENT_SCALE[i % ACCENT_SCALE.length],
                    }}
                  />
                </div>
                <b>{formatTokens(item.output)}</b>
              </div>
              {item.worktrees.length > 1 && (
                <div className="usage-worktree-list">
                  {item.worktrees.map((worktree) => (
                    <div className="usage-worktree-row" key={`${item.key}-${worktree.path ?? "root"}`}>
                      <span>{worktree.name}</span>
                      <div className="usage-project-bar">
                        <i style={{ width: `${(worktree.output / item.output) * 100}%` }} />
                      </div>
                      <b>{formatTokens(worktree.output)}</b>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function Heatmap({ heat }: { heat: number[][] }) {
  const max = Math.max(1, ...heat.flat());
  return (
    <section className="usage-panel">
      <div className="usage-panel-heading">
        <div>
          <h2>{es.usage.panels.whenYouWork}</h2>
          <small>{es.usage.panels.turnsPerHour}</small>
        </div>
      </div>
      <div className="usage-heatmap">
        {heat.map((row, day) => (
          <div className="usage-heat-row" key={day}>
            <small>{WEEKDAYS[day]}</small>
            {row.map((value, hour) => (
              <i
                key={hour}
                title={es.usage.labels.heatTooltip(hour, value)}
                style={{ opacity: value ? 0.25 + (value / max) * 0.75 : 0.06 }}
              />
            ))}
          </div>
        ))}
      </div>
      <div className="usage-hours">
        <span>0</span>
        <span>6</span>
        <span>12</span>
        <span>18</span>
        <span>23</span>
      </div>
    </section>
  );
}

function UsageTable({
  rows,
  projects,
  accounts,
  onRowClick,
}: {
  rows: UsageRow[];
  projects: Map<string, ProjectInfo>;
  accounts: Map<string, AccountInfo>;
  onRowClick: (row: UsageRow) => void;
}) {
  return (
    <section className="usage-panel usage-table-panel">
      <div className="usage-panel-heading">
        <div>
          <h2>{es.usage.panels.detail}</h2>
          <small>{es.usage.panels.byAgentAndAccount}</small>
        </div>
      </div>
      <div className="usage-table-wrap" data-scroll-x>
        <table>
          <thead>
            <tr>
              <th>{es.usage.table.projectOrFolder}</th>
              <th>{es.usage.table.agentAndAccount}</th>
              <th>{es.usage.table.turns}</th>
              <th>{es.usage.table.output}</th>
              <th>{es.usage.table.cachePct}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const folderPath = row.folder_path ?? null;
              return (
                <tr
                  key={`${row.project_id ?? ""}-${folderPath ?? ""}-${row.agent}-${row.account_id ?? ""}`}
                  tabIndex={0}
                  onClick={() => onRowClick(row)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") onRowClick(row);
                  }}
                >
                  <td title={folderPath ?? undefined}>
                    {row.project_id || !folderPath ? (
                      projectLabel(row.project_id, projects, folderPath)
                    ) : (
                      <span className="usage-folder-cell">
                        <span>{folderDisplayName(folderPath)}</span>
                        <small>{folderPath}</small>
                      </span>
                    )}
                  </td>
                  <td>
                    <span className="usage-agent">
                      {agentLogo(row.agent)}
                      <span>
                        {AGENTS.find((a) => a.id === row.agent)?.label}
                        <small>{row.account_id ? accounts.get(row.account_id)?.name ?? es.usage.table.accountFallback : es.usage.table.noAccount}</small>
                      </span>
                    </span>
                  </td>
                  <td>{row.turns.toLocaleString("es-PY")}</td>
                  <td>{formatTokens(row.output)}</td>
                  <td>{formatPct(row.cache_ratio)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function UsageContent({
  data,
  previousDays,
  projects,
  accounts,
  sessions,
  onOpenSession,
}: {
  data: UsageQueryResult;
  previousDays: UsageDay[];
  projects: Map<string, ProjectInfo>;
  accounts: Map<string, AccountInfo>;
  sessions: SessionInfo[];
  onOpenSession: (id: string) => void;
}) {
  const displayItems = useMemo(() => groupUsageForDisplay(data.by_project, projects), [data.by_project, projects]);
  const top = displayItems[0] ?? null;
  const rowClick = (row: UsageRow) => {
    const session = sessions.find(
      (s) =>
        s.project_id === row.project_id &&
        (s.account_id === row.account_id || row.account_id === null) &&
        (s.command.join(" ").toLowerCase().includes(row.agent) || accounts.get(s.account_id ?? "")?.agent === row.agent),
    );
    if (session) onOpenSession(session.id);
  };
  const updatedTime = data.scanned_at
    ? new Date(data.scanned_at * 1000).toLocaleTimeString("es-PY", { hour: "2-digit", minute: "2-digit" })
    : "—";

  return (
    <>
      <div className="usage-kpis">
        <Kpi
          label={es.usage.kpis.turns}
          value={data.totals.turns.toLocaleString("es-PY")}
          change={delta(data.totals.turns, data.previous.turns)}
        />
        <Kpi
          label={es.usage.kpis.outputTokens}
          value={formatTokens(data.totals.output)}
          change={delta(data.totals.output, data.previous.output)}
        />
        <Kpi
          label={es.usage.kpis.inputTokens}
          value={formatTokens(data.totals.input)}
          detail={es.usage.kpis.fromCache(formatPct(data.totals.input ? data.totals.cached_input / data.totals.input : 0))}
          change={delta(data.totals.input, data.previous.input)}
        />
        <Kpi
          label={es.usage.kpis.mostUsed}
          value={top?.label ?? es.usage.labels.noFolder}
          detail={es.usage.kpis.ofOutput(formatPct(data.totals.output ? (top?.output ?? 0) / data.totals.output : 0))}
        />
      </div>
      <div className="usage-grid">
        <ProjectPanel items={displayItems} />
        <div className="usage-side">
          <DailyChart days={data.by_day} previousDays={previousDays} projects={projects} />
          <Heatmap heat={data.heat} />
        </div>
      </div>
      <UsageTable rows={data.rows} projects={projects} accounts={accounts} onRowClick={rowClick} />
      <footer className="usage-footer">
        <Info size={15} />
        <span>{es.usage.footer.note}</span>
        <span className="usage-updated">{es.usage.footer.updated(updatedTime)}</span>
        {unreadableText(data.unreadable) && <span className="usage-warning">{unreadableText(data.unreadable)}</span>}
      </footer>
    </>
  );
}

export function UsageView({
  projects,
  accounts,
  sessions,
  onOpenSession,
}: {
  projects: ProjectInfo[];
  accounts: AccountInfo[];
  sessions: SessionInfo[];
  onOpenSession: (id: string) => void;
}) {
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
    setData(result);
    setPreviousDays(previous.by_day);
    setLoading(false);
  };
  useEffect(() => {
    void load(filters).catch(() => setLoading(false));
  }, [filters.period, filters.account, filters.agent]);
  const change = (patch: Partial<UsageFilters>) => {
    const next = { ...filters, ...patch };
    setFilters(next);
    saveFilters(next);
  };
  const outside = data?.totals.turns === 0 && data?.totals.output === 0;
  const summary =
    filters.period === "today"
      ? es.usage.periodSummaries.today
      : filters.period === "30d"
        ? es.usage.periodSummaries.days30
        : es.usage.periodSummaries.days7;

  return (
    <div className="usage-view" data-testid="usage-view">
      <PageHeader
        title={es.usage.title}
        summary={summary}
        actions={
          <div className="usage-filters">
            <div className="usage-segment">
              {(["today", "7d", "30d"] as const).map((period) => (
                <button key={period} className={filters.period === period ? "is-active" : ""} onClick={() => change({ period })}>
                  {period === "today" ? es.usage.periods.today : period === "30d" ? es.usage.periods.days30 : es.usage.periods.days7}
                </button>
              ))}
            </div>
            <label>
              <select value={filters.account ?? ""} onChange={(e) => change({ account: e.target.value || null })}>
                <option value="">{es.usage.allAccounts}</option>
                {accounts.map((a) => (
                  <option value={a.id} key={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              <CaretDown size={13} />
            </label>
            <label>
              <select value={filters.agent ?? ""} onChange={(e) => change({ agent: (e.target.value || null) as AgentKind | null })}>
                <option value="">{es.usage.allAgents}</option>
                {AGENTS.map((a) => (
                  <option value={a.id} key={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>
              <CaretDown size={13} />
            </label>
            <button className="usage-refresh" onClick={() => void api.usageRescan().then(() => load(filters))} title={es.usage.refreshTitle}>
              <ArrowClockwise size={16} />
            </button>
          </div>
        }
      />
      {loading ? (
        <div className="usage-loading">{es.usage.loading}</div>
      ) : outside ? (
        <PasEmpty icon={<ChartBar />}>{EMPTY_TEXT}</PasEmpty>
      ) : (
        data && (
          <UsageContent
            data={data}
            previousDays={previousDays}
            projects={projectMap}
            accounts={accountMap}
            sessions={sessions}
            onOpenSession={onOpenSession}
          />
        )
      )}
    </div>
  );
}
