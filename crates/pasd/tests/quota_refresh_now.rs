use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};
use std::time::Duration;

use pas_core::protocol::{
    AccountInfo, AccountQuota, EVENT_QUOTA_CHANGED, METHOD_ACCOUNT_ADD, METHOD_QUOTA_LIST,
    METHOD_QUOTA_REFRESH_NOW, QuotaRefreshNowResult, Request,
};
use pasd::manager::Manager;
use pasd::quota::{AGY_USAGE_TIMEOUT, parse_agy_usage_tsv};
use pasd::rpc::dispatch;
use pasd::store::Store;
use serde_json::{Value, json};
use tempfile::tempdir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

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
) -> (String, Arc<AtomicUsize>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/api/oauth/usage", listener.local_addr().unwrap());
    let hits = Arc::new(AtomicUsize::new(0));
    let hits2 = Arc::clone(&hits);
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                return;
            };
            let mut buf = vec![0u8; 8 * 1024];
            let _ = sock.read(&mut buf).await;
            hits2.fetch_add(1, Ordering::SeqCst);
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
    (url, hits)
}

#[test]
fn parse_agy_usage_tsv_parses_remaining_percentages_and_resets() {
    let sample = "\
Header\tIgnored\t0%\tinvalid
Gemini Models\tWeekly Limit Remaining\t14%\t2026-12-19T23:46:00Z
Gemini Models\tFive Hour Limit Remaining\t92%\t2026-12-13T05:48:00Z
Claude Models\tWeekly Limit Remaining\t50%\t2026-12-19T23:46:00Z
";
    let now = 1_797_120_000i64;
    let q = parse_agy_usage_tsv(sample, now).expect("should parse TSV");
    let five_h = q.five_h.expect("5h window");
    let week = q.week.expect("7d window");
    assert!((five_h.used_percent - 8.0).abs() < 0.01);
    assert!((week.used_percent - 86.0).abs() < 0.01);
    assert_eq!(
        five_h.resets_at,
        chrono::DateTime::parse_from_rfc3339("2026-12-13T05:48:00Z")
            .unwrap()
            .timestamp()
    );
    assert_eq!(
        week.resets_at,
        chrono::DateTime::parse_from_rfc3339("2026-12-19T23:46:00Z")
            .unwrap()
            .timestamp()
    );
    assert_eq!(q.updated_at, now);
    assert!(parse_agy_usage_tsv("empty\tline\n", now).is_none());
    assert_eq!(AGY_USAGE_TIMEOUT, Duration::from_secs(20));
}

#[tokio::test(flavor = "multi_thread")]
async fn refresh_now_runs_agy_usage_with_account_env_and_saves_quota_json() {
    let tmp = tempdir().unwrap();
    let data = tmp.path().join("data");
    let mgr = Manager::with_paths(
        200,
        Store::open(&data.join("pas.db")).unwrap(),
        Some(data.join("accounts")),
        None,
    );
    let home_dir = tmp.path().join("agy-home");
    let agy_dir = home_dir.join(".gemini");
    let acc = add_account(&mgr, "agy", "Predeterminada", &agy_dir).await;

    let marker = tmp.path().join("seen-home.txt");
    let fake_agy = tmp.path().join("fake-agy");
    write_fake_agy_script(
        &fake_agy,
        &format!(
            "if [ \"$1\" != \"usage\" ]; then exit 2; fi
printf '%s' \"$HOME\" > '{}'
printf 'Gemini Models\\tWeekly Limit Remaining\\t25%%\\t2026-12-19T23:46:00Z\\n'
printf 'Gemini Models\\tFive Hour Limit Remaining\\t90%%\\t2026-12-13T05:48:00Z\\n'",
            marker.display()
        ),
    );
    mgr.set_agy_usage_bin(&fake_agy);

    let mut rx = mgr.subscribe_events();
    let resp = dispatch(&mgr, req(METHOD_QUOTA_REFRESH_NOW, json!({}))).await;
    assert!(resp.error.is_none(), "error: {:?}", resp.error);
    let result: QuotaRefreshNowResult = serde_json::from_value(resp.result.unwrap()).unwrap();
    assert!(result.refreshed);
    assert!(result.errors.is_empty());

    let seen_home = fs::read_to_string(&marker).unwrap();
    assert_eq!(
        fs::canonicalize(&seen_home).unwrap(),
        fs::canonicalize(&home_dir).unwrap()
    );

    let item = result
        .quotas
        .iter()
        .find(|q| q.account_id == acc.id)
        .expect("agy quota in result");
    assert!(item.updated_at.is_some());
    let q = item.quota.as_ref().expect("quota");
    assert!((q.five_h.as_ref().unwrap().used_percent - 10.0).abs() < 0.01);
    assert!((q.week.as_ref().unwrap().used_percent - 75.0).abs() < 0.01);
    assert_eq!(item.updated_at, Some(q.updated_at));

    // Persisted in quota.json
    let quota_json: Value =
        serde_json::from_slice(&fs::read(data.join("quota.json")).unwrap()).unwrap();
    assert!(quota_json.get(&acc.id).is_some());

    // Emits quota.changed
    let mut changed = Vec::new();
    while let Ok(ev) = rx.try_recv() {
        if ev.method == EVENT_QUOTA_CHANGED {
            changed.push(ev);
        }
    }
    assert!(!changed.is_empty());

    // quota.list also includes updated_at on AccountQuota
    let list_resp = dispatch(&mgr, req(METHOD_QUOTA_LIST, json!({}))).await;
    let listed: Vec<AccountQuota> = serde_json::from_value(list_resp.result.unwrap()).unwrap();
    assert_eq!(listed[0].updated_at, Some(q.updated_at));
}

#[tokio::test(flavor = "multi_thread")]
async fn refresh_now_isolates_failures_respects_claude_backoff_and_keeps_codex_updated_at() {
    let tmp = tempdir().unwrap();
    let data = tmp.path().join("data");
    let mgr = Manager::with_paths(
        200,
        Store::open(&data.join("pas.db")).unwrap(),
        Some(data.join("accounts")),
        None,
    );

    // Failing agy account (bad HOME missing marker) + working agy account
    let bad_home = tmp.path().join("bad-home");
    let bad_agy = add_account(&mgr, "agy", "Agy Rota", &bad_home.join(".gemini")).await;
    let ok_home = tmp.path().join("ok-home");
    let ok_agy = add_account(&mgr, "agy", "Agy Buena", &ok_home.join(".gemini")).await;

    // Claude account with 429 Retry-After
    let claude_dir = tmp.path().join("claude");
    fs::create_dir_all(&claude_dir).unwrap();
    fs::write(
        claude_dir.join(".credentials.json"),
        json!({ "claudeAiOauth": { "accessToken": "tok-test-123" } }).to_string(),
    )
    .unwrap();
    add_account(&mgr, "claude", "Claude", &claude_dir).await;
    let (claude_url, claude_hits) = mock_claude_server(
        429,
        "retry-after: 3600\r\n",
        json!({ "error": "rate_limited" }),
    )
    .await;
    mgr.set_claude_usage_url(&claude_url);

    // Codex account with existing rollout quota
    let codex_dir = tmp.path().join("codex");
    let day_dir = codex_dir.join("sessions/2026/12/12");
    fs::create_dir_all(&day_dir).unwrap();
    fs::write(
        day_dir.join("rollout-1.jsonl"),
        concat!(
            r#"{"type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":12.0,"window_minutes":300,"resets_at":1797125000},"secondary":{"used_percent":40.0,"window_minutes":10080,"resets_at":1797500000}}}}"#,
            "\n"
        ),
    )
    .unwrap();
    let codex_acc = add_account(&mgr, "codex", "Codex", &codex_dir).await;
    mgr.poll_codex_quotas();
    let codex_before = mgr
        .list_quotas()
        .unwrap()
        .into_iter()
        .find(|q| q.account_id == codex_acc.id)
        .unwrap();
    let codex_updated_before = codex_before.updated_at.expect("codex updated_at");

    let fake_agy = tmp.path().join("fake-agy");
    write_fake_agy_script(
        &fake_agy,
        &format!(
            "if [ \"$HOME\" = '{}' ]; then echo 'fallo simulado' >&2; exit 1; fi
printf 'Gemini Models\\tWeekly Limit Remaining\\t60%%\\t2026-12-19T23:46:00Z\\n'
printf 'Gemini Models\\tFive Hour Limit Remaining\\t85%%\\t2026-12-13T05:48:00Z\\n'",
            fs::canonicalize(&bad_home).unwrap().display()
        ),
    );
    mgr.set_agy_usage_bin(&fake_agy);

    let r1 = dispatch(&mgr, req(METHOD_QUOTA_REFRESH_NOW, json!({}))).await;
    let res1: QuotaRefreshNowResult = serde_json::from_value(r1.result.unwrap()).unwrap();
    assert!(res1.refreshed);
    assert_eq!(res1.errors.len(), 1);
    assert_eq!(res1.errors[0].account_id, bad_agy.id);

    // Good agy succeeded despite bad agy failing
    let ok_q = res1
        .quotas
        .iter()
        .find(|q| q.account_id == ok_agy.id)
        .and_then(|q| q.quota.as_ref())
        .expect("ok agy should still refresh");
    assert!((ok_q.five_h.as_ref().unwrap().used_percent - 15.0).abs() < 0.01);

    // Codex keeps its existing updated_at
    let codex_after = res1
        .quotas
        .iter()
        .find(|q| q.account_id == codex_acc.id)
        .unwrap();
    assert_eq!(codex_after.updated_at, Some(codex_updated_before));

    // Claude hit once and stays blocked by Retry-After after 15.2s cooldown
    assert_eq!(claude_hits.load(Ordering::SeqCst), 1);
    tokio::time::sleep(Duration::from_millis(15_200)).await;
    let _ = dispatch(&mgr, req(METHOD_QUOTA_REFRESH_NOW, json!({}))).await;
    assert_eq!(
        claude_hits.load(Ordering::SeqCst),
        1,
        "Claude must respect Retry-After across refresh_now"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn refresh_now_coalesces_15s_and_handles_timeout() {
    let tmp = tempdir().unwrap();
    let mgr = Manager::with_store(200, Store::open(&tmp.path().join("pas.db")).unwrap());
    let home_dir = tmp.path().join("agy-home");
    add_account(&mgr, "agy", "Agy", &home_dir.join(".gemini")).await;

    let count_file = tmp.path().join("calls.txt");
    let fake_agy = tmp.path().join("fake-agy");
    write_fake_agy_script(
        &fake_agy,
        &format!(
            "echo x >> '{}'
printf 'Gemini Models\\tWeekly Limit Remaining\\t50%%\\t2026-12-19T23:46:00Z\\n'",
            count_file.display()
        ),
    );
    mgr.set_agy_usage_bin(&fake_agy);

    let r1 = dispatch(&mgr, req(METHOD_QUOTA_REFRESH_NOW, json!({}))).await;
    let res1: QuotaRefreshNowResult = serde_json::from_value(r1.result.unwrap()).unwrap();
    assert!(res1.refreshed);

    let r2 = dispatch(&mgr, req(METHOD_QUOTA_REFRESH_NOW, json!({}))).await;
    let res2: QuotaRefreshNowResult = serde_json::from_value(r2.result.unwrap()).unwrap();
    assert!(!res2.refreshed, "second call within 15s must coalesce");
    assert_eq!(fs::read_to_string(&count_file).unwrap().lines().count(), 1);

    // Timeout test with a fresh manager and short test timeout
    let mgr_to = Manager::with_store(200, Store::open(&tmp.path().join("pas2.db")).unwrap());
    let to_home = tmp.path().join("to-home");
    let to_acc = add_account(&mgr_to, "agy", "Slow Agy", &to_home.join(".gemini")).await;
    let slow_agy = tmp.path().join("slow-agy");
    write_fake_agy_script(&slow_agy, "sleep 5");
    mgr_to.set_agy_usage_bin(&slow_agy);
    mgr_to.set_agy_usage_timeout(Duration::from_millis(80));

    let r_to = dispatch(&mgr_to, req(METHOD_QUOTA_REFRESH_NOW, json!({}))).await;
    let res_to: QuotaRefreshNowResult = serde_json::from_value(r_to.result.unwrap()).unwrap();
    assert!(res_to.refreshed);
    assert_eq!(res_to.errors.len(), 1);
    assert_eq!(res_to.errors[0].account_id, to_acc.id);
}
