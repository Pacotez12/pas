#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionStatus {
    Idle,
    Running,
    Closed,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Wait,
    Send,
    Missed(&'static str),
}
pub fn decide(due_at: i64, now: i64, startup: bool, status: SessionStatus) -> Decision {
    if now < due_at {
        return Decision::Wait;
    }
    if startup {
        return Decision::Missed("pas estaba cerrado");
    }
    match status {
        SessionStatus::Closed => Decision::Missed("La sesión estaba cerrada."),
        SessionStatus::Running if now.saturating_sub(due_at) >= 1800 => {
            Decision::Missed("El agente siguió trabajando 30 min; no lo mandé.")
        }
        SessionStatus::Running => Decision::Wait,
        SessionStatus::Idle => Decision::Send,
    }
}
pub fn clock_jump_forward(previous_wall: i64, wall: i64, elapsed: i64) -> bool {
    wall.saturating_sub(previous_wall) > elapsed.max(0).saturating_add(15)
}

pub fn quota_reset_still_exhausted(
    trigger_json: &str,
    quota: Option<&pas_core::protocol::Quota>,
    now: i64,
) -> bool {
    let Ok(trigger) = serde_json::from_str::<serde_json::Value>(trigger_json) else {
        return false;
    };
    if trigger.get("quota_reset").is_none() {
        return false;
    }
    let Some(quota) = quota else { return false };
    [quota.five_h.as_ref(), quota.week.as_ref()]
        .into_iter()
        .flatten()
        .any(|window| window.used_percent >= 100.0 && window.resets_at > now)
}
