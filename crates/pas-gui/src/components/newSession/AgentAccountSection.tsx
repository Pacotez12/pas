import { useEffect, useRef, useState } from "react";
import {
  CaretDown,
  ChatCircle,
  Check,
  Terminal,
  TerminalWindow,
  WarningCircle,
} from "@phosphor-icons/react";
import type {
  AccountInfo,
  AcpAdapterStatus,
  AgentKind,
  Quota,
  SessionMode,
} from "../../api/pas";
import { es } from "../../i18n/es";
import type { AgentSelection } from "../../state/newSession";
import { remoteAgentDisabledReason, type RemoteAgentAvailability } from "../../state/ssh";
import { AgentLogo } from "../AgentLogo";

interface AgentAccountSectionProps {
  agent: AgentSelection;
  onAgentChange: (next: AgentSelection) => void;
  accountId: string | null;
  onAccountChange: (id: string | null) => void;
  agentAccounts: AccountInfo[];
  quotasByAccountId: ReadonlyMap<string, Quota | null>;
  mode: SessionMode;
  onModeChange: (mode: SessionMode) => void;
  customCmd: string;
  onCustomCmdChange: (cmd: string) => void;
  remoteHost?: { id: string; name: string; agents?: RemoteAgentAvailability | null } | null;
  currentAdapter: AcpAdapterStatus | null;
  adapterMissing: boolean;
  installCommand: string | null;
  confirmInstallAgent: AgentKind | null;
  onRequestInstall: (agent: AgentKind | null) => void;
  installingAdapter: boolean;
  installError: string | null;
  onInstallAdapter: (agent: AgentKind) => void;
  agentMenuOpen?: boolean;
  onAgentMenuOpenChange?: (open: boolean) => void;
  accountMenuOpen?: boolean;
  onAccountMenuOpenChange?: (open: boolean) => void;
}

const AGENT_ROWS: Array<{ value: AgentSelection; label: string }> = [
  { value: "none", label: es.newSessionDialog.noAgentOption },
  { value: "claude", label: es.newSessionDialog.agentCardLabels.claude },
  { value: "codex", label: es.newSessionDialog.agentCardLabels.codex },
  { value: "agy", label: es.newSessionDialog.agentCardLabels.agy },
  { value: "custom", label: es.newSessionDialog.agentCardLabels.custom },
];

function renderAgentIcon(agent: AgentSelection, size = 16) {
  if (agent === "none") return <Terminal size={size} aria-hidden="true" />;
  if (agent === "custom") return <TerminalWindow size={size} aria-hidden="true" />;
  return <AgentLogo agent={agent === "agy" ? "antigravity" : agent} size={size} />;
}

export function AgentAccountSection({
  agent,
  onAgentChange,
  accountId,
  onAccountChange,
  agentAccounts,
  quotasByAccountId,
  mode,
  onModeChange,
  customCmd,
  onCustomCmdChange,
  remoteHost = null,
  currentAdapter,
  adapterMissing,
  installCommand,
  confirmInstallAgent,
  onRequestInstall,
  installingAdapter,
  installError,
  onInstallAdapter,
  agentMenuOpen,
  onAgentMenuOpenChange,
  accountMenuOpen,
  onAccountMenuOpenChange,
}: AgentAccountSectionProps) {
  const [localAgentOpen, setLocalAgentOpen] = useState(false);
  const agentOpen = agentMenuOpen ?? localAgentOpen;
  const setAgentOpen = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === "function" ? next(agentOpen) : next;
    onAgentMenuOpenChange?.(resolved);
    if (agentMenuOpen === undefined) setLocalAgentOpen(resolved);
  };
  const [localAccountOpen, setLocalAccountOpen] = useState(false);
  const accountOpen = accountMenuOpen ?? localAccountOpen;
  const setAccountOpen = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === "function" ? next(accountOpen) : next;
    onAccountMenuOpenChange?.(resolved);
    if (accountMenuOpen === undefined) setLocalAccountOpen(resolved);
  };
  const agentWrapRef = useRef<HTMLDivElement | null>(null);
  const accountWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!agentOpen && !accountOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (agentOpen && agentWrapRef.current && !agentWrapRef.current.contains(target)) {
        setAgentOpen(false);
      }
      if (accountOpen && accountWrapRef.current && !accountWrapRef.current.contains(target)) {
        setAccountOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, [agentOpen, accountOpen]);

  const selectedAgentLabel =
    AGENT_ROWS.find((r) => r.value === agent)?.label ?? es.newSessionDialog.noAgentOption;
  const selectedAccount = agentAccounts.find((a) => a.id === accountId) ?? null;

  const accountDisabled =
    agent === "none" || agent === "custom" || agent === "agy" || agentAccounts.length === 0;
  const accountDisplayText =
    agent === "none" || agent === "custom"
      ? "—"
      : agent === "agy"
        ? es.newSessionDialog.agySystemAccount
        : selectedAccount
          ? selectedAccount.name
          : es.newSessionDialog.noAccountOption;

  const isMissingRemote = (a: AgentSelection): boolean => {
    if (a === "none" || a === "custom") return false;
    return Boolean(remoteHost?.agents && remoteHost.agents[a] === false);
  };

  return (
    <div className="pas-ns-section">
      <div className="pas-ns-lbl">
        <span>{es.newSessionDialog.agentLabel}</span>
        <span className="pas-ns-opt">{es.newSessionDialog.optionalTag}</span>
      </div>

      <div className="pas-ns-g2 pas-ns-g2-tight">
        <div className="pas-select-wrap" ref={agentWrapRef}>
          <button
            type="button"
            role="combobox"
            aria-label={es.newSessionDialog.agentLabel}
            aria-expanded={agentOpen}
            aria-haspopup="listbox"
            className="pas-ns-fld"
            onClick={() => {
              setAccountOpen(false);
              setAgentOpen((v) => !v);
            }}
          >
            {renderAgentIcon(agent, 16)}
            <span className="pas-ns-fld-val">{selectedAgentLabel}</span>
            <CaretDown size={15} className="pas-ns-caret" aria-hidden="true" />
          </button>

          {agentOpen && (
            <div className="pas-ns-popover" role="listbox" aria-label={es.newSessionDialog.agentLabel}>
              <div className="pas-ns-pop-scroll">
                {AGENT_ROWS.map((row) => {
                  const disabled = isMissingRemote(row.value);
                  const isSel = agent === row.value;
                  const sub = disabled && remoteHost
                    ? remoteAgentDisabledReason(remoteHost.name)
                    : row.value === "none"
                      ? es.newSessionDialog.noAgentSublabel
                      : row.value === "custom"
                        ? es.newSessionDialog.customSublabel
                        : "";
                  return (
                    <button
                      key={row.value}
                      type="button"
                      role="option"
                      aria-selected={isSel}
                      disabled={disabled}
                      data-agent={row.value === "none" || row.value === "custom" ? undefined : row.value}
                      className={`pas-ns-it${isSel ? " is-hov" : ""}${disabled ? " is-disabled" : ""}`}
                      onClick={() => {
                        if (disabled) return;
                        onAgentChange(row.value);
                        setAgentOpen(false);
                      }}
                    >
                      {renderAgentIcon(row.value, 16)}
                      <span className="pas-ns-it-name">{row.label}</span>
                      {sub && <span className="pas-ns-it-meta">{sub}</span>}
                      {isSel && <Check size={15} className="pas-ns-it-chk" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="pas-select-wrap" ref={accountWrapRef}>
          <button
            type="button"
            role="combobox"
            aria-label={es.newSessionDialog.accountLabel}
            aria-expanded={accountOpen}
            aria-haspopup="listbox"
            disabled={accountDisabled}
            className="pas-ns-fld"
            onClick={() => {
              if (accountDisabled) return;
              setAgentOpen(false);
              setAccountOpen((v) => !v);
            }}
          >
            <span className="pas-ns-fld-ph">{es.newSessionDialog.accountPrefix}</span>
            <span className="pas-ns-fld-val">{accountDisplayText}</span>
            <CaretDown size={15} className="pas-ns-caret" aria-hidden="true" />
          </button>

          {accountOpen && agentAccounts.length > 0 && (
            <div
              className="pas-ns-popover pas-ns-popover-right pas-ns-account-pop"
              role="listbox"
              aria-label={es.newSessionDialog.accountLabel}
            >
              <div className="pas-ns-pop-scroll">
                {agentAccounts.map((acc) => {
                  const isSel = acc.id === accountId;
                  const quota = quotasByAccountId.get(acc.id);
                  const quotaSummary = quota
                    ? [
                        quota.five_h && `5 h ${Math.round(quota.five_h.used_percent)} %`,
                        quota.week && `7 d ${Math.round(quota.week.used_percent)} %`,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : "";
                  const metaSummary = [
                    acc.identity?.email?.trim(),
                    acc.identity?.plan?.trim(),
                    quotaSummary,
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <button
                      key={acc.id}
                      type="button"
                      role="option"
                      aria-selected={isSel}
                      className={`pas-ns-it${isSel ? " is-hov" : ""}`}
                      onClick={() => {
                        onAccountChange(acc.id);
                        setAccountOpen(false);
                      }}
                    >
                      <span className="pas-ns-it-name">{acc.name}</span>
                      {metaSummary && (
                        <span className="pas-ns-it-meta" title={metaSummary}>
                          {metaSummary}
                        </span>
                      )}
                      {isSel && <Check size={15} className="pas-ns-it-chk" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {agent === "custom" && (
        <div className="pas-ns-field pas-ns-mt">
          <label htmlFor="ns-cmd">{es.newSessionDialog.commandLabel}</label>
          <input
            id="ns-cmd"
            className="pas-input"
            type="text"
            autoFocus
            value={customCmd}
            placeholder={es.newSessionDialog.commandPlaceholder}
            onChange={(e) => onCustomCmdChange(e.target.value)}
          />
        </div>
      )}

      {agent !== "none" && agent !== "custom" && (
        <div className="pas-ns-mode-row">
          <span id="ns-open-as-label" className="pas-ns-mode-lbl">
            {es.newSessionDialog.modeLabel}
          </span>
          <div className="pas-ns-seg pas-ns-seg-inline" role="radiogroup" aria-labelledby="ns-open-as-label">
            {(["terminal", "chat"] as SessionMode[]).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                className={`pas-ns-seg-btn${mode === m ? " is-on" : ""}`}
                onClick={() => onModeChange(m)}
              >
                {m === "terminal" ? (
                  <TerminalWindow size={15} aria-hidden="true" />
                ) : (
                  <ChatCircle size={15} aria-hidden="true" />
                )}
                <span>{es.newSessionDialog.modes[m]}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {mode === "chat" && adapterMissing && currentAdapter && (
        <div className="pas-adapter-alert" role="status">
          <div className="pas-adapter-alert-head">
            <WarningCircle size={16} style={{ flex: "none", marginTop: 1 }} />
            <span>
              {currentAdapter.agent === "agy"
                ? es.newSessionDialog.adapterMissingAgy
                : es.newSessionDialog.adapterMissing(
                    es.newSessionDialog.agents[currentAdapter.agent],
                    currentAdapter.bin,
                  )}
            </span>
          </div>

          {currentAdapter.package && installCommand && (
            confirmInstallAgent === currentAdapter.agent ? (
              <div className="pas-adapter-confirm">
                <p className="pas-adapter-confirm-intro">
                  {es.newSessionDialog.installAdapterConfirmIntro}
                </p>
                <div className="pas-hooks-path">{installCommand}</div>
                {installError && <p className="pas-field-error">{installError}</p>}
                <div className="pas-adapter-confirm-actions">
                  <button
                    type="button"
                    className="pas-btn pas-btn-sm"
                    disabled={installingAdapter}
                    onClick={() => onRequestInstall(null)}
                  >
                    {es.newSessionDialog.cancel}
                  </button>
                  <button
                    type="button"
                    className="pas-btn pas-btn-sm is-primary"
                    disabled={installingAdapter}
                    onClick={() => onInstallAdapter(currentAdapter.agent)}
                  >
                    {installingAdapter
                      ? es.newSessionDialog.installingAdapter
                      : es.newSessionDialog.installAdapterConfirmButton}
                  </button>
                </div>
              </div>
            ) : (
              <div className="pas-adapter-alert-actions">
                <button
                  type="button"
                  className="pas-btn pas-btn-sm is-primary"
                  onClick={() => onRequestInstall(currentAdapter.agent)}
                >
                  {es.newSessionDialog.installAdapterButton}
                </button>
              </div>
            )
          )}
        </div>
      )}
    </div>
  );
}
