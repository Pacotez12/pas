import { useState } from "react";
import { GearSix, GitBranch, Info, Keyboard, Palette, Robot, TerminalWindow } from "@phosphor-icons/react";
import type {
  AppearanceSettings as AppearanceSettingsValue,
  GeneralSettings as GeneralSettingsValue,
  PowerStatus,
  TerminalCfg,
} from "../api/pas";
import { es } from "../i18n/es";
import type { KeyBinding } from "../state/keybindings";
import { AboutSettings } from "./AboutSettings";
import { AgentsSettings } from "./AgentsSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import { KeybindingsSettings } from "./KeybindingsSettings";
import { TerminalSettings } from "./TerminalSettings";
import { GitRulesSettings } from "./GitRulesSettings";
import { GeneralSettings } from "./GeneralSettings";

export type SettingsSection = "general" | "appearance" | "terminal" | "agents" | "keybindings" | "git" | "about";

interface SettingsViewProps {
  initialSection?: SettingsSection;
  bindings: Record<string, KeyBinding | null>;
  keybindingsWarning: string | null;
  onSaveBindings: (next: Record<string, KeyBinding | null>) => Promise<void>;
  onTerminalApplied?: (cfg: TerminalCfg) => void;
  appearanceSettings?: AppearanceSettingsValue;
  onAppearanceChanged?: (next: AppearanceSettingsValue) => void;
  onPowerStatusChanged?: (status: PowerStatus) => void;
  onGeneralSettingsChanged?: (next: GeneralSettingsValue) => void;
}

export function SettingsView({
  initialSection = "general",
  bindings,
  keybindingsWarning,
  onSaveBindings,
  onTerminalApplied,
  appearanceSettings,
  onAppearanceChanged,
  onPowerStatusChanged,
  onGeneralSettingsChanged,
}: SettingsViewProps) {
  const [section, setSection] = useState<SettingsSection>(initialSection);
  return (
    <div className="pas-set-view">
      <div className="pas-set-grid">
        <nav className="pas-set-nav" aria-label="Secciones de ajustes">
          <button type="button" className={`pas-set-nav-item${section === "general" ? " is-active" : ""}`} onClick={() => setSection("general")}><GearSix size={16} aria-hidden="true" /><span>General</span></button>
          <button type="button" className={`pas-set-nav-item${section === "appearance" ? " is-active" : ""}`} onClick={() => setSection("appearance")}><Palette size={16} aria-hidden="true" /><span>{es.appearance.navLabel}</span></button>
          <button type="button" className={`pas-set-nav-item${section === "git" ? " is-active" : ""}`} onClick={() => setSection("git")}><GitBranch size={16} aria-hidden="true" /><span>Git</span></button>
          <button
            type="button"
            className={`pas-set-nav-item${section === "terminal" ? " is-active" : ""}`}
            onClick={() => setSection("terminal")}
          >
            <TerminalWindow size={16} aria-hidden="true" />
            <span>Terminal</span>
          </button>
          <button
            type="button"
            className={`pas-set-nav-item${section === "agents" ? " is-active" : ""}`}
            onClick={() => setSection("agents")}
          >
            <Robot size={16} aria-hidden="true" />
            <span>Agentes</span>
          </button>
          <button
            type="button"
            className={`pas-set-nav-item${section === "keybindings" ? " is-active" : ""}`}
            onClick={() => setSection("keybindings")}
          >
            <Keyboard size={16} aria-hidden="true" />
            <span>Atajos</span>
          </button>
          <button
            type="button"
            className={`pas-set-nav-item${section === "about" ? " is-active" : ""}`}
            onClick={() => setSection("about")}
          >
            <Info size={16} aria-hidden="true" />
            <span>{es.about.navLabel}</span>
          </button>
        </nav>

        {section === "general" && (
          <GeneralSettings
            onPowerStatusChanged={onPowerStatusChanged}
            onGeneralSettingsChanged={onGeneralSettingsChanged}
          />
        )}
        {section === "appearance" && (
          <AppearanceSettings
            initialSettings={appearanceSettings}
            onChanged={onAppearanceChanged}
          />
        )}
        {section === "git" && <GitRulesSettings />}
        {section === "terminal" && <TerminalSettings onApplied={onTerminalApplied} />}
        {section === "agents" && <AgentsSettings />}
        {section === "keybindings" && (
          <KeybindingsSettings
            bindings={bindings}
            warning={keybindingsWarning}
            onSaveBindings={onSaveBindings}
          />
        )}
        {section === "about" && <AboutSettings />}
      </div>
    </div>
  );
}
