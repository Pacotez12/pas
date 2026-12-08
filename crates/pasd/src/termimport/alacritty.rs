use std::fs;
use std::path::Path;

use toml::Value;

use super::{CursorStyle, TermCfg, TermPalette};

pub fn parse_alacritty(path: &Path) -> Result<TermCfg, String> {
    let content =
        fs::read_to_string(path).map_err(|e| format!("No se pudo leer {}: {e}", path.display()))?;
    let doc: Value =
        toml::from_str(&content).map_err(|e| format!("alacritty.toml tiene un error: {e}"))?;

    let mut cfg = TermCfg::default();

    if let Some(font) = doc.get("font").and_then(Value::as_table) {
        if let Some(sz) = font
            .get("size")
            .and_then(|v| v.as_float().or_else(|| v.as_integer().map(|i| i as f64)))
        {
            cfg.font_size = Some(sz as f32);
        }
        if let Some(fam) = font
            .get("normal")
            .and_then(Value::as_table)
            .and_then(|n| n.get("family"))
            .and_then(Value::as_str)
        {
            cfg.font_family = Some(fam.to_string());
        }
    }

    if let Some(style) = doc
        .get("cursor")
        .and_then(Value::as_table)
        .and_then(|c| c.get("style"))
        .and_then(Value::as_table)
    {
        if let Some(shape) = style.get("shape").and_then(Value::as_str) {
            cfg.cursor_style = match shape.to_ascii_lowercase().as_str() {
                "beam" => Some(CursorStyle::Bar),
                "underline" => Some(CursorStyle::Underline),
                "block" => Some(CursorStyle::Block),
                _ => cfg.cursor_style,
            };
        }
        if let Some(blinking) = style.get("blinking").and_then(Value::as_str) {
            cfg.cursor_blink = match blinking.to_ascii_lowercase().as_str() {
                "never" | "off" => Some(false),
                "on" | "always" => Some(true),
                _ => cfg.cursor_blink,
            };
        }
    }

    if let Some(px) = doc
        .get("window")
        .and_then(Value::as_table)
        .and_then(|w| w.get("padding"))
        .and_then(Value::as_table)
        .and_then(|p| p.get("x"))
        .and_then(Value::as_integer)
    {
        cfg.padding_x = Some(px.max(0) as u16);
    }

    if let Some(hist) = doc
        .get("scrolling")
        .and_then(Value::as_table)
        .and_then(|s| s.get("history"))
        .and_then(Value::as_integer)
        && hist > 0
    {
        cfg.scrollback = Some((hist as u32).min(100_000));
    }

    if let Some(colors) = doc.get("colors").and_then(Value::as_table) {
        let mut pal = TermPalette::default();
        let mut has_color = false;
        if let Some(prim) = colors.get("primary").and_then(Value::as_table) {
            if let Some(bg) = prim.get("background").and_then(Value::as_str) {
                pal.background = Some(bg.to_string());
                has_color = true;
            }
            if let Some(fg) = prim.get("foreground").and_then(Value::as_str) {
                pal.foreground = Some(fg.to_string());
                has_color = true;
            }
        }
        if let Some(cur) = colors
            .get("cursor")
            .and_then(Value::as_table)
            .and_then(|c| c.get("cursor"))
            .and_then(Value::as_str)
        {
            pal.cursor = Some(cur.to_string());
            has_color = true;
        }
        if has_color {
            cfg.palette = Some(pal);
        }
    }

    Ok(cfg)
}
