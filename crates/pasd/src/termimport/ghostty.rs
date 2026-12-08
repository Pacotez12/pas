use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use super::{CursorStyle, TermCfg, TermPalette};

const MAX_INCLUDE_DEPTH: usize = 5;

pub fn parse_ghostty(
    path: &Path,
    home: &Path,
    sys_themes_dir: Option<&Path>,
) -> Result<TermCfg, String> {
    let mut cfg = TermCfg::default();
    let mut visited = HashSet::new();
    let mut inline_colors = TermPalette::default();
    let mut has_inline_color = false;

    parse_file(
        path,
        0,
        &mut visited,
        home,
        sys_themes_dir,
        &mut cfg,
        &mut inline_colors,
        &mut has_inline_color,
    )?;

    if has_inline_color {
        let mut merged = cfg.palette.take().unwrap_or_default();
        merged.merge_from(&inline_colors);
        cfg.palette = Some(merged);
    }

    Ok(cfg)
}

#[allow(clippy::too_many_arguments)]
fn parse_file(
    path: &Path,
    depth: usize,
    visited: &mut HashSet<PathBuf>,
    home: &Path,
    sys_themes_dir: Option<&Path>,
    cfg: &mut TermCfg,
    inline_colors: &mut TermPalette,
    has_inline_color: &mut bool,
) -> Result<(), String> {
    if depth > MAX_INCLUDE_DEPTH {
        return Ok(());
    }
    let canon = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if !visited.insert(canon) {
        return Ok(());
    }

    let content =
        fs::read_to_string(path).map_err(|e| format!("No se pudo leer {}: {e}", path.display()))?;
    let base_dir = path.parent().unwrap_or_else(|| Path::new("."));

    for raw in content.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let key = k.trim();
        let val = strip_quotes(v.trim());
        match key {
            "config-file" => {
                let (optional, raw_inc) = if let Some(rest) = val.strip_prefix('?') {
                    (true, rest.trim())
                } else {
                    (false, val)
                };
                if raw_inc.is_empty() {
                    continue;
                }
                let inc_path = expand_home(raw_inc, home);
                let resolved = if inc_path.is_absolute() {
                    inc_path
                } else {
                    base_dir.join(inc_path)
                };
                if !resolved.exists() {
                    if optional {
                        continue;
                    }
                    return Err(format!(
                        "No se encontró el archivo incluido {}.",
                        resolved.display()
                    ));
                }
                parse_file(
                    &resolved,
                    depth + 1,
                    visited,
                    home,
                    sys_themes_dir,
                    cfg,
                    inline_colors,
                    has_inline_color,
                )?;
            }
            "font-family" => {
                if !val.is_empty() {
                    cfg.font_family = Some(val.to_string());
                }
            }
            "font-size" => {
                if let Ok(sz) = val.parse::<f32>() {
                    cfg.font_size = Some(sz);
                }
            }
            "adjust-cell-height" => {
                if let Some(pct_str) = val.strip_suffix('%') {
                    if let Ok(pct) = pct_str.trim().parse::<f32>() {
                        cfg.line_height = Some((1.0 + pct / 100.0).max(0.5));
                    }
                } else if let Ok(v_num) = val.parse::<f32>() {
                    cfg.line_height = Some(v_num.max(0.5));
                }
            }
            "cursor-style" => {
                cfg.cursor_style = match val {
                    "bar" => Some(CursorStyle::Bar),
                    "underline" => Some(CursorStyle::Underline),
                    "block" | "block_hollow" => Some(CursorStyle::Block),
                    _ => cfg.cursor_style,
                };
            }
            "cursor-style-blink" => {
                if let Some(b) = parse_bool(val) {
                    cfg.cursor_blink = Some(b);
                }
            }
            "window-padding-x" => {
                let first = val.split([',', ' ']).next().unwrap_or("").trim();
                if let Ok(px) = first.parse::<u16>() {
                    cfg.padding_x = Some(px);
                }
            }
            "scrollback-limit" => {
                if let Ok(bytes) = val.parse::<u64>() {
                    let lines = (bytes / 160).min(100_000) as u32;
                    cfg.scrollback = Some(lines.max(1));
                }
            }
            "theme" => {
                if !val.is_empty() {
                    cfg.theme_name = Some(val.to_string());
                    if let Some(theme_pal) = load_ghostty_theme(val, home, sys_themes_dir) {
                        cfg.palette = Some(theme_pal);
                    }
                }
            }
            "background" => {
                inline_colors.background = Some(val.to_string());
                *has_inline_color = true;
            }
            "foreground" => {
                inline_colors.foreground = Some(val.to_string());
                *has_inline_color = true;
            }
            "cursor-color" => {
                inline_colors.cursor = Some(val.to_string());
                *has_inline_color = true;
            }
            "selection-background" => {
                inline_colors.selection_background = Some(val.to_string());
                *has_inline_color = true;
            }
            "palette" => {
                if let Some((idx_s, hex)) = val.split_once('=')
                    && let Ok(idx) = idx_s.trim().parse::<u8>()
                {
                    inline_colors.ansi.insert(idx, hex.trim().to_string());
                    *has_inline_color = true;
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn load_ghostty_theme(
    name: &str,
    home: &Path,
    sys_themes_dir: Option<&Path>,
) -> Option<TermPalette> {
    let mut candidates = vec![home.join(".config/ghostty/themes").join(name)];
    if let Some(sys) = sys_themes_dir {
        candidates.push(sys.join(name));
    } else {
        candidates.push(PathBuf::from("/usr/share/ghostty/themes").join(name));
    }
    let path = candidates.into_iter().find(|p| p.is_file())?;
    let content = fs::read_to_string(path).ok()?;
    let mut pal = TermPalette::default();
    for raw in content.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let val = strip_quotes(v.trim());
        match k.trim() {
            "background" => pal.background = Some(val.to_string()),
            "foreground" => pal.foreground = Some(val.to_string()),
            "cursor-color" => pal.cursor = Some(val.to_string()),
            "selection-background" => pal.selection_background = Some(val.to_string()),
            "palette" => {
                if let Some((idx_s, hex)) = val.split_once('=')
                    && let Ok(idx) = idx_s.trim().parse::<u8>()
                {
                    pal.ansi.insert(idx, hex.trim().to_string());
                }
            }
            _ => {}
        }
    }
    Some(pal)
}

fn strip_quotes(s: &str) -> &str {
    if (s.starts_with('"') && s.ends_with('"') && s.len() >= 2)
        || (s.starts_with('\'') && s.ends_with('\'') && s.len() >= 2)
    {
        &s[1..s.len() - 1]
    } else {
        s
    }
}

fn expand_home(raw: &str, home: &Path) -> PathBuf {
    if let Some(rest) = raw.strip_prefix("~/") {
        home.join(rest)
    } else {
        PathBuf::from(raw)
    }
}

fn parse_bool(s: &str) -> Option<bool> {
    match s.to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" => Some(true),
        "false" | "0" | "no" => Some(false),
        _ => None,
    }
}
