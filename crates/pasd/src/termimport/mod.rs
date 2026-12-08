pub mod alacritty;
pub mod ghostty;
pub mod kitty;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TermSource {
    Ghostty,
    Kitty,
    Alacritty,
}

impl TermSource {
    pub fn display_name(self) -> &'static str {
        match self {
            Self::Ghostty => "Ghostty",
            Self::Kitty => "kitty",
            Self::Alacritty => "Alacritty",
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CursorStyle {
    #[default]
    Block,
    Bar,
    Underline,
}

impl CursorStyle {
    pub fn label_es(self) -> &'static str {
        match self {
            Self::Block => "bloque",
            Self::Bar => "barra",
            Self::Underline => "subrayado",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TermPalette {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub foreground: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selection_background: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub ansi: BTreeMap<u8, String>,
}

impl TermPalette {
    pub fn merge_from(&mut self, other: &TermPalette) {
        if other.background.is_some() {
            self.background = other.background.clone();
        }
        if other.foreground.is_some() {
            self.foreground = other.foreground.clone();
        }
        if other.cursor.is_some() {
            self.cursor = other.cursor.clone();
        }
        if other.selection_background.is_some() {
            self.selection_background = other.selection_background.clone();
        }
        for (k, v) in &other.ansi {
            self.ansi.insert(*k, v.clone());
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TermCfg {
    #[serde(default)]
    pub font_family: Option<String>,
    #[serde(default)]
    pub font_size: Option<f32>,
    #[serde(default)]
    pub line_height: Option<f32>,
    #[serde(default)]
    pub cursor_style: Option<CursorStyle>,
    #[serde(default)]
    pub cursor_blink: Option<bool>,
    #[serde(default)]
    pub padding_x: Option<u16>,
    #[serde(default)]
    pub scrollback: Option<u32>,
    #[serde(default)]
    pub theme_name: Option<String>,
    #[serde(default)]
    pub palette: Option<TermPalette>,
}

impl TermCfg {
    pub fn pas_defaults() -> Self {
        Self {
            font_family: Some("JetBrains Mono".into()),
            font_size: Some(12.5),
            line_height: Some(1.45),
            cursor_style: Some(CursorStyle::Block),
            cursor_blink: Some(true),
            padding_x: Some(16),
            scrollback: Some(5000),
            theme_name: None,
            palette: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TermChange {
    pub field: String,
    pub label: String,
    pub incoming: String,
    pub current: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TermPreview {
    pub source: TermSource,
    pub source_name: String,
    pub path: String,
    pub parsed: TermCfg,
    pub changes: Vec<TermChange>,
    pub warnings: Vec<String>,
    pub colors_enabled_by_default: bool,
    pub palette_label: Option<String>,
}

pub fn detect(home: &Path, xdg_config_home: Option<&Path>) -> Option<(TermSource, PathBuf)> {
    let cfg_base = xdg_config_home
        .map(Path::to_path_buf)
        .unwrap_or_else(|| home.join(".config"));

    for candidate in [
        cfg_base.join("ghostty/config"),
        cfg_base.join("ghostty/config.ghostty"),
        home.join(".config/ghostty/config"),
        home.join(".config/ghostty/config.ghostty"),
    ] {
        if candidate.is_file() {
            return Some((TermSource::Ghostty, candidate));
        }
    }

    for candidate in [
        cfg_base.join("kitty/kitty.conf"),
        home.join(".config/kitty/kitty.conf"),
    ] {
        if candidate.is_file() {
            return Some((TermSource::Kitty, candidate));
        }
    }

    for candidate in [
        cfg_base.join("alacritty/alacritty.toml"),
        home.join(".config/alacritty/alacritty.toml"),
    ] {
        if candidate.is_file() {
            return Some((TermSource::Alacritty, candidate));
        }
    }

    None
}

pub fn parse_source(
    source: TermSource,
    path: &Path,
    home: &Path,
    sys_themes_dir: Option<&Path>,
) -> Result<TermCfg, String> {
    match source {
        TermSource::Ghostty => ghostty::parse_ghostty(path, home, sys_themes_dir),
        TermSource::Kitty => kitty::parse_kitty(path, home),
        TermSource::Alacritty => alacritty::parse_alacritty(path),
    }
}

pub fn check_font_installed(fc_list_bin: &Path, family: &str) -> bool {
    let Ok(out) = Command::new(fc_list_bin).args([":", "family"]).output() else {
        return true;
    };
    if !out.status.success() {
        return true;
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let target = family.trim().to_ascii_lowercase();
    stdout.lines().any(|line| {
        line.split(',')
            .any(|part| part.trim().to_ascii_lowercase() == target)
    })
}

pub fn diff_with(current: &TermCfg, incoming: &TermCfg) -> Vec<TermChange> {
    let cur = TermCfg::pas_defaults();
    let cur_font = current
        .font_family
        .as_deref()
        .or(cur.font_family.as_deref())
        .unwrap_or("JetBrains Mono");
    let cur_size = current.font_size.or(cur.font_size).unwrap_or(12.5);
    let cur_lh = current.line_height.or(cur.line_height).unwrap_or(1.45);
    let cur_cursor = current
        .cursor_style
        .or(cur.cursor_style)
        .unwrap_or(CursorStyle::Block);
    let cur_blink = current.cursor_blink.or(cur.cursor_blink).unwrap_or(true);
    let cur_pad = current.padding_x.or(cur.padding_x).unwrap_or(16);
    let cur_sb = current.scrollback.or(cur.scrollback).unwrap_or(5000);

    let mut changes = Vec::new();
    if incoming.font_family.is_some() || incoming.font_size.is_some() {
        let next_font = incoming.font_family.as_deref().unwrap_or(cur_font);
        let next_size = incoming.font_size.unwrap_or(cur_size);
        if next_font != cur_font || (next_size - cur_size).abs() > 0.01 {
            changes.push(TermChange {
                field: "font".into(),
                label: "Fuente".into(),
                incoming: format!("{next_font} · {next_size}"),
                current: format!("hoy {cur_font} · {cur_size}"),
            });
        }
    }

    if let Some(lh) = incoming.line_height
        && (lh - cur_lh).abs() > 0.005
    {
        let pct = ((lh - 1.0) * 100.0).round() as i32;
        changes.push(TermChange {
            field: "line_height".into(),
            label: "Alto de línea".into(),
            incoming: if pct >= 0 {
                format!("+{pct} %")
            } else {
                format!("{pct} %")
            },
            current: format!("hoy {cur_lh:.2}"),
        });
    }

    if incoming.cursor_style.is_some() || incoming.cursor_blink.is_some() {
        let next_c = incoming.cursor_style.unwrap_or(cur_cursor);
        let next_b = incoming.cursor_blink.unwrap_or(cur_blink);
        if next_c != cur_cursor || next_b != cur_blink {
            changes.push(TermChange {
                field: "cursor".into(),
                label: "Cursor".into(),
                incoming: format!(
                    "{}, {}",
                    next_c.label_es(),
                    if next_b { "parpadea" } else { "fijo" }
                ),
                current: format!(
                    "hoy {}, {}",
                    cur_cursor.label_es(),
                    if cur_blink { "parpadea" } else { "fijo" }
                ),
            });
        }
    }

    if let Some(px) = incoming.padding_x
        && px != cur_pad
    {
        changes.push(TermChange {
            field: "padding_x".into(),
            label: "Margen".into(),
            incoming: format!("{px} px"),
            current: format!("hoy {cur_pad} px"),
        });
    }

    if let Some(sb) = incoming.scrollback
        && sb != cur_sb
    {
        changes.push(TermChange {
            field: "scrollback".into(),
            label: "Historial".into(),
            incoming: format!("{sb} líneas"),
            current: format!("hoy {cur_sb} líneas"),
        });
    }

    changes
}

pub fn preview_from_env(
    home: &Path,
    xdg_config_home: Option<&Path>,
    sys_themes_dir: Option<&Path>,
    current: &TermCfg,
    fc_list_bin: &Path,
) -> Option<TermPreview> {
    let (source, path) = detect(home, xdg_config_home)?;
    let mut parsed = parse_source(source, &path, home, sys_themes_dir).ok()?;
    let mut warnings = Vec::new();

    if let Some(fam) = parsed.font_family.clone()
        && !check_font_installed(fc_list_bin, &fam)
    {
        warnings.push(format!(
            "{} usa {fam}, que no está instalada para pas; se queda la actual.",
            source.display_name()
        ));
        parsed.font_family = None;
    }

    let palette_label = parsed
        .theme_name
        .as_ref()
        .map(|t| format!("{} · {t}", source.display_name()))
        .or_else(|| {
            parsed
                .palette
                .as_ref()
                .map(|_| source.display_name().to_string())
        });

    let changes = diff_with(current, &parsed);
    let display_path = if let Ok(rel) = path.strip_prefix(home) {
        format!("~/{}", rel.display())
    } else {
        path.display().to_string()
    };

    Some(TermPreview {
        source,
        source_name: source.display_name().to_string(),
        path: display_path,
        parsed,
        changes,
        warnings,
        colors_enabled_by_default: false,
        palette_label,
    })
}
