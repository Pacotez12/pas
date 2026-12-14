#[path = "../../src/quota_exhausted.rs"]
mod quota_exhausted;

use pas_core::protocol::{Quota, QuotaWindow, QuotaWindowKind};
use quota_exhausted::{QuotaOut, detect_data};

#[test]
fn full_window_with_future_reset_is_out() {
    let quota = Quota {
        five_h: Some(QuotaWindow {
            used_percent: 100.0,
            resets_at: 101,
        }),
        week: None,
        updated_at: 90,
    };
    assert_eq!(
        detect_data(Some(&quota), 100),
        Some(QuotaOut {
            window: QuotaWindowKind::FiveH,
            resets_at: Some(101)
        })
    );
}

#[test]
fn past_reset_is_not_out() {
    let quota = Quota {
        five_h: Some(QuotaWindow {
            used_percent: 100.0,
            resets_at: 100,
        }),
        week: None,
        updated_at: 90,
    };
    assert_eq!(detect_data(Some(&quota), 100), None);
}

#[test]
fn no_data_is_none() {
    assert_eq!(detect_data(None, 100), None);
}
