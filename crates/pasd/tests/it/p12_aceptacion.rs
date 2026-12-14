use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

use pas_core::protocol::{
    CreateResult, ERR_INVALID_PARAMS, ERR_METHOD_NOT_FOUND, ERR_SESSION_EXITED,
    ERR_SESSION_RUNNING, EVENT_SESSION_REMOVED, METHOD_PROJECT_ADD, METHOD_SESSION_CREATE,
    METHOD_SESSION_KILL, METHOD_SESSION_LIST, METHOD_SESSION_READ, METHOD_SESSION_REMOVE,
    METHOD_SESSION_SEND, METHOD_SESSION_WAIT, ProjectInfo, ReadResult, Request, SessionInfo,
    SessionRemovedEvent, SessionState,
};
use pasd::manager::Manager;
use pasd::rpc::dispatch;
use serde_json::{Value, json};
use tempfile::tempdir;

fn fake_agent_bin() -> String {
    static BIN: OnceLock<String> = OnceLock::new();
    BIN.get_or_init(|| {
        let workspace_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();

        let status = Command::new("cargo")
            .args(["build", "-p", "fake-agent", "--quiet"])
            .current_dir(&workspace_root)
            .status()
            .expect("no se pudo compilar fake-agent");
        assert!(status.success(), "falló cargo build -p fake-agent");

        let target_dir = std::env::var_os("CARGO_TARGET_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| workspace_root.join("target"));
        target_dir
            .join("debug")
            .join("fake-agent")
            .to_string_lossy()
            .into_owned()
    })
    .clone()
}

fn req(method: &str, params: Value) -> Request {
    Request {
        jsonrpc: "2.0".into(),
        id: 1,
        method: method.into(),
        params,
    }
}

// Aceptación P12 (orquestador, 2026-12-07): puertos por carpeta, de punta a punta por RPC con pasd real y un /bin/sh (expande las variables).
// Spec docs/superpowers/specs/2026-12-05-pas-p12-puertos.md §1, §2, §5 y criterios 4 y 6. No se cambian para que pasen.

async fn project(mgr: &Manager, dir: &Path) -> String {
    Command::new("git")
        .args(["init", "-q"])
        .current_dir(dir)
        .status()
        .unwrap();
    let r = dispatch(
        mgr,
        req(METHOD_PROJECT_ADD, json!({ "path": dir, "name": "p12" })),
    )
    .await;
    let p: ProjectInfo = serde_json::from_value(r.result.expect("project.add")).unwrap();
    p.id
}

async fn create_in(mgr: &Manager, project_id: &str, cwd: &Path) -> String {
    let r = dispatch(
        mgr,
        req(
            METHOD_SESSION_CREATE,
            json!({ "command": ["/bin/sh"], "cwd": cwd, "title": "p12", "project_id": project_id }),
        ),
    )
    .await;
    let created: CreateResult = serde_json::from_value(r.result.expect("session.create")).unwrap();
    dispatch(
        mgr,
        req(
            METHOD_SESSION_WAIT,
            json!({ "id": created.id, "until": "idle", "timeout_ms": 5000 }),
        ),
    )
    .await;
    created.id
}

async fn screen(mgr: &Manager, id: &str) -> String {
    let r = dispatch(mgr, req(METHOD_SESSION_READ, json!({ "id": id }))).await;
    let read: ReadResult = serde_json::from_value(r.result.expect("session.read")).unwrap();
    serde_json::to_string(&read).unwrap()
}

async fn ask(mgr: &Manager, id: &str, cmd: &str, needle: &str) -> bool {
    dispatch(
        mgr,
        req(METHOD_SESSION_SEND, json!({ "id": id, "text": cmd })),
    )
    .await;
    for _ in 0..40 {
        if screen(mgr, id).await.contains(needle) {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    false
}

fn free_port_base(size: u16) -> u16 {
    for base in (40000..=60000).step_by(50) {
        let listeners: Option<Vec<_>> = (0..size)
            .map(|offset| std::net::TcpListener::bind(("127.0.0.1", base + offset)))
            .collect::<Result<_, _>>()
            .ok();
        if listeners.is_some() {
            return base;
        }
    }
    panic!("no se encontró un rango de puertos libre para la prueba");
}

#[tokio::test]
async fn p12_main_folder_gets_block_8000() {
    let dir = tempdir().unwrap();
    let mgr = Manager::new(200);
    let pid = project(&mgr, dir.path()).await;
    let base = free_port_base(10);
    let configured = dispatch(
        &mgr,
        req(
            "ports.set",
            json!({ "project_id": pid, "base": base, "size": 10 }),
        ),
    )
    .await;
    assert!(
        configured.error.is_none(),
        "ports.set: {:?}",
        configured.error
    );
    let id = create_in(&mgr, &pid, dir.path()).await;
    assert!(
        ask(
            &mgr,
            &id,
            "echo puerto=$PAS_PORT segundo=$PAS_PORT_2 rango=$PAS_PORT_RANGE",
            &format!(
                "puerto={base} segundo={} rango={base}-{}",
                base + 1,
                base + 9
            )
        )
        .await,
        "{}",
        screen(&mgr, &id).await
    );
}

#[tokio::test]
async fn p12_changing_base_applies_to_next_session() {
    let dir = tempdir().unwrap();
    let mgr = Manager::new(200);
    let pid = project(&mgr, dir.path()).await;
    let r = dispatch(
        &mgr,
        req(
            "ports.set",
            json!({ "project_id": pid, "base": 41000, "size": 10 }),
        ),
    )
    .await;
    assert!(r.error.is_none(), "ports.set: {:?}", r.error);
    let got = dispatch(&mgr, req("ports.get", json!({ "project_id": pid })))
        .await
        .result
        .expect("ports.get");
    assert_eq!(got["base"], 41000);
    let id = create_in(&mgr, &pid, dir.path()).await;
    assert!(
        ask(
            &mgr,
            &id,
            "echo puerto=$PAS_PORT rango=$PAS_PORT_RANGE",
            "puerto=41000 rango=41000-41009"
        )
        .await,
        "{}",
        screen(&mgr, &id).await
    );
}

#[tokio::test]
async fn p12_busy_port_of_someone_else_is_not_exported() {
    let dir = tempdir().unwrap();
    let mgr = Manager::new(200);
    let pid = project(&mgr, dir.path()).await;
    dispatch(
        &mgr,
        req(
            "ports.set",
            json!({ "project_id": pid, "base": 42000, "size": 10 }),
        ),
    )
    .await;
    let _ajeno = std::net::TcpListener::bind(("127.0.0.1", 42003))
        .expect("puerto de prueba ocupado de antemano");
    let id = create_in(&mgr, &pid, dir.path()).await;
    assert!(
        ask(
            &mgr,
            &id,
            "echo tres=[$PAS_PORT_3] cuatro=[$PAS_PORT_4] cinco=[$PAS_PORT_5]",
            "tres=[42002] cuatro=[] cinco=[42004]"
        )
        .await,
        "{}",
        screen(&mgr, &id).await
    );
}

#[tokio::test]
async fn p12_invalid_base_is_rejected_with_spanish_message() {
    let dir = tempdir().unwrap();
    let mgr = Manager::new(200);
    let pid = project(&mgr, dir.path()).await;
    let r = dispatch(
        &mgr,
        req(
            "ports.set",
            json!({ "project_id": pid, "base": 80, "size": 10 }),
        ),
    )
    .await;
    let msg = r.error.expect("base 80 tiene que fallar").message;
    assert!(msg.contains("entre 1024 y 60000"), "{msg}");
    let got = dispatch(&mgr, req("ports.get", json!({ "project_id": pid })))
        .await
        .result
        .expect("ports.get");
    assert_eq!(got["base"], 8000);
}
