import { useEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { AppWindow, CaretLeft, CaretRight } from "@phosphor-icons/react";
import type { AppIconVariant } from "../api/pas";
import { es } from "../i18n/es";
import {
  APP_ICON_IMAGES,
  APP_ICON_VARIANTS,
  chooseIcon,
  nextIcon,
} from "../state/appIcon";

const SWAP_DELAY_MS = 120;

export interface AppIconPickerProps {
  value: AppIconVariant;
  onApply: (variant: AppIconVariant, customPath?: string) => Promise<void>;
  onPickCustomFile?: () => Promise<string | null>;
}

function variantMeta(variant: AppIconVariant): { name: string; desc: string } {
  if (variant === "custom") {
    return {
      name: es.appearance.appIconCustomLabel,
      desc: es.appearance.appIconCustomDesc,
    };
  }
  return es.appearance.appIconVariants[variant];
}

async function defaultPickCustomFile(): Promise<string | null> {
  const chosen = await openDialog({
    multiple: false,
    directory: false,
    filters: [{ name: "PNG", extensions: ["png"] }],
  });
  return typeof chosen === "string" && chosen.trim() ? chosen : null;
}

export function AppIconPicker({
  value,
  onApply,
  onPickCustomFile = defaultPickCustomFile,
}: AppIconPickerProps) {
  const [selected, setSelected] = useState<AppIconVariant>(value);
  const [displayed, setDisplayed] = useState<AppIconVariant>(value);
  const [isSwapping, setIsSwapping] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedRef = useRef<AppIconVariant>(value);
  const swappingRef = useRef(false);
  const swapGenRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unmountedRef = useRef(false);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    selectedRef.current = value;
    setSelected(value);
    if (!swappingRef.current) {
      setDisplayed(value);
    }
  }, [value]);

  function clearPendingTimer() {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  function waitSwapDelay(gen: number): Promise<boolean> {
    clearPendingTimer();
    return new Promise((resolve) => {
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        resolve(!unmountedRef.current && swapGenRef.current === gen);
      }, SWAP_DELAY_MS);
    });
  }

  async function applySelection(next: AppIconVariant, customPath?: string) {
    const current = selectedRef.current;
    if (next === current && next !== "custom") return;

    const gen = ++swapGenRef.current;
    swappingRef.current = true;
    setIsSwapping(true);
    setError(null);

    const delayPromise = waitSwapDelay(gen);
    const result = await chooseIcon(current, next, onApply, customPath);

    if (unmountedRef.current || swapGenRef.current !== gen) return;

    if (result.error !== null) {
      clearPendingTimer();
      swappingRef.current = false;
      setIsSwapping(false);
      setError(result.error);
      return;
    }

    const stillActive = await delayPromise;
    if (!stillActive) return;

    selectedRef.current = result.selected;
    swappingRef.current = false;
    setSelected(result.selected);
    setDisplayed(result.selected);
    setIsSwapping(false);
  }

  async function handleCustomClick() {
    setError(null);
    let filePath: string | null;
    try {
      filePath = await onPickCustomFile();
    } catch {
      if (!unmountedRef.current) {
        setError(es.appearance.appIconDialogError);
      }
      return;
    }
    if (!filePath) return;
    await applySelection("custom", filePath);
  }

  const info = variantMeta(displayed);

  return (
    <div className="pas-set-pan" data-testid="app-icon-card">
      <h4>
        <AppWindow size={16} aria-hidden="true" /> {es.appearance.appIconTitle}
      </h4>

      <div className="pas-icon-body">
        <div className="pas-icon-pick">
          <div className="pas-icon-car">
            <button
              type="button"
              className="pas-icon-nav"
              data-testid="app-icon-prev"
              aria-label={es.appearance.appIconPrev}
              onClick={() => void applySelection(nextIcon(selectedRef.current, -1))}
            >
              <CaretLeft size={16} aria-hidden="true" />
            </button>

            <div
              className={`pas-icon-tile${displayed === "custom" ? " is-custom" : ""}${isSwapping ? " is-swapping" : ""}`}
              data-testid="app-icon-big"
            >
              {displayed === "custom" ? (
                <span className="pas-icon-custom-label">
                  {es.appearance.appIconCustomPlaceholder}
                </span>
              ) : (
                <img src={APP_ICON_IMAGES[displayed]} alt={info.name} />
              )}
            </div>

            <button
              type="button"
              className="pas-icon-nav"
              data-testid="app-icon-next"
              aria-label={es.appearance.appIconNext}
              onClick={() => void applySelection(nextIcon(selectedRef.current, 1))}
            >
              <CaretRight size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="pas-icon-name" data-testid="app-icon-name">
            {info.name}
          </div>
          <div className="pas-icon-sub">{info.desc}</div>

          <div className="pas-icon-strip">
            {APP_ICON_VARIANTS.map((variant) => {
              const label = es.appearance.appIconVariants[variant.nameKey].name;
              const isSelected = selected === variant.id;
              return (
                <button
                  key={variant.id}
                  type="button"
                  data-testid="app-icon-mini"
                  data-variant={variant.id}
                  aria-label={label}
                  aria-pressed={isSelected}
                  title={label}
                  className={`pas-icon-mini${isSelected ? " is-selected" : ""}`}
                  onClick={() => void applySelection(variant.id)}
                >
                  <img src={APP_ICON_IMAGES[variant.id]} alt="" />
                </button>
              );
            })}
          </div>

          <p className="pas-app-icon-note">{es.appearance.appIconNote}</p>

          <button
            type="button"
            className="pas-btn"
            data-testid="app-icon-custom"
            onClick={() => void handleCustomClick()}
          >
            {es.appearance.appIconCustomButton}
          </button>

          {error && (
            <p className="pas-set-warn-line pas-icon-error" role="alert" data-testid="app-icon-error">
              {error}
            </p>
          )}
        </div>

        <div className="pas-icon-previews">
          <div className="pas-icon-prev-box">
            <div className="pas-icon-prev-lab">{es.appearance.appIconDockPreview}</div>
            <div className="pas-icon-dock" aria-hidden="true">
              <span className="pas-icon-dock-app" />
              <span className="pas-icon-dock-app" />
              <span
                className={`pas-icon-dock-app is-me${displayed === "custom" ? " is-custom" : ""}`}
              >
                {displayed !== "custom" && <img src={APP_ICON_IMAGES[displayed]} alt="" />}
              </span>
              <span className="pas-icon-dock-app" />
            </div>
          </div>

          <div className="pas-icon-prev-box">
            <div className="pas-icon-prev-lab">{es.appearance.appIconWindowPreview}</div>
            <div className="pas-icon-ttl" aria-hidden="true">
              <span className={`pas-icon-ttl-ic${displayed === "custom" ? " is-custom" : ""}`}>
                {displayed !== "custom" && <img src={APP_ICON_IMAGES[displayed]} alt="" />}
              </span>
              <span className="pas-icon-ttl-text">{`${es.app.name} — mi-proyecto`}</span>
            </div>
            <p className="pas-icon-prev-hint">{es.appearance.appIconCustomHint}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
