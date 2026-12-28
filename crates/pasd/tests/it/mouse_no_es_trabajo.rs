//! Reporte del usuario 2026-12-08: cada vez que mueve el mouse dentro de una sesión de terminal aparece
//! el círculo de "Trabajando". Causa: xterm manda los reportes de mouse y de foco como entrada, pasd
//! pasaba la sesión a Trabajando por cualquier entrada, y el TUI redibujaba (salida = trabajo).
//! Contrato: los reportes de mouse (SGR y X10) y de foco no cambian el estado, ni la salida que llega
//! justo después. Escribir de verdad sí la pasa a Trabajando.
use std::collections::BTreeMap;
use std::time::Duration;

use pas_core::protocol::{CreateParams, SessionState};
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

async fn esperar_idle(s: &Session) {
    for _ in 0..60 {
        if s.info().state == SessionState::Idle {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("la sesión nunca quedó en Terminó: {:?}", s.info().state);
}

#[tokio::test]
async fn mover_el_mouse_no_pasa_a_trabajando() {
    // `cat` con eco de la tty: toda entrada vuelve como salida, como un TUI que redibuja.
    let s = Session::spawn("s-mouse".into(), params_for(vec!["cat".into()]), 200).unwrap();
    esperar_idle(&s).await;

    for seq in [
        &b"\x1b[<35;10;5M"[..],
        b"\x1b[<35;11;5M\x1b[<35;12;6M",
        b"\x1b[<0;12;6m",
        b"\x1b[M#!!",
        b"\x1b[I",
        b"\x1b[O",
    ] {
        s.input(seq).unwrap();
        tokio::time::sleep(Duration::from_millis(120)).await;
        assert_eq!(
            s.info().state,
            SessionState::Idle,
            "la entrada {seq:?} no es trabajo"
        );
    }

    s.input(b"hola\r").unwrap();
    assert_eq!(
        s.info().state,
        SessionState::Running,
        "escribir sí es trabajo"
    );
    s.kill();
}
