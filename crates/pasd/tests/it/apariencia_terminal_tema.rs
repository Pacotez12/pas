use std::fs;

use pas_core::protocol::Request;
use pasd::config::{AppearanceSettings, read_appearance, write_appearance};
use pasd::manager::Manager;
use pasd::rpc::dispatch;
use pasd::store::Store;
use serde_json::{Value, json};
use tempfile::tempdir;

fn req(method: &str, params: Value) -> Request {
    Request {
        jsonrpc: "2.0".into(),
        id: 1,
        method: method.into(),
        params,
    }
}

#[test]
fn old_config_without_terminal_scheme_reads_app() {
    let td = tempdir().unwrap();
    let path = td.path().join("config.toml");
    fs::write(
        &path,
        "[appearance]\ntheme = \"claro\"\naccent = \"#5e8bff\"\n",
    )
    .unwrap();

    let parsed = read_appearance(&path).unwrap();
    assert_eq!(parsed.terminal_scheme, "app");
    assert_eq!(AppearanceSettings::default().terminal_scheme, "app");

    let json = r##"{"theme":"noche","follow_system":false,"accent":"#5e8bff","font_size":"normal","density":"comoda"}"##;
    let from_json: AppearanceSettings = serde_json::from_str(json).unwrap();
    assert_eq!(from_json.terminal_scheme, "app");
}

#[test]
fn save_oscuro_and_claro_then_reread() {
    let td = tempdir().unwrap();
    let path = td.path().join("config.toml");

    let mut settings = AppearanceSettings::default();
    settings.terminal_scheme = "oscuro".into();
    write_appearance(&path, &settings).unwrap();
    assert_eq!(read_appearance(&path).unwrap().terminal_scheme, "oscuro");

    settings.terminal_scheme = "claro".into();
    write_appearance(&path, &settings).unwrap();
    assert_eq!(read_appearance(&path).unwrap().terminal_scheme, "claro");
}

#[test]
fn invalid_terminal_scheme_in_file_reads_as_app_and_write_rejects_invalid() {
    let td = tempdir().unwrap();
    let path = td.path().join("config.toml");
    fs::write(&path, "[appearance]\nterminal_scheme = \"neon\"\n").unwrap();

    let parsed = read_appearance(&path).unwrap();
    assert_eq!(parsed.terminal_scheme, "app");

    let from_json: AppearanceSettings =
        serde_json::from_str(r#"{"terminal_scheme":"fluor"}"#).unwrap();
    assert_eq!(from_json.terminal_scheme, "app");

    let mut bad = AppearanceSettings::default();
    bad.terminal_scheme = "neon".into();
    assert!(write_appearance(&path, &bad).is_err());
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "[appearance]\nterminal_scheme = \"neon\"\n"
    );
}

#[tokio::test]
async fn config_appearance_rpc_roundtrips_terminal_scheme() {
    let _env_guard = crate::ENV_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let td = tempdir().unwrap();
    let mgr = Manager::with_store(200, Store::open(&td.path().join("pas.db")).unwrap());
    let cfg_dir = td.path().join("cfg");
    let prev_xdg = std::env::var_os("XDG_CONFIG_HOME");
    unsafe {
        std::env::set_var("XDG_CONFIG_HOME", &cfg_dir);
    }

    let get_res = dispatch(&mgr, req("config.appearance_get", json!({}))).await;
    assert!(get_res.error.is_none(), "{:?}", get_res.error);
    let mut settings: AppearanceSettings =
        serde_json::from_value(get_res.result.unwrap()["settings"].clone()).unwrap();
    assert_eq!(settings.terminal_scheme, "app");

    settings.terminal_scheme = "oscuro".into();
    let set_res = dispatch(
        &mgr,
        req(
            "config.appearance_set",
            serde_json::to_value(&settings).unwrap(),
        ),
    )
    .await;
    assert!(set_res.error.is_none(), "{:?}", set_res.error);

    let get_again = dispatch(&mgr, req("config.appearance_get", json!({}))).await;
    let back: AppearanceSettings =
        serde_json::from_value(get_again.result.unwrap()["settings"].clone()).unwrap();
    assert_eq!(back.terminal_scheme, "oscuro");

    unsafe {
        match prev_xdg {
            Some(v) => std::env::set_var("XDG_CONFIG_HOME", v),
            None => std::env::remove_var("XDG_CONFIG_HOME"),
        }
    }
}
