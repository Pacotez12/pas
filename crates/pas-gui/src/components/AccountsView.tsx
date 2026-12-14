import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { ArrowClockwise, Check, DotsSixVertical, DotsThree, Folder, FolderOpen, MagnifyingGlass, Plus, Warning } from "@phosphor-icons/react";
import {
  api,
  type AccountInfo,
  type AccountQuotaRefreshState,
  type AgentKind,
  type DiscoveredAccount,
  type GeneralSettings,
  type Quota,
  type QuotaRefreshNowResult,
  type QuotaWindow,
} from "../api/pas";
import { es } from "../i18n/es";
import {
  dispatchAccountOrderKeyMove,
  mergeAccountOrder,
  reorderAccountOrderIds,
} from "../state/accountSwitch";
import {
  accountCardQuotaText,
  accountsSummaryText,
  accountTokenEmailNote,
  countAccountsAndAgents,
  hooksTargetInfo,
  missingHooksAccounts,
  quotaPillLabel,
} from "../state/accounts";
import {
  buildQuotaCutoffNotice,
  formatNextRefreshLine,
  formatRetryButtonLabel,
  formatTimeHHMM,
  formatUpdatedAgo,
  formatWindowReset,
  isAccountRefreshWaiting,
  pickQuotaWindow,
  quotaWindowLevel,
  usedPercentOf,
} from "../state/quotaDisplay";
import { AgentLogo, type AgentLogoKind } from "./AgentLogo";
import { PageHeader } from "./PageChrome";
import { TextPromptDialog } from "./ProjectDialogs";
import { canRefreshAgy } from "../state/scheduled";

const VIRTUAL_AGY_ID = "__agy_default__";
const ACCOUNT_COLORS = ["#6f9bff", "#62d6a0", "#e7b04a", "#f28bb3", "#c9a3ff", "#7dd3fc"];

interface AccountsViewProps {
  accounts: AccountInfo[];
  quotasByAccountId?: ReadonlyMap<string, Quota | null>;
  quotaErrorsByAccountId?: ReadonlyMap<string, string>;
  refreshStatesByAccountId?: ReadonlyMap<string, AccountQuotaRefreshState>;
  nowMs?: number;
  quotaWarnPercent?: number;
  refreshingQuotas?: boolean;
  onRefreshQuotas?: () => Promise<QuotaRefreshNowResult | void>;
  defaultAgyDir: string;
  onBack: () => void;
  onAddAccount: (params: {
    agent: AgentKind;
    name: string;
    configDir?: string | null;
  }) => Promise<void>;
  onRenameAccount: (id: string, name: string) => Promise<void>;
  onRemoveAccount: (id: string, deleteDir: boolean) => Promise<void>;
  onInstallHooks: (id: string) => Promise<void>;
  onInstallDefaultAgyHooks: (configDir: string) => Promise<void>;
  onUninstallHooks: (id: string) => Promise<void>;
  onAccountUpdated?: (account: AccountInfo) => void;
  initialGeneralSettings?: GeneralSettings;
  initialOrdersByAgent?: Partial<Record<AgentKind, string[]>>;
  onGeneralSettingsChanged?: (next: GeneralSettings) => void;
}

interface OverflowMenuState {
  account: AccountInfo;
  left: number;
  top: number;
}

function shortenPath(path: string): string {
  const match = path.match(/^\/home\/[^/]+(.*)$/);
  return match ? `~${match[1]}` : path;
}

export function formatAccountPath(path: string, maxLength = 48): string {
  const short = shortenPath(path);
  if (short.length <= maxLength) return short;
  const lastSlash = short.lastIndexOf("/");
  const lastSegmentLen = lastSlash >= 0 ? short.length - lastSlash : 0;
  const tailLen = Math.min(maxLength - 8, Math.max(Math.floor((maxLength - 1) * 0.5), lastSegmentLen));
  const headLen = Math.max(4, maxLength - 1 - tailLen);
  return `${short.slice(0, headLen)}…${short.slice(short.length - tailLen)}`;
}

function clampMenu(x: number, y: number, width: number, height: number) {
  return {
    left: Math.max(8, Math.min(x, window.innerWidth - width - 8)),
    top: Math.max(8, Math.min(y, window.innerHeight - height - 8)),
  };
}

export function resolveAccountsHeaderWait(
  accounts: AccountInfo[],
  refreshStatesByAccountId: ReadonlyMap<string, AccountQuotaRefreshState> | undefined,
  nowMs = Date.now(),
): { waiting: boolean; label: string | null } {
  if (!refreshStatesByAccountId || accounts.length === 0) {
    return { waiting: false, label: null };
  }
  const remoteAccounts = accounts.filter(
    (acc) => acc.agent === "claude" || acc.agent === "agy",
  );
  const candidates = remoteAccounts.length > 0 ? remoteAccounts : accounts;
  const waitingStates: AccountQuotaRefreshState[] = [];
  for (const acc of candidates) {
    const state = refreshStatesByAccountId.get(acc.id);
    if (!isAccountRefreshWaiting(state, nowMs)) {
      return { waiting: false, label: null };
    }
    if (state) waitingStates.push(state);
  }
  if (waitingStates.length === 0) return { waiting: false, label: null };
  waitingStates.sort(
    (a, b) =>
      (a.next_refresh_at ?? Number.MAX_SAFE_INTEGER) -
      (b.next_refresh_at ?? Number.MAX_SAFE_INTEGER),
  );
  return {
    waiting: true,
    label: formatRetryButtonLabel(waitingStates[0], nowMs),
  };
}

export async function triggerAccountsRefresh<T>({
  isRefreshing,
  waiting,
  run,
}: {
  isRefreshing: boolean;
  waiting: boolean;
  run: () => Promise<T> | T;
}): Promise<T | undefined> {
  if (isRefreshing || waiting) return undefined;
  return await run();
}

export function AccountsView({
  accounts,
  quotasByAccountId,
  quotaErrorsByAccountId,
  refreshStatesByAccountId,
  nowMs: nowMsProp,
  quotaWarnPercent = 80,
  refreshingQuotas,
  onRefreshQuotas,
  defaultAgyDir,
  onBack,
  onAddAccount,
  onRenameAccount,
  onRemoveAccount,
  onInstallHooks,
  onInstallDefaultAgyHooks,
  onUninstallHooks,
  onAccountUpdated,
  initialGeneralSettings,
  initialOrdersByAgent,
  onGeneralSettingsChanged,
}: AccountsViewProps) {
  const [addOpen, setAddOpen] = useState(false);
  const [addPrefillDir, setAddPrefillDir] = useState<string | null>(null);
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [installTarget, setInstallTarget] = useState<AccountInfo | null>(null);
  const [renameTarget, setRenameTarget] = useState<AccountInfo | null>(null);
  const [removeTarget, setRemoveTarget] = useState<AccountInfo | null>(null);
  const [installingAll, setInstallingAll] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [overflowMenu, setOverflowMenu] = useState<OverflowMenuState | null>(null);
  const [notifyAvailable, setNotifyAvailable] = useState(true);
  const [groupByAgent, setGroupByAgent] = useState(true);
  const [agyRefreshedAt, setAgyRefreshedAt] = useState<number | null>(null);
  const [localRefreshing, setLocalRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [localQuotas, setLocalQuotas] = useState<ReadonlyMap<string, Quota | null> | null>(null);
  const [localQuotaErrors, setLocalQuotaErrors] = useState<ReadonlyMap<string, string> | null>(null);
  const [accountEdits, setAccountEdits] = useState<Record<string, AccountInfo>>({});
  const [colorPickerAccountId, setColorPickerAccountId] = useState<string | null>(null);
  const [emailEditingId, setEmailEditingId] = useState<string | null>(null);
  const [emailDraft, setEmailDraft] = useState("");
  const [autoSwitchAccount, setAutoSwitchAccount] = useState(
    initialGeneralSettings?.auto_switch_account ?? false,
  );
  const [autoSwitchError, setAutoSwitchError] = useState<string | null>(null);
  const [ordersByAgent, setOrdersByAgent] = useState<Partial<Record<AgentKind, string[]>>>(
    () => initialOrdersByAgent ?? {},
  );
  const [orderError, setOrderError] = useState<string | null>(null);
  const [draggedOrderAccount, setDraggedOrderAccount] = useState<{
    agent: AgentKind;
    id: string;
  } | null>(null);
  const [dragOverOrderId, setDragOverOrderId] = useState<string | null>(null);
  const savedGeneralRef = useRef<GeneralSettings | null>(initialGeneralSettings ?? null);
  const generalSaveQueue = useRef(Promise.resolve());
  void onUninstallHooks;

  const isRefreshing = refreshingQuotas ?? localRefreshing;
  const effectiveQuotas = localQuotas ?? quotasByAccountId;
  const effectiveQuotaErrors = localQuotaErrors ?? quotaErrorsByAccountId;

  useEffect(() => {
    void api.notifyStatus().then(setNotifyAvailable).catch(() => {});
  }, []);

  useEffect(() => {
    let active = true;
    void api
      .generalGet()
      .then((res) => {
        if (!active) return;
        savedGeneralRef.current = res.settings;
        setAutoSwitchAccount(res.settings.auto_switch_account);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const multiAgents = (["claude", "codex", "agy"] as const).filter(
      (agent) => accounts.filter((acc) => acc.agent === agent).length >= 2,
    );
    if (multiAgents.length === 0) return;
    void Promise.all(
      multiAgents.map((agent) =>
        api
          .accountOrderGet(agent)
          .then((res) => [agent, res.accounts] as const)
          .catch(() => null),
      ),
    ).then((results) => {
      if (!active) return;
      setOrdersByAgent((prev) => {
        const next = { ...prev };
        for (const item of results) {
          if (item) next[item[0]] = item[1];
        }
        return next;
      });
    });
    return () => {
      active = false;
    };
  }, [accounts]);

  useEffect(() => {
    if (!overflowMenu) return;
    const close = () => setOverflowMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [overflowMenu]);

  useEffect(() => {
    if (!colorPickerAccountId) return;
    const close = () => setColorPickerAccountId(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [colorPickerAccountId]);

  useEffect(() => {
    const anyModal =
      addOpen ||
      discoverOpen ||
      installTarget !== null ||
      renameTarget !== null ||
      removeTarget !== null ||
      overflowMenu !== null ||
      colorPickerAccountId !== null ||
      emailEditingId !== null;
    if (anyModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onBack();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    addOpen,
    discoverOpen,
    installTarget,
    renameTarget,
    removeTarget,
    overflowMenu,
    colorPickerAccountId,
    emailEditingId,
    onBack,
  ]);

  const claudeAccounts = accounts.filter((a) => a.agent === "claude");
  const codexAccounts = accounts.filter((a) => a.agent === "codex");
  const agyAccounts = accounts.filter((a) => a.agent === "agy");

  function handleToggleAutoSwitch() {
    const nextValue = !autoSwitchAccount;
    setAutoSwitchAccount(nextValue);
    setAutoSwitchError(null);
    generalSaveQueue.current = generalSaveQueue.current.then(async () => {
      try {
        const base =
          savedGeneralRef.current ??
          (await api.generalGet()).settings;
        const result = await api.generalSet({
          ...base,
          auto_switch_account: nextValue,
        });
        savedGeneralRef.current = result.settings;
        setAutoSwitchAccount(result.settings.auto_switch_account);
        onGeneralSettingsChanged?.(result.settings);
      } catch {
        setAutoSwitchAccount(!nextValue);
        setAutoSwitchError(es.accounts.autoSwitchSaveError);
      }
    });
  }

  function commitAccountOrder(agent: AgentKind, nextIds: string[]) {
    setOrderError(null);
    setOrdersByAgent((prev) => ({ ...prev, [agent]: nextIds }));
    void api.accountOrderSet(agent, nextIds).catch(() => {
      setOrderError(es.accounts.orderSaveError);
    });
  }

  function orderQuotaText(accountId: string): string {
    const quota = effectiveQuotas?.get(accountId);
    const picked = pickQuotaWindow(quota, "justa");
    if (!picked) return "—";
    const winLabel = picked.kind === "5h" ? "5h" : "7d";
    return `${winLabel} ${usedPercentOf(picked.window)} %`;
  }

  const orderSections = (
    [
      { agent: "claude" as const, label: es.newSessionDialog.agentCardLabels.claude, items: claudeAccounts },
      { agent: "codex" as const, label: es.newSessionDialog.agentCardLabels.codex, items: codexAccounts },
      { agent: "agy" as const, label: es.newSessionDialog.agentCardLabels.agy, items: agyAccounts },
    ] satisfies Array<{ agent: AgentKind; label: string; items: AccountInfo[] }>
  ).filter((section) => section.items.length >= 2);
  const virtualAgyAccount: AccountInfo = {
    id: VIRTUAL_AGY_ID,
    agent: "agy",
    name: es.accounts.agyDefaultName,
    config_dir: defaultAgyDir,
    owned: false,
    created_at: 0,
    hooks_installed: false,
    identity: null,
    color: "#6f9bff",
  };
  const visibleAgyAccounts = agyAccounts.length > 0 ? agyAccounts : [virtualAgyAccount];
  const allVisibleAccounts = [...claudeAccounts, ...codexAccounts, ...visibleAgyAccounts];
  const missingHooks = missingHooksAccounts(allVisibleAccounts);
  const showHooksBanner = missingHooks.length > 1 || Boolean(batchError);
  const { accountCount: totalCount, agentCount: activeAgentCount } =
    countAccountsAndAgents(allVisibleAccounts);
  const currentNowMs = nowMsProp ?? Date.now();
  const headerWait = resolveAccountsHeaderWait(
    accounts,
    refreshStatesByAccountId,
    currentNowMs,
  );

  async function handleUpdateAccountField(
    target: AccountInfo,
    patch: { color?: string; email?: string },
  ) {
    const persisted =
      target.id === VIRTUAL_AGY_ID
        ? await api.addAccount({
            agent: "agy",
            name: target.name,
            configDir: target.config_dir,
          })
        : target;
    const updated = await api.updateAccount(persisted.id, patch);
    setAccountEdits((previous) => ({
      ...previous,
      [target.id]: updated,
      [updated.id]: updated,
    }));
    onAccountUpdated?.(updated);
  }

  async function handleInstallAllMissing() {
    if (installingAll || missingHooks.length === 0) return;
    setInstallingAll(true);
    setBatchError(null);
    const failures: string[] = [];
    for (const acc of missingHooks) {
      try {
        if (acc.id === VIRTUAL_AGY_ID) {
          await onInstallDefaultAgyHooks(acc.config_dir);
        } else {
          await onInstallHooks(acc.id);
        }
      } catch (err) {
        failures.push(`${acc.name} (${String(err)})`);
      }
    }
    setInstallingAll(false);
    if (failures.length > 0) {
      setBatchError(
        `No se pudieron instalar los hooks en ${failures.join(", ")}. Revisá que la carpeta de configuración exista y tenga permisos de escritura.`,
      );
    }
  }

  async function handleRefreshQuotas() {
    if (isRefreshing || headerWait.waiting) return;
    setRefreshError(null);
    setLocalQuotaErrors(new Map());
    if (refreshingQuotas === undefined) setLocalRefreshing(true);
    try {
      const result = await triggerAccountsRefresh({
        isRefreshing,
        waiting: headerWait.waiting,
        run: () => (onRefreshQuotas ? onRefreshQuotas() : api.quotaRefreshNow()),
      });
      if (result && "quotas" in result) {
        if (!onRefreshQuotas) {
          setLocalQuotas(new Map(result.quotas.map((q) => [q.account_id, q.quota])));
        }
        if (result.errors && result.errors.length > 0) {
          setLocalQuotaErrors(new Map(result.errors.map((e) => [e.account_id, e.message])));
          setRefreshError(
            es.quota.refreshError(
              result.errors.map((e) => `${e.account_name}: ${e.message}`).join(" · "),
            ),
          );
        }
      }
    } catch (err) {
      const detail = String(err).replace(/^Error:\s*/, "");
      const failedByAgy = new Map<string, string>();
      for (const acc of visibleAgyAccounts) {
        failedByAgy.set(acc.id, detail);
      }
      setLocalQuotaErrors(failedByAgy);
      setRefreshError(es.quota.refreshError(detail));
    } finally {
      if (refreshingQuotas === undefined) setLocalRefreshing(false);
    }
  }

  function renderQuotaWindowRow(
    label: string,
    win: QuotaWindow | null | undefined,
    nowMs: number,
    includeDate: boolean,
  ) {
    if (!win) {
      return (
        <div className="pas-acc-win">
          <span className="pas-acc-win-lbl">{label}</span>
          <span className="pas-acc-wbar"><i style={{ width: "0%" }} /></span>
          <b className="pas-acc-win-pct is-empty">—</b>
          <span className="pas-acc-win-reset">{es.quota.noData}</span>
        </div>
      );
    }
    const pct = usedPercentOf(win);
    const level = quotaWindowLevel(pct, quotaWarnPercent);
    const levelClass = level === "err" ? " is-err" : level === "warn" ? " is-hot" : "";
    const resetText = formatWindowReset(win.resets_at, nowMs, includeDate);
    return (
      <div className="pas-acc-win">
        <span className="pas-acc-win-lbl">{label}</span>
        <span className="pas-acc-wbar">
          <i className={levelClass} style={{ width: `${pct}%` }} />
        </span>
        <b className={`pas-acc-win-pct${levelClass}`}>{`${pct} %`}</b>
        <span className="pas-acc-win-reset">{resetText}</span>
      </div>
    );
  }

  function renderAccountCard(account: AccountInfo) {
    const current = accountEdits[account.id] ?? account;
    const logoAgent = current.agent === "agy" ? "antigravity" : current.agent;
    const quota = effectiveQuotas?.get(account.id);
    const hasQuotaData = Boolean(quota && (quota.five_h || quota.week));
    const refreshState = refreshStatesByAccountId?.get(account.id);
    const quotaError = effectiveQuotaErrors?.get(account.id) ?? refreshState?.last_error ?? null;
    const nowMs = currentNowMs;
    const nextRefreshLine = formatNextRefreshLine(refreshState, nowMs);
    const quotaLine = accountCardQuotaText(current.agent, quota, nowMs, quotaError);
    const updatedLabel =
      isRefreshing && current.agent !== "codex"
        ? es.quota.updatingInline
        : formatUpdatedAgo(quota?.updated_at, nowMs, current.agent);
    const cutoffNotice = hasQuotaData
      ? buildQuotaCutoffNotice(quota, {
          threshold: quotaWarnPercent,
          nowMs,
          agent: current.agent,
        })
      : null;
    const tokenNote = !current.identity?.email ? accountTokenEmailNote(current.agent) : null;
    const canEditEmail = current.agent === "codex" || current.agent === "agy";
    const isColorPickerOpen = colorPickerAccountId === current.id;
    const isEditingEmail = emailEditingId === current.id;

    return (
      <article
        key={account.id}
        className="pas-acc-card"
        data-testid="account-card"
        data-account-id={account.id}
      >
        <div className="pas-acc-top">
          <button
            type="button"
            className="pas-acc-swatch"
            data-testid="account-color-button"
            style={{ backgroundColor: current.color }}
            title="Cambiar color"
            aria-label={`Cambiar color de ${current.name}`}
            aria-expanded={isColorPickerOpen}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() =>
              setColorPickerAccountId((cur) => (cur === current.id ? null : current.id))
            }
          />
          <AgentLogo agent={logoAgent} size={20} />
          <div className="pas-acc-id">
            <div className="pas-acc-l1">
              <b className="pas-acc-name" data-testid="account-name">
                {current.name}
              </b>
              {current.identity?.plan && (
                <span className="pas-acc-plan">{current.identity.plan}</span>
              )}
            </div>
            {(current.identity?.email || canEditEmail) && (
              <div className="pas-acc-l2">
                {current.identity?.email ? (
                  <span
                    className="pas-acc-mail"
                    data-testid="account-email"
                    title={current.identity.email}
                  >
                    {current.identity.email}
                  </span>
                ) : isEditingEmail ? (
                  <input
                    className="pas-account-email-input"
                    data-testid="account-email-input"
                    type="email"
                    autoFocus
                    value={emailDraft}
                    aria-label={`Correo de ${current.name}`}
                    placeholder="correo@ejemplo.com"
                    onChange={(e) => setEmailDraft(e.target.value)}
                    onBlur={() => {
                      if (!emailDraft.trim()) setEmailEditingId(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.preventDefault();
                        setEmailEditingId(null);
                        return;
                      }
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      const email = emailDraft.trim();
                      setEmailEditingId(null);
                      if (!email) return;
                      void handleUpdateAccountField(current, { email });
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="pas-acc-link"
                    data-testid="account-email-add"
                    onClick={() => {
                      setEmailDraft("");
                      setEmailEditingId(current.id);
                    }}
                  >
                    <Plus size={12} aria-hidden="true" />
                    <span>Agregar correo</span>
                  </button>
                )}
              </div>
            )}
          </div>
          {updatedLabel && <span className="pas-acc-upd">{updatedLabel}</span>}
          <button
            type="button"
            className="pas-acc-lk"
            title={es.accounts.moreActions}
            aria-label={es.accounts.moreActions}
            aria-haspopup="menu"
            aria-expanded={overflowMenu?.account.id === account.id}
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              const pos = clampMenu(rect.right - 196, rect.bottom + 4, 196, 130);
              setOverflowMenu((cur) =>
                cur?.account.id === account.id
                  ? null
                  : { account, left: pos.left, top: pos.top },
              );
            }}
          >
            <DotsThree size={16} />
          </button>
        </div>

        {hasQuotaData && (
          <div className="pas-acc-wins">
            {renderQuotaWindowRow(es.quota.fiveHoursShort, quota?.five_h, nowMs, false)}
            {renderQuotaWindowRow(es.quota.sevenDaysShort, quota?.week, nowMs, true)}
          </div>
        )}

        {cutoffNotice && (
          <div className="pas-acc-cutoff" role="note">
            <b>{cutoffNotice.title}</b>
            {cutoffNotice.detail && <span>{cutoffNotice.detail}</span>}
          </div>
        )}

        {(nextRefreshLine || (hasQuotaData && quotaError)) && (
          <div className="pas-acc-refresh-note">
            {nextRefreshLine && <span>{nextRefreshLine}</span>}
            {hasQuotaData && quotaError && (
              <span className="is-err" title={quotaError}>
                {quotaError}
              </span>
            )}
          </div>
        )}

        <div className="pas-acc-meta">
          {!hasQuotaData && (
            <>
              <span className={`pas-acc-q${quotaError && current.agent === "agy" ? " is-err" : ""}`}>{quotaLine}</span>
              <span className="pas-acc-dot" aria-hidden="true">·</span>
            </>
          )}
          {account.hooks_installed ? (
            <span className="pas-acc-hooks is-ok">
              <Check size={13} aria-hidden="true" />
              <span>hooks al día</span>
            </span>
          ) : (
            <>
              {showHooksBanner ? (
                <span className="pas-acc-hooks is-muted">
                  <span>{es.accounts.noHooks}</span>
                </span>
              ) : (
                <span className="pas-acc-hooks is-bad">
                  <Warning size={13} aria-hidden="true" />
                  <span>faltan los hooks</span>
                </span>
              )}
              <button
                type="button"
                className="pas-acc-link"
                onClick={() => setInstallTarget(account)}
              >
                {es.accounts.installHook}
              </button>
            </>
          )}
        </div>

        <div className="pas-acc-path" title={current.config_dir}>
          <Folder size={12} aria-hidden="true" />
          <span data-testid="account-path">{formatAccountPath(current.config_dir)}</span>
        </div>

        {tokenNote && <p className="pas-acc-note">{tokenNote}</p>}

        {isColorPickerOpen && (
          <div
            className="pas-acc-picker"
            role="dialog"
            aria-label="Color de la cuenta"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <b>Color de la cuenta</b>
            <div className="pas-acc-picker-dots">
              {ACCOUNT_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  data-testid="account-color"
                  data-color={color}
                  aria-label={`Elegir color ${color}`}
                  aria-pressed={current.color === color}
                  className={`pas-acc-picker-dot${current.color === color ? " is-selected" : ""}`}
                  style={{ backgroundColor: color }}
                  onClick={() => {
                    setColorPickerAccountId(null);
                    void handleUpdateAccountField(current, { color });
                  }}
                />
              ))}
            </div>
          </div>
        )}
      </article>
    );
  }

  function renderAgentSection(
    agentKey: AgentLogoKind,
    label: string,
    items: AccountInfo[],
    extra?: ReactNode,
  ) {
    return (
      <div className="pas-agsec" data-agent-group={agentKey === "antigravity" ? "agy" : agentKey}>
        <div className="pas-agsec-hd">
          <AgentLogo agent={agentKey} size={16} />
          <span>{label}</span>
          <small>{items.length}</small>
        </div>
        <div className="pas-acs">
          {items.map((acc) => renderAccountCard(acc))}
          {extra}
        </div>
      </div>
    );
  }

  return (
    <section className="pas-accounts-view" aria-label={es.accounts.title}>
      <div className="pas-accounts-inner">
        <PageHeader className="pas-accounts-header" title={es.accounts.title} summary={accountsSummaryText(totalCount, activeAgentCount)} actions={<div className="pas-ac-right">
            <button
              type="button"
              className={`pas-btn is-ghost pas-ac-refresh${isRefreshing ? " is-refreshing" : ""}`}
              data-testid="accounts-refresh-quotas"
              disabled={isRefreshing || headerWait.waiting}
              aria-busy={isRefreshing}
              onClick={() => void handleRefreshQuotas()}
            >
              <ArrowClockwise size={15} className={isRefreshing ? "pas-spin" : undefined} aria-hidden="true" />
              <span>
                {isRefreshing
                  ? es.quota.refreshingNow
                  : headerWait.label ?? es.quota.refreshNow}
              </span>
            </button>
            <div className="pas-ov-seg" role="group" aria-label="Ordenar cuentas">
              <button
                type="button"
                className={groupByAgent ? "is-active" : ""}
                aria-pressed={groupByAgent}
                onClick={() => setGroupByAgent(true)}
              >
                Ordenar por agente
              </button>
              <button
                type="button"
                className={!groupByAgent ? "is-active" : ""}
                aria-pressed={!groupByAgent}
                onClick={() => setGroupByAgent(false)}
              >
                Todas juntas
              </button>
            </div>
            <button
              type="button"
              className="pas-ac-btn"
              onClick={() => setDiscoverOpen(true)}
            >
              <MagnifyingGlass size={16} />
              <span>{es.accounts.detectAccounts}</span>
            </button>
            <button
              type="button"
              className="pas-ac-btn"
              data-testid="accounts-add"
              onClick={() => {
                setAddPrefillDir(null);
                setAddOpen(true);
              }}
            >
              <Plus size={16} />
              <span>{es.accounts.addAccount}</span>
            </button>
          </div>} />

        {refreshError && (
          <div className="pas-acc-warn" role="alert">
            <Warning size={16} weight="bold" className="pas-acc-warn-ico is-err" aria-hidden="true" />
            <div className="pas-acc-warn-tx">
              <b>{refreshError}</b>
            </div>
          </div>
        )}

        {!notifyAvailable && (
          <div className="pas-acc-warn" role="status">
            <Warning size={16} weight="bold" className="pas-acc-warn-ico" aria-hidden="true" />
            <div className="pas-acc-warn-tx">
              <b>Sin servicio de avisos de escritorio</b>
              <span>
                Tu escritorio no tiene servicio de avisos, así que pas no puede mostrar notificaciones. Los estados igual se ven en la barra lateral y en Todos.
              </span>
            </div>
          </div>
        )}

        {showHooksBanner && (
          <div className="pas-acc-warn" role="status">
            <Warning size={16} weight="bold" className="pas-acc-warn-ico" aria-hidden="true" />
            <div className="pas-acc-warn-tx">
              <b>
                {missingHooks.length === 1
                  ? "1 cuenta no tiene los hooks de pas"
                  : `${missingHooks.length} cuentas no tienen los hooks de pas`}
              </b>
              <span>
                Sin hooks, pas no se entera cuando el agente te necesita o termina. Se instalan en la config de cada cuenta; no tocan nada más.
              </span>
              {batchError && <span className="pas-acc-warn-err">{batchError}</span>}
            </div>
            {missingHooks.length > 0 && (
              <button
                type="button"
                className="pas-acc-warn-btn"
                disabled={installingAll}
                onClick={() => void handleInstallAllMissing()}
              >
                {installingAll
                  ? "Instalando..."
                  : missingHooks.length === 1
                    ? "Instalar en la 1"
                    : `Instalar en las ${missingHooks.length}`}
              </button>
            )}
          </div>
        )}

        {!groupByAgent ? (
          <div className="pas-agsec" data-agent-group="contexto">
            <div className="pas-agsec-hd"><span>Todas las cuentas</span><small>{allVisibleAccounts.length}</small></div>
            <div className="pas-acs">{allVisibleAccounts.map((account) => renderAccountCard(account))}</div>
          </div>
        ) : (
          <>
            {renderAgentSection(
              "claude",
              "Claude",
              claudeAccounts,
              claudeAccounts.length === 0 ? (
                <button
                  type="button"
                  className="pas-acc-add is-clickable"
                  onClick={() => {
                    setAddPrefillDir(null);
                    setAddOpen(true);
                  }}
                >
                  <Plus size={16} />
                  <span>Agregar cuenta de Claude</span>
                </button>
              ) : undefined,
            )}

            {renderAgentSection(
              "codex",
              es.newSessionDialog.agents.codex,
              codexAccounts,
              codexAccounts.length === 0 ? (
                <button
                  type="button"
                  className="pas-acc-add is-clickable"
                  onClick={() => {
                    setAddPrefillDir(null);
                    setAddOpen(true);
                  }}
                >
                  <Plus size={16} />
                  <span>Agregar cuenta de Codex</span>
                </button>
              ) : undefined,
            )}

            {renderAgentSection(
              "antigravity",
              es.newSessionDialog.agents.agy,
              visibleAgyAccounts,
              <p className="pas-acc-lim">agy usa una sola cuenta por ahora.</p>,
            )}
          </>
        )}

        <section className="pas-acc-switch-sec" aria-label={es.accounts.autoSwitchSectionTitle}>
          <h3 className="pas-acc-subhd">{es.accounts.autoSwitchSectionTitle}</h3>
          <div className="pas-set-pan">
            <div className="pas-set-row">
              <div className="pas-set-row-copy">
                <b>{es.accounts.autoSwitchTitle}</b>
                <span>{es.accounts.autoSwitchDesc}</span>
                {autoSwitchError && <small className="pas-set-warn-line">{autoSwitchError}</small>}
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoSwitchAccount}
                aria-label={es.accounts.autoSwitchTitle}
                className={`pas-set-tgl${autoSwitchAccount ? " is-on" : ""}`}
                onClick={handleToggleAutoSwitch}
              />
            </div>
          </div>

          {orderSections.map(({ agent, label, items }) => {
            const ordered = mergeAccountOrder(items, ordersByAgent[agent] ?? []);
            const orderedIds = ordered.map((acc) => acc.id);
            return (
              <div key={agent} className="pas-acc-order-block">
                <h3 className="pas-acc-subhd">{es.accounts.orderForAgent(label)}</h3>
                <div className="pas-acc-order-card" role="list" aria-label={es.accounts.orderForAgent(label)}>
                  {ordered.map((acc, index) => {
                    const isDragging =
                      draggedOrderAccount?.agent === agent && draggedOrderAccount.id === acc.id;
                    const isDropTarget =
                      draggedOrderAccount?.agent === agent &&
                      dragOverOrderId === acc.id &&
                      draggedOrderAccount.id !== acc.id;
                    return (
                      <div
                        key={acc.id}
                        role="listitem"
                        tabIndex={0}
                        draggable
                        aria-label={es.accounts.orderItemAriaLabel(acc.name, index + 1, ordered.length)}
                        className={`pas-acc-order-row${isDragging ? " is-dragging" : ""}${isDropTarget ? " is-drop-target" : ""}`}
                        onDragStart={(e) => {
                          setDraggedOrderAccount({ agent, id: acc.id });
                          if (e.dataTransfer) {
                            e.dataTransfer.effectAllowed = "move";
                            e.dataTransfer.setData("text/plain", acc.id);
                          }
                        }}
                        onDragOver={(e) => {
                          if (draggedOrderAccount?.agent !== agent) return;
                          e.preventDefault();
                          if (dragOverOrderId !== acc.id) setDragOverOrderId(acc.id);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          const fromId = draggedOrderAccount?.agent === agent ? draggedOrderAccount.id : null;
                          setDraggedOrderAccount(null);
                          setDragOverOrderId(null);
                          if (!fromId || fromId === acc.id) return;
                          commitAccountOrder(agent, reorderAccountOrderIds(orderedIds, fromId, acc.id));
                        }}
                        onDragEnd={() => {
                          setDraggedOrderAccount(null);
                          setDragOverOrderId(null);
                        }}
                        onKeyDown={(e) => {
                          const nextIds = dispatchAccountOrderKeyMove({
                            agent,
                            ids: orderedIds,
                            index,
                            event: e,
                            saveOrder: commitAccountOrder,
                          });
                          if (nextIds) e.preventDefault();
                        }}
                      >
                        <DotsSixVertical size={14} className="pas-acc-order-grip" aria-hidden="true" />
                        <span className="pas-acc-order-num">{index + 1}</span>
                        <span className="pas-acc-order-name">{acc.name}</span>
                        <span className="pas-acc-order-q">{orderQuotaText(acc.id)}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
          {orderError && <p className="pas-set-warn-line" role="status">{orderError}</p>}
          <p className="pas-set-hint">{es.accounts.orderHint}</p>
        </section>
      </div>

      {overflowMenu && (
        <div
          className="pas-menu pas-acc-overflow-menu"
          role="menu"
          style={{ left: overflowMenu.left, top: overflowMenu.top }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="pas-menu-item"
            onClick={() => {
              const target = overflowMenu.account;
              setOverflowMenu(null);
              setInstallTarget(target);
            }}
          >
            {overflowMenu.account.hooks_installed ? "Reinstalar hooks" : es.accounts.installHooks}
          </button>
          {overflowMenu.account.id !== VIRTUAL_AGY_ID && (
            <>
              <div className="pas-menu-sep" />
              <button
                type="button"
                role="menuitem"
                className="pas-menu-item"
                onClick={() => {
                  const target = overflowMenu.account;
                  setOverflowMenu(null);
                  setRenameTarget(target);
                }}
              >
                {es.accounts.rename}
              </button>
              <button
                type="button"
                role="menuitem"
                className="pas-menu-item is-danger"
                onClick={() => {
                  const target = overflowMenu.account;
                  setOverflowMenu(null);
                  setRemoveTarget(target);
                }}
              >
                {es.accounts.remove}
              </button>
            </>
          )}
          {(() => {
            const menuState = refreshStatesByAccountId?.get(overflowMenu.account.id);
            const menuWaitByState = isAccountRefreshWaiting(menuState, currentNowMs);
            const menuWaitByAgy =
              overflowMenu.account.agent === "agy" &&
              agyRefreshedAt !== null &&
              !canRefreshAgy(agyRefreshedAt, currentNowMs);
            const menuWaiting = menuWaitByState || menuWaitByAgy;
            if (overflowMenu.account.agent !== "agy" && !menuWaiting) return null;
            const menuLabel = menuWaitByState
              ? (formatRetryButtonLabel(menuState, currentNowMs) ?? es.quota.waitingRetry)
              : menuWaitByAgy && agyRefreshedAt !== null
                ? es.quota.retryAt(formatTimeHHMM(agyRefreshedAt + 5 * 60_000))
                : es.quota.refreshShort;
            return (
              <button
                type="button"
                role="menuitem"
                className="pas-menu-item"
                disabled={isRefreshing || menuWaiting}
                onClick={() => {
                  if (isRefreshing || menuWaiting) return;
                  if (overflowMenu.account.agent === "agy") {
                    setAgyRefreshedAt(currentNowMs);
                  }
                  setOverflowMenu(null);
                  void handleRefreshQuotas();
                }}
              >
                {menuLabel}
              </button>
            );
          })()}
        </div>
      )}

      <AddAccountDialog
        open={addOpen}
        initialExistingDir={addPrefillDir}
        onClose={() => {
          setAddOpen(false);
          setAddPrefillDir(null);
        }}
        onSubmit={onAddAccount}
      />

      <DiscoverAccountsDialog
        open={discoverOpen}
        onClose={() => setDiscoverOpen(false)}
        onAddAccount={onAddAccount}
        onChooseFolder={(dir) => {
          setDiscoverOpen(false);
          setAddPrefillDir(dir);
          setAddOpen(true);
        }}
      />

      <InstallHooksDialog
        account={installTarget}
        onClose={() => setInstallTarget(null)}
        onConfirm={async (account) => {
          if (account.id === VIRTUAL_AGY_ID) {
            await onInstallDefaultAgyHooks(account.config_dir);
          } else {
            await onInstallHooks(account.id);
          }
        }}
      />

      <TextPromptDialog
        open={renameTarget !== null}
        title={es.accounts.renameDialogTitle}
        initialValue={renameTarget?.name ?? ""}
        submitLabel={es.renameDialog.submit}
        onClose={() => setRenameTarget(null)}
        onSubmit={async (newName) => {
          if (!renameTarget) return;
          await onRenameAccount(renameTarget.id, newName);
        }}
      />

      <RemoveAccountDialog
        account={removeTarget}
        onClose={() => setRemoveTarget(null)}
        onConfirm={async (account, deleteDir) => {
          await onRemoveAccount(account.id, deleteDir);
        }}
      />
    </section>
  );
}

interface AddAccountDialogProps {
  open: boolean;
  initialExistingDir?: string | null;
  onClose: () => void;
  onSubmit: (params: {
    agent: AgentKind;
    name: string;
    configDir?: string | null;
  }) => Promise<void>;
}

function AddAccountDialog({
  open,
  initialExistingDir = null,
  onClose,
  onSubmit,
}: AddAccountDialogProps) {
  const [agent, setAgent] = useState<"claude" | "codex">("claude");
  const [name, setName] = useState("");
  const [dirMode, setDirMode] = useState<"new" | "existing">("new");
  const [existingDir, setExistingDir] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setAgent("claude");
    setName("");
    setDirMode(initialExistingDir ? "existing" : "new");
    setExistingDir(initialExistingDir ?? "");
    setError(null);
    setSubmitting(false);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, initialExistingDir, onClose]);

  if (!open) return null;

  async function handleChooseDir() {
    try {
      const chosen = await openDialog({ directory: true, multiple: false });
      if (typeof chosen === "string" && chosen.trim()) {
        setExistingDir(chosen);
        setError(null);
      }
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(es.accounts.addDialog.errorEmptyName);
      return;
    }
    const trimmedDir = existingDir.trim();
    if (dirMode === "existing" && !trimmedDir) {
      setError(es.accounts.addDialog.errorEmptyDir);
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      await onSubmit({
        agent,
        name: trimmedName,
        configDir: dirMode === "existing" ? trimmedDir : null,
      });
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="pas-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-account-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
    <form className="pas-dialog-card is-wide" onSubmit={handleSubmit}>
        <h4 id="add-account-title">{es.accounts.addDialog.title}</h4>

        <div className="pas-field">
          <label>{es.accounts.addDialog.agentLabel}</label>
          <div className="pas-seg" role="radiogroup">
            {(["claude", "codex"] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                role="radio"
                aria-checked={agent === kind}
                className={`pas-seg-btn${agent === kind ? " is-active" : ""}`}
                onClick={() => setAgent(kind)}
              >
                {es.newSessionDialog.agents[kind]}
              </button>
            ))}
          </div>
        </div>

        <div className="pas-field">
          <label htmlFor="acc-name">{es.accounts.addDialog.nameLabel}</label>
          <input
            id="acc-name"
            className="pas-input"
            type="text"
            autoFocus
            value={name}
            placeholder={es.accounts.addDialog.namePlaceholder}
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        <div className="pas-field">
          <label>{es.accounts.addDialog.dirModeLabel}</label>
          <div className="pas-seg" role="radiogroup">
            <button
              type="button"
              role="radio"
              aria-checked={dirMode === "new"}
              className={`pas-seg-btn${dirMode === "new" ? " is-active" : ""}`}
              onClick={() => setDirMode("new")}
            >
              {es.accounts.addDialog.dirModeNew}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={dirMode === "existing"}
              className={`pas-seg-btn${dirMode === "existing" ? " is-active" : ""}`}
              onClick={() => setDirMode("existing")}
            >
              {es.accounts.addDialog.dirModeExisting}
            </button>
          </div>
        </div>

        {dirMode === "new" ? (
          <p className="pas-field-hint">{es.accounts.addDialog.dirModeNewHint}</p>
        ) : (
          <div className="pas-field">
            <label htmlFor="acc-dir">{es.accounts.addDialog.existingDirLabel}</label>
            <div className="pas-path-row">
              <input
                id="acc-dir"
                className="pas-input pas-input-mono"
                type="text"
                value={existingDir}
                placeholder={es.accounts.addDialog.existingDirPlaceholder}
                onChange={(e) => setExistingDir(e.target.value)}
              />
              <button
                type="button"
                className="pas-btn pas-btn-inline"
                onClick={() => void handleChooseDir()}
              >
                <FolderOpen size={16} />
                <span>{es.accounts.chooseFolder}</span>
              </button>
            </div>
          </div>
        )}

        {error && <p className="pas-field-error">{error}</p>}

        <div className="pas-dialog-actions">
          <button type="button" className="pas-btn" onClick={onClose}>
            {es.accounts.addDialog.cancel}
          </button>
          <button
            type="submit"
            className="pas-btn is-primary"
            disabled={submitting}
          >
            {submitting
              ? es.accounts.addDialog.submitting
              : es.accounts.addDialog.submit}
          </button>
        </div>
      </form>
    </div>
  );
}

function agentLabel(agent: AgentKind): string {
  if (agent === "claude") return es.newSessionDialog.agents.claude;
  if (agent === "codex") return es.newSessionDialog.agents.codex;
  return es.newSessionDialog.agents.agy;
}

function discoveredAccountSubtitle(item: DiscoveredAccount): string {
  if (item.already_added_as) {
    return es.accounts.discoverDialog.alreadyAddedAs(item.already_added_as);
  }
  if (item.config_dir.includes("/claude-profiles/")) {
    return es.accounts.discoverDialog.orcaProfile;
  }
  return shortenPath(item.config_dir);
}

interface DiscoverAccountsDialogProps {
  open: boolean;
  onClose: () => void;
  onAddAccount: (params: {
    agent: AgentKind;
    name: string;
    configDir?: string | null;
  }) => Promise<void>;
  onChooseFolder: (dir: string) => void;
}

function DiscoverAccountsDialog({
  open,
  onClose,
  onAddAccount,
  onChooseFolder,
}: DiscoverAccountsDialogProps) {
  const [items, setItems] = useState<DiscoveredAccount[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedDirs, setSelectedDirs] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSubmitting(false);

    let cancelled = false;
    setLoading(true);
    void api
      .discoverAccounts()
      .then((list) => {
        if (cancelled) return;
        setItems(list);
        setSelectedDirs(
          new Set(
            list.filter((a) => !a.already_added_as).map((a) => a.config_dir),
          ),
        );
      })
      .catch((err) => {
        if (!cancelled) {
          setItems([]);
          setSelectedDirs(new Set());
          setError(String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      cancelled = true;
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, onClose]);

  if (!open) return null;

  function toggleItem(item: DiscoveredAccount) {
    if (item.already_added_as) return;
    setSelectedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(item.config_dir)) next.delete(item.config_dir);
      else next.add(item.config_dir);
      return next;
    });
  }

  async function handleChooseFolder() {
    try {
      const chosen = await openDialog({ directory: true, multiple: false });
      if (typeof chosen === "string" && chosen.trim()) {
        onChooseFolder(chosen);
      }
    } catch (err) {
      setError(String(err));
    }
  }

  const toAdd = items.filter(
    (item) => !item.already_added_as && selectedDirs.has(item.config_dir),
  );

  async function handleSubmit() {
    if (toAdd.length === 0 || submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      for (const item of toAdd) {
        await onAddAccount({
          agent: item.agent,
          name: item.suggested_name,
          configDir: item.config_dir,
        });
      }
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="pas-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="discover-accounts-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="pas-dialog-card is-discover-accounts">
        <h4 id="discover-accounts-title">{es.accounts.discoverDialog.title}</h4>

        {loading ? (
          <div className="pas-sug-empty">{es.accounts.discoverDialog.loading}</div>
        ) : items.length === 0 ? (
          <div className="pas-sug-empty">{es.accounts.discoverDialog.empty}</div>
        ) : (
          <div className="pas-sug" role="listbox" aria-multiselectable="true">
            {items.map((item) => {
              const disabled = Boolean(item.already_added_as);
              const selected = !disabled && selectedDirs.has(item.config_dir);
              return (
                <button
                  key={item.config_dir}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  disabled={disabled}
                  className={`pas-sug-row${selected ? " is-selected" : ""}${disabled ? " is-disabled" : ""}`}
                  onClick={() => toggleItem(item)}
                >
                  <span
                    className={`pas-sug-box${selected ? " is-checked" : ""}`}
                  >
                    {selected && <Check size={12} weight="bold" />}
                  </span>
                  <span className="pas-sug-name">
                    <b className="pas-sug-agent">{agentLabel(item.agent)}</b>
                    <span className="pas-sug-sub">
                      {" · "}
                      {discoveredAccountSubtitle(item)}
                    </span>
                  </span>
                  <span className="pas-sug-path" title={item.config_dir}>
                    {shortenPath(item.config_dir)}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <p className="pas-sug-hint">{es.accounts.discoverDialog.hint}</p>

        {error && <p className="pas-field-error">{error}</p>}

        <div className="pas-dialog-actions is-split">
          <button
            type="button"
            className="pas-btn pas-btn-inline"
            onClick={() => void handleChooseFolder()}
          >
            <FolderOpen size={16} />
            <span>{es.accounts.discoverDialog.chooseFolder}</span>
          </button>
          <span className="pas-spacer" />
          <button type="button" className="pas-btn" onClick={onClose}>
            {es.accounts.discoverDialog.cancel}
          </button>
          <button
            type="button"
            className="pas-btn is-primary"
            disabled={submitting || toAdd.length === 0}
            onClick={() => void handleSubmit()}
          >
            {submitting
              ? es.accounts.discoverDialog.submitting
              : es.accounts.discoverDialog.submitCount(toAdd.length)}
          </button>
        </div>
      </div>
    </div>
  );
}

interface InstallHooksDialogProps {
  account: AccountInfo | null;
  onClose: () => void;
  onConfirm: (account: AccountInfo) => Promise<void>;
}

function InstallHooksDialog({
  account,
  onClose,
  onConfirm,
}: InstallHooksDialogProps) {
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!account) return;
    setError(null);
    setSubmitting(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [account, onClose]);

  if (!account) return null;

  const target = hooksTargetInfo(account);
  const label = quotaPillLabel(account);

  async function handleConfirm() {
    if (!account) return;
    setError(null);
    setSubmitting(true);
    try {
      await onConfirm(account);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="pas-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="install-hooks-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="pas-dialog-card is-hooks">
        <h4 id="install-hooks-title">{es.accounts.hooksDialog.title(label)}</h4>
        <p className="pas-hooks-intro">
          {target.wrapsStatusline
            ? es.accounts.hooksDialog.introWithStatusline
            : es.accounts.hooksDialog.introHooksOnly}
        </p>
        <div className="pas-hooks-path" title={target.filePath}>
          {target.filePath}
        </div>
        <ul className="pas-hooks-list">
          <li>{es.accounts.hooksDialog.bulletBackup(target.backupName)}</li>
          <li>{es.accounts.hooksDialog.bulletForeignUntouched}</li>
          <li>{es.accounts.hooksDialog.bulletNoopOutside}</li>
        </ul>

        {error && <p className="pas-field-error">{error}</p>}

        <div className="pas-dialog-actions">
          <button type="button" className="pas-btn" onClick={onClose}>
            {es.accounts.hooksDialog.cancel}
          </button>
          <button
            type="button"
            className="pas-btn is-primary"
            disabled={submitting}
            onClick={() => void handleConfirm()}
          >
            {submitting
              ? es.accounts.hooksDialog.submitting
              : es.accounts.hooksDialog.submit}
          </button>
        </div>
      </div>
    </div>
  );
}

interface RemoveAccountDialogProps {
  account: AccountInfo | null;
  onClose: () => void;
  onConfirm: (account: AccountInfo, deleteDir: boolean) => Promise<void>;
}

function RemoveAccountDialog({
  account,
  onClose,
  onConfirm,
}: RemoveAccountDialogProps) {
  const [deleteDir, setDeleteDir] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!account) return;
    setDeleteDir(false);
    setError(null);
    setSubmitting(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [account, onClose]);

  if (!account) return null;

  async function handleConfirm() {
    if (!account) return;
    setError(null);
    setSubmitting(true);
    try {
      await onConfirm(account, account.owned && deleteDir);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="pas-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="remove-account-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="pas-dialog-card">
        <h4 id="remove-account-title">
          {es.accounts.removeDialog.title(account.name)}
        </h4>
        <p className="pas-hooks-intro">
          {account.owned
            ? es.accounts.removeDialog.bodyOwned
            : es.accounts.removeDialog.bodyExisting}
        </p>
        {account.owned && (
          <label className="pas-check">
            <input
              type="checkbox"
              checked={deleteDir}
              onChange={(e) => setDeleteDir(e.target.checked)}
            />
            <span>{es.accounts.removeDialog.deleteDirLabel}</span>
          </label>
        )}
        {error && <p className="pas-field-error">{error}</p>}
        <div className="pas-dialog-actions">
          <button type="button" className="pas-btn" onClick={onClose}>
            {es.accounts.removeDialog.cancel}
          </button>
          <button
            type="button"
            className="pas-btn is-danger"
            disabled={submitting}
            onClick={() => void handleConfirm()}
          >
            {submitting
              ? es.accounts.removeDialog.submitting
              : es.accounts.removeDialog.submit}
          </button>
        </div>
      </div>
    </div>
  );
}
