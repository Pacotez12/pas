// Aceptación 2026-12-07: P16 §5 "Conversaciones de afuera" (Todos → Fuera de pas).
// Spec docs/superpowers/specs/2026-12-05-pas-p16-detalles.md §5. Escritos por el orquestador; no se cambian para que pasen.
//
// Contrato pedido:
//  - session.hook acepta además `conversation_id: Option<String>` (el CLI `pas hook` lo saca del JSON que el agente
//    manda por stdin: campo `session_id` de Claude/Codex) y pasd lo guarda en la sesión.
//  - Lanzar con `--resume <id>` (claude), `resume <id>` (codex) o `--conversation <id>` (agy) también lo registra.
//  - RPC "external.list" { days?: u32 = 30, limit?: usize = 50 } -> [ { agent, id, title, last_message, cwd,
//    project_id: Option<String>, account_id: Option<String>, modified_at: i64 } ], de la más nueva a la más vieja,
//    sin las conversaciones registradas por sesiones de pas.
//  - RPC "external.resume" { agent, id, force?: bool } -> CreateResult. Errores en español (ver tests).
use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime};

use pas_core::protocol::{
    METHOD_ACCOUNT_ADD, METHOD_SESSION_CREATE, METHOD_SESSION_HOOK, METHOD_SESSION_LIST, Request,
};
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

fn set_mtime(p: &Path, ago_secs: u64) {
    let t = SystemTime::now() - Duration::from_secs(ago_secs);
    fs::File::options()
        .write(true)
        .open(p)
        .unwrap()
        .set_modified(t)
        .unwrap();
}

/// Escribe una conversación de Claude como la deja el CLI: projects/<cwd codificado>/<id>.jsonl
fn claude_conv(config_dir: &Path, cwd: &Path, id: &str, title: &str, last: &str, ago_secs: u64) {
    let dir = config_dir
        .join("projects")
        .join(pasd::claude::encode_cwd(cwd));
    fs::create_dir_all(&dir).unwrap();
    let p = dir.join(format!("{id}.jsonl"));
    let lines = [
        json!({"type":"user","sessionId":id,"cwd":cwd,"timestamp":"2026-12-06T10:00:00Z","message":{"role":"user","content":"primer pedido"}}),
        json!({"type":"ai-title","aiTitle":title,"sessionId":id}),
        json!({"type":"assistant","sessionId":id,"cwd":cwd,"message":{"role":"assistant","content":[{"type":"text","text":last}]}}),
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
    set_mtime(&p, ago_secs);
}

async fn setup(root: &Path) -> (std::sync::Arc<Manager>, std::path::PathBuf) {
    let store = Store::open_in_memory().unwrap();
    let mgr = Manager::with_paths(200, store, Some(root.join("accounts")), None);
    let claude_dir = root.join("claude-cfg");
    fs::create_dir_all(&claude_dir).unwrap();
    let r = dispatch(
        &mgr,
        req(
            METHOD_ACCOUNT_ADD,
            json!({"agent":"claude","name":"Trabajo","config_dir":claude_dir}),
        ),
    )
    .await;
    assert!(r.error.is_none(), "account.add: {:?}", r.error);
    (mgr, claude_dir)
}

async fn list(mgr: &Manager) -> Vec<Value> {
    let r = dispatch(mgr, req("external.list", json!({}))).await;
    r.result
        .unwrap_or_else(|| panic!("external.list: {:?}", r.error))
        .as_array()
        .unwrap()
        .clone()
}

#[tokio::test]
async fn lists_outside_claude_conversations_newest_first() {
    let td = tempdir().unwrap();
    let (mgr, cfg) = setup(td.path()).await;
    let cwd = td.path().join("pockt");
    fs::create_dir_all(&cwd).unwrap();
    let largo = "x".repeat(200);
    claude_conv(&cfg, &cwd, "conv-vieja", "Gráficos", "listo", 3 * 86400);
    claude_conv(
        &cfg,
        &cwd,
        "conv-nueva",
        "Formulario de gastos",
        &largo,
        600,
    );
    claude_conv(&cfg, &cwd, "conv-antigua", "Muy vieja", "nada", 40 * 86400);

    let items = list(&mgr).await;
    let ids: Vec<&str> = items.iter().map(|i| i["id"].as_str().unwrap()).collect();
    assert_eq!(
        ids,
        vec!["conv-nueva", "conv-vieja"],
        "más nueva primero y sin la de hace 40 días"
    );
    let n = &items[0];
    assert_eq!(n["agent"], "claude");
    assert_eq!(n["title"], "Formulario de gastos");
    assert_eq!(Path::new(n["cwd"].as_str().unwrap()), cwd.as_path());
    assert!(n["last_message"].as_str().unwrap().chars().count() <= 80);
    assert!(n["account_id"].is_string());
}

#[tokio::test]
async fn conversation_reported_by_a_pas_session_is_not_outside() {
    let td = tempdir().unwrap();
    let (mgr, cfg) = setup(td.path()).await;
    let cwd = td.path().join("repo");
    fs::create_dir_all(&cwd).unwrap();
    claude_conv(&cfg, &cwd, "conv-de-pas", "Adentro", "ok", 600);
    claude_conv(&cfg, &cwd, "conv-afuera", "Afuera", "ok", 600);

    let r = dispatch(
        &mgr,
        req(
            METHOD_SESSION_CREATE,
            json!({"command":["/bin/sh"],"cwd":cwd,"title":"s"}),
        ),
    )
    .await;
    let sid = r.result.expect("session.create")["id"]
        .as_str()
        .unwrap()
        .to_string();
    let r = dispatch(&mgr, req(METHOD_SESSION_HOOK, json!({"id":sid,"agent":"claude","event":"UserPromptSubmit","conversation_id":"conv-de-pas"}))).await;
    assert!(r.error.is_none(), "session.hook: {:?}", r.error);

    let ids: Vec<String> = list(&mgr)
        .await
        .iter()
        .map(|i| i["id"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(ids, vec!["conv-afuera".to_string()]);
}

#[tokio::test]
async fn resume_errors_are_clear_and_spanish() {
    let td = tempdir().unwrap();
    let (mgr, cfg) = setup(td.path()).await;
    let gone = td.path().join("borrada");
    fs::create_dir_all(&gone).unwrap();
    claude_conv(&cfg, &gone, "conv-sin-carpeta", "T", "ok", 600);
    fs::remove_dir_all(&gone).unwrap();
    let r = dispatch(
        &mgr,
        req(
            "external.resume",
            json!({"agent":"claude","id":"conv-sin-carpeta"}),
        ),
    )
    .await;
    let msg = r.error.expect("carpeta borrada tiene que fallar").message;
    assert!(msg.contains("ya no existe"), "{msg}");

    let cwd = td.path().join("viva");
    fs::create_dir_all(&cwd).unwrap();
    claude_conv(&cfg, &cwd, "conv-abierta", "T", "ok", 5);
    let r = dispatch(
        &mgr,
        req(
            "external.resume",
            json!({"agent":"claude","id":"conv-abierta"}),
        ),
    )
    .await;
    let msg = r
        .error
        .expect("modificada hace 5 s tiene que avisar")
        .message;
    assert!(msg.contains("sigue abierta en otra terminal"), "{msg}");
}

#[tokio::test]
async fn resume_opens_a_pas_session_in_the_original_folder() {
    let _env_guard = crate::ENV_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let td = tempdir().unwrap();
    let (mgr, cfg) = setup(td.path()).await;
    let cwd = td.path().join("pockt");
    fs::create_dir_all(&cwd).unwrap();
    claude_conv(&cfg, &cwd, "conv-seguir", "Seguir", "ok", 600);
    // El binario "claude" de prueba: un sh que se queda abierto.
    let bin = td.path().join("bin");
    fs::create_dir_all(&bin).unwrap();
    let fake = bin.join("claude");
    fs::write(
        &fake,
        "#!/bin/sh\necho claude-falso \"$@\"\nexec sleep 30\n",
    )
    .unwrap();
    std::os::unix::fs::PermissionsExt::set_mode(
        &mut fs::metadata(&fake).unwrap().permissions(),
        0o755,
    );
    let mut perm = fs::metadata(&fake).unwrap().permissions();
    std::os::unix::fs::PermissionsExt::set_mode(&mut perm, 0o755);
    fs::set_permissions(&fake, perm).unwrap();
    // shortcut: PATH del proceso de test; este archivo de tests no tiene otro test que lance "claude".
    unsafe {
        std::env::set_var(
            "PATH",
            format!(
                "{}:{}",
                bin.display(),
                std::env::var("PATH").unwrap_or_default()
            ),
        )
    };

    let r = dispatch(
        &mgr,
        req(
            "external.resume",
            json!({"agent":"claude","id":"conv-seguir"}),
        ),
    )
    .await;
    let id = r
        .result
        .unwrap_or_else(|| panic!("external.resume: {:?}", r.error))["id"]
        .as_str()
        .unwrap()
        .to_string();
    let sessions = dispatch(&mgr, req(METHOD_SESSION_LIST, json!({})))
        .await
        .result
        .unwrap();
    let s = sessions
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == id)
        .unwrap()
        .clone();
    let cmd: Vec<String> = serde_json::from_value(s["command"].clone()).unwrap();
    assert_eq!(cmd.last().map(String::as_str), Some("conv-seguir"));
    assert!(cmd.iter().any(|a| a == "--resume"), "{cmd:?}");
    assert!(
        Path::new(cmd[0].as_str()).file_name().unwrap() == "claude",
        "{cmd:?}"
    );
    assert_eq!(Path::new(s["cwd"].as_str().unwrap()), cwd.as_path());
    // Ya no figura como de afuera.
    assert!(list(&mgr).await.iter().all(|i| i["id"] != "conv-seguir"));
}
