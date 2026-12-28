//! Reporte del usuario 2026-12-08: una sesión de terminal de Claude dice "Trabajando" aunque no hace nada.
//! Causa: con hooks activos, cualquier salida de la terminal (repintado del TUI, línea de estado que se
//! actualiza sola) pasaba la sesión de Terminó a Trabajando, y como con hooks el detector por silencio se
//! apaga, quedaba así hasta el próximo Stop. Contrato: cuando el agente tiene hooks, los hooks mandan;
//! la salida de la terminal no cambia el estado.
use std::collections::BTreeMap;
use std::time::Duration;

use pas_core::protocol::{AgentKind, CreateParams, SessionState};
use pasd::session::Session;

fn params_for(cmd: Vec<String>) -> CreateParams {
    CreateParams {
        command: cmd,
        cwd: std::env::temp_dir(),
        title: Some("test".into()),
        env: BTreeMap::new(),
        cols: 120,
        rows: 40,
        project_id: None,
        account_id: None,
        mode: pas_core::protocol::Mode::Terminal,
        worktree: None,
        worktree_id: None,
        parent_id: None,
        auto_close: false,
    }
}

#[tokio::test]
async fn con_hooks_la_salida_de_la_terminal_no_vuelve_a_trabajando() {
    // Simula el TUI de Claude en reposo: repinta la línea de estado cada 200 ms.
    let s = Session::spawn(
        "s-hooks-mandan".into(),
        params_for(vec![
            "sh".into(),
            "-c".into(),
            "i=0; while [ $i -lt 30 ]; do printf '\\r84 %% · 5h  %s' $i; i=$((i+1)); sleep 0.2; done".into(),
        ]),
        200,
    )
    .unwrap();
    tokio::time::sleep(Duration::from_millis(150)).await;

    s.apply_hook(AgentKind::Claude, "UserPromptSubmit");
    assert_eq!(s.info().state, SessionState::Running);
    s.apply_hook(AgentKind::Claude, "Stop");
    assert_eq!(s.info().state, SessionState::Idle);

    // Varios repintados después, sigue en Terminó.
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert_eq!(
        s.info().state,
        SessionState::Idle,
        "la salida de la terminal no debe pasar a Trabajando cuando hay hooks"
    );

    // Y el próximo prompt sí la pasa a Trabajando.
    s.apply_hook(AgentKind::Claude, "UserPromptSubmit");
    assert_eq!(s.info().state, SessionState::Running);
    s.kill();
}
