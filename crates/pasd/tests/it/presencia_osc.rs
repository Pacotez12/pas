use std::collections::BTreeMap;
use std::time::Duration;

use pas_core::protocol::{AgentKind, CreateParams, Mode, PresenceState};
use pasd::session::Session;

fn params_for(script: &str) -> CreateParams {
    CreateParams {
        command: vec!["sh".into(), "-c".into(), script.into()],
        cwd: std::env::temp_dir(),
        title: Some("prueba presencia".into()),
        env: BTreeMap::new(),
        cols: 120,
        rows: 40,
        project_id: None,
        account_id: None,
        mode: Mode::Terminal,
        worktree: None,
        worktree_id: None,
        parent_id: None,
        auto_close: false,
    }
}

async fn wait_for_presence(session: &Session, expected: PresenceState) {
    for _ in 0..40 {
        if session.info().presence == expected {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!(
        "la presencia no llegó a {expected:?}: {:?}",
        session.info().presence
    );
}

#[tokio::test]
async fn osc_7501_se_parsea_y_no_aparece_en_la_terminal() {
    let session = Session::spawn(
        "osc-presencia".into(),
        params_for("printf '\\033]7501;blocked\\033\\\\'; sleep 1"),
        500,
    )
    .unwrap();

    wait_for_presence(&session, PresenceState::Blocked).await;
    assert!(!session.last_line().unwrap_or_default().contains("7501"));
    session.kill();
}

#[tokio::test]
async fn osc_7501_partido_entre_lecturas_se_reensambla() {
    let session = Session::spawn(
        "osc-presencia-partida".into(),
        params_for("printf '\\033]7501;work'; sleep .1; printf 'ing\\033\\\\'; sleep 1"),
        500,
    )
    .unwrap();

    wait_for_presence(&session, PresenceState::Working).await;
    assert!(!session.last_line().unwrap_or_default().contains("7501"));
    session.kill();
}

#[tokio::test]
async fn precedencia_hook_osc_y_silencio_usa_idle_ms_configurable() {
    let session = Session::spawn("osc-precedencia".into(), params_for("sleep 2"), 100).unwrap();

    session.apply_hook(AgentKind::Claude, "UserPromptSubmit");
    session.apply_osc_presence(PresenceState::Blocked);
    assert_eq!(session.info().presence, PresenceState::Working);

    tokio::time::sleep(Duration::from_millis(150)).await;
    session.apply_osc_presence(PresenceState::Blocked);
    assert_eq!(session.info().presence, PresenceState::Blocked);

    session.kill();
}
