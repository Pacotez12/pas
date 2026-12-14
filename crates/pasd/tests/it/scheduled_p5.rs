#[path = "../../src/scheduled.rs"]
mod scheduled;
use scheduled::{Decision, SessionStatus, decide};

#[test]
fn fires_when_idle() {
    assert_eq!(decide(100, 100, false, SessionStatus::Idle), Decision::Send);
}
#[test]
fn waits_while_running_then_fires() {
    assert_eq!(
        decide(100, 101, false, SessionStatus::Running),
        Decision::Wait
    );
    assert_eq!(decide(100, 102, false, SessionStatus::Idle), Decision::Send);
}
#[test]
fn running_30_min_becomes_missed_with_reason() {
    assert_eq!(
        decide(100, 1900, false, SessionStatus::Running),
        Decision::Missed("El agente siguió trabajando 30 min; no lo mandé.")
    );
}
#[test]
fn closed_session_missed() {
    assert_eq!(
        decide(100, 101, false, SessionStatus::Closed),
        Decision::Missed("La sesión estaba cerrada.")
    );
}
#[test]
fn overdue_on_startup_missed_never_sent() {
    assert_ne!(decide(100, 101, true, SessionStatus::Idle), Decision::Send);
    assert!(matches!(
        decide(100, 101, true, SessionStatus::Idle),
        Decision::Missed(_)
    ));
}

#[test]
fn clock_jump_forward_marks_missed_not_burst() {
    assert!(scheduled::clock_jump_forward(100, 3700, 15));
    assert!(!scheduled::clock_jump_forward(100, 115, 15));
    assert!(!scheduled::clock_jump_forward(100, 90, 15));
}
