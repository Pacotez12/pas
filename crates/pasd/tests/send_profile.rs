use pas_core::protocol::AgentKind;
use pasd::send_profile::{Bracketed, OscColorFilter, profile_for, wrap_paste};

#[test]
fn multiline_profiles_and_inner_marker() {
    assert_eq!(
        profile_for(Some(AgentKind::Agy))
            .settle_per_line
            .as_millis(),
        45
    );
    assert_eq!(
        profile_for(Some(AgentKind::Codex))
            .enter_retry
            .unwrap()
            .as_millis(),
        1200
    );
    let bytes = wrap_paste("a\x1b[201~b", true);
    assert_eq!(bytes, b"\x1b[200~a\x1b[201\x1b~b\x1b[201~");
    assert_eq!(profile_for(None).bracketed, Bracketed::IfEnabled);
}

#[test]
fn osc_color_filter_reassembles_bel_and_st() {
    let mut filter = OscColorFilter::default();
    assert_eq!(filter.push(b"ok\x1b]11;rgb:1/2"), b"ok");
    assert_eq!(filter.push(b"/3\x07yes"), b"yes");
    assert_eq!(filter.push(b"\x1b]10;x\x1b\\z"), b"z");
}
