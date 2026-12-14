use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use pasd::termimport::{
    CursorStyle, TermCfg, TermSource, detect, diff_with, parse_source, preview_from_env,
};
use tempfile::tempdir;

fn write_fake_fc_list(dir: &Path, families: &[&str]) -> std::path::PathBuf {
    let bin = dir.join("fc-list");
    let body = format!(
        "#!/bin/sh\nprintf '%s\\n' {}\n",
        families
            .iter()
            .map(|f| format!("'{}'", f.replace('\'', "'\\''")))
            .collect::<Vec<_>>()
            .join(" ")
    );
    fs::write(&bin, body).unwrap();
    let mut perms = fs::metadata(&bin).unwrap().permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&bin, perms).unwrap();
    bin
}

#[test]
fn ghostty_parses_users_keys() {
    let dir = tempdir().unwrap();
    let cfg_dir = dir.path().join(".config/ghostty");
    fs::create_dir_all(&cfg_dir).unwrap();
    let cfg_path = cfg_dir.join("config");
    fs::write(
        &cfg_path,
        "# comentario\nfont-family = IBM Plex Mono\nfont-size = 11.5\nadjust-cell-height = 12%\ncursor-style = bar\ncursor-style-blink = true\nwindow-padding-x = 14\nscrollback-limit = 1600000\n",
    )
    .unwrap();

    let parsed = parse_source(TermSource::Ghostty, &cfg_path, dir.path(), None).unwrap();
    assert_eq!(parsed.font_family.as_deref(), Some("IBM Plex Mono"));
    assert_eq!(parsed.font_size, Some(11.5));
    assert!((parsed.line_height.unwrap() - 1.12).abs() < 0.001);
    assert_eq!(parsed.cursor_style, Some(CursorStyle::Bar));
    assert_eq!(parsed.cursor_blink, Some(true));
    assert_eq!(parsed.padding_x, Some(14));
    assert_eq!(parsed.scrollback, Some(10_000));
}

#[test]
fn ghostty_optional_config_file_missing_ok() {
    let dir = tempdir().unwrap();
    let cfg_dir = dir.path().join(".config/ghostty");
    fs::create_dir_all(&cfg_dir).unwrap();
    let cfg_path = cfg_dir.join("config");
    fs::write(
        &cfg_path,
        "config-file = ?no-existe.ghostty\nfont-family = JetBrains Mono\n",
    )
    .unwrap();

    let parsed = parse_source(TermSource::Ghostty, &cfg_path, dir.path(), None).unwrap();
    assert_eq!(parsed.font_family.as_deref(), Some("JetBrains Mono"));
}

#[test]
fn ghostty_theme_from_user_dir_then_system() {
    let dir = tempdir().unwrap();
    let cfg_dir = dir.path().join(".config/ghostty");
    let user_themes = cfg_dir.join("themes");
    let sys_themes = dir.path().join("sys-themes");
    fs::create_dir_all(&user_themes).unwrap();
    fs::create_dir_all(&sys_themes).unwrap();
    fs::write(
        user_themes.join("Grafito"),
        "background = #1a1a1a\nforeground = #e0e0e0\n",
    )
    .unwrap();
    fs::write(
        sys_themes.join("Grafito"),
        "background = #000000\nforeground = #ffffff\n",
    )
    .unwrap();
    fs::write(
        sys_themes.join("SistemaSolo"),
        "background = #112233\nforeground = #ddeeff\n",
    )
    .unwrap();

    let cfg_path = cfg_dir.join("config");
    fs::write(&cfg_path, "theme = Grafito\n").unwrap();
    let p1 = parse_source(
        TermSource::Ghostty,
        &cfg_path,
        dir.path(),
        Some(&sys_themes),
    )
    .unwrap();
    assert_eq!(
        p1.palette.as_ref().unwrap().background.as_deref(),
        Some("#1a1a1a")
    );

    fs::write(&cfg_path, "theme = SistemaSolo\n").unwrap();
    let p2 = parse_source(
        TermSource::Ghostty,
        &cfg_path,
        dir.path(),
        Some(&sys_themes),
    )
    .unwrap();
    assert_eq!(
        p2.palette.as_ref().unwrap().background.as_deref(),
        Some("#112233")
    );
}

#[test]
fn ghostty_inline_colors_override_theme() {
    let dir = tempdir().unwrap();
    let cfg_dir = dir.path().join(".config/ghostty");
    let user_themes = cfg_dir.join("themes");
    fs::create_dir_all(&user_themes).unwrap();
    fs::write(
        user_themes.join("Grafito"),
        "background = #1a1a1a\nforeground = #e0e0e0\n",
    )
    .unwrap();
    let cfg_path = cfg_dir.join("config");
    fs::write(
        &cfg_path,
        "theme = Grafito\nbackground = #222222\npalette = 1=#ff5555\n",
    )
    .unwrap();

    let parsed = parse_source(TermSource::Ghostty, &cfg_path, dir.path(), None).unwrap();
    let pal = parsed.palette.unwrap();
    assert_eq!(pal.background.as_deref(), Some("#222222"));
    assert_eq!(pal.foreground.as_deref(), Some("#e0e0e0"));
    assert_eq!(pal.ansi.get(&1).map(String::as_str), Some("#ff5555"));
}

#[test]
fn ghostty_cell_height_to_line_height() {
    let dir = tempdir().unwrap();
    let cfg_dir = dir.path().join(".config/ghostty");
    fs::create_dir_all(&cfg_dir).unwrap();
    let cfg_path = cfg_dir.join("config");
    fs::write(&cfg_path, "adjust-cell-height = 12%\n").unwrap();
    let parsed = parse_source(TermSource::Ghostty, &cfg_path, dir.path(), None).unwrap();
    assert!((parsed.line_height.unwrap() - 1.12).abs() < 0.001);
}

#[test]
fn ghostty_scrollback_bytes_to_lines_capped() {
    let dir = tempdir().unwrap();
    let cfg_dir = dir.path().join(".config/ghostty");
    fs::create_dir_all(&cfg_dir).unwrap();
    let cfg_path = cfg_dir.join("config");
    fs::write(&cfg_path, "scrollback-limit = 999999999\n").unwrap();
    let parsed = parse_source(TermSource::Ghostty, &cfg_path, dir.path(), None).unwrap();
    assert_eq!(parsed.scrollback, Some(100_000));
}

#[test]
fn prefers_ghostty_over_kitty() {
    let dir = tempdir().unwrap();
    fs::create_dir_all(dir.path().join(".config/ghostty")).unwrap();
    fs::create_dir_all(dir.path().join(".config/kitty")).unwrap();
    fs::write(
        dir.path().join(".config/ghostty/config"),
        "font-size = 11\n",
    )
    .unwrap();
    fs::write(
        dir.path().join(".config/kitty/kitty.conf"),
        "font_size 14\n",
    )
    .unwrap();

    let detected = detect(dir.path(), None).unwrap();
    assert_eq!(detected.0, TermSource::Ghostty);
}

#[test]
fn kitty_fallback_parses() {
    let dir = tempdir().unwrap();
    let kitty_dir = dir.path().join(".config/kitty");
    fs::create_dir_all(&kitty_dir).unwrap();
    fs::write(
        kitty_dir.join("kitty.conf"),
        "font_family IBM Plex Mono\nfont_size 12.0\ncursor_shape beam\ncursor_blink_interval 0.5\nwindow_padding_width 12\nscrollback_lines 8000\n",
    )
    .unwrap();

    let (src, path) = detect(dir.path(), None).unwrap();
    assert_eq!(src, TermSource::Kitty);
    let parsed = parse_source(src, &path, dir.path(), None).unwrap();
    assert_eq!(parsed.font_family.as_deref(), Some("IBM Plex Mono"));
    assert_eq!(parsed.cursor_style, Some(CursorStyle::Bar));
    assert_eq!(parsed.cursor_blink, Some(true));
    assert_eq!(parsed.padding_x, Some(12));
    assert_eq!(parsed.scrollback, Some(8000));
}

#[test]
fn alacritty_toml_fallback() {
    let dir = tempdir().unwrap();
    let ala_dir = dir.path().join(".config/alacritty");
    fs::create_dir_all(&ala_dir).unwrap();
    fs::write(
        ala_dir.join("alacritty.toml"),
        "[font]\nsize = 11.5\n[font.normal]\nfamily = \"IBM Plex Mono\"\n[cursor.style]\nshape = \"Underline\"\nblinking = \"Never\"\n[window.padding]\nx = 10\n[scrolling]\nhistory = 15000\n",
    )
    .unwrap();

    let (src, path) = detect(dir.path(), None).unwrap();
    assert_eq!(src, TermSource::Alacritty);
    let parsed = parse_source(src, &path, dir.path(), None).unwrap();
    assert_eq!(parsed.font_family.as_deref(), Some("IBM Plex Mono"));
    assert_eq!(parsed.font_size, Some(11.5));
    assert_eq!(parsed.cursor_style, Some(CursorStyle::Underline));
    assert_eq!(parsed.cursor_blink, Some(false));
    assert_eq!(parsed.padding_x, Some(10));
    assert_eq!(parsed.scrollback, Some(15000));
}

#[test]
fn include_cycle_stops() {
    let dir = tempdir().unwrap();
    let cfg_dir = dir.path().join(".config/ghostty");
    fs::create_dir_all(&cfg_dir).unwrap();
    let a = cfg_dir.join("a.conf");
    let b = cfg_dir.join("b.conf");
    fs::write(
        &a,
        format!("config-file = {}\nfont-size = 13\n", b.display()),
    )
    .unwrap();
    fs::write(
        &b,
        format!(
            "config-file = {}\nfont-family = IBM Plex Mono\n",
            a.display()
        ),
    )
    .unwrap();

    let parsed = parse_source(TermSource::Ghostty, &a, dir.path(), None).unwrap();
    assert_eq!(parsed.font_size, Some(13.0));
    assert_eq!(parsed.font_family.as_deref(), Some("IBM Plex Mono"));
}

#[test]
fn missing_font_warns_and_skips() {
    let dir = tempdir().unwrap();
    let cfg_dir = dir.path().join(".config/ghostty");
    fs::create_dir_all(&cfg_dir).unwrap();
    fs::write(
        cfg_dir.join("config"),
        "font-family = FuenteInventada\nfont-size = 11.5\n",
    )
    .unwrap();
    let fc = write_fake_fc_list(dir.path(), &["JetBrains Mono"]);

    let prev = preview_from_env(dir.path(), None, None, &TermCfg::default(), &fc).unwrap();
    assert!(prev.parsed.font_family.is_none());
    assert!(
        prev.warnings
            .iter()
            .any(|w| w.contains("no está instalada para pas")),
        "missing font warning expected, got {:?}",
        prev.warnings
    );
}

#[test]
fn colors_off_by_default() {
    let dir = tempdir().unwrap();
    let cfg_dir = dir.path().join(".config/ghostty");
    fs::create_dir_all(&cfg_dir).unwrap();
    fs::write(
        cfg_dir.join("config"),
        "background = #1a1a1a\nfont-size = 11.5\n",
    )
    .unwrap();
    let fc = write_fake_fc_list(dir.path(), &["JetBrains Mono"]);

    let prev = preview_from_env(dir.path(), None, None, &TermCfg::default(), &fc).unwrap();
    assert!(!prev.colors_enabled_by_default);
}

#[test]
fn button_counts_changes() {
    let current = TermCfg::default();
    let incoming = TermCfg {
        font_family: Some("IBM Plex Mono".into()),
        font_size: Some(11.5),
        line_height: Some(1.12),
        cursor_style: Some(CursorStyle::Bar),
        cursor_blink: Some(true),
        padding_x: Some(14),
        scrollback: None,
        theme_name: None,
        palette: None,
    };
    let changes = diff_with(&current, &incoming);
    // font (1), line_height (2), cursor (3), padding (4) -> 4 cambios (scrollback is None, palette is None)
    assert_eq!(changes.len(), 4);
}
