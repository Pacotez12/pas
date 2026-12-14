// Aceptación 2026-12-07 (bug): en una sesión de terminal con Claude Code no se puede subir con la rueda del mouse.
// Escrita por el orquestador; no se cambia para que pase.
//
// Causa: Claude Code dibuja en la pantalla alternativa y pide los eventos de la rueda (modos de mouse 1000/1002/1006).
// La copia que manda pasd (session.snapshot, la que pinta la GUI al conectar o al cambiar de tamaño) trae el contenido
// pero no esos modos, así xterm.js cree que está en la pantalla normal sin mouse: la rueda no le llega a Claude.
//
// Contrato:
//  - Si el programa está en la pantalla alternativa, el snapshot entra a ella (ESC[?1049h) antes de pintar.
//  - El snapshot repite los modos de entrada activos (mouse, codificación SGR 1006, bracketed paste, cursor de aplicación):
//    al procesarlo en un vt100 nuevo, ese parser queda con los mismos modos que la sesión.
//  - En la pantalla normal no se agrega ESC[?1049h.
use std::num::NonZeroU16;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use pas_core::client::Client;
use pas_core::protocol::{
    CreateResult, IdParams, METHOD_SESSION_CREATE, METHOD_SESSION_SNAPSHOT, SnapshotResult,
};
use pasd::manager::Manager;
use pasd::server::{bind, serve};
use serde_json::json;
use tempfile::tempdir;

async fn snapshot_of(script: &str) -> Vec<u8> {
    let dir = tempdir().unwrap();
    let sock = dir.path().join("pas").join("pasd.sock");
    let listener = bind(&sock).unwrap();
    let mgr = Manager::new(200);
    let server = tokio::spawn(serve(listener, mgr.clone()));
    let mut client = Client::connect(&sock).await.unwrap();
    let created: CreateResult = client
        .call(
            METHOD_SESSION_CREATE,
            json!({ "command": ["sh", "-c", script], "cwd": std::env::temp_dir(), "title": "modos", "cols": 80, "rows": 24 }),
        )
        .await
        .unwrap();
    let mut bytes = Vec::new();
    for _ in 0..50 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let snap: SnapshotResult = client
            .call(
                METHOD_SESSION_SNAPSHOT,
                IdParams {
                    id: created.id.clone(),
                },
            )
            .await
            .unwrap();
        bytes = STANDARD.decode(&snap.data_b64).unwrap();
        if String::from_utf8_lossy(&bytes).contains("LISTO") {
            break;
        }
    }
    mgr.kill_all();
    server.abort();
    bytes
}

fn parse(bytes: &[u8]) -> vt100::Parser {
    let mut p = vt100::Parser::new(
        NonZeroU16::new(24).unwrap(),
        NonZeroU16::new(80).unwrap(),
        1000,
    );
    p.process(bytes);
    p
}

#[tokio::test(flavor = "multi_thread")]
async fn snapshot_conserva_pantalla_alternativa_y_mouse() {
    let bytes = snapshot_of(r#"printf 'linea vieja\n'; printf '\033[?1049h\033[?1002h\033[?1006h\033[?2004h\033[?1hPANTALLA-ALT LISTO'; exec sleep 60"#).await;
    let text = String::from_utf8_lossy(&bytes);
    assert!(
        text.contains("LISTO"),
        "la sesión no llegó a pintar: {text:?}"
    );
    let p = parse(&bytes);
    let s = p.screen();
    assert!(
        s.alternate_screen(),
        "el snapshot no entra a la pantalla alternativa"
    );
    assert_eq!(
        s.mouse_protocol_mode(),
        vt100::MouseProtocolMode::ButtonMotion,
        "falta el modo de mouse"
    );
    assert_eq!(
        s.mouse_protocol_encoding(),
        vt100::MouseProtocolEncoding::Sgr,
        "falta la codificación SGR (1006)"
    );
    assert!(s.bracketed_paste(), "falta bracketed paste");
    assert!(s.application_cursor(), "falta cursor de aplicación");
    assert!(
        s.contents().contains("PANTALLA-ALT"),
        "no se pintó el contenido de la pantalla alternativa"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn snapshot_en_pantalla_normal_no_entra_a_la_alternativa() {
    let bytes = snapshot_of(r#"printf 'hola\nLISTO\n'; exec sleep 60"#).await;
    let text = String::from_utf8_lossy(&bytes);
    assert!(
        !text.contains("\x1b[?1049h"),
        "no debe entrar a la pantalla alternativa"
    );
    let p = parse(&bytes);
    assert!(!p.screen().alternate_screen());
    assert_eq!(
        p.screen().mouse_protocol_mode(),
        vt100::MouseProtocolMode::None
    );
}
