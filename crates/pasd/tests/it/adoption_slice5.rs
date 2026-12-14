use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Once, OnceLock};
use std::time::{Duration, SystemTime};

use pas_core::protocol::{
    EVENT_SESSION_FOCUS_REQUEST, METHOD_ACCOUNT_ADD, METHOD_SESSION_CREATE, METHOD_SESSION_HOOK,
    METHOD_SESSION_KILL, METHOD_SESSION_LIST, Request, Response,
};
use pasd::manager::Manager;
use pasd::rpc::dispatch;
use pasd::store::Store;
use rusqlite::Connection;
use serde_json::{Value, json};
use tempfile::{TempDir, tempdir};

static FAKE_BIN: OnceLock<(TempDir, PathBuf)> = OnceLock::new();
static PATH_INIT: Once = Once::new();

fn ensure_fake_agent_bins() {
    let (_, bin_dir) = FAKE_BIN.get_or_init(|| {
        let td = tempdir().unwrap();
        let bin = td.path().join("bin");
        fs::create_dir_all(&bin).unwrap();
        for name in ["claude", "codex", "agy"] {
            let p = bin.join(name);
            fs::write(&p, "#!/bin/sh\necho fake-agent-ok \"$@\"\nexec sleep 30\n").unwrap();
            let mut perm = fs::metadata(&p).unwrap().permissions();
            perm.set_mode(0o755);
            fs::set_permissions(&p, perm).unwrap();
        }
        (td, bin)
    });
    PATH_INIT.call_once(|| {
        let cur = std::env::var("PATH").unwrap_or_default();
        // SAFETY: inicializado una única vez antes de lanzar procesos hijos de prueba.
        unsafe {
            std::env::set_var("PATH", format!("{}:{cur}", bin_dir.display()));
        }
    });
}

fn req(method: &str, params: Value) -> Request {
    Request {
        jsonrpc: "2.0".into(),
        id: 1,
        method: method.into(),
        params,
    }
}

async fn call_raw(mgr: &Manager, method: &str, params: Value) -> Response {
    dispatch(mgr, req(method, params)).await
}

async fn call_ok(mgr: &Manager, method: &str, params: Value) -> Value {
    let r = call_raw(mgr, method, params).await;
    assert!(
        r.error.is_none(),
        "error inesperado en {method}: {:?}",
        r.error
    );
    r.result.unwrap_or(Value::Null)
}

async fn kill_all_sessions(mgr: &Manager) {
    let list = call_ok(mgr, METHOD_SESSION_LIST, json!({})).await;
    if let Some(arr) = list.as_array() {
        for s in arr {
            if let Some(id) = s["id"].as_str() {
                let _ = dispatch(mgr, req(METHOD_SESSION_KILL, json!({ "id": id }))).await;
            }
        }
    }
}

fn set_mtime_ago(p: &Path, secs: u64) {
    let t = SystemTime::now() - Duration::from_secs(secs);
    fs::File::options()
        .write(true)
        .open(p)
        .unwrap()
        .set_modified(t)
        .unwrap();
}

fn write_claude_conv(
    config_dir: &Path,
    cwd: &Path,
    id: &str,
    title: &str,
    ago_secs: u64,
) -> PathBuf {
    let dir = config_dir
        .join("projects")
        .join(pasd::claude::encode_cwd(cwd));
    fs::create_dir_all(&dir).unwrap();
    let p = dir.join(format!("{id}.jsonl"));
    let lines = [
        json!({"type":"user","sessionId":id,"cwd":cwd,"timestamp":"2026-12-06T10:00:00Z","message":{"role":"user","content":"primer pedido"}}),
        json!({"type":"ai-title","aiTitle":title,"sessionId":id}),
        json!({"type":"assistant","sessionId":id,"cwd":cwd,"message":{"role":"assistant","content":[{"type":"text","text":"Listo."}]}}),
    ];
    fs::write(
        &p,
        lines
            .iter()
            .map(|l| l.to_string())
            .collect::<Vec<_>>()
            .join("\n")
            + "\n",
    )
    .unwrap();
    set_mtime_ago(&p, ago_secs);
    p
}

fn write_codex_modern(
    config_dir: &Path,
    cwd: &Path,
    id: &str,
    title: &str,
    ago_secs: u64,
) -> PathBuf {
    fs::create_dir_all(config_dir).unwrap();
    let idx = config_dir.join("session_index.jsonl");
    let mut existing = fs::read_to_string(&idx).unwrap_or_default();
    existing.push_str(&format!(
        "{}\n",
        json!({"id": id, "thread_name": title, "updated_at": "2026-12-01T10:00:00Z", "cwd": cwd})
    ));
    fs::write(&idx, existing).unwrap();
    let sdir = config_dir.join("sessions/2026/12/01");
    fs::create_dir_all(&sdir).unwrap();
    let rollout = sdir.join(format!("rollout-2026-12-01T10-00-00-{id}.jsonl"));
    let lines = [
        json!({"type":"session_meta","payload":{"id":id,"cwd":cwd}}),
        json!({"type":"event_msg","payload":{"type":"user_message","message":"revisá el módulo"}}),
        json!({"type":"event_msg","payload":{"type":"agent_message","message":"Hecho."}}),
    ];
    fs::write(
        &rollout,
        lines
            .iter()
            .map(|l| l.to_string())
            .collect::<Vec<_>>()
            .join("\n")
            + "\n",
    )
    .unwrap();
    set_mtime_ago(&rollout, ago_secs);
    set_mtime_ago(&idx, ago_secs);
    rollout
}

fn write_codex_legacy_rollout(config_dir: &Path, cwd: &Path, id: &str, ago_secs: u64) -> PathBuf {
    let sdir = config_dir.join("sessions/2026/10/01");
    fs::create_dir_all(&sdir).unwrap();
    let rollout = sdir.join(format!("rollout-2026-10-01T10-00-00-{id}.jsonl"));
    let lines = [
        json!({"type":"session_meta","payload":{"id":id,"cwd":cwd}}),
        json!({"type":"event_msg","payload":{"type":"user_message","message":"tarea legacy"}}),
        json!({"type":"event_msg","payload":{"type":"agent_message","message":"Listo legacy."}}),
    ];
    fs::write(
        &rollout,
        lines
            .iter()
            .map(|l| l.to_string())
            .collect::<Vec<_>>()
            .join("\n")
            + "\n",
    )
    .unwrap();
    set_mtime_ago(&rollout, ago_secs);
    rollout
}

fn write_agy_conv(config_dir: &Path, cwd: &Path, id: &str, title: &str, ago_secs: u64) -> PathBuf {
    let cli_dir = config_dir.join("antigravity-cli");
    let log_dir = cli_dir
        .join("brain")
        .join(id)
        .join(".system_generated/logs");
    fs::create_dir_all(&log_dir).unwrap();
    let history = cli_dir.join("history.jsonl");
    let mut existing = fs::read_to_string(&history).unwrap_or_default();
    existing.push_str(&format!(
        "{}\n",
        json!({"conversationId": id, "title": title, "workspace": cwd, "updatedAt": 1_700_000_000i64, "lastMessage": "ok"})
    ));
    fs::write(&history, existing).unwrap();
    let transcript = log_dir.join("transcript.jsonl");
    fs::write(
        &transcript,
        format!(
            "{}\n",
            json!({"type":"USER_INPUT","created_at":"2026-12-01T10:00:00Z"})
        ),
    )
    .unwrap();
    set_mtime_ago(&transcript, ago_secs);
    set_mtime_ago(&history, ago_secs);
    transcript
}

fn open_mgr(root: &Path) -> Arc<Manager> {
    let data = root.join("pas-data");
    fs::create_dir_all(&data).unwrap();
    let store = Store::open(&data.join("pas.db")).unwrap();
    Manager::with_paths(200, store, Some(data.join("accounts")), None)
}

async fn add_account(mgr: &Manager, agent: &str, name: &str, dir: &Path) -> String {
    fs::create_dir_all(dir).unwrap();
    let res = call_ok(
        mgr,
        METHOD_ACCOUNT_ADD,
        json!({"agent": agent, "name": name, "config_dir": dir}),
    )
    .await;
    res["id"].as_str().unwrap().to_string()
}

#[tokio::test(flavor = "multi_thread")]
async fn replay_idempotente_con_mismo_operation_id_devuelve_mismo_resultado() {
    ensure_fake_agent_bins();
    let td = tempdir().unwrap();
    let mgr = open_mgr(td.path());
    let home = td.path().join("claude-uno");
    let acc_id = add_account(&mgr, "claude", "Cuenta Uno", &home).await;
    let cwd = td.path().join("repo-alpha");
    fs::create_dir_all(&cwd).unwrap();
    write_claude_conv(&home, &cwd, "conv-idem-1", "Idempotente", 600);

    let r1 = call_ok(
        &mgr,
        "external.resume",
        json!({
            "agent": "claude",
            "id": "conv-idem-1",
            "account_id": acc_id,
            "operation_id": "op-100",
            "caller_key": "overview"
        }),
    )
    .await;
    let s1 = r1["id"].as_str().unwrap().to_string();
    assert_eq!(r1["existing"], false);

    // Reintento con mismo operation_id y caller_key -> devuelve el mismo id y no duplica sesiones.
    let r2 = call_ok(
        &mgr,
        "external.resume",
        json!({
            "agent": "claude",
            "id": "conv-idem-1",
            "account_id": acc_id,
            "operation_id": "op-100",
            "caller_key": "overview"
        }),
    )
    .await;
    assert_eq!(r2["id"].as_str().unwrap(), s1);
    let sessions = call_ok(&mgr, METHOD_SESSION_LIST, json!({})).await;
    assert_eq!(sessions.as_array().unwrap().len(), 1);

    // Reusar el mismo operation_id para otra conversación tiene que fallar.
    write_claude_conv(&home, &cwd, "conv-idem-2", "Otra", 600);
    let r_conflict = call_raw(
        &mgr,
        "external.resume",
        json!({
            "agent": "claude",
            "id": "conv-idem-2",
            "account_id": acc_id,
            "operation_id": "op-100",
            "caller_key": "overview"
        }),
    )
    .await;
    assert!(
        r_conflict.error.is_some(),
        "operation_id reutilizado para otra conversación debe fallar"
    );

    kill_all_sessions(&mgr).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn dueno_vivo_devuelve_sesion_existente_sin_duplicar_y_enfoca() {
    ensure_fake_agent_bins();
    let td = tempdir().unwrap();
    let mgr = open_mgr(td.path());
    let mut events = mgr.subscribe_events();
    let home = td.path().join("claude-uno");
    let acc_id = add_account(&mgr, "claude", "Cuenta Uno", &home).await;
    let cwd = td.path().join("repo-alpha");
    fs::create_dir_all(&cwd).unwrap();
    // Modificada hace 2 s: un dueño vivo igual tiene que devolverse y enfocarse.
    write_claude_conv(&home, &cwd, "conv-viva", "Viva", 2);

    let created = call_ok(
        &mgr,
        METHOD_SESSION_CREATE,
        json!({
            "command": ["/bin/sh", "-c", "sleep 30"],
            "cwd": cwd,
            "title": "Dueña viva",
            "account_id": acc_id
        }),
    )
    .await;
    let owner_id = created["id"].as_str().unwrap().to_string();
    call_ok(
        &mgr,
        METHOD_SESSION_HOOK,
        json!({
            "id": owner_id,
            "agent": "claude",
            "event": "UserPromptSubmit",
            "conversation_id": "conv-viva"
        }),
    )
    .await;

    let resumed = call_ok(
        &mgr,
        "external.resume",
        json!({
            "agent": "claude",
            "id": "conv-viva",
            "account_id": acc_id,
            "operation_id": "op-nuevo-click"
        }),
    )
    .await;
    assert_eq!(resumed["id"].as_str().unwrap(), owner_id);
    assert_eq!(resumed["existing"], true);

    let sessions = call_ok(&mgr, METHOD_SESSION_LIST, json!({})).await;
    assert_eq!(sessions.as_array().unwrap().len(), 1);

    let mut saw_focus = false;
    while let Ok(ev) = events.try_recv() {
        if ev.method == EVENT_SESSION_FOCUS_REQUEST && ev.params["id"] == owner_id {
            saw_focus = true;
            break;
        }
    }
    assert!(
        saw_focus,
        "tiene que emitir session.focus_request para la sesión existente"
    );

    kill_all_sessions(&mgr).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn dueno_interrumpido_devuelve_sesion_existente_sin_duplicar() {
    ensure_fake_agent_bins();
    let td = tempdir().unwrap();
    let home = td.path().join("claude-uno");
    let cwd = td.path().join("repo-alpha");
    fs::create_dir_all(&cwd).unwrap();
    write_claude_conv(&home, &cwd, "conv-interrumpida", "Interrumpida", 600);

    let owner_id = {
        let mgr = open_mgr(td.path());
        let acc_id = add_account(&mgr, "claude", "Cuenta Uno", &home).await;
        let created = call_ok(
            &mgr,
            METHOD_SESSION_CREATE,
            json!({
                "command": ["/bin/sh", "-c", "sleep 30"],
                "cwd": cwd,
                "title": "Dueña antes de caída",
                "account_id": acc_id
            }),
        )
        .await;
        let id = created["id"].as_str().unwrap().to_string();
        call_ok(
            &mgr,
            METHOD_SESSION_HOOK,
            json!({
                "id": id,
                "agent": "claude",
                "event": "UserPromptSubmit",
                "conversation_id": "conv-interrumpida"
            }),
        )
        .await;
        // Esperar al guardado periódico de meta.json (cada 5 s).
        tokio::time::sleep(Duration::from_millis(5_500)).await;
        drop(mgr);
        id
    };

    // Reinicia pasd sobre el mismo data_dir: la sesión vuelve como Interrupted.
    let mgr2 = open_mgr(td.path());
    let list_before = call_ok(&mgr2, METHOD_SESSION_LIST, json!({})).await;
    let restored = list_before
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == owner_id)
        .expect("la sesión interrumpida tiene que restaurarse");
    assert_eq!(restored["state"]["state"], "interrupted");

    let resumed = call_ok(
        &mgr2,
        "external.resume",
        json!({"agent": "claude", "id": "conv-interrumpida"}),
    )
    .await;
    assert_eq!(resumed["id"].as_str().unwrap(), owner_id);
    assert_eq!(resumed["existing"], true);

    let list_after = call_ok(&mgr2, METHOD_SESSION_LIST, json!({})).await;
    assert_eq!(list_after.as_array().unwrap().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn home_equivocado_falla_y_no_colisiona_con_otra_cuenta() {
    ensure_fake_agent_bins();
    let td = tempdir().unwrap();
    let mgr = open_mgr(td.path());
    let home_a = td.path().join("claude-a");
    let home_b = td.path().join("claude-b");
    let acc_a = add_account(&mgr, "claude", "Cuenta A", &home_a).await;
    let acc_b = add_account(&mgr, "claude", "Cuenta B", &home_b).await;
    let cwd = td.path().join("repo-alpha");
    fs::create_dir_all(&cwd).unwrap();

    // Solo existe en Cuenta B, pero se pide en Cuenta A -> error claro.
    write_claude_conv(&home_b, &cwd, "conv-solo-b", "Solo B", 600);
    let r_wrong = call_raw(
        &mgr,
        "external.resume",
        json!({"agent": "claude", "id": "conv-solo-b", "account_id": acc_a}),
    )
    .await;
    let err = r_wrong.error.expect("cuenta equivocada debe fallar");
    assert!(
        err.message.to_lowercase().contains("cuenta")
            || err.message.to_lowercase().contains("transcript"),
        "mensaje poco claro: {}",
        err.message
    );
    assert_eq!(
        call_ok(&mgr, METHOD_SESSION_LIST, json!({}))
            .await
            .as_array()
            .unwrap()
            .len(),
        0
    );

    // Mismo id en ambas cuentas: dueño en A no bloquea ni devuelve sesión de B.
    write_claude_conv(&home_a, &cwd, "conv-compartida", "En A", 600);
    write_claude_conv(&home_b, &cwd, "conv-compartida", "En B", 600);
    let r_a = call_ok(
        &mgr,
        "external.resume",
        json!({"agent": "claude", "id": "conv-compartida", "account_id": acc_a}),
    )
    .await;
    let r_b = call_ok(
        &mgr,
        "external.resume",
        json!({"agent": "claude", "id": "conv-compartida", "account_id": acc_b}),
    )
    .await;
    assert_ne!(r_a["id"], r_b["id"], "cuentas distintas no comparten dueño");

    kill_all_sessions(&mgr).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn rechaza_path_traversal_y_symlinks_afuera_del_home() {
    ensure_fake_agent_bins();
    let td = tempdir().unwrap();
    let mgr = open_mgr(td.path());
    let outside = td.path().join("afuera");
    fs::create_dir_all(&outside).unwrap();
    let secret = outside.join("secreto.jsonl");
    fs::write(
        &secret,
        r#"{"type":"user","cwd":"/tmp","message":{"role":"user","content":"secreto"}}"#,
    )
    .unwrap();
    set_mtime_ago(&secret, 600);

    let cwd = td.path().join("repo-alpha");
    fs::create_dir_all(&cwd).unwrap();

    // 1) Claude: traversal en id y en transcript_path + symlink archivo afuera + symlink dir afuera
    let claude_home = td.path().join("claude-home");
    let claude_acc = add_account(&mgr, "claude", "Claude Sec", &claude_home).await;
    let enc_dir = claude_home
        .join("projects")
        .join(pasd::claude::encode_cwd(&cwd));
    fs::create_dir_all(&enc_dir).unwrap();

    for bad_id in ["../afuera/secreto", "sub/conv", "..", "."] {
        let r = call_raw(
            &mgr,
            "external.resume",
            json!({"agent": "claude", "id": bad_id, "account_id": claude_acc}),
        )
        .await;
        assert!(r.error.is_some(), "id peligroso {bad_id:?} debe rechazarse");
    }

    let valid = write_claude_conv(&claude_home, &cwd, "conv-valida", "Valida", 600);
    let trav_path = valid
        .parent()
        .unwrap()
        .join("../")
        .join(valid.file_name().unwrap());
    let r_trav = call_raw(
        &mgr,
        "external.resume",
        json!({
            "agent": "claude",
            "id": "conv-valida",
            "account_id": claude_acc,
            "transcript_path": trav_path
        }),
    )
    .await;
    assert!(
        r_trav.error.is_some(),
        "transcript_path con .. debe rechazarse"
    );

    symlink(&secret, enc_dir.join("conv-sym-file.jsonl")).unwrap();
    let r_sym_file = call_raw(
        &mgr,
        "external.resume",
        json!({"agent": "claude", "id": "conv-sym-file", "account_id": claude_acc}),
    )
    .await;
    assert!(
        r_sym_file.error.is_some(),
        "symlink hacia afuera debe rechazarse"
    );

    let outside_dir = outside.join("dir-ext");
    fs::create_dir_all(&outside_dir).unwrap();
    fs::write(outside_dir.join("conv-sym-dir.jsonl"), "{}\n").unwrap();
    symlink(&outside_dir, claude_home.join("projects/escape-dir")).unwrap();
    let r_sym_dir = call_raw(
        &mgr,
        "external.resume",
        json!({"agent": "claude", "id": "conv-sym-dir", "account_id": claude_acc}),
    )
    .await;
    assert!(
        r_sym_dir.error.is_some(),
        "symlink de carpeta hacia afuera debe rechazarse"
    );

    // 2) Codex: symlink afuera en sessions/
    let codex_home = td.path().join("codex-home");
    let codex_acc = add_account(&mgr, "codex", "Codex Sec", &codex_home).await;
    let sdir = codex_home.join("sessions/2026/12/01");
    fs::create_dir_all(&sdir).unwrap();
    symlink(
        &secret,
        sdir.join("rollout-2026-12-01T10-00-00-codex-sym.jsonl"),
    )
    .unwrap();
    let r_codex_sym = call_raw(
        &mgr,
        "external.resume",
        json!({"agent": "codex", "id": "codex-sym", "account_id": codex_acc}),
    )
    .await;
    assert!(
        r_codex_sym.error.is_some(),
        "symlink de Codex hacia afuera debe rechazarse"
    );

    // 3) Agy: symlink afuera en brain/
    let agy_home = td.path().join("agy-home");
    let agy_acc = add_account(&mgr, "agy", "Agy Sec", &agy_home).await;
    let agy_logs = agy_home.join("antigravity-cli/brain/agy-sym/.system_generated/logs");
    fs::create_dir_all(&agy_logs).unwrap();
    symlink(&secret, agy_logs.join("transcript.jsonl")).unwrap();
    let r_agy_sym = call_raw(
        &mgr,
        "external.resume",
        json!({"agent": "agy", "id": "agy-sym", "account_id": agy_acc}),
    )
    .await;
    assert!(
        r_agy_sym.error.is_some(),
        "symlink de Agy hacia afuera debe rechazarse"
    );

    assert_eq!(
        call_ok(&mgr, METHOD_SESSION_LIST, json!({}))
            .await
            .as_array()
            .unwrap()
            .len(),
        0
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn transcript_inexistente_o_ilegible_falla_con_error_claro() {
    ensure_fake_agent_bins();
    let td = tempdir().unwrap();
    let mgr = open_mgr(td.path());
    let claude_home = td.path().join("claude-home");
    let claude_acc = add_account(&mgr, "claude", "Claude", &claude_home).await;
    let codex_home = td.path().join("codex-home");
    let codex_acc = add_account(&mgr, "codex", "Codex", &codex_home).await;
    let cwd = td.path().join("repo-alpha");
    fs::create_dir_all(&cwd).unwrap();

    // 1) Claude transcript inexistente
    fs::create_dir_all(claude_home.join("projects")).unwrap();
    let r_missing = call_raw(
        &mgr,
        "external.resume",
        json!({"agent": "claude", "id": "no-existe", "account_id": claude_acc}),
    )
    .await;
    let msg_missing = r_missing.error.expect("faltante debe fallar").message;
    assert!(
        msg_missing.to_lowercase().contains("transcript")
            || msg_missing.to_lowercase().contains("encontré"),
        "error poco claro: {msg_missing}"
    );

    // 2) Codex: está en session_index.jsonl pero falta el archivo en sessions/
    fs::write(
        codex_home.join("session_index.jsonl"),
        format!(
            "{}\n",
            json!({"id":"codex-sin-rollout","thread_name":"Sin archivo","cwd":cwd})
        ),
    )
    .unwrap();
    fs::create_dir_all(codex_home.join("sessions")).unwrap();
    let r_codex_missing = call_raw(
        &mgr,
        "external.resume",
        json!({"agent": "codex", "id": "codex-sin-rollout", "account_id": codex_acc}),
    )
    .await;
    assert!(
        r_codex_missing.error.is_some(),
        "Codex con índice pero sin rollout en sessions/ debe fallar"
    );

    // 3) Transcript ilegible (permisos 000) y corrupto (bytes inválidos UTF-8)
    let unreadable = write_claude_conv(&claude_home, &cwd, "conv-ilegible", "Ilegible", 600);
    fs::set_permissions(&unreadable, fs::Permissions::from_mode(0o000)).unwrap();
    let r_unreadable = call_raw(
        &mgr,
        "external.resume",
        json!({"agent": "claude", "id": "conv-ilegible", "account_id": claude_acc}),
    )
    .await;
    fs::set_permissions(&unreadable, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(
        r_unreadable.error.is_some(),
        "transcript con chmod 000 debe fallar"
    );

    let corrupt = write_claude_conv(&claude_home, &cwd, "conv-corrupto", "Corrupto", 600);
    fs::write(&corrupt, b"\xff\xfe\x00\x01").unwrap();
    set_mtime_ago(&corrupt, 600);
    let r_corrupt = call_raw(
        &mgr,
        "external.resume",
        json!({"agent": "claude", "id": "conv-corrupto", "account_id": claude_acc}),
    )
    .await;
    assert!(
        r_corrupt.error.is_some(),
        "transcript binario/corrupto debe fallar"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn codex_formato_viejo_sin_session_index_funciona_y_no_modifica_original() {
    ensure_fake_agent_bins();
    let td = tempdir().unwrap();
    let mgr = open_mgr(td.path());
    let codex_home = td.path().join("codex-legacy");
    let codex_acc = add_account(&mgr, "codex", "Codex Legacy", &codex_home).await;
    let cwd = td.path().join("repo-beta");
    fs::create_dir_all(&cwd).unwrap();

    let rollout = write_codex_legacy_rollout(&codex_home, &cwd, "codex-old-42", 600);
    let before_bytes = fs::read(&rollout).unwrap();
    let before_mtime = fs::metadata(&rollout).unwrap().modified().unwrap();

    let listed = call_ok(&mgr, "external.list", json!({})).await;
    assert!(
        listed
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["agent"] == "codex" && item["id"] == "codex-old-42"),
        "external.list debe incluir el formato viejo de Codex sin session_index.jsonl: {listed}"
    );

    let resumed = call_ok(
        &mgr,
        "external.resume",
        json!({"agent": "codex", "id": "codex-old-42", "account_id": codex_acc}),
    )
    .await;
    let sid = resumed["id"].as_str().unwrap();
    let sessions = call_ok(&mgr, METHOD_SESSION_LIST, json!({})).await;
    let s = sessions
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == sid)
        .unwrap();
    assert_eq!(s["command"], json!(["codex", "resume", "codex-old-42"]));
    assert_eq!(Path::new(s["cwd"].as_str().unwrap()), cwd.as_path());

    assert_eq!(
        fs::read(&rollout).unwrap(),
        before_bytes,
        "no debe modificar el archivo CLI"
    );
    assert_eq!(
        fs::metadata(&rollout).unwrap().modified().unwrap(),
        before_mtime,
        "no debe alterar mtime del archivo CLI"
    );

    kill_all_sessions(&mgr).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn nunca_modifica_conversacion_cli_original_en_ningun_agente() {
    ensure_fake_agent_bins();
    let td = tempdir().unwrap();
    let mgr = open_mgr(td.path());
    let cwd = td.path().join("repo-gamma");
    fs::create_dir_all(&cwd).unwrap();

    let claude_home = td.path().join("c");
    let codex_home = td.path().join("x");
    let agy_home = td.path().join("g");
    let c_acc = add_account(&mgr, "claude", "C", &claude_home).await;
    let x_acc = add_account(&mgr, "codex", "X", &codex_home).await;
    let g_acc = add_account(&mgr, "agy", "G", &agy_home).await;

    let c_file = write_claude_conv(&claude_home, &cwd, "c-orig", "C", 600);
    let x_file = write_codex_modern(&codex_home, &cwd, "x-orig", "X", 600);
    let g_file = write_agy_conv(&agy_home, &cwd, "g-orig", "G", 600);

    let snapshots = [
        (
            &c_file,
            fs::read(&c_file).unwrap(),
            fs::metadata(&c_file).unwrap().modified().unwrap(),
        ),
        (
            &x_file,
            fs::read(&x_file).unwrap(),
            fs::metadata(&x_file).unwrap().modified().unwrap(),
        ),
        (
            &g_file,
            fs::read(&g_file).unwrap(),
            fs::metadata(&g_file).unwrap().modified().unwrap(),
        ),
    ];

    for (agent, id, acc) in [
        ("claude", "c-orig", &c_acc),
        ("codex", "x-orig", &x_acc),
        ("agy", "g-orig", &g_acc),
    ] {
        let _ = call_ok(
            &mgr,
            "external.resume",
            json!({"agent": agent, "id": id, "account_id": acc, "operation_id": format!("op-{id}")}),
        )
        .await;
        // Replay también
        let _ = call_ok(
            &mgr,
            "external.resume",
            json!({"agent": agent, "id": id, "account_id": acc, "operation_id": format!("op-{id}")}),
        )
        .await;
    }

    for (path, bytes, mtime) in snapshots {
        assert_eq!(fs::read(path).unwrap(), bytes);
        assert_eq!(fs::metadata(path).unwrap().modified().unwrap(), mtime);
    }

    kill_all_sessions(&mgr).await;
}

#[test]
fn migracion_v17_a_v18_preserva_datos_y_crea_adoption_ledger() {
    let td = tempdir().unwrap();
    let db_path = td.path().join("pas.db");
    let acc_dir = td.path().join("acc-dir");
    fs::create_dir_all(&acc_dir).unwrap();

    // Crear base en v17 manualmente con una cuenta.
    {
        let store = Store::open(&db_path).unwrap();
        drop(store);
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "DROP TABLE IF EXISTS adoption_ledger;
             INSERT INTO accounts (id, agent, name, config_dir, owned, created_at, color)
             VALUES ('a1', 'claude', 'Cuenta Test', '/tmp/no-real', 0, 100, '#6f9bff');
             PRAGMA user_version = 17;",
        )
        .unwrap();
    }

    let store = Store::open(&db_path).unwrap();
    let accounts = store.list_accounts().unwrap();
    assert_eq!(accounts.len(), 1);
    assert_eq!(accounts[0].id, "a1");

    let conn = Connection::open(&db_path).unwrap();
    let version: i32 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap();
    // migraciones posteriores pueden subir la versión; esta prueba cubre llegar al menos a v18
    assert!(version >= 18, "versión {version}");
    let table_exists: Option<String> = conn
        .query_row(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='adoption_ledger'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(table_exists.as_deref(), Some("adoption_ledger"));
}
