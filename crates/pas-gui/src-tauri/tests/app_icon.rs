// Aceptación 2026-12-07: rediseño etapa 4, Tarea 9 (ícono a elección). Escrita por el orquestador; no se cambia para que pase.
// Interfaz pedida en pas_gui_lib::app_icon:
//   pub fn validate_custom_png(bytes: &[u8]) -> Result<(u32, u32), String>
//   pub fn install_icon(png: &[u8], icons_root: &Path) -> std::io::Result<Vec<PathBuf>>
//   pub fn variant_png(variant: &str) -> Option<&'static [u8]>   dorado|medianoche|azul|papel|oro (include_bytes! de icons/variants)
//   pub fn apply_icon(variant: &str, custom: Option<&[u8]>, icons_root: &Path) -> Result<Vec<PathBuf>, String>
//     custom solo con variant "custom"; valida antes de escribir; inválido => Err y no escribe nada.
//   El comando tauri app_icon_set usa apply_icon con ~/.local/share/icons/hicolor y además pone el ícono de la ventana.
use std::fs;
use std::path::Path;

use pas_gui_lib::app_icon::{apply_icon, install_icon, validate_custom_png, variant_png};

fn png_bytes(w: u32, h: u32) -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, w, h);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut wr = enc.write_header().unwrap();
        wr.write_image_data(&vec![200u8; (w * h * 4) as usize])
            .unwrap();
    }
    out
}

fn files_under(root: &Path) -> Vec<String> {
    let mut v = Vec::new();
    for d in fs::read_dir(root).unwrap() {
        let apps = d.unwrap().path().join("apps");
        if let Ok(rd) = fs::read_dir(&apps) {
            for f in rd {
                v.push(
                    f.unwrap()
                        .path()
                        .strip_prefix(root)
                        .unwrap()
                        .display()
                        .to_string(),
                );
            }
        }
    }
    v.sort();
    v
}

#[test]
fn valida_png_cuadrado_y_grande() {
    assert_eq!(validate_custom_png(&png_bytes(256, 256)), Ok((256, 256)));
    assert_eq!(
        validate_custom_png(&png_bytes(300, 200)),
        Err("La imagen tiene que ser cuadrada. Recortala y probá de nuevo.".into())
    );
    assert_eq!(
        validate_custom_png(&png_bytes(128, 128)),
        Err("La imagen es muy chica: tiene que medir al menos 256 × 256 px.".into())
    );
    let jpeg = [0xFFu8, 0xD8, 0xFF, 0xE0, 0, 0x10, b'J', b'F', b'I', b'F', 0];
    assert_eq!(
        validate_custom_png(&jpeg),
        Err("La imagen tiene que ser PNG. Elegí un archivo .png.".into())
    );
}

#[test]
fn instala_en_cada_tamano_y_en_512() {
    let td = tempfile::tempdir().unwrap();
    fs::create_dir_all(td.path().join("32x32/apps")).unwrap();
    fs::create_dir_all(td.path().join("128x128/apps")).unwrap();
    let png = png_bytes(256, 256);
    let written = install_icon(&png, td.path()).unwrap();
    assert_eq!(written.len(), 3);
    assert_eq!(
        files_under(td.path()),
        vec![
            "128x128/apps/pas.png",
            "32x32/apps/pas.png",
            "512x512/apps/pas.png"
        ]
    );
    for p in written {
        assert_eq!(fs::read(p).unwrap(), png);
    }
}

#[test]
fn variantes_incluidas_son_png_validos() {
    for v in ["dorado", "medianoche", "azul", "papel", "oro"] {
        let bytes = variant_png(v).unwrap_or_else(|| panic!("falta la variante {v}"));
        assert_eq!(validate_custom_png(bytes), Ok((512, 512)), "{v}");
    }
    assert!(variant_png("verde").is_none());
}

#[test]
fn icono_invalido_no_escribe_nada() {
    let td = tempfile::tempdir().unwrap();
    fs::create_dir_all(td.path().join("32x32/apps")).unwrap();
    assert!(apply_icon("custom", Some(&png_bytes(100, 100)), td.path()).is_err());
    assert!(apply_icon("verde", None, td.path()).is_err());
    assert!(apply_icon("custom", None, td.path()).is_err());
    assert!(files_under(td.path()).is_empty());
    let ok = apply_icon("azul", None, td.path()).unwrap();
    assert_eq!(fs::read(&ok[0]).unwrap(), variant_png("azul").unwrap());
}
