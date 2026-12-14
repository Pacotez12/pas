// Aceptación 2026-12-07: rediseño etapa 4, Tarea 9. Escrita por el orquestador; no se cambia para que pase.
// AppearanceSettings gana app_icon: String, default "dorado", válido dorado|medianoche|azul|papel|oro|custom.
use pasd::config::{read_appearance, write_appearance};

#[test]
fn app_icon_por_defecto_valida_y_persiste() {
    let td = tempfile::tempdir().unwrap();
    let p = td.path().join("config.toml");
    let mut a = read_appearance(&p).unwrap();
    assert_eq!(a.app_icon, "dorado");
    a.app_icon = "verde".into();
    assert!(write_appearance(&p, &a).is_err());
    assert!(!p.exists() || !std::fs::read_to_string(&p).unwrap().contains("verde"));
    for v in ["medianoche", "azul", "papel", "oro", "custom", "dorado"] {
        a.app_icon = v.into();
        write_appearance(&p, &a).unwrap();
        assert_eq!(read_appearance(&p).unwrap().app_icon, v);
    }
}
