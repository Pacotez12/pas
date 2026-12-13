import { Clock, Folder, Play, SkipForward } from "@phosphor-icons/react";
import type {
  AccountInfo,
  ProjectInfo,
  Quota,
  RecurringTask,
} from "../../api/pas";
import {
  AGENT_LABEL,
  formatCountdownShort,
  formatDayTime,
  freeQuotaPercent,
} from "../../state/recurring";
import { AgentLogo } from "../AgentLogo";

interface NextUpBannerProps {
  task: RecurringTask;
  project?: ProjectInfo;
  account?: AccountInfo;
  quota?: Quota | null;
  nowSec: number;
  busy?: boolean;
  onRunNow: (id: string) => void;
  onSkipNext: (id: string) => void;
}

const CIRC = 2 * Math.PI * 19;

export function NextUpBanner({
  task,
  project,
  account,
  quota,
  nowSec,
  busy = false,
  onRunNow,
  onSkipNext,
}: NextUpBannerProps) {
  if (!task.enabled || typeof task.next_at !== "number") {
    return null;
  }
  const nextAt = task.next_at;
  const countdown = formatCountdownShort(nextAt, nowSec);
  const whenText = formatDayTime(nextAt, nowSec);
  const remaining = Math.max(0, nextAt - nowSec);
  const progress = Math.max(0.06, Math.min(1, 1 - remaining / 86_400));
  const dash = progress * CIRC;
  const freePct = freeQuotaPercent(quota);
  const isSkipped = task.skip_next_at === nextAt;
  const agentLogo = task.agent === "agy" ? "antigravity" : task.agent;

  return (
    <section
      className="rec-next"
      data-testid="next-up-banner"
      aria-label="Próxima tarea recurrente"
    >
      <div className="rec-ring" aria-hidden="true">
        <svg viewBox="0 0 48 48" width="48" height="48">
          <circle
            cx="24"
            cy="24"
            r="19"
            fill="none"
            stroke="var(--surf3)"
            strokeWidth="4"
          />
          <circle
            cx="24"
            cy="24"
            r="19"
            fill="none"
            stroke={isSkipped ? "var(--need)" : "var(--acc)"}
            strokeWidth="4"
            strokeLinecap="round"
            strokeDasharray={`${dash.toFixed(1)} ${CIRC.toFixed(1)}`}
            transform="rotate(-90 24 24)"
          />
        </svg>
        <span className="rec-ring-val">{countdown.ring}</span>
      </div>

      <div className="rec-next-body">
        <div className="rec-next-head">
          <span className="rec-next-lbl">
            {isSkipped ? "Próxima salteada" : "Próxima"}
          </span>
          <span className="rec-next-name">{task.name}</span>
          <span className="rec-next-when">
            <Clock
              size={12}
              style={{ verticalAlign: "-1px", marginRight: 4 }}
              aria-hidden="true"
            />
            {whenText} · {countdown.full}
          </span>
        </div>

        <div className="rec-next-meta">
          {project && (
            <span className="rec-meta-item">
              <Folder size={13} aria-hidden="true" />
              <span>{project.name}</span>
            </span>
          )}
          <span aria-hidden="true">·</span>
          <span className="rec-meta-item">
            <AgentLogo agent={agentLogo} size={14} />
            <span>
              {AGENT_LABEL[task.agent]}
              {account ? ` · ${account.name}` : ""}
            </span>
          </span>
          {freePct !== null && (
            <>
              <span aria-hidden="true">·</span>
              <span>{freePct} % libre</span>
            </>
          )}
        </div>
      </div>

      <div className="rec-next-acts">
        <button
          type="button"
          className="pas-btn"
          disabled={busy}
          onClick={() => onRunNow(task.id)}
        >
          <Play size={14} weight="fill" aria-hidden="true" />
          <span>Correr ahora</span>
        </button>
        <button
          type="button"
          className="pas-btn is-ghost"
          disabled={busy || isSkipped}
          onClick={() => onSkipNext(task.id)}
        >
          <SkipForward size={14} aria-hidden="true" />
          <span>{isSkipped ? "Salteada" : "Saltear la próxima"}</span>
        </button>
      </div>
    </section>
  );
}
