// Aceptación P11 · tareas recurrentes (spec docs/superpowers/specs/2026-12-05-pas-p11-recurrentes.md, mockup 2026-12-05-recurrentes.html).
// Escrita por el orquestador; no se cambia para que pase. Cubre la parte RPC determinística; el motor con reloj simulado
// lo cubren los tests unitarios con los nombres del plan (tarea 3), que el orquestador audita.
//
// Contrato RPC:
//  - schedule (JSON): { "kind": "days_at", "days": <bitmask lun=1 … dom=64>, "time": "HH:MM" }
//                   | { "kind": "every_hours", "n": 1|2|3|4|6|8|12, "from": "HH:MM", "to": "HH:MM" }
//                   | { "kind": "weekly", "day": 0..6 (0 = lunes), "time": "HH:MM" }
//  - "recurring.preview" { schedule, count, from?: epoch s } -> [epoch s] (próximas fechas en hora local, estrictamente después de from/ahora)
//  - "recurring.create" { name, prompt, schedule, project_id, worktree_path?, agent, account_id?, mode, fresh_session?, notify? }
//        -> tarea { id, name, prompt, schedule, enabled, next_at, runs: [] , … }
//        Errores claros: sin días -> contiene "día"; prompt vacío -> contiene "pedido"; n no permitido -> contiene "horas";
//        la tarea 21 -> exactamente "Llegaste a 20 tareas recurrentes. Borrá o pausá alguna para crear otra."
//  - "recurring.list" -> [tarea con next_at y runs (últimas 14)]
//  - "recurring.update" { id, …campos }, "recurring.delete" { id }, "recurring.set_enabled" { id, enabled },
//    "recurring.skip_next" { id } -> tarea con skip_next_at = el next_at que tenía.
use std::fs;
use std::sync::Arc;

use chrono::{Datelike, Local, TimeZone, Timelike, Weekday};
use pas_core::protocol::{METHOD_PROJECT_ADD, Request};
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

async fn call(mgr: &Arc<Manager>, method: &str, params: Value) -> Result<Value, String> {
    let r = dispatch(mgr, req(method, params)).await;
    match r.error {
        Some(e) => Err(e.message),
        None => Ok(r.result.unwrap()),
    }
}

async fn setup() -> (tempfile::TempDir, Arc<Manager>, String) {
    let root = tempdir().unwrap();
    let mgr = Manager::with_paths(
        200,
        Store::open(&root.path().join("data/pas.db")).unwrap(),
        Some(root.path().join("acc")),
        None,
    );
    let p = root.path().join("pedidos_rest");
    fs::create_dir_all(p.join(".git")).unwrap();
    let pid = call(&mgr, METHOD_PROJECT_ADD, json!({"path": p}))
        .await
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    (root, mgr, pid)
}

fn draft(pid: &str, name: &str) -> Value {
    json!({"name": name, "prompt": "Revisá los PRs abiertos", "project_id": pid, "agent": "claude", "mode": "chat",
        "schedule": {"kind": "days_at", "days": 31, "time": "08:30"}})
}

#[tokio::test]
async fn lunes_a_viernes_desde_un_viernes() {
    let (_r, mgr, _p) = setup().await;
    // Un viernes cualquiera a las 09:00 locales.
    let mut d = Local
        .with_ymd_and_hms(2026, 12, 4, 9, 0, 0)
        .single()
        .unwrap();
    while d.weekday() != Weekday::Fri {
        d += chrono::Duration::days(1);
    }
    let out = call(&mgr, "recurring.preview", json!({"schedule": {"kind":"days_at","days":31,"time":"08:30"}, "count": 5, "from": d.timestamp()})).await.unwrap();
    let got: Vec<_> = out
        .as_array()
        .unwrap()
        .iter()
        .map(|v| {
            Local
                .timestamp_opt(v.as_i64().unwrap(), 0)
                .single()
                .unwrap()
        })
        .collect();
    assert_eq!(got.len(), 5);
    let days: Vec<_> = got.iter().map(|t| t.weekday()).collect();
    assert_eq!(
        days,
        vec![
            Weekday::Mon,
            Weekday::Tue,
            Weekday::Wed,
            Weekday::Thu,
            Weekday::Fri
        ]
    );
    assert!(got.iter().all(|t| t.hour() == 8 && t.minute() == 30));
    assert!(got[0] > d && (got[0] - d).num_days() < 4);
}

#[tokio::test]
async fn cada_3_horas_solo_dentro_de_la_ventana() {
    let (_r, mgr, _p) = setup().await;
    let d = Local
        .with_ymd_and_hms(2026, 12, 9, 21, 0, 0)
        .single()
        .unwrap();
    let out = call(&mgr, "recurring.preview", json!({"schedule": {"kind":"every_hours","n":3,"from":"08:00","to":"20:00"}, "count": 5, "from": d.timestamp()})).await.unwrap();
    let hours: Vec<u32> = out
        .as_array()
        .unwrap()
        .iter()
        .map(|v| {
            Local
                .timestamp_opt(v.as_i64().unwrap(), 0)
                .single()
                .unwrap()
                .hour()
        })
        .collect();
    assert_eq!(hours, vec![8, 11, 14, 17, 20]);
}

#[tokio::test]
async fn validaciones_con_texto_claro() {
    let (_r, mgr, pid) = setup().await;
    let mut sin_dias = draft(&pid, "x");
    sin_dias["schedule"]["days"] = json!(0);
    assert!(
        call(&mgr, "recurring.create", sin_dias)
            .await
            .unwrap_err()
            .to_lowercase()
            .contains("día")
    );
    let mut sin_prompt = draft(&pid, "x");
    sin_prompt["prompt"] = json!("   ");
    assert!(
        call(&mgr, "recurring.create", sin_prompt)
            .await
            .unwrap_err()
            .to_lowercase()
            .contains("pedido")
    );
    let mut n_raro = draft(&pid, "x");
    n_raro["schedule"] = json!({"kind":"every_hours","n":5,"from":"08:00","to":"20:00"});
    assert!(
        call(&mgr, "recurring.create", n_raro)
            .await
            .unwrap_err()
            .to_lowercase()
            .contains("horas")
    );
    assert!(
        call(&mgr, "recurring.list", json!({}))
            .await
            .unwrap()
            .as_array()
            .unwrap()
            .is_empty(),
        "nada inválido se guarda"
    );
}

#[tokio::test]
async fn tope_de_20() {
    let (_r, mgr, pid) = setup().await;
    for i in 0..20 {
        call(&mgr, "recurring.create", draft(&pid, &format!("t{i}")))
            .await
            .unwrap();
    }
    let err = call(&mgr, "recurring.create", draft(&pid, "t21"))
        .await
        .unwrap_err();
    assert_eq!(
        err,
        "Llegaste a 20 tareas recurrentes. Borrá o pausá alguna para crear otra."
    );
}

#[tokio::test]
async fn crear_listar_pausar_saltear_y_borrar() {
    let (root, mgr, pid) = setup().await;
    let t = call(&mgr, "recurring.create", draft(&pid, "Revisar PRs"))
        .await
        .unwrap();
    let id = t["id"].as_str().unwrap().to_string();
    let next = t["next_at"].as_i64().expect("next_at");
    assert!(next > Local::now().timestamp());
    let lt = Local.timestamp_opt(next, 0).single().unwrap();
    assert_eq!((lt.hour(), lt.minute()), (8, 30));
    assert!(!matches!(lt.weekday(), Weekday::Sat | Weekday::Sun));

    let list = call(&mgr, "recurring.list", json!({})).await.unwrap();
    let row = &list.as_array().unwrap()[0];
    assert_eq!(row["name"], "Revisar PRs");
    assert_eq!(row["enabled"], true);
    assert!(row["runs"].as_array().unwrap().is_empty());

    let s = call(&mgr, "recurring.skip_next", json!({"id": id}))
        .await
        .unwrap();
    assert_eq!(s["skip_next_at"].as_i64(), Some(next));

    let p = call(
        &mgr,
        "recurring.set_enabled",
        json!({"id": id, "enabled": false}),
    )
    .await
    .unwrap();
    assert_eq!(p["enabled"], false);

    let mut u = draft(&pid, "Revisar PRs a la tarde");
    u["id"] = json!(id);
    u["schedule"] = json!({"kind":"weekly","day":0,"time":"16:00"});
    let up = call(&mgr, "recurring.update", u).await.unwrap();
    assert_eq!(up["name"], "Revisar PRs a la tarde");

    // Sobrevive a reabrir la base.
    drop(mgr);
    let mgr2 = Manager::with_paths(
        200,
        Store::open(&root.path().join("data/pas.db")).unwrap(),
        Some(root.path().join("acc")),
        None,
    );
    let list = call(&mgr2, "recurring.list", json!({})).await.unwrap();
    assert_eq!(
        list.as_array().unwrap()[0]["name"],
        "Revisar PRs a la tarde"
    );
    call(&mgr2, "recurring.delete", json!({"id": id}))
        .await
        .unwrap();
    assert!(
        call(&mgr2, "recurring.list", json!({}))
            .await
            .unwrap()
            .as_array()
            .unwrap()
            .is_empty()
    );
}
