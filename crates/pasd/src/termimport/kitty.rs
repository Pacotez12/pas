use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use super::{CursorStyle, TermCfg, TermPalette};

const MAX_INCLUDE_DEPTH: usize = 5;

pub fn parse_kitty(path: &Path, home: &Path) -> Result<TermCfg, String> {
    let mut cfg = TermCfg::default();
    let mut visited = HashSet::new();
    let mut pal = TermPalette::default();
    let mut has_color = false;

    parse_file(
        path,
        0,
        &mut visited,
        home,
        &mut cfg,
        &mut pal,
        &mut has_color,
    )?;

    if has_color {
        cfg.palette = Some(pal);
    }
    Ok(cfg)
}

fn parse_file(
    path: &Path,
    depth: usize,
    visited: &mut HashSet<PathBuf>,
    home: &Path,
    cfg: &mut TermCfg,
    pal: &mut TermPalette,
    has_color: &mut bool,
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
        let mut parts = line.splitn(2, char::is_whitespace);
        let Some(key) = parts.next() else { continue };
        let val = parts.next().unwrap_or("").trim();
        if val.is_empty() {
            continue;
        }
        match key {
            "include" => {
                let inc = if let Some(rest) = val.strip_prefix("~/") {
                    home.join(rest)
                } else {
                    let p = PathBuf::from(val);
                    if p.is_absolute() { p } else { base_dir.join(p) }
                };
                if inc.exists() {
                    parse_file(&inc, depth + 1, visited, home, cfg, pal, has_color)?;
                }
            }
            "font_family" => cfg.font_family = Some(val.to_string()),
            "font_size" => {
                if let Ok(sz) = val.parse::<f32>() {
                    cfg.font_size = Some(sz);
                }
            }
            "cursor_shape" => {
                cfg.cursor_style = match val {
                    "beam" => Some(CursorStyle::Bar),
                    "underline" => Some(CursorStyle::Underline),
                    "block" => Some(CursorStyle::Block),
                    _ => cfg.cursor_style,
                };
            }
            "cursor_blink_interval" => {
                if let Ok(interval) = val.parse::<f32>() {
                    cfg.cursor_blink = Some(interval != 0.0);
                }
            }
            "window_padding_width" => {
                let first = val.split_whitespace().next().unwrap_or("");
                if let Ok(px) = first.parse::<f32>() {
                    cfg.padding_x = Some(px.max(0.0) as u16);
                }
            }
            "scrollback_lines" => {
                if let Ok(lines) = val.parse::<i64>() {
                    if lines > 0 {
                        cfg.scrollback = Some((lines as u32).min(100_000));
                    }
                }
            }
            "background" => {
                pal.background = Some(val.to_string());
                *has_color = true;
            }
            "foreground" => {
                pal.foreground = Some(val.to_string());
                *has_color = true;
            }
            "cursor" => {
                pal.cursor = Some(val.to_string());
                *has_color = true;
            }
            "selection_background" => {
                pal.selection_background = Some(val.to_string());
                *has_color = true;
            }
            _ if key.starts_with("color") => {
                if let Ok(idx) = key["color".len()..].parse::<u8>()
                    && idx < 16
                {
                    pal.ansi.insert(idx, val.to_string());
                    *has_color = true;
                }
            }
            _ => {}
        }
    }
    Ok(())
}
