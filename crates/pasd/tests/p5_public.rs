use pasd::quota_exhausted::detect_data;
#[test]
fn quota_detector_is_available_to_daemon() {
    assert_eq!(detect_data(None, 0), None);
}
