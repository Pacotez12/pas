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
fn cuotas_appearance_defaults_and_toml_roundtrip() {
    let td = tempdir().unwrap();
    let path = td.path().join("config.toml");

    let defaults = read_appearance(&path).unwrap();
    assert_eq!(defaults.quota_style, "anillos");
    assert_eq!(defaults.quota_window, "justa");
    assert_eq!(defaults.quota_warn_percent, 80);
    assert!(defaults.quota_show_collapsed);
    assert!(!defaults.quota_show_status_bar);

    fs::write(&path, "# conservar comentario\nnotifications = true\n").unwrap();
    let mut updated = defaults;
    updated.quota_style = "barras".into();
    updated.quota_window = "7d".into();
    updated.quota_warn_percent = 90;
    updated.quota_show_collapsed = false;
    updated.quota_show_status_bar = true;
    write_appearance(&path, &updated).unwrap();

    let raw = fs::read_to_string(&path).unwrap();
    assert!(raw.contains("# conservar comentario"));
    assert!(raw.contains("notifications = true"));

    let back = read_appearance(&path).unwrap();
    assert_eq!(back, updated);
}

#[test]
fn cuotas_appearance_rejects_invalid_values() {
    let td = tempdir().unwrap();
    let path = td.path().join("config.toml");
    fs::write(&path, "# intacto\n").unwrap();

    let mut bad_style = AppearanceSettings::default();
    bad_style.quota_style = "desconocido".into();
    assert!(write_appearance(&path, &bad_style).is_err());

    let mut bad_win = AppearanceSettings::default();
    bad_win.quota_window = "30d".into();
    assert!(write_appearance(&path, &bad_win).is_err());

    let mut bad_warn = AppearanceSettings::default();
    bad_warn.quota_warn_percent = 50;
    assert!(write_appearance(&path, &bad_warn).is_err());

    assert_eq!(fs::read_to_string(&path).unwrap(), "# intacto\n");
}

#[tokio::test]
async fn config_appearance_rpc_roundtrips_quota_preferences() {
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
    assert_eq!(settings.quota_style, "anillos");
    assert_eq!(settings.quota_warn_percent, 80);

    settings.quota_style = "restante".into();
    settings.quota_window = "5h".into();
    settings.quota_warn_percent = 70;
    settings.quota_show_collapsed = false;
    settings.quota_show_status_bar = true;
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
    assert_eq!(back, settings);

    unsafe {
        match prev_xdg {
            Some(v) => std::env::set_var("XDG_CONFIG_HOME", v),
            None => std::env::remove_var("XDG_CONFIG_HOME"),
        }
    }
}
