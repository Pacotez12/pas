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
