use pas_core::protocol::{Quota, QuotaWindow};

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
