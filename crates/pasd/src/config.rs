use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use pas_core::protocol::{AgentKind, ThemeParams};
use regex::Regex;
use serde::{Deserialize, Serialize};

pub const DEFAULT_QUOTA_WARN_PERCENT: f32 = 80.0;
pub const DEFAULT_MAX_WORKER_DEPTH: u8 = 4;
pub const DEFAULT_SCHEDULED_MORNING: &str = "08:30";
pub const DEFAULT_APPEARANCE_THEME: &str = "noche";
pub const DEFAULT_APPEARANCE_ACCENT: &str = "#5e8bff";
pub const DEFAULT_APPEARANCE_FONT_SIZE: &str = "normal";
pub const DEFAULT_APPEARANCE_DENSITY: &str = "comoda";
pub const DEFAULT_APPEARANCE_APP_ICON: &str = "dorado";
pub const DEFAULT_APPEARANCE_TERMINAL_SCHEME: &str = "app";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum KeepAwakeMode {
    Never,
    Working,
    Always,
}

impl Default for KeepAwakeMode {
    fn default() -> Self {
        Self::Working
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error(
        "No se pudo leer la configuración en {}: {cause}. Revisá los permisos del archivo.",
        path.display()
    )]
    Io { path: PathBuf, cause: String },

    #[error(
        "El archivo {} no tiene formato TOML válido: {cause}. Corregilo y volvé a intentar.",
        path.display()
    )]
    InvalidToml { path: PathBuf, cause: String },

    #[error(
        "El patrón de espera `{pattern}` para {agent} no es una expresión regular válida: {cause}. Corregilo en config.toml."
    )]
    InvalidPattern {
        agent: String,
        pattern: String,
        cause: String,
    },

    #[error("El valor de configuración `{field}` no es válido: {message}.")]
    InvalidValue { field: String, message: String },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GeneralSettings {
    #[serde(default = "default_true")]
    pub notifications: bool,
    #[serde(default = "default_quota_warn_percent")]
    pub quota_warn_percent: f32,
    #[serde(default)]
    pub editor: Option<String>,
    #[serde(default)]
    pub worktrees_dir: Option<PathBuf>,
    #[serde(default)]
    pub discover_dirs: Option<Vec<PathBuf>>,
    #[serde(default = "default_scheduled_morning")]
    pub scheduled_morning: String,
    #[serde(default = "default_general_max_worker_depth")]
    pub max_worker_depth: u8,
    #[serde(default = "default_true")]
    pub separate_worktree_history: bool,
    #[serde(default)]
    pub keep_awake: KeepAwakeMode,
    #[serde(default)]
    pub auto_switch_account: bool,
}

fn default_general_max_worker_depth() -> u8 {
    2
}

impl Default for GeneralSettings {
    fn default() -> Self {
        Self {
            notifications: true,
            quota_warn_percent: DEFAULT_QUOTA_WARN_PERCENT,
            editor: None,
            worktrees_dir: None,
            discover_dirs: None,
            scheduled_morning: DEFAULT_SCHEDULED_MORNING.to_string(),
            max_worker_depth: default_general_max_worker_depth(),
            separate_worktree_history: true,
            keep_awake: KeepAwakeMode::Working,
            auto_switch_account: false,
        }
    }
}

fn default_true() -> bool {
    true
}

fn default_quota_warn_percent() -> f32 {
    DEFAULT_QUOTA_WARN_PERCENT
}

fn default_max_worker_depth() -> u8 {
    DEFAULT_MAX_WORKER_DEPTH
}

fn default_scheduled_morning() -> String {
    DEFAULT_SCHEDULED_MORNING.to_string()
}

fn deserialize_max_worker_depth<'de, D>(deserializer: D) -> Result<u8, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val = toml::Value::deserialize(deserializer);
    match val {
        Ok(toml::Value::Integer(n)) if (1..=i64::from(u8::MAX)).contains(&n) => Ok(n as u8),
        _ => Ok(DEFAULT_MAX_WORKER_DEPTH),
    }
}

pub fn default_waiting_patterns() -> BTreeMap<String, Vec<String>> {
    let mut map = BTreeMap::new();
    map.insert(
        AgentKind::Agy.as_str().to_string(),
        vec![
            r"\?\s*$".to_string(),
            r"(?i)(\[[ys]/n\]|\([ys]/n\))\s*$".to_string(),
        ],
    );
    map
}

pub fn default_busy_patterns() -> BTreeMap<String, Vec<String>> {
    let mut map = BTreeMap::new();
    map.insert(
        AgentKind::Agy.as_str().to_string(),
        vec!["esc to cancel".to_string(), r"\d+ task\(s\)".to_string()],
    );
    map
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Config {
    #[serde(default = "default_true")]
    pub notifications: bool,

    #[serde(default = "default_quota_warn_percent")]
    pub quota_warn_percent: f32,

    #[serde(default)]
    pub waiting_patterns: BTreeMap<String, Vec<String>>,

    #[serde(default)]
    pub busy_patterns: BTreeMap<String, Vec<String>>,

    #[serde(default)]
    pub worktrees_dir: Option<PathBuf>,

    #[serde(default)]
    pub editor: Option<String>,

    #[serde(default)]
    pub discover_dirs: Option<Vec<PathBuf>>,

    #[serde(default = "default_scheduled_morning")]
    pub scheduled_morning: String,

    #[serde(
        default = "default_max_worker_depth",
        deserialize_with = "deserialize_max_worker_depth"
    )]
    pub max_worker_depth: u8,

    #[serde(default = "default_true")]
    pub separate_worktree_history: bool,

    #[serde(default)]
    pub keep_awake: KeepAwakeMode,

    #[serde(default)]
    pub auto_switch_account: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            notifications: true,
            quota_warn_percent: DEFAULT_QUOTA_WARN_PERCENT,
            waiting_patterns: default_waiting_patterns(),
            busy_patterns: default_busy_patterns(),
            worktrees_dir: None,
            editor: None,
            discover_dirs: None,
            scheduled_morning: DEFAULT_SCHEDULED_MORNING.to_string(),
            max_worker_depth: DEFAULT_MAX_WORKER_DEPTH,
            separate_worktree_history: true,
            keep_awake: KeepAwakeMode::Working,
            auto_switch_account: false,
        }
    }
}

#[derive(Debug, Deserialize)]
struct RawConfig {
    #[serde(default = "default_true")]
    notifications: bool,

    #[serde(default = "default_quota_warn_percent")]
    quota_warn_percent: f32,

    #[serde(default)]
    waiting_patterns: BTreeMap<String, Vec<String>>,

    #[serde(default)]
    busy_patterns: BTreeMap<String, Vec<String>>,

    #[serde(default)]
    worktrees_dir: Option<PathBuf>,

    #[serde(default)]
    editor: Option<String>,

    #[serde(default)]
    discover_dirs: Option<Vec<PathBuf>>,

    #[serde(default = "default_scheduled_morning")]
    scheduled_morning: String,

    #[serde(default = "default_true")]
    separate_worktree_history: bool,

    #[serde(default)]
    keep_awake: KeepAwakeMode,

    #[serde(default)]
    auto_switch_account: bool,
}

impl Config {
    pub fn default_path() -> Option<PathBuf> {
        if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty()) {
            return Some(PathBuf::from(xdg).join("pas").join("config.toml"));
        }
        std::env::var_os("HOME")
            .filter(|v| !v.is_empty())
            .map(|home| {
                PathBuf::from(home)
                    .join(".config")
                    .join("pas")
                    .join("config.toml")
            })
    }

    pub fn load_default() -> Result<Self, ConfigError> {
        match Self::default_path() {
            Some(path) => Self::load_from_path(&path),
            None => Ok(Self::default()),
        }
    }

    pub fn load_from_path(path: &Path) -> Result<Self, ConfigError> {
        let raw_text = match fs::read_to_string(path) {
            Ok(s) => s,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(err) => {
                return Err(ConfigError::Io {
                    path: path.to_path_buf(),
                    cause: err.to_string(),
                });
            }
        };

        let raw: RawConfig = toml::from_str(&raw_text).map_err(|err| ConfigError::InvalidToml {
            path: path.to_path_buf(),
            cause: err.to_string(),
        })?;

        let mut waiting_patterns = default_waiting_patterns();
        for (agent, patterns) in raw.waiting_patterns {
            waiting_patterns.insert(agent, patterns);
        }

        let mut busy_patterns = default_busy_patterns();
        for (agent, patterns) in raw.busy_patterns {
            busy_patterns.insert(agent, patterns);
        }

        let editor = raw
            .editor
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let cfg = Self {
            notifications: raw.notifications,
            quota_warn_percent: raw.quota_warn_percent,
            waiting_patterns,
            busy_patterns,
            worktrees_dir: raw.worktrees_dir,
            editor,
            discover_dirs: raw.discover_dirs,
            scheduled_morning: raw.scheduled_morning,
            max_worker_depth: DEFAULT_MAX_WORKER_DEPTH,
            separate_worktree_history: raw.separate_worktree_history,
            keep_awake: raw.keep_awake,
            auto_switch_account: raw.auto_switch_account,
        };
        cfg.validate()?;
        Ok(cfg)
    }

    pub fn validate(&self) -> Result<(), ConfigError> {
        validate_pattern_map(&self.waiting_patterns)?;
        validate_pattern_map(&self.busy_patterns)?;
        Ok(())
    }

    pub fn compiled_waiting_patterns(&self, agent: AgentKind) -> Result<Vec<Regex>, ConfigError> {
        compile_patterns_for(&self.waiting_patterns, agent)
    }

    pub fn compiled_busy_patterns(&self, agent: AgentKind) -> Result<Vec<Regex>, ConfigError> {
        compile_patterns_for(&self.busy_patterns, agent)
    }
}

fn validate_pattern_map(map: &BTreeMap<String, Vec<String>>) -> Result<(), ConfigError> {
    for (agent, patterns) in map {
        for pattern in patterns {
            Regex::new(pattern).map_err(|err| ConfigError::InvalidPattern {
                agent: agent.clone(),
                pattern: pattern.clone(),
                cause: err.to_string(),
            })?;
        }
    }
    Ok(())
}

fn compile_patterns_for(
    map: &BTreeMap<String, Vec<String>>,
    agent: AgentKind,
) -> Result<Vec<Regex>, ConfigError> {
    let key = agent.as_str();
    let Some(patterns) = map.get(key) else {
        return Ok(Vec::new());
    };
    let mut compiled = Vec::with_capacity(patterns.len());
    for pattern in patterns {
        let re = Regex::new(pattern).map_err(|err| ConfigError::InvalidPattern {
            agent: key.to_string(),
            pattern: pattern.clone(),
            cause: err.to_string(),
        })?;
        compiled.push(re);
    }
    Ok(compiled)
}

pub fn read_general(path: &Path) -> Result<GeneralSettings, ConfigError> {
    let cfg = Config::load_from_path(path)?;
    let document = match fs::read_to_string(path) {
        Ok(text) => {
            text.parse::<toml_edit::Document>()
                .map_err(|err| ConfigError::InvalidToml {
                    path: path.to_path_buf(),
                    cause: err.to_string(),
                })?
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(GeneralSettings::default());
        }
        Err(err) => {
            return Err(ConfigError::Io {
                path: path.to_path_buf(),
                cause: err.to_string(),
            });
        }
    };
    let max_worker_depth = document
        .get("max_worker_depth")
        .and_then(|item| item.as_integer())
        .and_then(|n| u8::try_from(n).ok())
        .unwrap_or(2);
    Ok(GeneralSettings {
        notifications: cfg.notifications,
        quota_warn_percent: cfg.quota_warn_percent,
        editor: cfg.editor,
        worktrees_dir: cfg.worktrees_dir,
        discover_dirs: cfg.discover_dirs,
        scheduled_morning: cfg.scheduled_morning,
        max_worker_depth,
        separate_worktree_history: document
            .get("separate_worktree_history")
            .and_then(|item| item.as_bool())
            .unwrap_or(true),
        keep_awake: cfg.keep_awake,
        auto_switch_account: cfg.auto_switch_account,
    })
}

pub fn write_general(path: &Path, general: &GeneralSettings) -> Result<(), ConfigError> {
    validate_general(general)?;
    let mut document = match fs::read_to_string(path) {
        Ok(text) => {
            text.parse::<toml_edit::Document>()
                .map_err(|err| ConfigError::InvalidToml {
                    path: path.to_path_buf(),
                    cause: err.to_string(),
                })?
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => toml_edit::Document::new(),
        Err(err) => {
            return Err(ConfigError::Io {
                path: path.to_path_buf(),
                cause: err.to_string(),
            });
        }
    };
    document["notifications"] = toml_edit::value(general.notifications);
    document["quota_warn_percent"] = if general.quota_warn_percent.fract() == 0.0 {
        toml_edit::value(general.quota_warn_percent as i64)
    } else {
        toml_edit::value(general.quota_warn_percent as f64)
    };
    document["editor"] = match &general.editor {
        Some(value) => toml_edit::value(value),
        None => toml_edit::Item::None,
    };
    document["worktrees_dir"] = match &general.worktrees_dir {
        Some(value) => toml_edit::value(value.to_string_lossy().as_ref()),
        None => toml_edit::Item::None,
    };
    document["discover_dirs"] = match &general.discover_dirs {
        Some(values) => {
            let mut array = toml_edit::Array::new();
            for value in values {
                array.push(value.to_string_lossy().as_ref());
            }
            toml_edit::Item::Value(toml_edit::Value::Array(array))
        }
        None => toml_edit::Item::None,
    };
    document["scheduled_morning"] = toml_edit::value(&general.scheduled_morning);
    document["max_worker_depth"] = toml_edit::value(i64::from(general.max_worker_depth));
    document["separate_worktree_history"] = toml_edit::value(general.separate_worktree_history);
    document["keep_awake"] = toml_edit::value(match general.keep_awake {
        KeepAwakeMode::Never => "never",
        KeepAwakeMode::Working => "working",
        KeepAwakeMode::Always => "always",
    });
    document["auto_switch_account"] = toml_edit::value(general.auto_switch_account);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| ConfigError::Io {
            path: path.to_path_buf(),
            cause: err.to_string(),
        })?;
    }
    fs::write(path, document.to_string()).map_err(|err| ConfigError::Io {
        path: path.to_path_buf(),
        cause: err.to_string(),
    })
}

fn validate_general(general: &GeneralSettings) -> Result<(), ConfigError> {
    if !(0.0..=100.0).contains(&general.quota_warn_percent) || general.quota_warn_percent.is_nan() {
        return Err(ConfigError::InvalidValue {
            field: "quota_warn_percent".into(),
            message: "debe estar entre 0 y 100".into(),
        });
    }
    let valid_time = general.scheduled_morning.len() == 5
        && general.scheduled_morning.as_bytes().get(2) == Some(&b':')
        && general.scheduled_morning[0..2]
            .parse::<u8>()
            .ok()
            .is_some_and(|hour| hour < 24)
        && general.scheduled_morning[3..5]
            .parse::<u8>()
            .ok()
            .is_some_and(|minute| minute < 60);
    if !valid_time {
        return Err(ConfigError::InvalidValue {
            field: "scheduled_morning".into(),
            message: "debe usar el formato HH:MM".into(),
        });
    }
    if general.max_worker_depth == 0 {
        return Err(ConfigError::InvalidValue {
            field: "max_worker_depth".into(),
            message: "debe ser mayor que 0".into(),
        });
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AppearanceSettings {
    #[serde(default = "default_appearance_theme")]
    pub theme: String,
    #[serde(default)]
    pub follow_system: bool,
    #[serde(default = "default_appearance_accent")]
    pub accent: String,
    #[serde(default = "default_appearance_font_size")]
    pub font_size: String,
    #[serde(default = "default_appearance_density")]
    pub density: String,
    #[serde(default = "default_appearance_app_icon")]
    pub app_icon: String,
    #[serde(
        default = "default_appearance_terminal_scheme",
        deserialize_with = "deserialize_terminal_scheme"
    )]
    pub terminal_scheme: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_theme: Option<ThemeParams>,
    #[serde(default = "default_appearance_quota_style")]
    pub quota_style: String,
    #[serde(default = "default_appearance_quota_window")]
    pub quota_window: String,
    #[serde(default = "default_appearance_quota_warn_percent")]
    pub quota_warn_percent: u8,
    #[serde(default = "default_appearance_quota_show_collapsed")]
    pub quota_show_collapsed: bool,
    #[serde(default)]
    pub quota_show_status_bar: bool,
}

fn default_appearance_theme() -> String {
    DEFAULT_APPEARANCE_THEME.to_string()
}

fn default_appearance_accent() -> String {
    DEFAULT_APPEARANCE_ACCENT.to_string()
}

fn default_appearance_font_size() -> String {
    DEFAULT_APPEARANCE_FONT_SIZE.to_string()
}

fn default_appearance_density() -> String {
    DEFAULT_APPEARANCE_DENSITY.to_string()
}

fn default_appearance_app_icon() -> String {
    DEFAULT_APPEARANCE_APP_ICON.to_string()
}

fn default_appearance_terminal_scheme() -> String {
    DEFAULT_APPEARANCE_TERMINAL_SCHEME.to_string()
}

fn normalize_terminal_scheme(value: &str) -> String {
    match value {
        "app" | "claro" | "oscuro" => value.to_string(),
        _ => default_appearance_terminal_scheme(),
    }
}

fn deserialize_terminal_scheme<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val = Option::<String>::deserialize(deserializer)?;
    Ok(val
        .as_deref()
        .map(normalize_terminal_scheme)
        .unwrap_or_else(default_appearance_terminal_scheme))
}

fn default_appearance_quota_style() -> String {
    "anillos".to_string()
}

fn default_appearance_quota_window() -> String {
    "justa".to_string()
}

fn default_appearance_quota_warn_percent() -> u8 {
    80
}

fn default_appearance_quota_show_collapsed() -> bool {
    true
}

impl Default for AppearanceSettings {
    fn default() -> Self {
        Self {
            theme: default_appearance_theme(),
            follow_system: false,
            accent: default_appearance_accent(),
            font_size: default_appearance_font_size(),
            density: default_appearance_density(),
            app_icon: default_appearance_app_icon(),
            terminal_scheme: default_appearance_terminal_scheme(),
            custom_theme: None,
            quota_style: default_appearance_quota_style(),
            quota_window: default_appearance_quota_window(),
            quota_warn_percent: default_appearance_quota_warn_percent(),
            quota_show_collapsed: default_appearance_quota_show_collapsed(),
            quota_show_status_bar: false,
        }
    }
}

pub fn read_appearance(path: &Path) -> Result<AppearanceSettings, ConfigError> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(AppearanceSettings::default());
        }
        Err(err) => {
            return Err(ConfigError::Io {
                path: path.to_path_buf(),
                cause: err.to_string(),
            });
        }
    };
    let document = text
        .parse::<toml_edit::Document>()
        .map_err(|err| ConfigError::InvalidToml {
            path: path.to_path_buf(),
            cause: err.to_string(),
        })?;
    let mut settings = AppearanceSettings::default();
    if let Some(table) = document
        .get("appearance")
        .and_then(|item| item.as_table_like())
    {
        if let Some(theme) = table.get("theme").and_then(|item| item.as_str()) {
            settings.theme = theme.to_string();
        }
        if let Some(follow_system) = table.get("follow_system").and_then(|item| item.as_bool()) {
            settings.follow_system = follow_system;
        }
        if let Some(accent) = table.get("accent").and_then(|item| item.as_str()) {
            settings.accent = accent.to_string();
        }
        if let Some(font_size) = table.get("font_size").and_then(|item| item.as_str()) {
            settings.font_size = font_size.to_string();
        }
        if let Some(density) = table.get("density").and_then(|item| item.as_str()) {
            settings.density = density.to_string();
        }
        if let Some(app_icon) = table.get("app_icon").and_then(|item| item.as_str()) {
            settings.app_icon = app_icon.to_string();
        }
        if let Some(terminal_scheme) = table.get("terminal_scheme").and_then(|item| item.as_str()) {
            settings.terminal_scheme = normalize_terminal_scheme(terminal_scheme);
        }
        if let Some(quota_style) = table.get("quota_style").and_then(|item| item.as_str()) {
            settings.quota_style = quota_style.to_string();
        }
        if let Some(quota_window) = table.get("quota_window").and_then(|item| item.as_str()) {
            settings.quota_window = quota_window.to_string();
        }
        if let Some(quota_warn_percent) = table
            .get("quota_warn_percent")
            .and_then(|item| item.as_integer())
            .and_then(|v| u8::try_from(v).ok())
        {
            settings.quota_warn_percent = quota_warn_percent;
        }
        if let Some(quota_show_collapsed) = table
            .get("quota_show_collapsed")
            .and_then(|item| item.as_bool())
        {
            settings.quota_show_collapsed = quota_show_collapsed;
        }
        if let Some(quota_show_status_bar) = table
            .get("quota_show_status_bar")
            .and_then(|item| item.as_bool())
        {
            settings.quota_show_status_bar = quota_show_status_bar;
        }
        if let Some(custom) = table
            .get("custom_theme")
            .and_then(|item| item.as_table_like())
        {
            let number = |key: &str| {
                custom
                    .get(key)
                    .and_then(|i| i.as_float().or_else(|| i.as_integer().map(|n| n as f64)))
                    .unwrap_or(0.0)
            };
            settings.custom_theme = Some(ThemeParams {
                base_hue: number("base_hue"),
                base_chroma: number("base_chroma"),
                accent_hue: number("accent_hue"),
                accent_chroma: number("accent_chroma"),
                contrast: number("contrast"),
                mode: custom
                    .get("mode")
                    .and_then(|i| i.as_str())
                    .unwrap_or("dark")
                    .to_string(),
            });
        }
    }
    Ok(settings)
}

pub fn write_appearance(path: &Path, appearance: &AppearanceSettings) -> Result<(), ConfigError> {
    validate_appearance(appearance)?;
    let mut document = match fs::read_to_string(path) {
        Ok(text) => {
            text.parse::<toml_edit::Document>()
                .map_err(|err| ConfigError::InvalidToml {
                    path: path.to_path_buf(),
                    cause: err.to_string(),
                })?
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => toml_edit::Document::new(),
        Err(err) => {
            return Err(ConfigError::Io {
                path: path.to_path_buf(),
                cause: err.to_string(),
            });
        }
    };
    if !document.contains_key("appearance") || !document["appearance"].is_table() {
        document["appearance"] = toml_edit::Item::Table(toml_edit::Table::new());
    }
    if let Some(table) = document["appearance"].as_table_mut() {
        table["theme"] = toml_edit::value(&appearance.theme);
        table["follow_system"] = toml_edit::value(appearance.follow_system);
        table["accent"] = toml_edit::value(&appearance.accent);
        table["font_size"] = toml_edit::value(&appearance.font_size);
        table["density"] = toml_edit::value(&appearance.density);
        table["app_icon"] = toml_edit::value(&appearance.app_icon);
        table["terminal_scheme"] = toml_edit::value(&appearance.terminal_scheme);
        table["quota_style"] = toml_edit::value(&appearance.quota_style);
        table["quota_window"] = toml_edit::value(&appearance.quota_window);
        table["quota_warn_percent"] = toml_edit::value(i64::from(appearance.quota_warn_percent));
        table["quota_show_collapsed"] = toml_edit::value(appearance.quota_show_collapsed);
        table["quota_show_status_bar"] = toml_edit::value(appearance.quota_show_status_bar);
        if let Some(custom) = &appearance.custom_theme {
            let mut nested = toml_edit::Table::new();
            nested["base_hue"] = toml_edit::value(custom.base_hue);
            nested["base_chroma"] = toml_edit::value(custom.base_chroma);
            nested["accent_hue"] = toml_edit::value(custom.accent_hue);
            nested["accent_chroma"] = toml_edit::value(custom.accent_chroma);
            nested["contrast"] = toml_edit::value(custom.contrast);
            nested["mode"] = toml_edit::value(&custom.mode);
            table["custom_theme"] = toml_edit::Item::Table(nested);
        } else {
            table.remove("custom_theme");
        }
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| ConfigError::Io {
            path: path.to_path_buf(),
            cause: err.to_string(),
        })?;
    }
    fs::write(path, document.to_string()).map_err(|err| ConfigError::Io {
        path: path.to_path_buf(),
        cause: err.to_string(),
    })
}

fn validate_appearance(appearance: &AppearanceSettings) -> Result<(), ConfigError> {
    if !matches!(
        appearance.theme.as_str(),
        "noche" | "grafito" | "claro" | "alto-contraste" | "personalizado"
    ) {
        return Err(ConfigError::InvalidValue {
            field: "theme".into(),
            message: "debe ser noche, grafito, claro, alto-contraste o personalizado".into(),
        });
    }
    if let Some(custom) = &appearance.custom_theme {
        if !(0.0..=360.0).contains(&custom.base_hue)
            || !(0.0..=1.0).contains(&custom.base_chroma)
            || !(0.0..=360.0).contains(&custom.accent_hue)
            || !(0.0..=1.0).contains(&custom.accent_chroma)
            || !(0.0..=1.0).contains(&custom.contrast)
            || !matches!(custom.mode.as_str(), "dark" | "light")
        {
            return Err(ConfigError::InvalidValue {
                field: "custom_theme".into(),
                message: "sus tonos, croma, contraste y modo no son válidos".into(),
            });
        }
    }
    let valid_accent = appearance.accent.len() == 7
        && appearance.accent.starts_with('#')
        && appearance.accent.as_bytes()[1..]
            .iter()
            .all(|byte| byte.is_ascii_hexdigit());
    if !valid_accent {
        return Err(ConfigError::InvalidValue {
            field: "accent".into(),
            message: "debe usar el formato #rrggbb".into(),
        });
    }
    if !matches!(appearance.font_size.as_str(), "chica" | "normal" | "grande") {
        return Err(ConfigError::InvalidValue {
            field: "font_size".into(),
            message: "debe ser chica, normal o grande".into(),
        });
    }
    if !matches!(appearance.density.as_str(), "compacta" | "comoda") {
        return Err(ConfigError::InvalidValue {
            field: "density".into(),
            message: "debe ser compacta o comoda".into(),
        });
    }
    if !matches!(
        appearance.app_icon.as_str(),
        "dorado" | "medianoche" | "azul" | "papel" | "oro" | "custom"
    ) {
        return Err(ConfigError::InvalidValue {
            field: "app_icon".into(),
            message: "debe ser dorado, medianoche, azul, papel, oro o custom".into(),
        });
    }
    if !matches!(
        appearance.terminal_scheme.as_str(),
        "app" | "claro" | "oscuro"
    ) {
        return Err(ConfigError::InvalidValue {
            field: "terminal_scheme".into(),
            message: "debe ser app, claro u oscuro".into(),
        });
    }
    if !matches!(
        appearance.quota_style.as_str(),
        "justa" | "restante" | "barras" | "detalle" | "avisos" | "anillos"
    ) {
        return Err(ConfigError::InvalidValue {
            field: "quota_style".into(),
            message: "debe ser justa, restante, barras, detalle, avisos o anillos".into(),
        });
    }
    if !matches!(appearance.quota_window.as_str(), "justa" | "5h" | "7d") {
        return Err(ConfigError::InvalidValue {
            field: "quota_window".into(),
            message: "debe ser justa, 5h o 7d".into(),
        });
    }
    if !matches!(appearance.quota_warn_percent, 70 | 80 | 90) {
        return Err(ConfigError::InvalidValue {
            field: "quota_warn_percent".into(),
            message: "debe ser 70, 80 o 90".into(),
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appearance_serde_default_uses_dorado_for_old_configs() {
        let json = r##"{"theme":"noche","follow_system":false,"accent":"#5e8bff","font_size":"normal","density":"comoda"}"##;
        let parsed: AppearanceSettings = serde_json::from_str(json).unwrap();
        assert_eq!(parsed.app_icon, "dorado");
    }

    #[test]
    fn custom_theme_round_trips_and_old_config_stays_absent() {
        let td = tempfile::tempdir().unwrap();
        let old = td.path().join("old.toml");
        std::fs::write(&old, "[appearance]\ntheme = \"noche\"\n").unwrap();
        assert!(read_appearance(&old).unwrap().custom_theme.is_none());

        let path = td.path().join("custom.toml");
        let mut appearance = AppearanceSettings::default();
        appearance.theme = "personalizado".into();
        appearance.custom_theme = Some(ThemeParams {
            base_hue: 250.0,
            base_chroma: 0.02,
            accent_hue: 260.0,
            accent_chroma: 0.15,
            contrast: 0.7,
            mode: "dark".into(),
        });
        write_appearance(&path, &appearance).unwrap();
        assert_eq!(
            read_appearance(&path).unwrap().custom_theme,
            appearance.custom_theme
        );
    }
}
