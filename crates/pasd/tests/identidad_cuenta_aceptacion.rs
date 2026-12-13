// Aceptación 2026-12-07: identidad de cuenta para la fila de anillos de cuota (mockup
// docs/superpowers/mockups/2026-12-07-cuota-anillos.html, variante A). Escritos por el orquestador;
// no se cambian para que pasen.
//
// Contrato pedido:
//  - `account.list` devuelve en cada cuenta un campo `identity`: null o { email: String, plan: Option<String> }.
//  - Claude: se lee de `<config_dir>/.claude.json` → oauthAccount.emailAddress y oauthAccount.organizationType
//    ("claude_pro" → "Pro", "claude_max" → "Max", "claude_team" → "Team", "claude_enterprise" → "Enterprise",
//    cualquier otro valor → None). Sin archivo, sin oauthAccount o JSON roto → identity null, sin error.
//  - Codex y agy: identity null. pas nunca abre auth.json ni archivos de tokens.
//  - `account.list` incluye `color`: un color "#rrggbb" estable por cuenta, distinto para las primeras 5 cuentas.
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

async fn add(mgr: &Manager, agent: &str, name: &str, dir: &Path) {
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
}

async fn list(mgr: &Manager) -> Vec<Value> {
    let r = dispatch(mgr, req(METHOD_ACCOUNT_LIST, json!({}))).await;
    assert!(r.error.is_none(), "account.list: {:?}", r.error);
    r.result.unwrap().as_array().unwrap().clone()
}

fn by_name<'a>(accs: &'a [Value], name: &str) -> &'a Value {
    accs.iter()
        .find(|a| a["name"] == name)
        .unwrap_or_else(|| panic!("falta la cuenta {name}"))
}

fn claude_json(dir: &Path, email: &str, org_type: &str) {
    fs::write(
        dir.join(".claude.json"),
        json!({"numStartups": 3, "oauthAccount": {"emailAddress": email, "organizationType": org_type,
               "organizationName": format!("{email}'s Organization"), "displayName": "x"}}).to_string(),
    )
    .unwrap();
}

#[tokio::test]
async fn claude_muestra_correo_y_plan_de_cada_perfil() {
    let root = tempdir().unwrap();
    let mgr = Manager::with_paths(
        200,
        Store::open_in_memory().unwrap(),
        Some(root.path().join("accounts")),
        None,
    );
    let t = root.path().join("trabajo");
    let p = root.path().join("personal");
    fs::create_dir_all(&t).unwrap();
    fs::create_dir_all(&p).unwrap();
    claude_json(&t, "paz.prueba@ejemplo.com", "claude_pro");
    claude_json(&p, "otra.cuenta@ejemplo.com", "claude_max");
    add(&mgr, "claude", "Trabajo", &t).await;
    add(&mgr, "claude", "Personal", &p).await;

    let accs = list(&mgr).await;
    let tr = by_name(&accs, "Trabajo");
    assert_eq!(tr["identity"]["email"], "paz.prueba@ejemplo.com");
    assert_eq!(tr["identity"]["plan"], "Pro");
    let pe = by_name(&accs, "Personal");
    assert_eq!(pe["identity"]["email"], "otra.cuenta@ejemplo.com");
    assert_eq!(pe["identity"]["plan"], "Max");
}

#[tokio::test]
async fn identidad_se_actualiza_si_cambia_el_archivo() {
    let root = tempdir().unwrap();
    let mgr = Manager::with_paths(
        200,
        Store::open_in_memory().unwrap(),
        Some(root.path().join("accounts")),
        None,
    );
    let d = root.path().join("c");
    add(&mgr, "claude", "C", &d).await;
    assert!(
        by_name(&list(&mgr).await, "C")["identity"].is_null(),
        "sin .claude.json la identidad es null"
    );
    claude_json(&d, "nueva@ejemplo.com", "plan_raro");
    let c = by_name(&list(&mgr).await, "C").clone();
    assert_eq!(c["identity"]["email"], "nueva@ejemplo.com");
    assert!(
        c["identity"]["plan"].is_null(),
        "plan desconocido debe ser null, fue {:?}",
        c["identity"]["plan"]
    );
}

#[tokio::test]
async fn json_roto_o_sin_oauth_no_rompe_la_lista() {
    let root = tempdir().unwrap();
    let mgr = Manager::with_paths(
        200,
        Store::open_in_memory().unwrap(),
        Some(root.path().join("accounts")),
        None,
    );
    let a = root.path().join("a");
    let b = root.path().join("b");
    fs::create_dir_all(&a).unwrap();
    fs::create_dir_all(&b).unwrap();
    fs::write(a.join(".claude.json"), "{ esto no es json").unwrap();
    fs::write(
        b.join(".claude.json"),
        json!({"numStartups": 1}).to_string(),
    )
    .unwrap();
    add(&mgr, "claude", "A", &a).await;
    add(&mgr, "claude", "B", &b).await;
    let accs = list(&mgr).await;
    assert!(by_name(&accs, "A")["identity"].is_null());
    assert!(by_name(&accs, "B")["identity"].is_null());
}

#[tokio::test]
async fn codex_y_agy_no_leen_tokens() {
    let root = tempdir().unwrap();
    let mgr = Manager::with_paths(
        200,
        Store::open_in_memory().unwrap(),
        Some(root.path().join("accounts")),
        None,
    );
    let cx = root.path().join("codex");
    let ag = root.path().join("gemini");
    fs::create_dir_all(&cx).unwrap();
    fs::create_dir_all(&ag).unwrap();
    let secreto = "SECRETO-NO-LEER@token.example";
    fs::write(
        cx.join("auth.json"),
        json!({"auth_mode":"chatgpt","tokens":{"id_token":secreto,"email":secreto}}).to_string(),
    )
    .unwrap();
    fs::write(
        ag.join("google_accounts.json"),
        json!({"active": secreto}).to_string(),
    )
    .unwrap();
    add(&mgr, "codex", "Cx", &cx).await;
    add(&mgr, "agy", "Ag", &ag).await;
    let accs = list(&mgr).await;
    assert!(by_name(&accs, "Cx")["identity"].is_null());
    assert!(by_name(&accs, "Ag")["identity"].is_null());
    assert!(
        !serde_json::to_string(&accs).unwrap().contains("SECRETO"),
        "account.list filtró datos de tokens"
    );
}

#[tokio::test]
async fn cada_cuenta_tiene_color_estable_y_distinto() {
    let root = tempdir().unwrap();
    let mgr = Manager::with_paths(
        200,
        Store::open_in_memory().unwrap(),
        Some(root.path().join("accounts")),
        None,
    );
    for (i, ag) in ["claude", "claude", "codex", "agy", "claude"]
        .iter()
        .enumerate()
    {
        add(
            &mgr,
            ag,
            &format!("N{i}"),
            &root.path().join(format!("d{i}")),
        )
        .await;
    }
    let first = list(&mgr).await;
    let colors: Vec<String> = first
        .iter()
        .map(|a| a["color"].as_str().expect("falta color").to_string())
        .collect();
    for c in &colors {
        assert!(
            c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|ch| ch.is_ascii_hexdigit()),
            "color inválido {c}"
        );
    }
    let mut uniq = colors.clone();
    uniq.sort();
    uniq.dedup();
    assert_eq!(
        uniq.len(),
        5,
        "las 5 cuentas deben tener colores distintos: {colors:?}"
    );
    let again: Vec<String> = list(&mgr)
        .await
        .iter()
        .map(|a| a["color"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(colors, again, "el color cambió entre dos llamadas");
}
