// Aceptación 2026-12-07: cuentas claras (mockup docs/superpowers/mockups/2026-12-07-cuentas-temas.html, partes 1 y 2).
// Escritos por el orquestador; no se cambian para que pasen.
//
// Contrato pedido:
//  - RPC "account.update" { id, color?: "#rrggbb", email?: string | null } -> AccountInfo. Se guarda en la DB.
//    · `color` reemplaza el color automático. Inválido -> error que contiene "color".
//    · `email` es el correo cargado a mano. Para Codex y agy se usa como identity { email, plan: null }.
//      Para Claude manda siempre lo que dice .claude.json (el manual se ignora si existe identity leída).
//      `email: null` o "" lo borra. Sin "@" o con espacios -> error que contiene "correo".
//  - Sobrevive a reabrir la DB (mismo archivo).
use std::fs;
use std::path::Path;

use pas_core::protocol::{METHOD_ACCOUNT_ADD, METHOD_ACCOUNT_LIST, Request};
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

async fn add(mgr: &Manager, agent: &str, name: &str, dir: &Path) -> String {
    fs::create_dir_all(dir).unwrap();
    let r = dispatch(
        mgr,
        req(
            METHOD_ACCOUNT_ADD,
            json!({"agent":agent,"name":name,"config_dir":dir}),
        ),
    )
    .await;
    assert!(r.error.is_none(), "account.add {name}: {:?}", r.error);
    r.result.unwrap()["id"].as_str().unwrap().to_string()
}

async fn get(mgr: &Manager, id: &str) -> Value {
    let r = dispatch(mgr, req(METHOD_ACCOUNT_LIST, json!({}))).await;
    r.result
        .unwrap()
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["id"] == id)
        .cloned()
        .expect("falta la cuenta")
}

async fn update(mgr: &Manager, params: Value) -> Result<Value, String> {
    let r = dispatch(mgr, req("account.update", params)).await;
    match r.error {
        Some(e) => Err(e.message),
        None => Ok(r.result.unwrap()),
    }
}

#[tokio::test]
async fn color_elegido_reemplaza_al_automatico_y_se_valida() {
    let root = tempdir().unwrap();
    let mgr = Manager::with_paths(
        200,
        Store::open_in_memory().unwrap(),
        Some(root.path().join("a")),
        None,
    );
    let id = add(&mgr, "claude", "Trabajo", &root.path().join("c")).await;
    let out = update(&mgr, json!({"id": id, "color": "#c9a3ff"}))
        .await
        .unwrap();
    assert_eq!(out["color"], "#c9a3ff");
    assert_eq!(get(&mgr, &id).await["color"], "#c9a3ff");
    let err = update(&mgr, json!({"id": id, "color": "rojo"}))
        .await
        .unwrap_err();
    assert!(
        err.to_lowercase().contains("color"),
        "error poco claro: {err}"
    );
    assert_eq!(
        get(&mgr, &id).await["color"],
        "#c9a3ff",
        "un color inválido no debe pisar el anterior"
    );
}

#[tokio::test]
async fn correo_a_mano_para_codex_y_agy() {
    let root = tempdir().unwrap();
    let mgr = Manager::with_paths(
        200,
        Store::open_in_memory().unwrap(),
        Some(root.path().join("a")),
        None,
    );
    let cx = add(&mgr, "codex", "Cx", &root.path().join("codex")).await;
    let ag = add(&mgr, "agy", "Ag", &root.path().join("gemini")).await;
    update(&mgr, json!({"id": cx, "email": "trabajo@empresa.example"}))
        .await
        .unwrap();
    let c = get(&mgr, &cx).await;
    assert_eq!(c["identity"]["email"], "trabajo@empresa.example");
    assert!(c["identity"]["plan"].is_null());
    assert!(get(&mgr, &ag).await["identity"].is_null());

    let err = update(&mgr, json!({"id": ag, "email": "sin arroba"}))
        .await
        .unwrap_err();
    assert!(
        err.to_lowercase().contains("correo"),
        "error poco claro: {err}"
    );

    update(&mgr, json!({"id": cx, "email": null}))
        .await
        .unwrap();
    assert!(
        get(&mgr, &cx).await["identity"].is_null(),
        "email null debe borrar el correo"
    );
}

#[tokio::test]
async fn en_claude_manda_el_archivo() {
    let root = tempdir().unwrap();
    let mgr = Manager::with_paths(
        200,
        Store::open_in_memory().unwrap(),
        Some(root.path().join("a")),
        None,
    );
    let dir = root.path().join("claude");
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        dir.join(".claude.json"),
        json!({"oauthAccount":{"emailAddress":"real@ejemplo.com","organizationType":"claude_pro"}})
            .to_string(),
    )
    .unwrap();
    let id = add(&mgr, "claude", "T", &dir).await;
    update(&mgr, json!({"id": id, "email": "otro@ejemplo.com"}))
        .await
        .unwrap();
    let a = get(&mgr, &id).await;
    assert_eq!(a["identity"]["email"], "real@ejemplo.com");
    assert_eq!(a["identity"]["plan"], "Pro");
}

#[tokio::test]
async fn color_y_correo_sobreviven_a_reabrir() {
    let root = tempdir().unwrap();
    let db = root.path().join("pas.db");
    let id;
    {
        let mgr = Manager::with_paths(
            200,
            Store::open(&db).unwrap(),
            Some(root.path().join("a")),
            None,
        );
        id = add(&mgr, "codex", "Cx", &root.path().join("codex")).await;
        update(
            &mgr,
            json!({"id": id, "color": "#7dd3fc", "email": "yo@ejemplo.com"}),
        )
        .await
        .unwrap();
    }
    let mgr = Manager::with_paths(
        200,
        Store::open(&db).unwrap(),
        Some(root.path().join("a")),
        None,
    );
    let a = get(&mgr, &id).await;
    assert_eq!(a["color"], "#7dd3fc");
    assert_eq!(a["identity"]["email"], "yo@ejemplo.com");
}
