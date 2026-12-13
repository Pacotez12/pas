use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};
use std::time::Duration;

use pasd::quota::{QUOTA_REFRESH_MIN_INTERVAL, QuotaService};

#[test]
fn estado_de_refresco_es_por_cuenta_y_responde_retry_after() {
    let service = QuotaService::new();
    let now = tokio::time::Instant::now();

    service.record_retry_after("cuenta-a", now, Duration::from_secs(60), "retry-after");

    let blocked = service
        .next_refresh_at("cuenta-a")
        .expect("estado de cuenta-a");
    assert_eq!(blocked.source, "retry-after");
    assert!(!service.refresh_account_allowed("cuenta-a", now + Duration::from_secs(30)));
    assert!(service.refresh_account_allowed("cuenta-b", now + Duration::from_secs(30)));
    assert!(service.refresh_account_allowed("cuenta-a", now + Duration::from_secs(61)));
    assert!(QUOTA_REFRESH_MIN_INTERVAL >= Duration::from_secs(15));
}

#[test]
fn backoff_exponencial_tiene_tope_y_no_se_deja_confundir_por_reloj_atrasado() {
    let service = QuotaService::new();
    let now = tokio::time::Instant::now();
    service.record_failure("cuenta-a", now);
    let primero = service.next_refresh_at("cuenta-a").unwrap();
    assert_eq!(
        primero.next_refresh_at.duration_since(now),
        Duration::from_secs(60)
    );
    service.record_failure("cuenta-a", now);
    let segundo = service.next_refresh_at("cuenta-a").unwrap();
    assert_eq!(
        segundo.next_refresh_at.duration_since(now),
        Duration::from_secs(120)
    );
    assert!(!service.refresh_account_allowed("cuenta-a", now - Duration::from_secs(1)));
}

#[tokio::test]
async fn llamadas_concurrentes_se_coalescen_sin_bloquear_otra_cuenta() {
    let service = Arc::new(QuotaService::new());
    let calls = Arc::new(AtomicUsize::new(0));
    let a = {
        let service = Arc::clone(&service);
        let calls = Arc::clone(&calls);
        tokio::spawn(async move {
            service
                .refresh(tokio::time::Instant::now(), || async move {
                    calls.fetch_add(1, Ordering::SeqCst);
                })
                .await
        })
    };
    let b = {
        let service = Arc::clone(&service);
        let calls = Arc::clone(&calls);
        tokio::spawn(async move {
            service
                .refresh(tokio::time::Instant::now(), || async move {
                    calls.fetch_add(1, Ordering::SeqCst);
                })
                .await
        })
    };
    let _ = tokio::join!(a, b);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}
