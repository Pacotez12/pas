import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Check, FileText, Gauge, Palette, SlidersHorizontal } from "@phosphor-icons/react";
import {
  api,
  type AppIconVariant,
  type AppearanceDensity,
  type AppearanceFontSize,
  type AppearanceSettings as AppearanceSettingsValue,
  type AppearanceTheme,
  type QuotaStyle,
  type QuotaWarnThreshold,
  type QuotaWindowPref,
  type TerminalScheme,
} from "../api/pas";
import { es } from "../i18n/es";
import { AppIconPicker } from "./AppIconPicker";
import { SettingsHeader } from "./PageChrome";
import {
  ACCENT_OPTIONS,
  DEFAULT_APPEARANCE,
  DENSITY_OPTIONS,
  FONT_SIZE_OPTIONS,
  TERMINAL_SCHEME_OPTIONS,
  THEME_OPTIONS,
  applyAppearance,
  getSystemPrefersDark,
  resolveEffectiveTheme,
  defaultCustomTheme,
} from "../state/appearance";
import { resolveQuotaAppearance } from "../state/quotaDisplay";
import { THEME_PRESETS, generateTheme, type ThemeParams } from "../state/themeGen";

const QUOTA_STYLE_OPTIONS: readonly QuotaStyle[] = [
  "justa",
  "restante",
  "barras",
  "detalle",
  "avisos",
  "anillos",
];
const QUOTA_WINDOW_OPTIONS: readonly QuotaWindowPref[] = ["justa", "5h", "7d"];
const QUOTA_WARN_OPTIONS: readonly QuotaWarnThreshold[] = [70, 80, 90];

interface AppearanceSettingsProps {
  initialSettings?: AppearanceSettingsValue;
  onChanged?: (next: AppearanceSettingsValue) => void;
}

export function AppearanceSettings({ initialSettings, onChanged }: AppearanceSettingsProps) {
  const [settings, setSettings] = useState<AppearanceSettingsValue>(
    initialSettings ?? DEFAULT_APPEARANCE,
  );
  const [path, setPath] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = useRef(false);
  const saveQueue = useRef(Promise.resolve());
  const latestRef = useRef<AppearanceSettingsValue>(initialSettings ?? DEFAULT_APPEARANCE);

  useEffect(() => {
    let active = true;
    void api
      .appearanceGet()
      .then((result) => {
        if (!active) return;
        if (!dirty.current) {
          latestRef.current = result.settings;
          setSettings(result.settings);
          applyAppearance(result.settings);
          onChanged?.(result.settings);
        }
        setPath(result.path);
        setLoaded(true);
      })
      .catch((reason) => {
        if (active) setError(String(reason));
      });
    return () => {
      active = false;
    };
  }, [onChanged]);

  function commit(patch: Partial<AppearanceSettingsValue>) {
    dirty.current = true;
    const next: AppearanceSettingsValue = { ...latestRef.current, ...patch };
    latestRef.current = next;
    setSettings(next);
    setError(null);
    applyAppearance(next);
    onChanged?.(next);
    saveQueue.current = saveQueue.current.then(async () => {
      try {
        const result = await api.appearanceSet(next);
        setPath(result.path);
      } catch (reason) {
        const msg = String(reason).replace(/^Error:\s*/, "");
        setError(msg || es.appearance.saveError);
      }
    });
  }

  function selectTheme(theme: AppearanceTheme) {
    commit({ theme, follow_system: false, ...(theme === "personalizado" && !latestRef.current.custom_theme ? { custom_theme: defaultCustomTheme() } : {}) });
  }

  function updateCustom(patch: Partial<ThemeParams>) {
    const current = latestRef.current.custom_theme ?? defaultCustomTheme();
    commit({ theme: "personalizado", follow_system: false, custom_theme: { ...current, ...patch } });
  }

  function toggleFollowSystem() {
    commit({ follow_system: !latestRef.current.follow_system });
  }

  function selectAccent(accent: string) {
    commit({ accent });
  }

  function selectFontSize(font_size: AppearanceFontSize) {
    commit({ font_size });
  }

  function selectDensity(density: AppearanceDensity) {
    commit({ density });
  }

  function selectTerminalScheme(terminal_scheme: TerminalScheme) {
    commit({ terminal_scheme });
  }

  async function selectAppIcon(variant: AppIconVariant, customPath?: string) {
    await api.appIconSet(variant, customPath);
    dirty.current = true;
    const next: AppearanceSettingsValue = { ...latestRef.current, app_icon: variant };
    latestRef.current = next;
    setSettings(next);
    onChanged?.(next);
  }

  const effectiveTheme = resolveEffectiveTheme(settings, getSystemPrefersDark());
  const quotaPrefs = resolveQuotaAppearance(settings);
  const previewUsed = quotaPrefs.quota_window === "5h" ? 8 : 50;
  const previewValue =
    quotaPrefs.quota_style === "restante" ? 100 - previewUsed : previewUsed;
  const previewSuffix =
    quotaPrefs.quota_style === "restante"
      ? "libre"
      : quotaPrefs.quota_window === "5h"
        ? "5 h"
        : "7 d";

  return (
    <section className="pas-set-col" data-testid="settings-appearance">
      <SettingsHeader title={es.appearance.title} summary={es.appearance.autoSaveHint} />

      <div className="pas-set-pan">
        <h4>
          <Palette size={16} aria-hidden="true" /> {es.appearance.themeGroup}
        </h4>
        <div className="pas-theme-grid">
          {THEME_OPTIONS.map((option) => {
            const selected = settings.follow_system
              ? effectiveTheme === option.id
              : settings.theme === option.id;
            const preview = option.id === "personalizado" && settings.custom_theme ? generateTheme(settings.custom_theme) : option.preview;
            const previewVars = {
              "--pbg": preview.bg,
              "--pside": preview.side,
              "--pmu": preview.mu,
              "--pacc": preview.acc,
            } as CSSProperties;
            return (
              <button
                key={option.id}
                type="button"
                className={`pas-theme-card${selected ? " is-selected" : ""}`}
                data-testid="theme-card"
                data-theme={option.id}
                aria-pressed={selected}
                style={previewVars}
                onClick={() => selectTheme(option.id)}
              >
                <span className="pas-theme-pv" aria-hidden="true">
                  <span className="pas-theme-pv-side">
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className="pas-theme-pv-main">
                    <i className="is-key" />
                    <i />
                    <i />
                  </span>
                </span>
                <span className="pas-theme-nm">
                  <span>{es.appearance.themes[option.id]}</span>
                  {selected && <Check size={14} weight="bold" aria-hidden="true" />}
                </span>
              </button>
            );
          })}
        </div>

        {settings.theme === "personalizado" && settings.custom_theme && (
          <div className="pas-custom-theme-controls">
            <label>
              <span>Tono de base</span>
              <input aria-label="Tono de base" type="range" min="0" max="360" value={settings.custom_theme.baseHue} onChange={(e) => updateCustom({ baseHue: Number(e.target.value) })} />
            </label>
            <label>
              <span>Tono de acento</span>
              <input aria-label="Tono de acento" type="range" min="0" max="360" value={settings.custom_theme.accentHue} onChange={(e) => updateCustom({ accentHue: Number(e.target.value) })} />
            </label>
            <label>
              <span>Contraste</span>
              <input aria-label="Contraste" type="range" min="0" max="1" step="0.01" value={settings.custom_theme.contrast} onChange={(e) => updateCustom({ contrast: Number(e.target.value) })} />
            </label>
            <label className="pas-custom-theme-base">
              <span>Partir de</span>
              <select aria-label="Partir de" value={settings.custom_theme.mode === "light" ? "claro" : "noche"} onChange={(e) => updateCustom({ ...THEME_PRESETS[e.target.value as keyof typeof THEME_PRESETS] })}>
                <option value="noche">Medianoche</option><option value="grafito">Grafito</option><option value="claro">Papel</option><option value="alto-contraste">Alto contraste</option>
              </select>
            </label>
          </div>
        )}

        <div className="pas-set-row">
          <div className="pas-set-row-copy">
            <b>{es.appearance.followSystemTitle}</b>
            <span>{es.appearance.followSystemDesc}</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.follow_system}
            aria-label={es.appearance.followSystemTitle}
            className={`pas-set-tgl${settings.follow_system ? " is-on" : ""}`}
            onClick={toggleFollowSystem}
          />
        </div>

        <div className="pas-set-row">
          <div className="pas-set-row-copy">
            <b>{es.appearance.terminalSchemeTitle}</b>
            <span>{es.appearance.terminalSchemeDesc}</span>
          </div>
          <div
            className="pas-seg-ctrl"
            role="radiogroup"
            aria-label={es.appearance.terminalSchemeTitle}
          >
            {TERMINAL_SCHEME_OPTIONS.map((scheme) => {
              const selected = (settings.terminal_scheme ?? "app") === scheme;
              return (
                <button
                  key={scheme}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`pas-seg-opt${selected ? " is-selected" : ""}`}
                  onClick={() => selectTerminalScheme(scheme)}
                >
                  {es.appearance.terminalSchemes[scheme]}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="pas-set-pan">
        <h4>
          <SlidersHorizontal size={16} aria-hidden="true" /> {es.appearance.detailsGroup}
        </h4>
        <div className="pas-set-kv">
          <div className="pas-set-row">
            <div className="pas-set-row-copy">
              <b>{es.appearance.accentTitle}</b>
              <span>{es.appearance.accentDesc}</span>
            </div>
            <div className="pas-accent-swatches">
              {ACCENT_OPTIONS.map((option) => {
                const selected = settings.accent.toLowerCase() === option.color;
                return (
                  <button
                    key={option.color}
                    type="button"
                    data-testid="accent"
                    data-color={option.color}
                    aria-label={es.appearance.accents[option.nameKey]}
                    aria-pressed={selected}
                    className={`pas-accent-swatch${selected ? " is-selected" : ""}`}
                    style={{ background: option.color }}
                    onClick={() => selectAccent(option.color)}
                  />
                );
              })}
            </div>
          </div>

          <div className="pas-set-row">
            <div className="pas-set-row-copy">
              <b>{es.appearance.fontSizeTitle}</b>
              <span>{es.appearance.fontSizeDesc}</span>
            </div>
            <div
              className="pas-seg-ctrl"
              role="radiogroup"
              aria-label={es.appearance.fontSizeTitle}
            >
              {FONT_SIZE_OPTIONS.map((size) => {
                const selected = settings.font_size === size;
                return (
                  <button
                    key={size}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`pas-seg-opt${selected ? " is-selected" : ""}`}
                    onClick={() => selectFontSize(size)}
                  >
                    {es.appearance.fontSizes[size]}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pas-set-row">
            <div className="pas-set-row-copy">
              <b>{es.appearance.densityTitle}</b>
              <span>{es.appearance.densityDesc}</span>
            </div>
            <div
              className="pas-seg-ctrl"
              role="radiogroup"
              aria-label={es.appearance.densityTitle}
            >
              {DENSITY_OPTIONS.map((density) => {
                const selected = settings.density === density;
                return (
                  <button
                    key={density}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`pas-seg-opt${selected ? " is-selected" : ""}`}
                    onClick={() => selectDensity(density)}
                  >
                    {es.appearance.densities[density]}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      <AppIconPicker value={settings.app_icon} onApply={selectAppIcon} />

      <div className="pas-set-pan" data-testid="appearance-quota-panel">
        <h4>
          <Gauge size={16} aria-hidden="true" /> {es.appearance.quotaGroup}
        </h4>
        <p className="pas-set-hint">{es.appearance.quotaGroupDesc}</p>
        <div className="pas-set-kv">
          <div className="pas-set-row is-start">
            <div className="pas-set-row-copy">
              <b>{es.appearance.quotaStyleTitle}</b>
              <span>{es.appearance.quotaStyleDesc}</span>
            </div>
            <div className="pas-quota-style-col">
              <div
                className="pas-seg-ctrl pas-quota-seg"
                role="radiogroup"
                aria-label={es.appearance.quotaStyleTitle}
              >
                {QUOTA_STYLE_OPTIONS.map((style) => {
                  const selected = quotaPrefs.quota_style === style;
                  return (
                    <button
                      key={style}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={`pas-seg-opt${selected ? " is-selected" : ""}`}
                      onClick={() => commit({ quota_style: style })}
                    >
                      {es.appearance.quotaStyles[style]}
                    </button>
                  );
                })}
              </div>
              <div className="pas-quota-preview" aria-hidden="true">
                {quotaPrefs.quota_style === "barras" ? (
                  <>
                    <span className="pas-qp-item">
                      <b>agy</b>
                      <span className="pas-qp-bars">
                        <s><i style={{ width: "8%" }} /></s>
                        <s><i style={{ width: "41%" }} /></s>
                      </span>
                    </span>
                    <span className="pas-qp-item">
                      <b>Claude</b>
                      <span className="pas-qp-bars">
                        <s><i style={{ width: "19%" }} /></s>
                        <s><i style={{ width: "50%" }} /></s>
                      </span>
                    </span>
                  </>
                ) : quotaPrefs.quota_style === "detalle" ? (
                  <>
                    <span className="pas-qp-item">
                      <b>agy</b> <i>5 h</i> <span>8 %</span> <i>7 d</i> <span>41 %</span>
                    </span>
                    <span className="pas-qp-item">
                      <b>Claude</b> <i>5 h</i> <span>19 %</span> <i>7 d</i> <span>50 %</span>
                    </span>
                  </>
                ) : quotaPrefs.quota_style === "avisos" ? (
                  <span className="pas-qp-item is-muted">
                    Cuotas bien (avisa desde {quotaPrefs.quota_warn_percent} %)
                  </span>
                ) : quotaPrefs.quota_style === "anillos" ? (
                  <>
                    <span className="pas-qp-ring">73%</span>
                    <span className="pas-qp-ring is-ok">21%</span>
                    <span className="pas-qp-ring is-mid">52%</span>
                  </>
                ) : (
                  <>
                    <span className="pas-qp-item">
                      <b>agy</b> <span>8 %</span> <i>{quotaPrefs.quota_style === "restante" ? "libre" : "5 h"}</i>
                    </span>
                    <span className="pas-qp-item">
                      <b>Claude</b> <span>{previewValue} %</span> <i>{previewSuffix}</i>
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="pas-set-row">
            <div className="pas-set-row-copy">
              <b>{es.appearance.quotaWindowTitle}</b>
              <span>{es.appearance.quotaWindowDesc}</span>
            </div>
            <div
              className="pas-seg-ctrl"
              role="radiogroup"
              aria-label={es.appearance.quotaWindowTitle}
            >
              {QUOTA_WINDOW_OPTIONS.map((win) => {
                const selected = quotaPrefs.quota_window === win;
                return (
                  <button
                    key={win}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`pas-seg-opt${selected ? " is-selected" : ""}`}
                    onClick={() => commit({ quota_window: win })}
                  >
                    {es.appearance.quotaWindows[win]}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pas-set-row">
            <div className="pas-set-row-copy">
              <b>{es.appearance.quotaWarnTitle}</b>
              <span>{es.appearance.quotaWarnDesc}</span>
            </div>
            <div
              className="pas-seg-ctrl"
              role="radiogroup"
              aria-label={es.appearance.quotaWarnTitle}
            >
              {QUOTA_WARN_OPTIONS.map((pct) => {
                const selected = quotaPrefs.quota_warn_percent === pct;
                return (
                  <button
                    key={pct}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`pas-seg-opt${selected ? " is-selected" : ""}`}
                    onClick={() => commit({ quota_warn_percent: pct })}
                  >
                    {`${pct} %`}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pas-set-row">
            <div className="pas-set-row-copy">
              <b>{es.appearance.quotaCollapsedTitle}</b>
              <span>{es.appearance.quotaCollapsedDesc}</span>
            </div>
            <div className="pas-set-switch-wrap">
              <button
                type="button"
                role="switch"
                aria-label={es.appearance.quotaCollapsedTitle}
                aria-checked={quotaPrefs.quota_show_collapsed}
                className={`pas-set-tgl${quotaPrefs.quota_show_collapsed ? " is-on" : ""}`}
                onClick={() =>
                  commit({ quota_show_collapsed: !quotaPrefs.quota_show_collapsed })
                }
              />
              <span>{es.appearance.quotaCollapsedAction}</span>
            </div>
          </div>

          <div className="pas-set-row">
            <div className="pas-set-row-copy">
              <b>{es.appearance.quotaStatusBarTitle}</b>
              <span>{es.appearance.quotaStatusBarDesc}</span>
            </div>
            <div className="pas-set-switch-wrap">
              <button
                type="button"
                role="switch"
                aria-label={es.appearance.quotaStatusBarTitle}
                aria-checked={quotaPrefs.quota_show_status_bar}
                className={`pas-set-tgl${quotaPrefs.quota_show_status_bar ? " is-on" : ""}`}
                onClick={() =>
                  commit({ quota_show_status_bar: !quotaPrefs.quota_show_status_bar })
                }
              />
              <span>{es.appearance.quotaStatusBarAction}</span>
            </div>
          </div>
        </div>
      </div>

      {error && (
        <p className="pas-set-warn-line" role="alert">
          {error}
        </p>
      )}
      {loaded && path && (
        <div className="pas-set-hint">
          <FileText size={16} aria-hidden="true" /> {es.appearance.savedIn}{" "}
          <code>{path}</code>.{" "}
          <button type="button" onClick={() => void api.openPath(path, "editor")}>
            {es.appearance.openFile}
          </button>
        </div>
      )}
    </section>
  );
}
