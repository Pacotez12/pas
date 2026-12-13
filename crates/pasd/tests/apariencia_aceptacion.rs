// Aceptación 2026-12-07: Ajustes · Apariencia (mockup docs/superpowers/mockups/2026-12-07-cuentas-temas.html, parte 3).
// Escritos por el orquestador; no se cambian para que pasen.
// Interfaz pedida en pasd::config:
//   pub struct AppearanceSettings { theme: String, follow_system: bool, accent: String, font_size: String, density: String }
//     theme ∈ {"noche","grafito","claro","alto-contraste"}; accent "#rrggbb"; font_size ∈ {"chica","normal","grande"};
//     density ∈ {"compacta","comoda"}. Default: noche / false / "#5e8bff" / normal / comoda.
//   pub fn read_appearance(path: &Path) -> Result<AppearanceSettings, ConfigError>
//   pub fn write_appearance(path: &Path, a: &AppearanceSettings) -> Result<(), ConfigError>
//   Se guarda en la tabla [appearance] de config.toml, sin tocar el resto del archivo (comentarios incluidos).
//   RPC "config.appearance_get" {} y "config.appearance_set" { ...AppearanceSettings }.
use std::fs;

use pasd::config::{read_appearance, write_appearance};

#[test]
fn defaults_sin_archivo() {
    let td = tempfile::tempdir().unwrap();
    let a = read_appearance(&td.path().join("config.toml")).unwrap();
    assert_eq!(a.theme, "noche");
    assert!(!a.follow_system);
    assert_eq!(a.accent, "#5e8bff"); // 2026-12-07: acento azul por defecto
    assert_eq!(a.font_size, "normal");
    assert_eq!(a.density, "comoda");
}

#[test]
fn guarda_en_appearance_sin_tocar_el_resto() {
    let td = tempfile::tempdir().unwrap();
    let p = td.path().join("config.toml");
    fs::write(
        &p,
        "# no borrar\nquota_warn_percent = 70\n\n[waiting_patterns]\nclaude = [\"Do you want\"]\n",
    )
    .unwrap();
    let mut a = read_appearance(&p).unwrap();
    a.theme = "claro".into();
    a.follow_system = true;
    a.accent = "#6f9bff".into();
    a.font_size = "grande".into();
    a.density = "compacta".into();
    write_appearance(&p, &a).unwrap();
    let txt = fs::read_to_string(&p).unwrap();
    assert!(txt.contains("# no borrar"));
    assert!(txt.contains("quota_warn_percent = 70"));
    assert!(txt.contains("[waiting_patterns]"));
    assert!(txt.contains("[appearance]"));
    let back = read_appearance(&p).unwrap();
    assert_eq!(back.theme, "claro");
    assert!(back.follow_system);
    assert_eq!(back.accent, "#6f9bff");
    assert_eq!(back.font_size, "grande");
    assert_eq!(back.density, "compacta");
}

#[test]
fn valores_invalidos_se_rechazan_sin_escribir() {
    let td = tempfile::tempdir().unwrap();
    let p = td.path().join("config.toml");
    fs::write(&p, "# original\n").unwrap();
    for (campo, valor) in [
        ("theme", "violeta"),
        ("accent", "dorado"),
        ("font_size", "enorme"),
        ("density", "suelta"),
    ] {
        let mut a = read_appearance(&p).unwrap();
        match campo {
            "theme" => a.theme = valor.into(),
            "accent" => a.accent = valor.into(),
            "font_size" => a.font_size = valor.into(),
            _ => a.density = valor.into(),
        }
        assert!(
            write_appearance(&p, &a).is_err(),
            "{campo}={valor} debió fallar"
        );
    }
    assert_eq!(fs::read_to_string(&p).unwrap(), "# original\n");
}
