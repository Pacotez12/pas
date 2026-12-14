// Aceptación 2026-12-07: sesiones que sobreviven a un reinicio de pasd
// (spec docs/superpowers/specs/2026-12-07-pas-sesiones-sobreviven.md, mockup 2026-12-07-sesion-interrumpida.html).
// Escritos por el orquestador; no se cambian para que pasen.
//
// Contrato pedido:
//  - Con data_dir (padre de accounts_dir), pasd guarda cada sesión en data_dir/sessions/<id>/ (meta + historial).
//  - Al crear un Manager nuevo sobre el mismo data_dir y la misma DB, `session.list` trae las sesiones anteriores:
//    las que estaban vivas con SessionState::Interrupted (serializa "interrupted"), las que habían salido con su Exited{code}.
//    Cada una trae `restored: true` y `history_truncated: bool`.
//  - `session.snapshot` de una restaurada devuelve el historial guardado (pantalla + scrollback, texto con ANSI).
//  - `session.remove` de una restaurada la saca de la lista y borra data_dir/sessions/<id>/.
//  - Historial con tope de 5 MiB: si se pasa, se recortan las líneas más viejas y `history_truncated` es true.
//  - RPC "session.resume" { id } de una restaurada: crea una sesión nueva con el mismo cwd, cuenta y modo. Si la sesión
//    tenía conversation_id de Claude -> comando `claude --resume <conversation_id>`; si no, el mismo comando original.
//    La restaurada desaparece de la lista y sus programados pendientes pasan a la nueva.
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use pas_core::protocol::{
    METHOD_SESSION_CREATE, METHOD_SESSION_HOOK, METHOD_SESSION_KILL, METHOD_SESSION_LIST,
    METHOD_SESSION_REMOVE, METHOD_SESSION_SNAPSHOT, Request,
};
use pasd::manager::Manager;
use pasd::rpc::dispatch;
use pasd::store::Store;
use serde_json::{Value, json};
use tempfile::tempdir;

fn req(method: &str, params: Value) -> Request {
    Request {
        jsonrpc: "2.0".into(),
        id: 1,
        method: method.into(),
        params,
    }
}

fn mgr(root: &Path) -> Arc<Manager> {
    Manager::with_paths(
        200,
        Store::open(&root.join("pas.db")).unwrap(),
        Some(root.join("accounts")),
        None,
    )
}

async fn create(m: &Manager, cwd: &Path, script: &str) -> String {
    let r = dispatch(
        m,
        req(
            METHOD_SESSION_CREATE,
            json!({"command":["/bin/sh","-c",script],"cwd":cwd,"title":"prueba"}),
        ),
    )
    .await;
    r.result
        .unwrap_or_else(|| panic!("session.create: {:?}", r.error))["id"]
        .as_str()
        .unwrap()
        .to_string()
}

async fn list(m: &Manager) -> Vec<Value> {
    dispatch(m, req(METHOD_SESSION_LIST, json!({})))
        .await
        .result
        .unwrap()
        .as_array()
        .unwrap()
        .clone()
}

async fn snapshot_text(m: &Manager, id: &str) -> String {
    let r = dispatch(m, req(METHOD_SESSION_SNAPSHOT, json!({"id": id}))).await;
    let b64 = r
        .result
        .unwrap_or_else(|| panic!("snapshot: {:?}", r.error))["data_b64"]
        .as_str()
        .unwrap()
        .to_string();
    String::from_utf8_lossy(
        &base64::engine::general_purpose::STANDARD
            .decode(b64)
            .unwrap(),
    )
    .to_string()
}

async fn wait_text(m: &Manager, id: &str, needle: &str) {
    // hasta 60 s: en el binario único corre junto a ~500 tests y el historial enorme tarda bajo carga
    for _ in 0..600 {
        if snapshot_text(m, id).await.contains(needle) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("la sesión nunca mostró {needle:?}");
}

/// Simula que pasd se cae: se deja de usar el Manager sin cerrar sesiones (no se llama kill).
async fn crash(m: Arc<Manager>) {
    tokio::time::sleep(Duration::from_millis(6_000)).await; // deja pasar el guardado periódico (cada 5 s)
    drop(m);
}

#[tokio::test(flavor = "multi_thread")]
async fn viva_vuelve_interrumpida_con_su_historial() {
    let td = tempdir().unwrap();
    let cwd = td.path().join("repo");
    fs::create_dir_all(&cwd).unwrap();
    let m = mgr(td.path());
    let id = create(
        &m,
        &cwd,
        "echo linea-uno; echo linea-dos; echo linea-tres; exec sleep 60",
    )
    .await;
    wait_text(&m, &id, "linea-tres").await;
    crash(m).await;

    let m2 = mgr(td.path());
    let s = list(&m2)
        .await
        .into_iter()
        .find(|s| s["id"] == id)
        .expect("la sesión no volvió después del reinicio");
    assert!(
        s.to_string().contains("\"interrupted\""),
        "estado esperado interrupted: {s}"
    );
    assert_eq!(s["restored"], true);
    assert_eq!(s["history_truncated"], false);
    assert_eq!(Path::new(s["cwd"].as_str().unwrap()), cwd.as_path());
    let txt = snapshot_text(&m2, &id).await;
    for l in ["linea-uno", "linea-dos", "linea-tres"] {
        assert!(txt.contains(l), "falta {l} en el historial: {txt:?}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn terminada_vuelve_con_su_codigo_y_remove_borra_el_disco() {
    let td = tempdir().unwrap();
    let cwd = td.path().join("repo");
    fs::create_dir_all(&cwd).unwrap();
    let m = mgr(td.path());
    let id = create(&m, &cwd, "echo chau; exit 3").await;
    for _ in 0..100 {
        if list(&m)
            .await
            .iter()
            .any(|s| s["id"] == id && s.to_string().contains("exited"))
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    drop(m);

    let m2 = mgr(td.path());
    let s = list(&m2)
        .await
        .into_iter()
        .find(|s| s["id"] == id)
        .expect("la terminada no volvió");
    assert!(s.to_string().contains("exited"), "{s}");
    assert_eq!(s["state"]["code"], 3, "{s}");
    assert!(snapshot_text(&m2, &id).await.contains("chau"));
    let dir = td.path().join("sessions").join(&id);
    assert!(dir.exists(), "no está {dir:?}");
    let r = dispatch(&m2, req(METHOD_SESSION_REMOVE, json!({"id": id}))).await;
    assert!(r.error.is_none(), "remove: {:?}", r.error);
    assert!(!dir.exists(), "remove no borró {dir:?}");
    assert!(list(&m2).await.iter().all(|s| s["id"] != id));
    drop(m2);
    assert!(
        list(&mgr(td.path())).await.iter().all(|s| s["id"] != id),
        "volvió después de borrarla"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn cerrada_por_el_usuario_no_vuelve() {
    let td = tempdir().unwrap();
    let cwd = td.path().join("repo");
    fs::create_dir_all(&cwd).unwrap();
    let m = mgr(td.path());
    let id = create(&m, &cwd, "exec sleep 60").await;
    dispatch(&m, req(METHOD_SESSION_KILL, json!({"id": id}))).await;
    dispatch(&m, req(METHOD_SESSION_REMOVE, json!({"id": id}))).await;
    drop(m);
    assert!(list(&mgr(td.path())).await.iter().all(|s| s["id"] != id));
}

#[tokio::test(flavor = "multi_thread")]
async fn historial_enorme_se_recorta_a_5_mib() {
    let td = tempdir().unwrap();
    let cwd = td.path().join("repo");
    fs::create_dir_all(&cwd).unwrap();
    let m = mgr(td.path());
    // ~8 MiB de salida: 80.000 líneas de 100 caracteres, y una marca al final.
    let id = create(&m, &cwd, "i=0; while [ $i -lt 80000 ]; do printf '%0100d\\n' $i; i=$((i+1)); done; echo FIN-MARCA; exec sleep 60").await;
    wait_text(&m, &id, "FIN-MARCA").await;
    crash(m).await;
    let m2 = mgr(td.path());
    let s = list(&m2).await.into_iter().find(|s| s["id"] == id).unwrap();
    assert_eq!(s["history_truncated"], true);
    let txt = snapshot_text(&m2, &id).await;
    assert!(
        txt.len() <= 5 * 1024 * 1024 + 64 * 1024,
        "historial de {} bytes",
        txt.len()
    );
    assert!(txt.contains("FIN-MARCA"), "se perdió lo último");
}

#[tokio::test(flavor = "multi_thread")]
async fn seguir_conversacion_reanuda_claude_en_la_misma_carpeta() {
    let _env_guard = crate::ENV_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let td = tempdir().unwrap();
    let cwd = td.path().join("pockt");
    fs::create_dir_all(&cwd).unwrap();
    let bin = td.path().join("bin");
    fs::create_dir_all(&bin).unwrap();
    let fake = bin.join("claude");
    fs::write(
        &fake,
        "#!/bin/sh\necho claude-falso \"$@\"\nexec sleep 30\n",
    )
    .unwrap();
    let mut perm = fs::metadata(&fake).unwrap().permissions();
    std::os::unix::fs::PermissionsExt::set_mode(&mut perm, 0o755);
    fs::set_permissions(&fake, perm).unwrap();
    // shortcut: PATH del proceso de test; único test de este archivo que lanza "claude".
    unsafe {
        std::env::set_var(
            "PATH",
            format!(
                "{}:{}",
                bin.display(),
                std::env::var("PATH").unwrap_or_default()
            ),
        )
    };

    let m = mgr(td.path());
    let id = create(&m, &cwd, "echo trabajando; exec sleep 60").await;
    let r = dispatch(&m, req(METHOD_SESSION_HOOK, json!({"id":id,"agent":"claude","event":"UserPromptSubmit","conversation_id":"conv-xyz"}))).await;
    assert!(r.error.is_none(), "hook: {:?}", r.error);
    wait_text(&m, &id, "trabajando").await;
    crash(m).await;

    let m2 = mgr(td.path());
    let r = dispatch(&m2, req("session.resume", json!({"id": id}))).await;
    let new_id = r
        .result
        .unwrap_or_else(|| panic!("session.resume: {:?}", r.error))["id"]
        .as_str()
        .unwrap()
        .to_string();
    assert_ne!(new_id, id);
    let all = list(&m2).await;
    assert!(
        all.iter().all(|s| s["id"] != id),
        "la interrumpida sigue en la lista"
    );
    let s = all.iter().find(|s| s["id"] == new_id).unwrap();
    let cmd: Vec<String> = serde_json::from_value(s["command"].clone()).unwrap();
    assert_eq!(Path::new(&cmd[0]).file_name().unwrap(), "claude", "{cmd:?}");
    assert!(
        cmd.windows(2)
            .any(|w| w[0] == "--resume" && w[1] == "conv-xyz"),
        "{cmd:?}"
    );
    assert_eq!(Path::new(s["cwd"].as_str().unwrap()), cwd.as_path());
}

// Aceptación 2026-12-07 (terminal nivel Ghostty): la copia de una interrumpida se
// muestra recortada al ancho de la pantalla (sin partir líneas) y sin cursor,
// porque es de solo lectura. Una sesión viva no cambia.
#[tokio::test(flavor = "multi_thread")]
async fn interrumpida_se_muestra_recortada_y_sin_cursor() {
    let td = tempdir().unwrap();
    let cwd = td.path().join("repo");
    fs::create_dir_all(&cwd).unwrap();
    let m = mgr(td.path());
    let id = create(
        &m,
        &cwd,
        "printf '%0300d\\n' 7; echo LISTO-ANCHO; exec sleep 60",
    )
    .await;
    wait_text(&m, &id, "LISTO-ANCHO").await;
    let viva = snapshot_text(&m, &id).await;
    assert!(
        !viva.contains("\x1b[?7l"),
        "una sesión viva no debe apagar el salto de línea"
    );
    crash(m).await;

    let m2 = mgr(td.path());
    let txt = snapshot_text(&m2, &id).await;
    assert!(
        txt.starts_with("\x1b[?7l"),
        "la copia debe empezar apagando el salto automático: {:?}",
        &txt[..txt.len().min(40)]
    );
    assert!(txt.contains("\x1b[?25l"), "la copia debe ocultar el cursor");
    assert!(txt.contains("LISTO-ANCHO"));
}

#[tokio::test(flavor = "multi_thread")]
async fn snapshots_version_incompatible_danado_y_ausente_por_rpc() {
    let td = tempdir().unwrap();
    let sessions_dir = td.path().join("sessions");
    let cwd = td.path().join("repo");
    fs::create_dir_all(&cwd).unwrap();

    let sha256_hex = |bytes: &[u8]| -> String {
        use sha2::{Digest, Sha256};
        format!("{:x}", Sha256::digest(bytes))
    };

    let write_meta = |id: &str, version: Option<u32>, sha: Option<&str>| {
        let dir = sessions_dir.join(id);
        fs::create_dir_all(&dir).unwrap();
        let meta = json!({
            "id": id,
            "title": format!("ses-{id}"),
            "command": ["/bin/sh"],
            "cwd": cwd,
            "mode": "terminal",
            "project_id": null,
            "account_id": null,
            "conversation_id": null,
            "agent": null,
            "created_at": 1_700_000_000u64,
            "ended_at": null,
            "exit_code": null,
            "history_truncated": false,
            "snapshot_version": version,
            "snapshot_sha256": sha,
        });
        fs::write(
            dir.join("meta.json"),
            serde_json::to_vec_pretty(&meta).unwrap(),
        )
        .unwrap();
        dir
    };

    // 1. Versión desconocida (v99) y versión ausente con checksum presente -> aviso sin pantalla rota.
    let bytes_v99 = b"contenido-v99";
    let dir_v99 = write_meta("ses-v99", Some(99), Some(&sha256_hex(bytes_v99)));
    fs::write(dir_v99.join("pantalla.txt"), bytes_v99).unwrap();

    let bytes_nover = b"contenido-sin-version";
    let dir_nover = write_meta("ses-nover", None, Some(&sha256_hex(bytes_nover)));
    fs::write(dir_nover.join("pantalla.txt"), bytes_nover).unwrap();

    // 2. Snapshot v1 con checksum dañado en disco.
    let dir_bad_sha = write_meta("ses-bad-sha", Some(1), Some(&sha256_hex(b"original")));
    fs::write(dir_bad_sha.join("pantalla.txt"), b"alterado").unwrap();

    // 3. Snapshot ausente (pantalla.txt no existe).
    let _dir_absent = write_meta("ses-absent", Some(1), Some(&sha256_hex(b"")));

    // 4. meta.json dañado en una sesión hermana no impide restaurar las demás.
    let dir_bad_meta = sessions_dir.join("ses-bad-meta");
    fs::create_dir_all(&dir_bad_meta).unwrap();
    fs::write(dir_bad_meta.join("meta.json"), b"{ json roto").unwrap();
    fs::write(dir_bad_meta.join("pantalla.txt"), b"huerfano").unwrap();

    let m = mgr(td.path());
    let listed = list(&m).await;
    assert!(listed.iter().all(|s| s["id"] != "ses-bad-meta"));

    let notice = "No pude leer el historial guardado de esta sesión.";
    for id in ["ses-v99", "ses-nover", "ses-bad-sha"] {
        let entry = listed.iter().find(|s| s["id"] == id).unwrap_or_else(|| {
            panic!("falta {id} en session.list");
        });
        assert_eq!(entry["restored"], true);
        let snap = snapshot_text(&m, id).await;
        assert!(
            snap.contains(notice),
            "snapshot {id} debía mostrar aviso y no contenido sin validar: {snap:?}"
        );
    }

    let absent_entry = listed
        .iter()
        .find(|s| s["id"] == "ses-absent")
        .expect("ses-absent debe restaurarse");
    assert_eq!(absent_entry["restored"], true);
    let absent_snap = snapshot_text(&m, "ses-absent").await;
    assert_eq!(absent_snap, "\x1b[?7l\x1b[?25l");
}
