use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::{Arc, Mutex};

use pas_core::protocol::{
    AccountInfo, AccountQuotaRefreshState, METHOD_ACCOUNT_ADD, METHOD_QUOTA_REFRESH,
    METHOD_QUOTA_REFRESH_NOW, METHOD_QUOTA_REFRESH_STATE, METHOD_QUOTA_REPORT, Request,
};
use pasd::manager::Manager;
use pasd::recurring::Clock;
use pasd::rpc::dispatch;
use pasd::store::Store;
use serde_json::{Value, json};
use tempfile::tempdir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

struct FixedClock(i64);

impl Clock for FixedClock {
    fn now_unix(&self) -> i64 {
        self.0
    }
}

fn req(method: &str, params: Value) -> Request {
    Request {
        jsonrpc: "2.0".into(),
        id: 1,
        method: method.into(),
        params,
    }
}

async fn add_account(mgr: &Manager, agent: &str, name: &str, dir: &Path) -> AccountInfo {
    fs::create_dir_all(dir).unwrap();
    let resp = dispatch(
        mgr,
        req(
            METHOD_ACCOUNT_ADD,
            json!({ "agent": agent, "name": name, "config_dir": dir }),
        ),
    )
    .await;
    assert!(resp.error.is_none(), "account.add failed: {:?}", resp.error);
    serde_json::from_value(resp.result.unwrap()).unwrap()
}

fn write_fake_agy_script(path: &Path, body: &str) {
    fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

async fn mock_claude_server(
    status: u16,
    extra: &'static str,
    body: Value,
) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/api/oauth/usage", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let seen2 = Arc::clone(&seen);
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                return;
            };
            let mut buf = vec![0u8; 8 * 1024];
            let n = sock.read(&mut buf).await.unwrap_or(0);
            seen2
                .lock()
                .unwrap()
                .push(String::from_utf8_lossy(&buf[..n]).to_string());
            let b = body.to_string();
            let reason = if status == 200 {
                "OK"
            } else {
                "Too Many Requests"
            };
            let resp = format!(
                "HTTP/1.1 {status} {reason}\r\ncontent-type: application/json\r\ncontent-length: {}\r\n{extra}connection: close\r\n\r\n{b}",
                b.len()
            );
            let _ = sock.write_all(resp.as_bytes()).await;
            let _ = sock.shutdown().await;
        }
    });
    (url, seen)
}

async fn get_refresh_states(mgr: &Manager, params: Value) -> Vec<AccountQuotaRefreshState> {
    let resp = dispatch(mgr, req(METHOD_QUOTA_REFRESH_STATE, params)).await;
    assert!(
        resp.error.is_none(),
        "quota.refresh_state failed: {:?}",
        resp.error
    );
    serde_json::from_value(resp.result.unwrap()).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn quota_refresh_state_reports_retry_after_wait_and_non_waiting_providers() {
    let tmp = tempdir().unwrap();
    let data = tmp.path().join("data");
    let now_unix = 1_797_120_000i64;
    let mgr = Manager::with_clock(
        200,
        Store::open(&data.join("pas.db")).unwrap(),
        Some(data.join("accounts")),
        Arc::new(FixedClock(now_unix)),
    );

    // 1. Claude con 429 Retry-After: 120
    let claude_dir = tmp.path().join("claude");
    fs::create_dir_all(&claude_dir).unwrap();
    fs::write(
        claude_dir.join(".credentials.json"),
        json!({ "claudeAiOauth": { "accessToken": "tok-test-neutral" } }).to_string(),
    )
    .unwrap();
    let claude_acc = add_account(&mgr, "claude", "Personal", &claude_dir).await;
    let (claude_url, _) = mock_claude_server(
        429,
        "retry-after: 120\r\n",
        json!({ "error": "rate_limited" }),
    )
    .await;
    mgr.set_claude_usage_url(&claude_url);

    // 2. Codex con rollout válido
    let codex_dir = tmp.path().join("codex");
    let day_dir = codex_dir.join("sessions/2026/12/13");
    fs::create_dir_all(&day_dir).unwrap();
    fs::write(
        day_dir.join("rollout-1.jsonl"),
        concat!(
            r#"{"type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":18.0,"window_minutes":300,"resets_at":1797125000},"secondary":{"used_percent":30.0,"window_minutes":10080,"resets_at":1797500000}}}}"#,
            "\n"
        ),
    )
    .unwrap();
    let codex_acc = add_account(&mgr, "codex", "Trabajo", &codex_dir).await;

    // 3. Agy exitoso
    let agy_home = tmp.path().join("agy-home");
    let agy_acc = add_account(&mgr, "agy", "Predeterminada", &agy_home.join(".gemini")).await;
    let fake_agy = tmp.path().join("fake-agy");
    write_fake_agy_script(
        &fake_agy,
        "printf 'Gemini Models\\tWeekly Limit Remaining\\t65%%\\t2026-12-19T23:46:00Z\\n'\n",
    );
    mgr.set_agy_usage_bin(&fake_agy);

    // Refrescar codex (quota.refresh) y claude+agy (quota.refresh_now)
    let _ = dispatch(&mgr, req(METHOD_QUOTA_REFRESH, json!({}))).await;
    let _ = dispatch(&mgr, req(METHOD_QUOTA_REFRESH_NOW, json!({}))).await;

    let states = get_refresh_states(&mgr, json!({})).await;
    assert_eq!(states.len(), 3);

    let claude_state = states
        .iter()
        .find(|s| s.account_id == claude_acc.id)
        .expect("claude state");
    assert!(claude_state.waiting, "claude debe quedar en espera por 429");
    assert_eq!(claude_state.next_refresh_at, Some(now_unix + 120));
    let claude_err = claude_state
        .last_error
        .as_deref()
        .expect("claude debe tener error legible");
    assert!(
        !claude_err.is_empty(),
        "el error de claude debe explicar qué pasó y qué hacer"
    );

    let codex_state = states
        .iter()
        .find(|s| s.account_id == codex_acc.id)
        .expect("codex state");
    assert!(!codex_state.waiting, "codex no está en espera");
    assert_eq!(codex_state.source.as_deref(), Some("rollout"));
    assert_eq!(codex_state.last_error, None);
    assert!(codex_state.next_refresh_at.is_some());

    let agy_state = states
        .iter()
        .find(|s| s.account_id == agy_acc.id)
        .expect("agy state");
    assert!(!agy_state.waiting, "agy exitoso no está en espera");
    assert_eq!(agy_state.source.as_deref(), Some("manual"));
    assert_eq!(agy_state.last_error, None);

    // Filtro por account_id
    let filtered = get_refresh_states(&mgr, json!({ "account_id": claude_acc.id })).await;
    assert_eq!(filtered, vec![claude_state.clone()]);
}

#[tokio::test(flavor = "multi_thread")]
async fn quota_refresh_state_tracks_oauth_statusline_and_agy_failure_backoff() {
    let tmp = tempdir().unwrap();
    let data = tmp.path().join("data");
    let now_unix = 1_797_120_000i64;
    let mgr = Manager::with_clock(
        200,
        Store::open(&data.join("pas.db")).unwrap(),
        Some(data.join("accounts")),
        Arc::new(FixedClock(now_unix)),
    );

    // Claude exitoso vía OAuth y luego reporte por statusline
    let claude_dir = tmp.path().join("claude");
    fs::create_dir_all(&claude_dir).unwrap();
    fs::write(
        claude_dir.join(".credentials.json"),
        json!({ "claudeAiOauth": { "accessToken": "tok-test-neutral" } }).to_string(),
    )
    .unwrap();
    let claude_acc = add_account(&mgr, "claude", "Personal", &claude_dir).await;
    let (claude_url, _) = mock_claude_server(
        200,
        "",
        json!({
            "five_hour": { "utilization": 22.0, "resets_at": 1_797_125_000 },
            "seven_day": { "utilization": 45.0, "resets_at": 1_797_500_000 }
        }),
    )
    .await;
    mgr.set_claude_usage_url(&claude_url);

    // Agy que falla
    let agy_home = tmp.path().join("agy-bad");
    let agy_acc = add_account(&mgr, "agy", "Predeterminada", &agy_home.join(".gemini")).await;
    let bad_agy = tmp.path().join("bad-agy");
    write_fake_agy_script(&bad_agy, "echo 'sesión vencida' >&2\nexit 1");
    mgr.set_agy_usage_bin(&bad_agy);

    let _ = dispatch(&mgr, req(METHOD_QUOTA_REFRESH_NOW, json!({}))).await;

    let states = get_refresh_states(&mgr, json!({})).await;
    let claude_oauth = states
        .iter()
        .find(|s| s.account_id == claude_acc.id)
        .unwrap();
    assert!(!claude_oauth.waiting);
    assert_eq!(claude_oauth.source.as_deref(), Some("oauth"));
    assert_eq!(claude_oauth.last_error, None);
    assert!(claude_oauth.next_refresh_at.is_some());

    let agy_err = states.iter().find(|s| s.account_id == agy_acc.id).unwrap();
    assert!(agy_err.waiting, "agy con fallo entra en backoff");
    assert_eq!(agy_err.next_refresh_at, Some(now_unix + 60));
    assert!(
        agy_err
            .last_error
            .as_deref()
            .is_some_and(|m| m.contains("agy usage") && m.contains("Probá"))
    );

    // Statusline actualiza el origen del último dato
    let report_resp = dispatch(
        &mgr,
        req(
            METHOD_QUOTA_REPORT,
            json!({
                "agent": "claude",
                "account_id": claude_acc.id,
                "payload": {
                    "rate_limits": {
                        "five_hour": { "used_percentage": 25.0, "resets_at": 1_797_125_000 }
                    }
                }
            }),
        ),
    )
    .await;
    assert!(report_resp.error.is_none());

    let after_report = get_refresh_states(&mgr, json!({ "account_id": claude_acc.id })).await;
    assert_eq!(after_report[0].source.as_deref(), Some("statusline"));
    assert!(!after_report[0].waiting);
}
