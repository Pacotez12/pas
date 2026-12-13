// Aceptación P10 · uso por proyecto y worktree (spec docs/superpowers/specs/2026-12-05-pas-p10-uso.md, mockup 2026-12-05-uso.html).
// Escrita por el orquestador; no se cambia para que pase. Formatos verificados el 2026-12-07 contra archivos reales (solo claves).
//
// Contrato RPC:
//  - "usage.rescan" { full?: bool } -> { files, lines, unreadable: { <agente>: n } }. Responde cuando el escaneo terminó.
//    Dos llamadas a la vez no escanean dos veces en paralelo ni duplican filas.
//  - "usage.query" { from, to, account_id?, agent? } (epoch s, [from, to)) ->
//    { totals { turns, input, cached_input, cache_write, output }, previous { …igual… },
//      by_day [], by_project [{ project_id|null, worktree_path|null, turns, input, cached_input, output }],
//      heat [7][24], rows [{ project_id, agent, account_id, turns, output, cache_ratio }], scanned_at, unreadable { <agente>: n } }
//  - Fuentes, solo lectura, por cuenta de pas:
//      claude: <config_dir>/projects/*/*.jsonl
//      codex:  <config_dir>/sessions/YYYY/MM/DD/rollout-*.jsonl
//      agy:    <config_dir>/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl + <config_dir>/antigravity-cli/history.jsonl
//    Si no hay ninguna cuenta agy registrada se usa $HOME/.gemini; con cuentas, solo sus carpetas.
//  - Mapeo de campos: claude input=input_tokens, cached_input=cache_read_input_tokens, cache_write=cache_creation_input_tokens,
//    output=output_tokens, una vez por message.id; turno = línea "user" que no es solo tool_result.
//    codex suma payload.info.last_token_usage (nunca total_token_usage); turno = event_msg task_started; cwd de session_meta y
//    luego del último turn_context. agy: PLANNER_RESPONSE input_tokens/cache_read_tokens/output_tokens; turno = USER_INPUT;
//    carpeta = workspace de history.jsonl para ese conversationId, sin línea -> fuera de proyectos.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::Arc;

use pas_core::protocol::{METHOD_ACCOUNT_ADD, METHOD_PROJECT_ADD, Request};
use pasd::manager::Manager;
use pasd::rpc::dispatch;
use pasd::store::Store;
use serde_json::{Value, json};
use tempfile::tempdir;

const SECRETO: &str = "texto-secreto-claude-9f3a";
const DEC1: i64 = 1_796_083_200; // 2026-12-01T00:00:00Z
const DEC2: i64 = DEC1 + 86_400;

fn req(method: &str, params: Value) -> Request {
    Request {
        jsonrpc: "2.0".into(),
        id: 1,
        method: method.into(),
        params,
    }
}

async fn call(mgr: &Arc<Manager>, method: &str, params: Value) -> Value {
    let r = dispatch(mgr, req(method, params.clone())).await;
    assert!(r.error.is_none(), "{method} {params}: {:?}", r.error);
    r.result.unwrap()
}

fn project_dir(p: &Path) -> &Path {
    fs::create_dir_all(p.join(".git")).unwrap();
    p
}

fn lines(path: &Path, rows: &[Value]) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut s = String::new();
    for r in rows {
        s.push_str(&r.to_string());
        s.push('\n');
    }
    fs::write(path, s).unwrap();
}

fn append(path: &Path, raw: &str) {
    OpenOptions::new()
        .append(true)
        .open(path)
        .unwrap()
        .write_all(raw.as_bytes())
        .unwrap();
}

fn claude_asst(id: &str, cwd: &Path, u: (u64, u64, u64, u64)) -> Value {
    json!({"type":"assistant","timestamp":"2026-12-01T10:05:00Z","cwd":cwd,
        "message":{"id":id,"role":"assistant","content":[{"type":"text","text":"respuesta"}],
        "usage":{"input_tokens":u.0,"cache_creation_input_tokens":u.1,"cache_read_input_tokens":u.2,"output_tokens":u.3}}})
}

struct Fx {
    _root: tempfile::TempDir,
    mgr: Arc<Manager>,
    db_dir: std::path::PathBuf,
    claude_file: std::path::PathBuf,
    p1: String,
    pb: String,
    claude_id: String,
    cwd_p1: std::path::PathBuf,
}

async fn fixture() -> Fx {
    let root = tempdir().unwrap();
    let r = root.path();
    let db_dir = r.join("data");
    let mgr = Manager::with_paths(
        200,
        Store::open(&db_dir.join("pas.db")).unwrap(),
        Some(r.join("acc")),
        None,
    );

    let p1 = project_dir(&r.join("proyectos/app")).to_path_buf();
    let pb = project_dir(&r.join("proyectos/b")).to_path_buf();
    fs::create_dir_all(r.join("proyectos/bc")).unwrap();
    fs::create_dir_all(p1.join("sub")).unwrap();
    std::os::unix::fs::symlink(&p1, r.join("enlace-a-app")).unwrap();
    let p1_id = call(&mgr, METHOD_PROJECT_ADD, json!({"path": p1})).await["id"]
        .as_str()
        .unwrap()
        .to_string();
    let pb_id = call(&mgr, METHOD_PROJECT_ADD, json!({"path": pb})).await["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Claude
    let cdir = r.join("cuentas/claude");
    let claude_file = cdir.join("projects/-proyectos-app/s1.jsonl");
    lines(
        &claude_file,
        &[
            json!({"type":"user","timestamp":"2026-12-01T10:00:00Z","cwd":p1,"message":{"role":"user","content":SECRETO}}),
            claude_asst("msg_A", &p1, (10, 100, 1000, 5)),
            claude_asst("msg_A", &p1, (10, 100, 1000, 5)),
            json!({"type":"user","timestamp":"2026-12-01T10:06:00Z","cwd":p1,"message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":SECRETO}]}}),
            claude_asst("msg_B", &p1.join("sub"), (1, 0, 0, 7)),
        ],
    );
    fs::write(
        cdir.join("projects/-proyectos-app/roto.jsonl"),
        "\u{0}\u{1}{{{{ no es json\n",
    )
    .unwrap();
    fs::create_dir_all(&cdir).unwrap();
    let claude_id = call(
        &mgr,
        METHOD_ACCOUNT_ADD,
        json!({"agent":"claude","name":"Personal","config_dir":cdir}),
    )
    .await["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Codex
    let xdir = r.join("cuentas/codex");
    lines(
        &xdir.join("sessions/2026/12/01/rollout-2026-12-01T10-00-00-a.jsonl"),
        &[
            json!({"timestamp":"2026-12-01T10:00:00Z","type":"session_meta","payload":{"cwd": r.join("proyectos/bc")}}),
            json!({"timestamp":"2026-12-01T10:00:01Z","type":"event_msg","payload":{"type":"task_started"}}),
            json!({"timestamp":"2026-12-01T10:00:02Z","type":"event_msg","payload":{"type":"token_count","info":{
            "last_token_usage":{"input_tokens":20,"cached_input_tokens":5,"cache_write_input_tokens":0,"output_tokens":3},
            "total_token_usage":{"input_tokens":999999,"cached_input_tokens":0,"output_tokens":999999}}}}),
            json!({"timestamp":"2026-12-01T10:00:03Z","type":"event_msg","payload":{"type":"token_count","info":{
            "last_token_usage":{"input_tokens":30,"cached_input_tokens":10,"cache_write_input_tokens":0,"output_tokens":4},
            "total_token_usage":{"input_tokens":999999,"cached_input_tokens":0,"output_tokens":999999}}}}),
            json!({"timestamp":"2026-12-01T10:10:00Z","type":"turn_context","payload":{"cwd": pb}}),
            json!({"timestamp":"2026-12-01T10:10:01Z","type":"event_msg","payload":{"type":"task_started"}}),
            json!({"timestamp":"2026-12-01T10:10:02Z","type":"event_msg","payload":{"type":"token_count","info":{
            "last_token_usage":{"input_tokens":1,"cached_input_tokens":0,"cache_write_input_tokens":0,"output_tokens":1}}}}),
        ],
    );
    call(
        &mgr,
        METHOD_ACCOUNT_ADD,
        json!({"agent":"codex","name":"Cx","config_dir":xdir}),
    )
    .await;

    // agy
    let gdir = r.join("cuentas/gemini");
    let brain = gdir.join("antigravity-cli/brain");
    lines(
        &brain.join("conv1/.system_generated/logs/transcript.jsonl"),
        &[
            json!({"type":"USER_INPUT","created_at":"2026-12-01T10:20:00Z","content":SECRETO}),
            json!({"type":"PLANNER_RESPONSE","created_at":"2026-12-01T10:20:05Z","input_tokens":100,"cache_read_tokens":50,"output_tokens":9}),
        ],
    );
    lines(
        &brain.join("conv2/.system_generated/logs/transcript.jsonl"),
        &[
            json!({"type":"USER_INPUT","created_at":"2026-11-30T12:00:00Z"}),
            json!({"type":"PLANNER_RESPONSE","created_at":"2026-11-30T12:00:05Z","input_tokens":2,"cache_read_tokens":0,"output_tokens":1}),
        ],
    );
    lines(
        &gdir.join("antigravity-cli/history.jsonl"),
        &[
            json!({"conversationId":"conv1","display":SECRETO,"timestamp":1764584400000i64,"workspace": r.join("enlace-a-app")}),
        ],
    );
    call(
        &mgr,
        METHOD_ACCOUNT_ADD,
        json!({"agent":"agy","name":"Ag","config_dir":gdir}),
    )
    .await;

    Fx {
        _root: root,
        mgr,
        db_dir,
        claude_file,
        p1: p1_id,
        pb: pb_id,
        claude_id,
        cwd_p1: p1,
    }
}

async fn query(mgr: &Arc<Manager>, extra: Value) -> Value {
    let mut p = json!({"from": 0, "to": 4_102_444_800i64});
    for (k, v) in extra.as_object().unwrap() {
        p[k] = v.clone();
    }
    call(mgr, "usage.query", p).await
}

fn n(v: &Value, k: &str) -> u64 {
    v[k].as_u64().unwrap_or_else(|| panic!("falta {k} en {v}"))
}

fn proj<'a>(q: &'a Value, id: Option<&str>) -> &'a Value {
    q["by_project"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| match id {
            Some(i) => p["project_id"] == i,
            None => p["project_id"].is_null(),
        })
        .unwrap_or_else(|| panic!("by_project sin {id:?}: {}", q["by_project"]))
}

#[tokio::test]
async fn totales_atribucion_y_filtros() {
    let f = fixture().await;
    let rep = call(&f.mgr, "usage.rescan", json!({})).await;
    assert!(
        rep["unreadable"]["claude"].as_u64().unwrap_or(0) >= 1,
        "el archivo roto tiene que contar como ilegible: {rep}"
    );

    let q = query(&f.mgr, json!({})).await;
    let t = &q["totals"];
    assert_eq!(n(t, "turns"), 5, "1 claude + 2 codex + 2 agy: {t}");
    assert_eq!(
        n(t, "output"),
        5 + 7 + 3 + 4 + 1 + 9 + 1,
        "msg_A una sola vez; codex last, no total: {t}"
    );
    // Codex informa input con la caché incluida: se descuenta (2026-12-13).
    assert_eq!(n(t, "input"), 10 + 1 + (20 - 5) + (30 - 10) + 1 + 100 + 2);
    assert_eq!(n(t, "cached_input"), 1000 + 5 + 10 + 50);
    assert_eq!(n(t, "cache_write"), 100);

    // Proyecto app: claude (incluye cwd en subcarpeta) + agy por symlink.
    let app = proj(&q, Some(&f.p1));
    assert_eq!(n(app, "output"), 5 + 7 + 9, "app: {app}");
    assert_eq!(n(app, "turns"), 2);
    // /proyectos/bc no es /proyectos/b: va afuera; después del turn_context sí cae en b.
    let b = proj(&q, Some(&f.pb));
    assert_eq!(n(b, "output"), 1, "b: {b}");
    // Fuera de proyectos ahora viene separado por carpeta (2026-12-13): se suman todas.
    let fuera: u64 = q["by_project"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["project_id"].is_null())
        .map(|r| n(r, "output"))
        .sum();
    assert_eq!(
        fuera,
        3 + 4 + 1,
        "fuera de proyectos: codex en bc + agy sin history"
    );

    let heat = q["heat"].as_array().unwrap();
    assert_eq!(heat.len(), 7);
    assert!(heat.iter().all(|r| r.as_array().unwrap().len() == 24));
    let heat_sum: u64 = heat
        .iter()
        .flat_map(|r| r.as_array().unwrap().iter().map(|c| c.as_u64().unwrap()))
        .sum();
    assert_eq!(heat_sum, 5, "el mapa de calor suma turnos");

    assert_eq!(
        n(
            &query(&f.mgr, json!({"agent":"codex"})).await["totals"],
            "output"
        ),
        8
    );
    assert_eq!(
        n(
            &query(&f.mgr, json!({"account_id": f.claude_id})).await["totals"],
            "output"
        ),
        12
    );

    let rows = q["rows"].as_array().unwrap();
    let claude_row = rows
        .iter()
        .find(|r| r["agent"] == "claude" && r["project_id"] == f.p1.as_str())
        .expect("fila claude/app");
    assert_eq!(claude_row["account_id"], f.claude_id.as_str());
    assert!(q["scanned_at"].as_i64().unwrap_or(0) > 0);
}

#[tokio::test]
async fn periodo_anterior() {
    let f = fixture().await;
    call(&f.mgr, "usage.rescan", json!({})).await;
    let q = call(&f.mgr, "usage.query", json!({"from": DEC1, "to": DEC2})).await;
    assert_eq!(n(&q["totals"], "output"), 5 + 7 + 3 + 4 + 1 + 9);
    assert_eq!(
        n(&q["previous"], "output"),
        1,
        "el 30/11 es el período anterior del mismo largo"
    );
    assert_eq!(n(&q["previous"], "turns"), 1);
}

#[tokio::test]
async fn incremental_linea_parcial_duplicados_y_truncado() {
    let f = fixture().await;
    call(&f.mgr, "usage.rescan", json!({})).await;
    let out = |q: Value| n(&q["totals"], "output");
    let base = out(query(&f.mgr, json!({"agent":"claude"})).await);
    assert_eq!(base, 12);

    // Rescan sin cambios: nada nuevo.
    call(&f.mgr, "usage.rescan", json!({})).await;
    assert_eq!(out(query(&f.mgr, json!({"agent":"claude"})).await), 12);

    // Línea a medio escribir: no cuenta hasta que termina.
    let full = claude_asst("msg_C", &f.cwd_p1, (0, 0, 0, 40)).to_string();
    let (a, b) = full.split_at(full.len() / 2);
    append(&f.claude_file, a);
    call(&f.mgr, "usage.rescan", json!({})).await;
    assert_eq!(
        out(query(&f.mgr, json!({"agent":"claude"})).await),
        12,
        "línea parcial contada"
    );
    append(&f.claude_file, &format!("{b}\n"));
    call(&f.mgr, "usage.rescan", json!({})).await;
    assert_eq!(out(query(&f.mgr, json!({"agent":"claude"})).await), 52);

    // Un message.id ya contado en un escaneo anterior no se vuelve a sumar.
    append(
        &f.claude_file,
        &format!("{}\n", claude_asst("msg_B", &f.cwd_p1, (1, 0, 0, 7))),
    );
    call(&f.mgr, "usage.rescan", json!({})).await;
    assert_eq!(
        out(query(&f.mgr, json!({"agent":"claude"})).await),
        52,
        "duplicado entre escaneos"
    );

    // Truncado: se relee desde 0 sin duplicar.
    lines(
        &f.claude_file,
        &[claude_asst("msg_Z", &f.cwd_p1, (0, 0, 0, 2))],
    );
    call(&f.mgr, "usage.rescan", json!({})).await;
    assert_eq!(
        out(query(&f.mgr, json!({"agent":"claude"})).await),
        2,
        "tras truncar cuenta solo lo que hay"
    );

    // Un archivo borrado conserva su uso.
    fs::remove_file(&f.claude_file).unwrap();
    call(&f.mgr, "usage.rescan", json!({})).await;
    assert_eq!(
        out(query(&f.mgr, json!({"agent":"claude"})).await),
        2,
        "borrar el log no borra el uso"
    );
}

#[tokio::test]
async fn escaneos_simultaneos_no_duplican() {
    let f = fixture().await;
    let (m1, m2) = (f.mgr.clone(), f.mgr.clone());
    let a = tokio::spawn(async move { dispatch(&m1, req("usage.rescan", json!({}))).await });
    let b = tokio::spawn(
        async move { dispatch(&m2, req("usage.rescan", json!({"full": true}))).await },
    );
    let (a, b) = (a.await.unwrap(), b.await.unwrap());
    assert!(
        a.error.is_none() && b.error.is_none(),
        "{:?} {:?}",
        a.error,
        b.error
    );
    assert_eq!(n(&query(&f.mgr, json!({})).await["totals"], "output"), 30);
}

#[tokio::test]
async fn la_base_no_guarda_texto_de_mensajes() {
    let f = fixture().await;
    call(&f.mgr, "usage.rescan", json!({})).await;
    query(&f.mgr, json!({})).await;
    for e in fs::read_dir(&f.db_dir).unwrap() {
        let p = e.unwrap().path();
        if p.is_file() {
            let bytes = fs::read(&p).unwrap();
            assert!(
                !bytes
                    .windows(SECRETO.len())
                    .any(|w| w == SECRETO.as_bytes()),
                "texto de mensaje guardado en {}",
                p.display()
            );
        }
    }
}

#[tokio::test]
async fn sin_uso_devuelve_ceros_y_listas_vacias() {
    let root = tempdir().unwrap();
    let mgr = Manager::with_paths(
        200,
        Store::open(&root.path().join("pas.db")).unwrap(),
        Some(root.path().join("acc")),
        None,
    );
    let gdir = root.path().join("gemini-vacio");
    fs::create_dir_all(&gdir).unwrap();
    call(
        &mgr,
        METHOD_ACCOUNT_ADD,
        json!({"agent":"agy","name":"Ag","config_dir":gdir}),
    )
    .await;
    call(&mgr, "usage.rescan", json!({})).await;
    let q = query(&mgr, json!({})).await;
    assert_eq!(n(&q["totals"], "turns"), 0);
    assert!(q["by_project"].as_array().unwrap().is_empty());
    assert!(q["rows"].as_array().unwrap().is_empty());
}
