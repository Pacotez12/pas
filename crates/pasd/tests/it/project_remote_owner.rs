// Aceptación 2026-12-07: foto del dueño del repo en la barra lateral (mockup 2026-12-07-barra-avatar.html).
// Escrita por el orquestador; no se cambia para que pase.
//
// Contrato: ProjectInfo trae `remote_owner: Option<String>` = dueño (usuario u organización) del remoto `origin`
// SOLO si el host es github.com (ssh o https); en minúsculas. Otro host o sin remoto → None.
// project.add y project.list lo devuelven. La GUI arma la foto con https://github.com/<owner>.png?size=64.
use std::process::Command;

use pas_core::protocol::{METHOD_PROJECT_ADD, METHOD_PROJECT_LIST, ProjectInfo, Request};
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

fn repo(dir: &std::path::Path, origin: Option<&str>) {
    std::fs::create_dir_all(dir).unwrap();
    assert!(
        Command::new("git")
            .args(["init", "-q"])
            .current_dir(dir)
            .status()
            .unwrap()
            .success()
    );
    if let Some(url) = origin {
        assert!(
            Command::new("git")
                .args(["remote", "add", "origin", url])
                .current_dir(dir)
                .status()
                .unwrap()
                .success()
        );
    }
}

#[tokio::test]
async fn proyecto_trae_el_duenio_de_github() {
    let tmp = tempdir().unwrap();
    let mgr = Manager::with_store(200, Store::open(&tmp.path().join("data/pas.db")).unwrap());
    let cases = [
        (
            "pas",
            Some("https://github.com/Pacotez12/pas.git"),
            Some("pacotez12"),
        ),
        (
            "inventario",
            Some("git@github.com:Example-Team/inventario.git"),
            Some("example-team"),
        ),
        (
            "interno",
            Some("https://gitlab.example.com/empresa/interno.git"),
            None,
        ),
        ("sistema", None, None),
    ];
    for (name, origin, expected) in cases {
        let dir = tmp.path().join(name);
        repo(&dir, origin);
        let r = dispatch(
            &mgr,
            req(METHOD_PROJECT_ADD, json!({ "path": dir, "name": name })),
        )
        .await;
        let p: ProjectInfo = serde_json::from_value(r.result.expect("project.add")).unwrap();
        assert_eq!(p.remote_owner.as_deref(), expected, "project.add de {name}");
    }
    let r = dispatch(&mgr, req(METHOD_PROJECT_LIST, json!({}))).await;
    let list: Vec<ProjectInfo> = serde_json::from_value(r.result.unwrap()).unwrap();
    let owner = |n: &str| {
        list.iter()
            .find(|p| p.name == n)
            .unwrap()
            .remote_owner
            .clone()
    };
    assert_eq!(owner("pas").as_deref(), Some("pacotez12"));
    assert_eq!(owner("inventario").as_deref(), Some("example-team"));
    assert_eq!(owner("interno"), None);
    assert_eq!(owner("sistema"), None);
}
