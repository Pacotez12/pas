use std::collections::BTreeSet;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::Command;

use tauri::image::Image;

const MIN_CUSTOM_ICON_PX: u32 = 256;

pub const CUSTOM_ICON_FILENAME: &str = "app-icon-custom.png";

pub fn validate_custom_png(bytes: &[u8]) -> Result<(u32, u32), String> {
    let decoder = png::Decoder::new(Cursor::new(bytes));
    let mut reader = decoder
        .read_info()
        .map_err(|_| "La imagen tiene que ser PNG. Elegí un archivo .png.".to_string())?;
    let info = reader.info();
    let (width, height) = (info.width, info.height);
    if width != height {
        return Err("La imagen tiene que ser cuadrada. Recortala y probá de nuevo.".into());
    }
    if width < MIN_CUSTOM_ICON_PX || height < MIN_CUSTOM_ICON_PX {
        return Err("La imagen es muy chica: tiene que medir al menos 256 × 256 px.".into());
    }
    if let Some(buf_size) = reader.output_buffer_size()
        && buf_size <= 64 * 1024 * 1024
    {
        let mut buf = vec![0u8; buf_size];
        reader
            .next_frame(&mut buf)
            .map_err(|_| "La imagen tiene que ser PNG. Elegí un archivo .png.".to_string())?;
    }
    Ok((width, height))
}

pub fn variant_png(variant: &str) -> Option<&'static [u8]> {
    match variant {
        "dorado" => Some(include_bytes!("../icons/variants/dorado.png")),
        "medianoche" => Some(include_bytes!("../icons/variants/medianoche.png")),
        "azul" => Some(include_bytes!("../icons/variants/azul.png")),
        "papel" => Some(include_bytes!("../icons/variants/papel.png")),
        "oro" => Some(include_bytes!("../icons/variants/oro.png")),
        _ => None,
    }
}

pub fn install_icon(png: &[u8], icons_root: &Path) -> std::io::Result<Vec<PathBuf>> {
    let mut app_dirs = BTreeSet::new();
    match fs::read_dir(icons_root) {
        Ok(entries) => {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    let apps = path.join("apps");
                    if apps.is_dir() {
                        app_dirs.insert(apps);
                    }
                }
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => return Err(err),
    }

    let apps_512 = icons_root.join("512x512").join("apps");
    fs::create_dir_all(&apps_512)?;
    app_dirs.insert(apps_512);

    let mut written = Vec::with_capacity(app_dirs.len());
    for apps_dir in app_dirs {
        let target = apps_dir.join("pas.png");
        fs::write(&target, png)?;
        written.push(target);
    }

    let _ = Command::new("gtk-update-icon-cache")
        .arg("-f")
        .arg("-t")
        .arg(icons_root)
        .output();

    Ok(written)
}

pub fn apply_icon(
    variant: &str,
    custom: Option<&[u8]>,
    icons_root: &Path,
) -> Result<Vec<PathBuf>, String> {
    let bytes: &[u8] = if variant == "custom" {
        let Some(custom_bytes) = custom else {
            return Err("Elegí una imagen PNG para el ícono personalizado.".into());
        };
        validate_custom_png(custom_bytes)?;
        custom_bytes
    } else {
        if custom.is_some() {
            return Err(
                "Solo podés enviar una imagen personalizada con la variante \"custom\".".into(),
            );
        }
        variant_png(variant)
            .ok_or_else(|| format!("Variante de ícono desconocida: {variant}."))?
    };

    install_icon(bytes, icons_root).map_err(|err| format!("No se pudo instalar el ícono: {err}"))
}

pub(crate) fn data_home_dir() -> Result<PathBuf, String> {
    if let Some(xdg) = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
        return Ok(PathBuf::from(xdg));
    }
    if let Some(home) = std::env::var_os("HOME").filter(|v| !v.is_empty()) {
        return Ok(PathBuf::from(home).join(".local").join("share"));
    }
    Err("No se encontró HOME ni XDG_DATA_HOME para ubicar los datos de pas.".into())
}

pub(crate) fn hicolor_icons_root() -> Result<PathBuf, String> {
    Ok(data_home_dir()?.join("icons").join("hicolor"))
}

pub(crate) fn custom_icon_path(data_dir: &Path) -> PathBuf {
    data_dir.join(CUSTOM_ICON_FILENAME)
}

pub fn window_icon_from_png(bytes: &[u8]) -> Result<Image<'static>, String> {
    Image::from_bytes(bytes)
        .map(|img| img.to_owned())
        .map_err(|err| format!("No se pudo cargar el ícono de la ventana: {err}"))
}

pub fn prepare_and_apply_icon(
    variant: &str,
    custom_path: Option<&Path>,
    icons_root: &Path,
    custom_dest: &Path,
) -> Result<Image<'static>, String> {
    let bytes: Vec<u8> = if variant == "custom" {
        let raw = if let Some(path) = custom_path {
            fs::read(path).map_err(|err| {
                format!("No se pudo leer la imagen en {}: {err}", path.display())
            })?
        } else if custom_dest.is_file() {
            fs::read(custom_dest).map_err(|err| {
                format!("No se pudo leer el ícono personalizado guardado: {err}")
            })?
        } else {
            return Err("Elegí una imagen PNG para el ícono personalizado.".into());
        };
        validate_custom_png(&raw)?;
        raw
    } else {
        if custom_path.is_some() {
            return Err(
                "Solo podés elegir una imagen cuando usás el ícono personalizado.".into(),
            );
        }
        variant_png(variant)
            .ok_or_else(|| format!("Variante de ícono desconocida: {variant}."))?
            .to_vec()
    };

    let image = window_icon_from_png(&bytes)?;

    apply_icon(
        variant,
        if variant == "custom" {
            Some(&bytes)
        } else {
            None
        },
        icons_root,
    )?;

    if variant == "custom" && custom_path.is_some() {
        if let Some(parent) = custom_dest.parent() {
            fs::create_dir_all(parent).map_err(|err| {
                format!("No se pudo crear la carpeta para guardar el ícono: {err}")
            })?;
        }
        fs::write(custom_dest, &bytes)
            .map_err(|err| format!("No se pudo guardar el ícono personalizado: {err}"))?;
    }

    Ok(image)
}

pub fn saved_window_icon(variant: &str, data_dir: &Path) -> Result<Image<'static>, String> {
    if variant == "custom" {
        let custom_file = custom_icon_path(data_dir);
        if let Ok(bytes) = fs::read(&custom_file)
            && validate_custom_png(&bytes).is_ok()
            && let Ok(img) = window_icon_from_png(&bytes)
        {
            return Ok(img);
        }
        let fallback = variant_png("dorado").expect("variante dorado incluida");
        return window_icon_from_png(fallback);
    }
    let bytes = variant_png(variant)
        .unwrap_or_else(|| variant_png("dorado").expect("variante dorado incluida"));
    window_icon_from_png(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_png(w: u32, h: u32) -> Vec<u8> {
        let mut out = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut out, w, h);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            let mut wr = enc.write_header().unwrap();
            wr.write_image_data(&vec![128u8; (w * h * 4) as usize]).unwrap();
        }
        out
    }

    #[test]
    fn prepare_and_apply_custom_copies_and_rejects_invalid_without_writing() {
        let td = tempfile::tempdir().unwrap();
        let icons_root = td.path().join("hicolor");
        let data_dir = td.path().join("pas-data");
        let custom_dest = custom_icon_path(&data_dir);

        let bad_file = td.path().join("bad.png");
        fs::write(&bad_file, make_png(128, 128)).unwrap();
        assert!(prepare_and_apply_icon("custom", Some(&bad_file), &icons_root, &custom_dest).is_err());
        assert!(!custom_dest.exists());
        assert!(!icons_root.exists());

        let good_file = td.path().join("good.png");
        let good_bytes = make_png(256, 256);
        fs::write(&good_file, &good_bytes).unwrap();
        prepare_and_apply_icon("custom", Some(&good_file), &icons_root, &custom_dest).unwrap();

        assert_eq!(fs::read(&custom_dest).unwrap(), good_bytes);
        assert_eq!(
            fs::read(icons_root.join("512x512/apps/pas.png")).unwrap(),
            good_bytes
        );

        let loaded = saved_window_icon("custom", &data_dir).unwrap();
        assert_eq!((loaded.width(), loaded.height()), (256, 256));
    }

    #[test]
    fn saved_window_icon_falls_back_to_dorado_when_custom_missing() {
        let td = tempfile::tempdir().unwrap();
        let img = saved_window_icon("custom", td.path()).unwrap();
        assert_eq!((img.width(), img.height()), (512, 512));
    }
}
