use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use pas_core::protocol::{
    AccountInfo, CreateResult, EVENT_SCHEDULED_CHANGED, METHOD_ACCOUNT_ADD, METHOD_QUOTA_REPORT,
    METHOD_SESSION_CREATE, METHOD_SESSION_KILL, METHOD_SESSION_WAIT, Quota, QuotaWindow, Request,
};
use pasd::config::Config;
use pasd::manager::Manager;
use pasd::notify::NoopNotifier;
use pasd::rpc::dispatch;
use pasd::store::Store;
use serde_json::{Value, json};
use tempfile::tempdir;

fn workspace_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .to_path_buf()
}

fn target_debug_dir() -> PathBuf {
    std::env::var_os("CARGO_TARGET_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| workspace_root().join("target"))
        .join("debug")
}

fn fake_acp_agent_bin() -> String {
    static BIN: OnceLock<String> = OnceLock::new();
    BIN.get_or_init(|| {
        let status = Command::new("cargo")
            .args(["build", "-p", "fake-acp-agent", "--quiet"])
            .current_dir(workspace_root())
            .status()
            .expect("no se pudo compilar fake-acp-agent");
        assert!(status.success(), "falló cargo build -p fake-acp-agent");
        target_debug_dir()
            .join("fake-acp-agent")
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

fn isolated_manager(data_dir: &std::path::Path) -> Arc<Manager> {
    let store = Store::open_in_memory().unwrap();
    Manager::with_config(
        150,
        store,
        Some(data_dir.join("accounts")),
        None,
        Config::default(),
        Arc::new(NoopNotifier),
    )
}

async fn setup_chat_session_with_account(
    mgr: &Manager,
    dir: &std::path::Path,
    account_name: &str,
) -> (AccountInfo, String) {
    let acc_dir = dir.join(account_name);
    std::fs::create_dir_all(&acc_dir).unwrap();
    let acc_resp = dispatch(
        mgr,
        req(
            METHOD_ACCOUNT_ADD,
            json!({ "agent": "claude", "name": account_name, "config_dir": acc_dir }),
        ),
    )
    .await;
    assert!(acc_resp.error.is_none(), "{:?}", acc_resp.error);
    let account: AccountInfo = serde_json::from_value(acc_resp.result.unwrap()).unwrap();

    let script = json!([{ "type": "text", "chunks": ["reanudado ok"] }]).to_string();
    let created_res = dispatch(
        mgr,
        req(
            METHOD_SESSION_CREATE,
            json!({
                "mode": "chat",
                "command": [fake_acp_agent_bin()],
                "cwd": dir,
                "account_id": account.id,
                "title": "chat-cuota",
                "env": { "FAKE_ACP_SCRIPT": script },
            }),
        ),
    )
    .await;
    assert!(created_res.error.is_none(), "{:?}", created_res.error);
    let created: CreateResult = serde_json::from_value(created_res.result.unwrap()).unwrap();

    let wait_res = dispatch(
        mgr,
        req(
            METHOD_SESSION_WAIT,
            json!({ "id": created.id, "until": "idle", "timeout_ms": 5000 }),
        ),
    )
    .await;
    assert!(wait_res.error.is_none(), "{:?}", wait_res.error);
    (account, created.id)
}

#[test]
fn segunda_expiracion_no_reintenta_si_la_cuota_sigue_agotada() {
    let quota = Quota {
        five_h: Some(QuotaWindow {
            used_percent: 100.0,
            resets_at: 2_000,
        }),
        week: None,
        updated_at: 1_000,
    };
    let trigger = r#"{"quota_reset":{"ts":1000,"account_id":"cuenta-a"}}"#;
    assert!(pasd::scheduled::quota_reset_still_exhausted(
        trigger,
        Some(&quota),
        1_001
    ));
}

#[test]
fn al_llegar_el_reset_con_cuota_disponible_no_se_considera_agotada() {
    let quota = Quota {
        five_h: Some(QuotaWindow {
            used_percent: 100.0,
            resets_at: 1_000,
        }),
        week: None,
        updated_at: 1_000,
    };
    let trigger = r#"{"quota_reset":{"ts":1000,"account_id":"cuenta-a"}}"#;
    assert!(!pasd::scheduled::quota_reset_still_exhausted(
        trigger,
        Some(&quota),
        1_001
    ));
}

#[test]
fn segunda_expiracion_en_ventana_semanal_bloquea_aunque_five_h_haya_vuelto() {
    let quota = Quota {
        five_h: Some(QuotaWindow {
            used_percent: 0.0,
            resets_at: 1_000,
        }),
        week: Some(QuotaWindow {
            used_percent: 100.0,
            resets_at: 5_000,
        }),
        updated_at: 1_001,
    };
    let trigger = r#"{"quota_reset":{"ts":1000,"account_id":"cuenta-a"}}"#;
    assert!(pasd::scheduled::quota_reset_still_exhausted(
        trigger,
        Some(&quota),
        1_001
    ));
}

#[tokio::test(flavor = "multi_thread")]
async fn flujo_completo_cuando_vuelva_la_cuota_marca_missed_en_segunda_expiracion_y_envia_si_vuelve()
 {
    let dir_missed = tempdir().unwrap();
    let mgr_missed = isolated_manager(dir_missed.path());
    let (acc_missed, sid_missed) =
        setup_chat_session_with_account(&mgr_missed, dir_missed.path(), "acc-missed").await;

    let dir_sent = tempdir().unwrap();
    let mgr_sent = isolated_manager(dir_sent.path());
    let (acc_sent, sid_sent) =
        setup_chat_session_with_account(&mgr_sent, dir_sent.path(), "acc-sent").await;

    let now = pasd::quota::now_unix_secs();
    let first_reset = now + 2;
    let second_reset = now + 3600;

    // 1. Reportar cuota agotada con primera expiración en +2 s para ambas cuentas.
    for (mgr, acc_id) in [(&mgr_missed, &acc_missed.id), (&mgr_sent, &acc_sent.id)] {
        let rep = dispatch(
            mgr,
            req(
                METHOD_QUOTA_REPORT,
                json!({
                    "agent": "claude",
                    "account_id": acc_id,
                    "payload": {
                        "rate_limits": {
                            "five_hour": { "used_percentage": 100.0, "resets_at": first_reset }
                        }
                    }
                }),
            ),
        )
        .await;
        assert!(rep.error.is_none(), "{:?}", rep.error);
    }

    let sched_missed = dispatch(
        &mgr_missed,
        req(
            "scheduled.create",
            json!({
                "session_id": sid_missed,
                "text": "no deberia enviarse si sigue agotada",
                "trigger": { "quota_reset": { "ts": first_reset, "account_id": acc_missed.id } }
            }),
        ),
    )
    .await;
    assert!(sched_missed.error.is_none(), "{:?}", sched_missed.error);
    let id_missed = sched_missed.result.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();

    let sched_sent = dispatch(
        &mgr_sent,
        req(
            "scheduled.create",
            json!({
                "session_id": sid_sent,
                "text": "continuar cuando vuelve la cuota",
                "trigger": { "quota_reset": { "ts": first_reset, "account_id": acc_sent.id } }
            }),
        ),
    )
    .await;
    assert!(sched_sent.error.is_none(), "{:?}", sched_sent.error);
    let id_sent = sched_sent.result.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Suscribir después de scheduled.create para esperar el scheduled.changed de process_scheduled().
    let rx_missed = mgr_missed.subscribe_events();
    let rx_sent = mgr_sent.subscribe_events();

    // 2. Para la primera cuenta, antes de que dispare el loop, aparece una segunda expiración
    //    (resets_at = +3600 s) con la cuota aún al 100 %.
    //    Para la segunda cuenta, la cuota vuelve (used_percentage = 12.0).
    let rep_second = dispatch(
        &mgr_missed,
        req(
            METHOD_QUOTA_REPORT,
            json!({
                "agent": "claude",
                "account_id": acc_missed.id,
                "payload": {
                    "rate_limits": {
                        "five_hour": { "used_percentage": 100.0, "resets_at": second_reset }
                    }
                }
            }),
        ),
    )
    .await;
    assert!(rep_second.error.is_none(), "{:?}", rep_second.error);

    let rep_recovered = dispatch(
        &mgr_sent,
        req(
            METHOD_QUOTA_REPORT,
            json!({
                "agent": "claude",
                "account_id": acc_sent.id,
                "payload": {
                    "rate_limits": {
                        "five_hour": { "used_percentage": 12.0, "resets_at": second_reset }
                    }
                }
            }),
        ),
    )
    .await;
    assert!(rep_recovered.error.is_none(), "{:?}", rep_recovered.error);

    // 3. Esperar al tick de 15 s de spawn_scheduled_loop y confirmar ambos desenlaces reales.
    let wait_until_changed =
        |mut rx: tokio::sync::broadcast::Receiver<pas_core::protocol::Notification>,
         target_id: String| async move {
            let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
            while tokio::time::Instant::now() < deadline {
                match tokio::time::timeout(Duration::from_millis(500), rx.recv()).await {
                    Ok(Ok(ev))
                        if ev.method == EVENT_SCHEDULED_CHANGED && ev.params["id"] == target_id =>
                    {
                        return true;
                    }
                    Ok(Ok(_)) => continue,
                    Err(_) => continue,
                    Ok(Err(_)) => break,
                }
            }
            false
        };

    let (got_missed, got_sent) = tokio::join!(
        wait_until_changed(rx_missed, id_missed.clone()),
        wait_until_changed(rx_sent, id_sent.clone()),
    );
    assert!(got_missed, "no llegó scheduled.changed para missed");
    assert!(got_sent, "no llegó scheduled.changed para sent");

    let list_missed = dispatch(
        &mgr_missed,
        req("scheduled.list", json!({ "session_id": sid_missed })),
    )
    .await;
    let items_missed = list_missed.result.unwrap();
    assert_eq!(items_missed[0]["state"], "missed");
    assert_eq!(
        items_missed[0]["reason"],
        "La cuota sigue agotada. Revisá el agente y reprogramá el mensaje."
    );
    let hist_missed = dispatch(
        &mgr_missed,
        req("chat.history", json!({ "id": sid_missed })),
    )
    .await;
    assert!(
        hist_missed.result.unwrap().as_array().unwrap().is_empty(),
        "no debe enviar el mensaje si la cuota sigue agotada"
    );

    let list_sent = dispatch(
        &mgr_sent,
        req("scheduled.list", json!({ "session_id": sid_sent })),
    )
    .await;
    let items_sent = list_sent.result.unwrap();
    assert_eq!(items_sent[0]["state"], "sent");
    let hist_sent = dispatch(&mgr_sent, req("chat.history", json!({ "id": sid_sent }))).await;
    let hist_arr = hist_sent.result.unwrap().as_array().unwrap().clone();
    assert!(
        hist_arr
            .iter()
            .any(|ev| ev["text"] == "continuar cuando vuelve la cuota"),
        "debe enviar el mensaje al volver la cuota: {hist_arr:?}"
    );

    let _ = dispatch(
        &mgr_missed,
        req(METHOD_SESSION_KILL, json!({ "id": sid_missed })),
    )
    .await;
    let _ = dispatch(
        &mgr_sent,
        req(METHOD_SESSION_KILL, json!({ "id": sid_sent })),
    )
    .await;
}
