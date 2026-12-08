use pas_core::protocol::{
    AgentKind, Quota, QuotaOut as ProtocolQuotaOut, QuotaOutSource, QuotaWindowKind,
};

#[derive(Debug, PartialEq)]
pub struct QuotaOut {
    pub window: QuotaWindowKind,
    pub resets_at: Option<i64>,
}

pub fn detect_data(quota: Option<&Quota>, now: i64) -> Option<QuotaOut> {
    let quota = quota?;
    [
        (QuotaWindowKind::FiveH, quota.five_h.as_ref()),
        (QuotaWindowKind::Week, quota.week.as_ref()),
    ]
    .into_iter()
    .find_map(|(window, data)| {
        let data = data?;
        (data.used_percent >= 100.0 && data.resets_at > now).then_some(QuotaOut {
            window,
            resets_at: Some(data.resets_at),
        })
    })
}

pub fn detect_message(
    text: &str,
    agent: Option<AgentKind>,
    account_id: Option<String>,
    now: i64,
) -> Option<ProtocolQuotaOut> {
    let lower = text.to_ascii_lowercase();
    if !(lower.contains("usage limit") || lower.contains("rate limit") || lower.contains("quota")) {
        return None;
    }
    let resets_at = if let Some(caps) = regex::Regex::new(r"(?i)(\d{1,2}):(\d{2})\s*(AM|PM)")
        .ok()?
        .captures(text)
    {
        let hour: i64 = caps[1].parse().ok()?;
        let minute: i64 = caps[2].parse().ok()?;
        let hour = match &caps[3].to_ascii_uppercase()[..] {
            "PM" if hour < 12 => hour + 12,
            "AM" if hour == 12 => 0,
            _ => hour,
        };
        Some(now + ((24 * 60 - ((now / 60) % (24 * 60)) + hour * 60 + minute) % (24 * 60)) * 60)
    } else {
        Some(now + 3600)
    };
    Some(ProtocolQuotaOut {
        agent,
        account_id,
        window: QuotaWindowKind::FiveH,
        resets_at,
        source: QuotaOutSource::Message,
    })
}
