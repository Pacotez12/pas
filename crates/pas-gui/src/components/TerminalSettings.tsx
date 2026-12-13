import { useEffect, useState } from "react";
import { DownloadSimple } from "@phosphor-icons/react";
import { api, type TerminalCfg, type TermPreview } from "../api/pas";
import { SettingsHeader } from "./PageChrome";
import { es } from "../i18n/es";

interface TerminalSettingsProps {
  onApplied?: (cfg: TerminalCfg) => void;
}

export function terminalEmptyHint(_dismissed: boolean): string {
  return "No encontré configuración de Ghostty, kitty ni Alacritty.";
}

export function TerminalSettings({ onApplied }: TerminalSettingsProps) {
  const [preview, setPreview] = useState<TermPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [withColors, setWithColors] = useState(false);
  const [applying, setApplying] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [appliedMsg, setAppliedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [separateWorktreeHistory, setSeparateWorktreeHistory] = useState(true);

  useEffect(() => {
    void api.generalGet().then((result) => setSeparateWorktreeHistory(result.settings.separate_worktree_history)).catch(() => undefined);
  }, []);

  async function toggleSeparateWorktreeHistory() {
    const next = !separateWorktreeHistory;
    setSeparateWorktreeHistory(next);
    try {
      const current = await api.generalGet();
      await api.generalSet({ ...current.settings, separate_worktree_history: next });
    } catch (err) {
      setSeparateWorktreeHistory(!next);
      console.error("No se pudo guardar la opción de historial", err);
      setError(es.terminalHistory.saveError);
    }
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void api
      .terminalImportPreview()
      .then((res) => {
        if (cancelled) return;
        setPreview(res);
        setWithColors(res?.colors_enabled_by_default ?? false);
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleApply() {
    setApplying(true);
    setError(null);
    setAppliedMsg(null);
    try {
      const next = await api.terminalImportApply(withColors);
      onApplied?.(next);
      setAppliedMsg("Cambios aplicados a las terminales de pas.");
      const refreshed = await api.terminalImportPreview();
      setPreview(refreshed);
    } catch (err) {
      setError(`No se pudo aplicar la configuración: ${String(err)}`);
    } finally {
      setApplying(false);
    }
  }

  const changeCount = (preview?.changes.length ?? 0) + (withColors && preview?.palette_label ? 1 : 0);

  return (
    <div className="pas-set-col">
      <SettingsHeader title="Terminal" />
      <div className="pas-set-pan">
        <div className="pas-set-row">
          <div className="pas-set-row-copy">
            <b>{es.terminalHistory.title}</b>
            <span>{es.terminalHistory.help}</span>
          </div>
          <button type="button" role="switch" aria-checked={separateWorktreeHistory} aria-label={es.terminalHistory.title} className={`pas-set-tgl${separateWorktreeHistory ? " is-on" : ""}`} onClick={() => void toggleSeparateWorktreeHistory()} />
        </div>
      </div>
      {loading && <div className="pas-set-pan"><p className="pas-set-hint">Buscando configuración de terminal…</p></div>}
      {!loading && (!preview || dismissed) && (
        <div className="pas-set-pan">
          <p className="pas-set-hint">
            {dismissed
              ? "Podés traer los ajustes de tu terminal en cualquier momento."
              : terminalEmptyHint(false)}
          </p>
        </div>
      )}
      {!loading && preview && !dismissed && (
        <div className="pas-set-pan">
          <h4>
            <DownloadSimple size={16} aria-hidden="true" />
            <span>Traer de {preview.source_name}</span>
            <small><code>{preview.path}</code></small>
          </h4>

          <div className="pas-set-kv">
            {preview.changes.map((c) => (
              <div key={c.field} className="pas-set-kv-row">
                <span className="k">{c.label}</span>
                <span className="v">{c.incoming}</span>
                <em className="ch">{c.current}</em>
              </div>
            ))}
            {preview.palette_label && (
              <div className="pas-set-kv-row">
                <span className="k">Colores</span>
                <span className="v">{preview.palette_label}</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={withColors}
                  aria-label="Incluir colores"
                  className={`pas-set-tgl${withColors ? " is-on" : ""}`}
                  onClick={() => setWithColors((v) => !v)}
                />
              </div>
            )}
          </div>

          {preview.warnings.map((w) => (
            <p key={w} className="pas-set-warn-line">{w}</p>
          ))}

          <div
            className="pas-set-pv"
            style={{
              fontFamily: preview.parsed.font_family
                ? `"${preview.parsed.font_family}", "JetBrains Mono", monospace`
                : undefined,
              fontSize: preview.parsed.font_size ?? undefined,
              lineHeight: preview.parsed.line_height ?? undefined,
            }}
          >
            <div>
              <span className="p">turnos-app ❯</span> php artisan test
            </div>
            <div>&nbsp; PASS &nbsp;Tests\Feature\ExportarTurnosTest</div>
            <div>
              <span className="p">turnos-app ❯</span> <span className="cur" />
            </div>
          </div>

          <div className="pas-set-hint">
            Los colores quedan apagados por defecto para no chocar con el azul noche de pas. Si los prendés, cambian solo las terminales. Se copia una vez; los <code>keybind</code> no se traen. También lee kitty y Alacritty si no hay Ghostty.
          </div>

          {error && <p className="pas-field-error">{error}</p>}
          {appliedMsg && <p className="pas-set-ok-line">{appliedMsg}</p>}

          <div className="pas-set-acts">
            <button
              type="button"
              className="pas-btn is-ghost"
              onClick={() => setDismissed(true)}
            >
              Ahora no
            </button>
            <div className="r">
              <button
                type="button"
                className="pas-btn is-primary"
                disabled={applying || changeCount === 0}
                onClick={() => void handleApply()}
              >
                {applying
                  ? "Aplicando…"
                  : changeCount === 1
                    ? "Traer este cambio"
                    : `Traer estos ${changeCount} cambios`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
