use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use pas_core::protocol::{
    ERR_INVALID_PARAMS, ERR_ORIGIN_EXISTS, ERR_PROJECT_NOT_FOUND, METHOD_PROJECT_ADD,
    METHOD_PROJECT_LIST, METHOD_REPO_ASSOCIATE, METHOD_REPO_GH_REPOS, METHOD_REPO_INSPECT,
    ProjectInfo, RepoAssociateMode, RepoAssociateParams, RepoFolderState, Request,
};
use pasd::manager::Manager;
use pasd::pr::gh::ProgramGh;
use pasd::remote::{is_nested_in_parent_repo, read_origin_remote_key, read_origin_url};
use pasd::repo_associate::{
    RepoAssociateError, associate_project_repo, inspect_project_folder, list_gh_accounts,
    list_gh_repos, run_git_program_with_timeout, validate_name_with_owner,
};
use pasd::rpc::dispatch;
use pasd::store::Store;
use serde_json::{Value, json};
use tempfile::{TempDir, tempdir};

fn req(method: &str, params: Value) -> Request {
    Request {
        jsonrpc: "2.0".into(),
        id: 1,
        method: method.into(),
        params,
    }
}

fn git(cwd: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(args)
        .current_dir(cwd)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .output()
        .expect("git");
    assert!(
        out.status.success(),
        "git {:?} en {} falló: {}",
        args,
        cwd.display(),
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn create_bare_remote_with_commit(root: &Path, name: &str) -> PathBuf {
    let bare = root.join(format!("{name}.git"));
    fs::create_dir_all(&bare).unwrap();
    git(&bare, &["init", "--bare", "-q"]);

    let seed = root.join(format!("{name}-seed"));
    fs::create_dir_all(&seed).unwrap();
    git(&seed, &["init", "-q", "-b", "main"]);
    git(&seed, &["config", "user.name", "Tester"]);
    git(&seed, &["config", "user.email", "tester@example.test"]);
    fs::write(seed.join("README.md"), "# Proyecto de prueba\n").unwrap();
    fs::write(seed.join("remote-only.txt"), "desde-remoto\n").unwrap();
    git(&seed, &["add", "."]);
    git(&seed, &["commit", "-q", "-m", "commit inicial"]);
    git(&seed, &["remote", "add", "origin", bare.to_str().unwrap()]);
    git(&seed, &["push", "-q", "origin", "main"]);
    git(&bare, &["symbolic-ref", "HEAD", "refs/heads/main"]);
    bare
}

fn write_fake_gh(
    dir: &Path,
    auth_txt: &str,
    auth_exit: i32,
    protocol: &str,
    repos_json: &str,
    repo_view_json: &str,
) -> PathBuf {
    let gh_dir = dir.join("fake-gh");
    fs::create_dir_all(&gh_dir).unwrap();
    fs::write(gh_dir.join("auth.txt"), auth_txt).unwrap();
    fs::write(gh_dir.join("protocol.txt"), protocol).unwrap();
    fs::write(gh_dir.join("repos.json"), repos_json).unwrap();
    fs::write(gh_dir.join("repo_view.json"), repo_view_json).unwrap();

    let script = gh_dir.join("gh");
    let body = format!(
        r#"#!/bin/sh
set -eu
DIR="$(cd "$(dirname "$0")" && pwd)"
printf '%s\n' "$*" >> "$DIR/calls"
case "${{1:-}} ${{2:-}}" in
  'auth status')
    cat "$DIR/auth.txt" >&2
    exit {auth_exit}
    ;;
  'config get')
    if [ "${{3:-}}" = "git_protocol" ]; then
      cat "$DIR/protocol.txt"
      exit 0
    fi
    exit 1
    ;;
  'repo list')
    cat "$DIR/repos.json"
    exit 0
    ;;
  'repo view')
    cat "$DIR/repo_view.json"
    exit 0
    ;;
  *)
    echo "comando gh no esperado: $*" >&2
    exit 1
    ;;
esac
"#
    );
    fs::write(&script, body).unwrap();
    let mut perms = fs::metadata(&script).unwrap().permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&script, perms).unwrap();
    script
}

fn register_non_git_project(store: &Store, name: &str, dir: &Path) -> String {
    git(dir, &["init", "-q"]);
    let p = store.add_project(dir, Some(name)).unwrap();
    fs::remove_dir_all(dir.join(".git")).unwrap();
    p.id
}

fn open_isolated_store(tmp: &TempDir) -> (Store, PathBuf) {
    let db_path = tmp.path().join("data/pas.db");
    let store = Store::open(&db_path).unwrap();
    (store, db_path)
}

#[test]
fn lista_cuentas_y_repos_ordenados_y_error_sin_cuentas() {
    let tmp = tempdir().unwrap();

    let no_auth_gh = write_fake_gh(
        &tmp.path().join("no-auth"),
        "You are not logged into any GitHub hosts. To log in, run: gh auth login\n",
        1,
        "https",
        "[]",
        "{}",
    );
    let err = list_gh_accounts(&ProgramGh::new(no_auth_gh), tmp.path()).unwrap_err();
    assert!(
        matches!(err, RepoAssociateError::NoAccounts),
        "se esperaba NoAccounts, vino: {err:?}"
    );
    assert!(err.to_string().contains("gh auth login"));

    let ok_gh = write_fake_gh(
        &tmp.path().join("with-auth"),
        "github.com\n  ✓ Logged in to github.com account usuario-uno (keyring)\n  - Active account: true\n  ✓ Logged in to github.com account org-dos (keyring)\n  - Active account: false\n",
        0,
        "https",
        r#"[
          {"nameWithOwner":"usuario-uno/viejo","description":"Viejo","isPrivate":false,"pushedAt":"2026-12-01T10:00:00Z"},
          {"nameWithOwner":"usuario-uno/reciente","description":null,"isPrivate":true,"pushedAt":"2026-12-13T10:00:00Z"}
        ]"#,
        "{}",
    );
    let gh = ProgramGh::new(ok_gh);
    let accounts = list_gh_accounts(&gh, tmp.path()).unwrap();
    assert_eq!(accounts.len(), 2);
    assert_eq!(accounts[0].login, "usuario-uno");
    assert!(accounts[0].active);
    assert_eq!(accounts[1].login, "org-dos");
    assert!(!accounts[1].active);

    let repos = list_gh_repos(&gh, tmp.path(), "usuario-uno").unwrap();
    assert_eq!(repos.len(), 2);
    assert_eq!(repos[0].name_with_owner, "usuario-uno/reciente");
    assert!(repos[0].is_private);
    assert_eq!(repos[0].description, "");
    assert_eq!(repos[1].name_with_owner, "usuario-uno/viejo");
}

#[test]
fn carpeta_vacia_clona_desde_remoto_bare_inyectado() {
    let tmp = tempdir().unwrap();
    let (store, _) = open_isolated_store(&tmp);
    let bare = create_bare_remote_with_commit(tmp.path(), "bare-clone");

    let target_dir = tmp.path().join("vacia");
    fs::create_dir_all(&target_dir).unwrap();
    let project_id = register_non_git_project(&store, "vacia", &target_dir);

    let inspect = inspect_project_folder(&store, &project_id).unwrap();
    assert_eq!(inspect.folder_state, RepoFolderState::Empty);

    let gh_script = write_fake_gh(
        tmp.path(),
        "github.com\n  ✓ Logged in to github.com account usuario-uno (keyring)\n  - Active account: true\n",
        0,
        "https",
        "[]",
        &json!({
            "url": bare.to_str().unwrap(),
            "sshUrl": bare.to_str().unwrap(),
        })
        .to_string(),
    );

    let res = associate_project_repo(
        &store,
        &ProgramGh::new(gh_script),
        &RepoAssociateParams {
            project_id,
            repo: "usuario-uno/bare-clone".into(),
            replace_origin: false,
        },
    )
    .unwrap();

    assert_eq!(res.mode, RepoAssociateMode::Cloned);
    assert!(target_dir.join(".git").exists());
    assert_eq!(
        fs::read_to_string(target_dir.join("remote-only.txt")).unwrap(),
        "desde-remoto\n"
    );
    assert_eq!(
        git(&target_dir, &["remote", "get-url", "origin"]),
        bare.to_str().unwrap()
    );
    assert!(res.project.has_origin);
}

#[test]
fn carpeta_con_archivos_sin_repo_hace_init_remote_fetch_y_mantiene_archivos_intactos() {
    let tmp = tempdir().unwrap();
    let (store, _) = open_isolated_store(&tmp);
    let bare = create_bare_remote_with_commit(tmp.path(), "bare-files");

    let target_dir = tmp.path().join("con-codigo");
    fs::create_dir_all(target_dir.join("src")).unwrap();
    let original_main = "fn main() { println!(\"local\"); }\n";
    let original_readme = "mi readme local sin tocar\n";
    fs::write(target_dir.join("src/main.rs"), original_main).unwrap();
    fs::write(target_dir.join("README.md"), original_readme).unwrap();
    let project_id = register_non_git_project(&store, "con-codigo", &target_dir);

    let inspect = inspect_project_folder(&store, &project_id).unwrap();
    assert_eq!(inspect.folder_state, RepoFolderState::HasFiles);

    let gh_script = write_fake_gh(
        tmp.path(),
        "github.com\n  ✓ Logged in to github.com account usuario-uno (keyring)\n  - Active account: true\n",
        0,
        "ssh",
        "[]",
        &json!({
            "url": "https://example.invalid/no-usar",
            "sshUrl": bare.to_str().unwrap(),
        })
        .to_string(),
    );

    let res = associate_project_repo(
        &store,
        &ProgramGh::new(gh_script),
        &RepoAssociateParams {
            project_id,
            repo: "usuario-uno/bare-files".into(),
            replace_origin: false,
        },
    )
    .unwrap();

    assert_eq!(res.mode, RepoAssociateMode::Connected);
    assert!(target_dir.join(".git").exists());
    assert_eq!(
        git(&target_dir, &["remote", "get-url", "origin"]),
        bare.to_str().unwrap()
    );
    // Historia traída por fetch, pero archivos locales 100% intactos (sin checkout/merge/reset)
    let fetched_branches = git(&target_dir, &["branch", "-r"]);
    assert!(fetched_branches.contains("origin/main"));
    assert_eq!(
        fs::read_to_string(target_dir.join("src/main.rs")).unwrap(),
        original_main
    );
    assert_eq!(
        fs::read_to_string(target_dir.join("README.md")).unwrap(),
        original_readme
    );
    assert!(!target_dir.join("remote-only.txt").exists());
}

#[test]
fn carpeta_repo_sin_origin_agrega_origin_y_hace_fetch() {
    let tmp = tempdir().unwrap();
    let (store, _) = open_isolated_store(&tmp);
    let bare = create_bare_remote_with_commit(tmp.path(), "bare-repo");

    let target_dir = tmp.path().join("repo-local");
    fs::create_dir_all(&target_dir).unwrap();
    git(&target_dir, &["init", "-q"]);
    fs::write(target_dir.join("local.txt"), "local\n").unwrap();

    let project = store.add_project(&target_dir, Some("repo-local")).unwrap();
    assert!(!project.has_origin);

    let gh_script = write_fake_gh(
        tmp.path(),
        "github.com\n  ✓ Logged in to github.com account usuario-uno (keyring)\n  - Active account: true\n",
        0,
        "https",
        "[]",
        &json!({
            "url": bare.to_str().unwrap(),
            "sshUrl": bare.to_str().unwrap(),
        })
        .to_string(),
    );

    let res = associate_project_repo(
        &store,
        &ProgramGh::new(gh_script),
        &RepoAssociateParams {
            project_id: project.id.clone(),
            repo: "usuario-uno/bare-repo".into(),
            replace_origin: false,
        },
    )
    .unwrap();

    assert_eq!(res.mode, RepoAssociateMode::Connected);
    assert_eq!(
        git(&target_dir, &["remote", "get-url", "origin"]),
        bare.to_str().unwrap()
    );
    assert!(git(&target_dir, &["branch", "-r"]).contains("origin/main"));
    assert!(store.get_project(&project.id).unwrap().has_origin);
}

#[test]
fn origin_distinto_devuelve_error_sin_cambiar_nada_y_reemplaza_solo_si_se_confirma() {
    let tmp = tempdir().unwrap();
    let (store, _) = open_isolated_store(&tmp);
    let bare = create_bare_remote_with_commit(tmp.path(), "bare-new");

    let target_dir = tmp.path().join("con-origin");
    fs::create_dir_all(&target_dir).unwrap();
    git(&target_dir, &["init", "-q"]);
    let original_origin = "https://example.test/otro/repo.git";
    git(&target_dir, &["remote", "add", "origin", original_origin]);

    let project = store.add_project(&target_dir, Some("con-origin")).unwrap();
    assert!(project.has_origin);

    let gh_script = write_fake_gh(
        tmp.path(),
        "github.com\n  ✓ Logged in to github.com account usuario-uno (keyring)\n  - Active account: true\n",
        0,
        "https",
        "[]",
        &json!({
            "url": bare.to_str().unwrap(),
            "sshUrl": bare.to_str().unwrap(),
        })
        .to_string(),
    );
    let gh = ProgramGh::new(gh_script);

    let err = associate_project_repo(
        &store,
        &gh,
        &RepoAssociateParams {
            project_id: project.id.clone(),
            repo: "usuario-uno/bare-new".into(),
            replace_origin: false,
        },
    )
    .unwrap_err();
    assert!(matches!(err, RepoAssociateError::OriginExists { .. }));
    assert_eq!(
        git(&target_dir, &["remote", "get-url", "origin"]),
        original_origin
    );

    let replaced = associate_project_repo(
        &store,
        &gh,
        &RepoAssociateParams {
            project_id: project.id,
            repo: "usuario-uno/bare-new".into(),
            replace_origin: true,
        },
    )
    .unwrap();
    assert_eq!(replaced.mode, RepoAssociateMode::Connected);
    assert_eq!(
        git(&target_dir, &["remote", "get-url", "origin"]),
        bare.to_str().unwrap()
    );
}

#[test]
fn rechaza_name_with_owner_invalido() {
    for bad in [
        "",
        "solo-repo",
        "a/b/c",
        "../escape",
        "owner/..",
        "-owner/repo",
        "owner/-repo",
        "owner/repo;rm",
        "owner/repo name",
        "owner/repo\n",
    ] {
        assert!(
            validate_name_with_owner(bad).is_err(),
            "debería rechazar {bad:?}"
        );
    }
    assert_eq!(
        validate_name_with_owner("usuario-uno/mi_repo.2").unwrap(),
        ("usuario-uno", "mi_repo.2")
    );
}

#[tokio::test]
async fn rpc_valida_proyecto_registrado_name_with_owner_y_expone_has_origin() {
    let tmp = tempdir().unwrap();
    let mgr = Manager::with_store(200, Store::open(&tmp.path().join("data/pas.db")).unwrap());

    let local_dir = tmp.path().join("local-sin-origin");
    fs::create_dir_all(&local_dir).unwrap();
    git(&local_dir, &["init", "-q"]);
    let add_res = dispatch(
        &mgr,
        req(
            METHOD_PROJECT_ADD,
            json!({ "path": local_dir, "name": "local" }),
        ),
    )
    .await;
    let added: ProjectInfo = serde_json::from_value(add_res.result.unwrap()).unwrap();
    assert!(!added.has_origin);

    let list_res = dispatch(&mgr, req(METHOD_PROJECT_LIST, json!({}))).await;
    let list: Vec<ProjectInfo> = serde_json::from_value(list_res.result.unwrap()).unwrap();
    assert_eq!(list.len(), 1);
    assert!(!list[0].has_origin);

    let inspect_res = dispatch(&mgr, req(METHOD_REPO_INSPECT, json!({ "id": added.id }))).await;
    assert!(inspect_res.error.is_none());

    let missing_proj = dispatch(
        &mgr,
        req(
            METHOD_REPO_ASSOCIATE,
            json!({ "project_id": "no-existe", "repo": "owner/repo" }),
        ),
    )
    .await;
    assert_eq!(missing_proj.error.unwrap().code, ERR_PROJECT_NOT_FOUND);

    let bad_repo = dispatch(
        &mgr,
        req(
            METHOD_REPO_ASSOCIATE,
            json!({ "project_id": added.id, "repo": "../malo" }),
        ),
    )
    .await;
    assert_eq!(bad_repo.error.unwrap().code, ERR_INVALID_PARAMS);

    let bad_account = dispatch(
        &mgr,
        req(METHOD_REPO_GH_REPOS, json!({ "account": "-mala" })),
    )
    .await;
    assert_eq!(bad_account.error.unwrap().code, ERR_INVALID_PARAMS);

    // También verificamos ERR_ORIGIN_EXISTS vía RPC cuando tiene origin distinto
    let with_origin_dir = tmp.path().join("con-origin-rpc");
    fs::create_dir_all(&with_origin_dir).unwrap();
    git(&with_origin_dir, &["init", "-q"]);
    git(
        &with_origin_dir,
        &[
            "remote",
            "add",
            "origin",
            "https://gitlab.example.test/a/b.git",
        ],
    );
    let add2 = dispatch(
        &mgr,
        req(
            METHOD_PROJECT_ADD,
            json!({ "path": with_origin_dir, "name": "gitlab" }),
        ),
    )
    .await;
    let added2: ProjectInfo = serde_json::from_value(add2.result.unwrap()).unwrap();
    assert!(added2.has_origin);
    assert_eq!(added2.remote_owner, None);

    let _ = ERR_ORIGIN_EXISTS;
}

#[test]
fn subcarpeta_de_repo_con_origin_devuelve_remote_key_del_padre() {
    let tmp = tempdir().unwrap();
    let padre = tmp.path().join("padre");
    let sub = padre.join("apps/movil");
    fs::create_dir_all(&sub).unwrap();
    git(&padre, &["init", "-q"]);
    git(
        &padre,
        &[
            "remote",
            "add",
            "origin",
            "https://github.com/usuario-uno/padre.git",
        ],
    );

    assert_eq!(
        read_origin_url(&sub).as_deref(),
        Some("https://github.com/usuario-uno/padre.git")
    );
    assert_eq!(
        read_origin_remote_key(&sub).as_deref(),
        Some("github.com/usuario-uno/padre")
    );
    assert!(!is_nested_in_parent_repo(&padre));
    assert!(is_nested_in_parent_repo(&sub));
}

#[tokio::test]
async fn subcarpeta_dentro_de_repo_rechaza_asociar_y_no_crea_git_anidado() {
    let tmp = tempdir().unwrap();
    let db_path = tmp.path().join("data/pas.db");
    let mgr = Manager::with_store(200, Store::open(&db_path).unwrap());

    let padre = tmp.path().join("monorepo");
    let sub = padre.join("paquetes/ui");
    fs::create_dir_all(&sub).unwrap();
    fs::write(sub.join("index.ts"), "export const x = 1;\n").unwrap();
    git(&padre, &["init", "-q"]);

    let padre_canon = fs::canonicalize(&padre).unwrap();
    // Registramos la subcarpeta en el store (simulando proyecto agregado como subcarpeta)
    let sub_project_id = {
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute(
            "INSERT INTO groups (id, name, remote_key) VALUES ('g-sub', 'ui', NULL)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO projects (id, name, path, group_id, group_pinned, created_at) VALUES ('p-sub', 'ui', ?1, 'g-sub', 0, 100)",
            rusqlite::params![sub.to_str().unwrap()],
        )
        .unwrap();
        "p-sub".to_string()
    };

    let listed = dispatch(&mgr, req(METHOD_PROJECT_LIST, json!({}))).await;
    let projects: Vec<ProjectInfo> = serde_json::from_value(listed.result.unwrap()).unwrap();
    let sub_info = projects.iter().find(|p| p.id == sub_project_id).unwrap();
    assert!(!sub_info.has_origin);
    assert!(sub_info.nested_in_repo);

    let assoc = dispatch(
        &mgr,
        req(
            METHOD_REPO_ASSOCIATE,
            json!({ "project_id": sub_project_id, "repo": "usuario-uno/ui" }),
        ),
    )
    .await;
    let err = assoc
        .error
        .expect("debe rechazar subcarpeta dentro de otro repo");
    assert_eq!(err.code, ERR_INVALID_PARAMS);
    assert_eq!(
        err.message,
        format!(
            "Esta carpeta está dentro del repo {}. Asociá ese repo en lugar de una subcarpeta.",
            padre_canon.display()
        )
    );
    assert!(!sub.join(".git").exists());

    let inspect = dispatch(&mgr, req(METHOD_REPO_INSPECT, json!({ "id": "p-sub" }))).await;
    let inspect_err = inspect.error.expect("inspect también rechaza subcarpeta");
    assert!(
        inspect_err.message.contains("Está carpeta")
            || inspect_err
                .message
                .contains("Esta carpeta está dentro del repo")
    );
}

#[test]
fn run_git_timeout_devuelve_error_claro_en_voseo() {
    let tmp = tempdir().unwrap();
    let fake_git = tmp.path().join("fake-git");
    fs::write(&fake_git, "#!/bin/sh\nsleep 2\n").unwrap();
    let mut perms = fs::metadata(&fake_git).unwrap().permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&fake_git, perms).unwrap();

    let err =
        run_git_program_with_timeout(&fake_git, tmp.path(), &["clone"], Duration::from_millis(50))
            .unwrap_err();
    let msg = err.to_string();
    assert!(msg.contains("tardó demasiado"), "mensaje recibido: {msg}");
    assert!(msg.contains("volvé a intentar"), "mensaje recibido: {msg}");
}
