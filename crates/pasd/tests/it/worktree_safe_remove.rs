use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

use pas_core::protocol::{
    CreateParams, Mode, WorktreeCreateParams, WorktreeRequest, WorktreeState,
};
use pasd::config::Config;
use pasd::manager::Manager;
use pasd::notify::NoopNotifier;
use pasd::store::Store;
use pasd::worktree;
use rusqlite::Connection;
use tempfile::TempDir;

fn git(cwd: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args(args)
        .env("GIT_AUTHOR_NAME", "Test")
        .env("GIT_AUTHOR_EMAIL", "test@example.invalid")
        .env("GIT_COMMITTER_NAME", "Test")
        .env("GIT_COMMITTER_EMAIL", "test@example.invalid")
        .output()
        .expect("git debe ejecutarse");
    assert!(
        out.status.success(),
        "git {:?} falló: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn branch_exists(repo: &Path, branch: &str) -> bool {
    let ref_name = format!("refs/heads/{branch}");
    Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["show-ref", "--verify", "--quiet", &ref_name])
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

struct Env {
    _tmp: TempDir,
    repo: PathBuf,
    worktrees_dir: PathBuf,
    store: Arc<Store>,
    project_id: String,
    db_path: PathBuf,
}

fn setup_env() -> Env {
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path().join("repo");
    let worktrees_dir = tmp.path().join("worktrees");
    let db_path = tmp.path().join("pas.db");
    fs::create_dir_all(&repo).unwrap();
    fs::create_dir_all(&worktrees_dir).unwrap();

    git(&repo, &["init", "-b", "main"]);
    fs::write(repo.join("README.md"), "hola\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-m", "init"]);

    let store = Store::open(&db_path).unwrap();
    let proj = store.add_project(&repo, Some("demo")).unwrap();
    Env {
        _tmp: tmp,
        repo,
        worktrees_dir,
        store: Arc::new(store),
        project_id: proj.id,
        db_path,
    }
}

#[test]
fn borrar_conserva_rama_que_ya_existia() {
    let env = setup_env();
    git(&env.repo, &["branch", "feat/previa", "main"]);

    let wt = worktree::create(
        &env.store,
        Some(&env.worktrees_dir),
        WorktreeCreateParams {
            project_id: env.project_id.clone(),
            branch: Some("feat/previa".into()),
            base: Some("main".into()),
            agent: None,
            title: None,
            remote: None,
        },
    )
    .unwrap();
    assert!(
        !wt.branch_owned,
        "rama previa no debe marcarse branch_owned"
    );

    worktree::remove(&env.store, &wt.id, true).unwrap();
    assert!(
        branch_exists(&env.repo, "feat/previa"),
        "remove no debe borrar una rama que ya existía, incluso con confirm_loss"
    );
    assert!(!wt.path.exists(), "la carpeta del worktree sí se borra");
    assert_eq!(
        env.store.get_worktree(&wt.id).unwrap().state,
        WorktreeState::Removed
    );
}

#[test]
fn borrar_elimina_rama_creada_por_pas() {
    let env = setup_env();
    let wt = worktree::create(
        &env.store,
        Some(&env.worktrees_dir),
        WorktreeCreateParams {
            project_id: env.project_id.clone(),
            branch: Some("feat/de-pas".into()),
            base: Some("main".into()),
            agent: None,
            title: None,
            remote: None,
        },
    )
    .unwrap();
    assert!(wt.branch_owned, "rama nueva creada por pas es branch_owned");

    worktree::remove(&env.store, &wt.id, false).unwrap();
    assert!(
        !branch_exists(&env.repo, "feat/de-pas"),
        "remove debe borrar la rama creada por pas"
    );
}

#[test]
fn migracion_18_filas_viejas_conservan_rama() {
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path().join("repo");
    let wt_path = tmp.path().join("wt-viejo");
    let db_path = tmp.path().join("pas-vieja.db");
    fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-b", "main"]);
    fs::write(repo.join("README.md"), "hola\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-m", "init"]);
    git(
        &repo,
        &[
            "worktree",
            "add",
            "-b",
            "feat/vieja",
            wt_path.to_str().unwrap(),
            "main",
        ],
    );

    // Crear DB primero con el esquema actual y luego simular versión 21 sin branch_owned.
    let proj_id = {
        let store = Store::open(&db_path).unwrap();
        store.add_project(&repo, Some("demo")).unwrap().id
    };
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute(
            "INSERT INTO worktrees (id, project_id, branch, base, path, session_id, state, created_at, place_index)
             VALUES ('wt-old', ?1, 'feat/vieja', 'main', ?2, NULL, 'active', 1, 1)",
            [&proj_id, &wt_path.to_string_lossy().to_string()],
        )
        .unwrap();
        // Simular fila vieja anterior a la migración (branch_owned = 0 / ausente).
        conn.execute("PRAGMA user_version = 21", []).unwrap();
    }

    let store = Store::open(&db_path).unwrap();
    let wt = store.get_worktree("wt-old").unwrap();
    assert!(
        !wt.branch_owned,
        "las filas viejas deben quedar branch_owned=false"
    );

    worktree::remove(&store, &wt.id, true).unwrap();
    assert!(
        branch_exists(&repo, "feat/vieja"),
        "fila migrada debe conservar la rama"
    );
}

#[tokio::test]
async fn sesion_fallida_no_borra_rama_previa() {
    let env = setup_env();
    git(&env.repo, &["branch", "feat/preexistente", "main"]);
    let config = Config {
        worktrees_dir: Some(env.worktrees_dir.clone()),
        ..Config::default()
    };
    let store = Store::open(&env.db_path).unwrap();
    let mgr = Manager::with_config(500, store, None, None, config, Arc::new(NoopNotifier));

    let res = mgr.create(CreateParams {
        command: vec!["/no/existe/este/binario-xyz".into()],
        cwd: env.repo.clone(),
        title: Some("falla".into()),
        env: BTreeMap::new(),
        cols: 80,
        rows: 24,
        project_id: Some(env.project_id.clone()),
        account_id: None,
        mode: Mode::Terminal,
        worktree: Some(WorktreeRequest {
            branch: Some("feat/preexistente".into()),
            base: Some("main".into()),
        }),
        worktree_id: None,
        parent_id: None,
        auto_close: false,
    });
    assert!(
        res.is_err(),
        "crear sesión con binario inválido debe fallar"
    );
    assert!(
        branch_exists(&env.repo, "feat/preexistente"),
        "fallar al abrir la sesión no debe borrar una rama previa del usuario"
    );
}

#[test]
fn rama_abierta_en_otro_lado_no_traba_el_borrado() {
    let env = setup_env();
    let wt = worktree::create(
        &env.store,
        Some(&env.worktrees_dir),
        WorktreeCreateParams {
            project_id: env.project_id.clone(),
            branch: Some("feat/movida".into()),
            base: Some("main".into()),
            agent: None,
            title: None,
            remote: None,
        },
    )
    .unwrap();
    assert!(wt.branch_owned);

    // Simular que la carpeta se borró manualmente y la rama quedó abierta en otro worktree.
    let other_wt = env._tmp.path().join("other-wt");
    fs::remove_dir_all(&wt.path).unwrap();
    git(&env.repo, &["worktree", "prune"]);
    git(
        &env.repo,
        &["worktree", "add", other_wt.to_str().unwrap(), "feat/movida"],
    );

    let res = worktree::remove(&env.store, &wt.id, false);
    assert!(
        res.is_ok(),
        "si falla git branch -D porque la rama está abierta en otro lado, el borrado igual debe terminar: {res:?}"
    );
    assert_eq!(
        env.store.get_worktree(&wt.id).unwrap().state,
        WorktreeState::Removed
    );
    assert!(
        branch_exists(&env.repo, "feat/movida"),
        "la rama abierta en otro lado se conserva"
    );
    let _ = env.db_path;
}

fn create_wt(env: &Env, branch: &str) -> pas_core::protocol::WorktreeInfo {
    worktree::create(
        &env.store,
        Some(&env.worktrees_dir),
        WorktreeCreateParams {
            project_id: env.project_id.clone(),
            branch: Some(branch.into()),
            base: Some("main".into()),
            agent: None,
            title: None,
            remote: None,
        },
    )
    .unwrap()
}

fn status_of(env: &Env, id: &str) -> pas_core::protocol::WorktreeStatus {
    worktree::list(&env.store, &env.project_id)
        .unwrap()
        .into_iter()
        .find(|i| i.info.id == id)
        .expect("worktree debe aparecer en list")
        .status
}

#[test]
fn git_roto_cuenta_como_riesgo() {
    let env = setup_env();
    let wt = create_wt(&env, "feat/roto");
    // Corromper el archivo .git del worktree para que git status falle.
    fs::write(wt.path.join(".git"), "gitdir: /no/existe/este/gitdir\n").unwrap();

    let st = status_of(&env, &wt.id);
    assert!(
        st.check_error.is_some(),
        "git roto debe reportar check_error: {st:?}"
    );
    assert!(st.at_risk, "git roto debe marcar at_risk=true: {st:?}");
    assert!(
        worktree::remove(&env.store, &wt.id, false).is_err(),
        "no debe permitir borrar sin confirmar cuando git falla"
    );
}

#[test]
fn base_renombrada_cuenta_como_riesgo() {
    let env = setup_env();
    let wt = create_wt(&env, "feat/base-movida");
    git(&env.repo, &["branch", "-m", "main", "trunk"]);

    let st = status_of(&env, &wt.id);
    assert!(
        st.check_error
            .as_deref()
            .is_some_and(|e| e.contains("No existe la rama base `main`")),
        "debe avisar que no existe la rama base: {st:?}"
    );
    assert!(st.at_risk, "base inexistente debe marcar at_risk=true");
}

#[test]
fn commits_despues_del_merge_son_riesgo() {
    let env = setup_env();
    let wt = create_wt(&env, "feat/post-merge");
    fs::write(wt.path.join("a.txt"), "uno\n").unwrap();
    git(&wt.path, &["add", "."]);
    git(&wt.path, &["commit", "-m", "uno"]);
    worktree::merge(&env.store, &wt.id).unwrap();

    // Nuevo commit después de haber mergeado.
    fs::write(wt.path.join("b.txt"), "dos\n").unwrap();
    git(&wt.path, &["add", "."]);
    git(&wt.path, &["commit", "-m", "dos"]);

    let st = status_of(&env, &wt.id);
    assert!(
        !st.merged,
        "con commits posteriores no sigue mergeada: {st:?}"
    );
    assert!(st.ahead > 0, "debe tener ahead > 0: {st:?}");
    assert!(st.at_risk, "debe marcar at_risk=true: {st:?}");
}

#[test]
fn squash_en_base_no_es_riesgo() {
    let env = setup_env();
    let wt = create_wt(&env, "feat/squash");
    fs::write(wt.path.join("sq.txt"), "squash\n").unwrap();
    git(&wt.path, &["add", "."]);
    git(&wt.path, &["commit", "-m", "squash commit"]);

    git(&env.repo, &["merge", "--squash", "feat/squash"]);
    git(&env.repo, &["commit", "-m", "squash merged"]);

    let st = status_of(&env, &wt.id);
    assert!(
        st.merged,
        "squash en base debe detectarse como merged: {st:?}"
    );
    assert!(
        !st.at_risk,
        "squash ya integrado no debe ser at_risk: {st:?}"
    );
}

#[test]
fn squash_en_upstream_no_es_riesgo() {
    let env = setup_env();
    let remote = env._tmp.path().join("remote.git");
    fs::create_dir_all(&remote).unwrap();
    git(&remote, &["init", "--bare", "-b", "main"]);
    git(
        &env.repo,
        &["remote", "add", "origin", remote.to_str().unwrap()],
    );
    git(&env.repo, &["push", "-u", "origin", "main"]);

    let wt = create_wt(&env, "feat/squash-up");
    fs::write(wt.path.join("squ.txt"), "squash upstream\n").unwrap();
    git(&wt.path, &["add", "."]);
    git(&wt.path, &["commit", "-m", "squash upstream commit"]);

    // Hacer el squash en un clone separado y pushear a origin/main; el main local queda atrás.
    let other = env._tmp.path().join("other-clone");
    git(
        env._tmp.path(),
        &["clone", remote.to_str().unwrap(), other.to_str().unwrap()],
    );
    git(
        &other,
        &[
            "fetch",
            env.repo.to_str().unwrap(),
            "feat/squash-up:feat/squash-up",
        ],
    );
    git(&other, &["merge", "--squash", "feat/squash-up"]);
    git(&other, &["commit", "-m", "squash in upstream"]);
    git(&other, &["push", "origin", "main"]);
    git(&env.repo, &["fetch", "origin"]);

    let st = status_of(&env, &wt.id);
    assert!(
        st.merged,
        "squash en main@{{upstream}} debe detectarse como merged: {st:?}"
    );
    assert!(
        !st.at_risk,
        "squash en upstream no debe ser at_risk: {st:?}"
    );
}

#[test]
fn squash_revertido_es_riesgo() {
    let env = setup_env();
    let wt = create_wt(&env, "feat/squash-rev");
    fs::write(wt.path.join("rev.txt"), "contenido\n").unwrap();
    git(&wt.path, &["add", "."]);
    git(&wt.path, &["commit", "-m", "rev commit"]);

    git(&env.repo, &["merge", "--squash", "feat/squash-rev"]);
    git(&env.repo, &["commit", "-m", "squash merged"]);
    git(&env.repo, &["revert", "--no-edit", "HEAD"]);

    let st = status_of(&env, &wt.id);
    assert!(
        !st.merged,
        "squash revertido no debe marcarse merged: {st:?}"
    );
    assert!(st.at_risk, "squash revertido debe marcarse at_risk: {st:?}");
}

#[test]
fn commits_en_head_suelto_son_riesgo() {
    let env = setup_env();
    let wt = create_wt(&env, "feat/detached");
    git(&wt.path, &["checkout", "--detach", "HEAD"]);
    fs::write(wt.path.join("d.txt"), "suelto\n").unwrap();
    git(&wt.path, &["add", "."]);
    git(&wt.path, &["commit", "-m", "commit suelto"]);

    let st = status_of(&env, &wt.id);
    assert_eq!(
        st.detached_commits, 1,
        "debe contar 1 commit suelto: {st:?}"
    );
    assert!(st.at_risk, "commit en HEAD suelto debe ser at_risk: {st:?}");
}

#[test]
fn env_distinto_es_riesgo() {
    let env = setup_env();
    fs::write(env.repo.join(".gitignore"), ".env\n").unwrap();
    git(&env.repo, &["add", ".gitignore"]);
    git(&env.repo, &["commit", "-m", "gitignore"]);
    fs::write(env.repo.join(".env"), "A=1\n").unwrap();

    let wt = create_wt(&env, "feat/env-diff");
    fs::write(wt.path.join(".env"), "A=2\n").unwrap();

    let st = status_of(&env, &wt.id);
    assert!(st.ignored_files.contains(&".env".to_string()), "{st:?}");
    assert!(st.at_risk, ".env distinto debe ser at_risk: {st:?}");
}

#[test]
fn env_igual_no_es_riesgo() {
    let env = setup_env();
    fs::write(env.repo.join(".gitignore"), ".env\n").unwrap();
    git(&env.repo, &["add", ".gitignore"]);
    git(&env.repo, &["commit", "-m", "gitignore"]);
    fs::write(env.repo.join(".env"), "A=1\n").unwrap();

    let wt = create_wt(&env, "feat/env-same");
    fs::write(wt.path.join(".env"), "A=1\n").unwrap();

    let st = status_of(&env, &wt.id);
    assert!(
        st.ignored_files.is_empty(),
        ".env idéntico no debe listarse: {st:?}"
    );
    assert!(!st.at_risk, ".env idéntico no debe ser at_risk: {st:?}");
}

#[test]
fn carpeta_ignorada_con_documentos_es_riesgo() {
    let env = setup_env();
    fs::write(env.repo.join(".gitignore"), "notas/\n").unwrap();
    git(&env.repo, &["add", ".gitignore"]);
    git(&env.repo, &["commit", "-m", "gitignore notas"]);

    let wt = create_wt(&env, "feat/notas");
    fs::create_dir_all(wt.path.join("notas")).unwrap();
    fs::write(wt.path.join("notas/plan.md"), "importante\n").unwrap();

    let st = status_of(&env, &wt.id);
    assert!(
        st.ignored_files.iter().any(|f| f == "notas/"),
        "carpeta ignorada con archivo nuevo debe reportarse con '/': {st:?}"
    );
    assert!(
        st.at_risk,
        "carpeta ignorada con documentos debe ser at_risk: {st:?}"
    );
}

#[test]
fn node_modules_no_es_riesgo() {
    let env = setup_env();
    fs::write(env.repo.join(".gitignore"), "node_modules/\n").unwrap();
    git(&env.repo, &["add", ".gitignore"]);
    git(&env.repo, &["commit", "-m", "gitignore nm"]);

    let wt = create_wt(&env, "feat/nm");
    fs::create_dir_all(wt.path.join("node_modules/pkg")).unwrap();
    fs::write(
        wt.path.join("node_modules/pkg/index.js"),
        "module.exports = {}\n",
    )
    .unwrap();

    let st = status_of(&env, &wt.id);
    assert!(
        st.ignored_files.is_empty(),
        "node_modules se saltea: {st:?}"
    );
    assert!(!st.at_risk, "node_modules no debe ser at_risk: {st:?}");
}

#[test]
fn show_untracked_no_no_oculta_archivos() {
    let env = setup_env();
    git(&env.repo, &["config", "status.showUntrackedFiles", "no"]);
    let wt = create_wt(&env, "feat/untracked");
    fs::write(wt.path.join("nuevo.txt"), "sin trackear\n").unwrap();

    let st = status_of(&env, &wt.id);
    assert!(st.uncommitted.contains(&"nuevo.txt".to_string()), "{st:?}");
    assert!(st.at_risk, "archivo sin trackear debe ser at_risk: {st:?}");
}

#[test]
fn nombre_con_acentos_y_espacios() {
    let env = setup_env();
    let wt = create_wt(&env, "feat/acentos");
    fs::write(wt.path.join("diseño final.txt"), "hola\n").unwrap();

    let st = status_of(&env, &wt.id);
    assert!(
        st.uncommitted.contains(&"diseño final.txt".to_string()),
        "el nombre con acentos y espacios debe salir intacto: {st:?}"
    );
    assert!(st.at_risk);
}

#[tokio::test]
async fn sin_confirmar_no_cierra_terminal_rapida_ni_quita_confianza() {
    let env = setup_env();
    let wt = create_wt(&env, "feat/orden-loss");
    fs::write(wt.path.join("sucio.txt"), "no borrar\n").unwrap();

    let store = Store::open(&env.db_path).unwrap();
    let mgr = Arc::new(Manager::with_config(
        500,
        store,
        None,
        None,
        Config {
            worktrees_dir: Some(env.worktrees_dir.clone()),
            ..Config::default()
        },
        Arc::new(NoopNotifier),
    ));

    // Abrir terminal rápida en el worktree.
    let quick = mgr
        .quick_open(&env.project_id, Some(&wt.id))
        .expect("debe abrir terminal rápida");

    // Marcar confianza en el worktree usando un HOME temporal.
    let fake_home = env._tmp.path().join("home");
    fs::create_dir_all(&fake_home).unwrap();
    pasd::agent_trust::mark_trusted(pas_core::protocol::AgentKind::Claude, &fake_home, &wt.path)
        .unwrap();
    let claude_json = fake_home.join(".claude.json");
    let trust_before = fs::read_to_string(&claude_json).unwrap();

    // Llamar al RPC worktree.remove sin confirmar.
    let prev_home = std::env::var_os("HOME");
    unsafe { std::env::set_var("HOME", &fake_home) };
    let res = pasd::rpc::dispatch(
        &mgr,
        pas_core::protocol::Request {
            jsonrpc: "2.0".into(),
            id: 1,
            method: pas_core::protocol::METHOD_WORKTREE_REMOVE.into(),
            params: serde_json::json!({ "id": wt.id, "confirm_loss": false }),
        },
    )
    .await;
    match prev_home {
        Some(v) => unsafe { std::env::set_var("HOME", v) },
        None => unsafe { std::env::remove_var("HOME") },
    }

    assert!(res.error.is_some(), "debe pedir confirmación por pérdida");
    let quick_still_alive = mgr.get(&quick.session_id).is_ok();
    assert!(
        quick_still_alive,
        "sin confirmar no debe cerrar la terminal rápida"
    );
    let trust_after = fs::read_to_string(&claude_json).unwrap();
    assert_eq!(
        trust_after, trust_before,
        "sin confirmar no debe quitar la confianza"
    );
}

#[tokio::test]
async fn sesion_viva_impide_borrar_aun_confirmando() {
    let env = setup_env();
    let wt = create_wt(&env, "feat/sesion-viva");

    let store = Store::open(&env.db_path).unwrap();
    let mgr = Arc::new(Manager::with_config(
        500,
        store,
        None,
        None,
        Config {
            worktrees_dir: Some(env.worktrees_dir.clone()),
            ..Config::default()
        },
        Arc::new(NoopNotifier),
    ));

    let sess = mgr
        .create(CreateParams {
            command: vec!["sleep".into(), "30".into()],
            cwd: wt.path.clone(),
            title: Some("mi-agente".into()),
            env: BTreeMap::new(),
            cols: 80,
            rows: 24,
            project_id: Some(env.project_id.clone()),
            account_id: None,
            mode: Mode::Terminal,
            worktree: None,
            worktree_id: Some(wt.id.clone()),
            parent_id: None,
            auto_close: false,
        })
        .unwrap();

    let res = pasd::rpc::dispatch(
        &mgr,
        pas_core::protocol::Request {
            jsonrpc: "2.0".into(),
            id: 2,
            method: pas_core::protocol::METHOD_WORKTREE_REMOVE.into(),
            params: serde_json::json!({ "id": wt.id, "confirm_loss": true }),
        },
    )
    .await;
    let err = res
        .error
        .expect("sesión viva debe impedir borrar aun confirmando");
    assert!(
        err.message.contains("mi-agente") && err.message.contains("feat/sesion-viva"),
        "el mensaje debe nombrar rama y sesión: {}",
        err.message
    );
    assert!(wt.path.exists(), "la carpeta no debe borrarse");

    mgr.kill(&sess.info().id).unwrap();
}

#[tokio::test]
async fn sesion_terminada_permite_borrar() {
    let env = setup_env();
    let wt = create_wt(&env, "feat/sesion-fin");

    let store = Store::open(&env.db_path).unwrap();
    let mgr = Arc::new(Manager::with_config(
        500,
        store,
        None,
        None,
        Config {
            worktrees_dir: Some(env.worktrees_dir.clone()),
            ..Config::default()
        },
        Arc::new(NoopNotifier),
    ));

    let sess = mgr
        .create(CreateParams {
            command: vec!["true".into()],
            cwd: wt.path.clone(),
            title: Some("ya-termino".into()),
            env: BTreeMap::new(),
            cols: 80,
            rows: 24,
            project_id: Some(env.project_id.clone()),
            account_id: None,
            mode: Mode::Terminal,
            worktree: None,
            worktree_id: Some(wt.id.clone()),
            parent_id: None,
            auto_close: false,
        })
        .unwrap();

    // Esperar a que termine.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    loop {
        if matches!(
            sess.info().state,
            pas_core::protocol::SessionState::Exited { .. }
        ) {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "la sesión de prueba no terminó"
        );
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }

    let res = pasd::rpc::dispatch(
        &mgr,
        pas_core::protocol::Request {
            jsonrpc: "2.0".into(),
            id: 3,
            method: pas_core::protocol::METHOD_WORKTREE_REMOVE.into(),
            params: serde_json::json!({ "id": wt.id, "confirm_loss": false }),
        },
    )
    .await;
    assert!(
        res.error.is_none(),
        "con sesión terminada debe permitir borrar: {:?}",
        res.error
    );
    assert!(!wt.path.exists());
}

#[tokio::test]
async fn sesion_interrumpida_permite_borrar() {
    let env = setup_env();
    let wt = create_wt(&env, "feat/sesion-interrumpida");
    let persist_dir = env._tmp.path().join("sessions");
    fs::create_dir_all(&persist_dir).unwrap();

    // Crear una sesión viva y reabrir Manager para que quede como Interrupted.
    {
        let store = Store::open(&env.db_path).unwrap();
        let mgr1 = Manager::with_config(
            500,
            store,
            None,
            Some(persist_dir.clone()),
            Config {
                worktrees_dir: Some(env.worktrees_dir.clone()),
                ..Config::default()
            },
            Arc::new(NoopNotifier),
        );
        let _sess = mgr1
            .create(CreateParams {
                command: vec!["sleep".into(), "30".into()],
                cwd: wt.path.clone(),
                title: Some("interrumpida".into()),
                env: BTreeMap::new(),
                cols: 80,
                rows: 24,
                project_id: Some(env.project_id.clone()),
                account_id: None,
                mode: Mode::Terminal,
                worktree: None,
                worktree_id: Some(wt.id.clone()),
                parent_id: None,
                auto_close: false,
            })
            .unwrap();
        drop(mgr1);
    }

    let store2 = Store::open(&env.db_path).unwrap();
    let mgr2 = Arc::new(Manager::with_config(
        500,
        store2,
        None,
        Some(persist_dir),
        Config {
            worktrees_dir: Some(env.worktrees_dir.clone()),
            ..Config::default()
        },
        Arc::new(NoopNotifier),
    ));
    let res = pasd::rpc::dispatch(
        &mgr2,
        pas_core::protocol::Request {
            jsonrpc: "2.0".into(),
            id: 4,
            method: pas_core::protocol::METHOD_WORKTREE_REMOVE.into(),
            params: serde_json::json!({ "id": wt.id, "confirm_loss": false }),
        },
    )
    .await;
    assert!(
        res.error.is_none(),
        "una sesión Interrupted no debe impedir borrar: {:?}",
        res.error
    );
    assert!(!wt.path.exists());
}

#[tokio::test]
async fn teardown_que_crea_ignorado_frena_el_borrado() {
    let env = setup_env();
    fs::write(env.repo.join(".gitignore"), "notas-privadas.txt\n").unwrap();
    git(&env.repo, &["add", ".gitignore"]);
    git(&env.repo, &["commit", "-m", "gitignore notas-privadas"]);

    let wt = create_wt(&env, "feat/teardown-ignorado");
    env.store
        .set_setup_local(
            &env.project_id,
            &pas_core::protocol::SetupConfig {
                teardown: vec!["echo secreto > notas-privadas.txt".into()],
                ..pas_core::protocol::SetupConfig::default()
            },
        )
        .unwrap();

    let res = worktree::remove_with_teardown(&env.store, &wt.id, false).await;
    assert!(
        matches!(
            res,
            Err(worktree::WorktreeError::ConfirmLossRequired { .. })
        ),
        "si el teardown crea un archivo ignorado nuevo, no se debe borrar sin confirmar: {res:?}"
    );
    assert!(wt.path.exists(), "la carpeta del worktree debe conservarse");
    assert!(
        wt.path.join("notas-privadas.txt").exists(),
        "el archivo creado por el teardown debe seguir ahí"
    );
}

#[test]
fn nombre_ignorado_no_utf8_es_riesgo() {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;

    let env = setup_env();
    fs::write(env.repo.join(".gitignore"), "raro*\n").unwrap();
    git(&env.repo, &["add", ".gitignore"]);
    git(&env.repo, &["commit", "-m", "gitignore raro"]);

    let wt = create_wt(&env, "feat/no-utf8");
    let bad_name = OsStr::from_bytes(b"raro-\xff\xfe.txt");
    fs::write(wt.path.join(bad_name), "dato importante\n").unwrap();

    let st = status_of(&env, &wt.id);
    assert!(
        !st.ignored_files.is_empty(),
        "un archivo ignorado con bytes no UTF-8 debe contarse como riesgo: {st:?}"
    );
    assert!(st.at_risk, "debe marcar at_risk=true: {st:?}");
}

#[test]
fn base_inexistente_con_rama_no_owned_no_es_riesgo() {
    let env = setup_env();
    git(&env.repo, &["branch", "feat/ajena-base", "main"]);
    let wt = worktree::create(
        &env.store,
        Some(&env.worktrees_dir),
        WorktreeCreateParams {
            project_id: env.project_id.clone(),
            branch: Some("feat/ajena-base".into()),
            base: Some("main".into()),
            agent: None,
            title: None,
            remote: None,
        },
    )
    .unwrap();
    assert!(!wt.branch_owned);

    git(&env.repo, &["branch", "-m", "main", "trunk"]);
    let st = status_of(&env, &wt.id);
    assert!(
        st.check_error.is_none(),
        "si la rama no es de pas, la base inexistente no es riesgo ni error: {st:?}"
    );
    assert!(!st.at_risk, "no debe marcar at_risk=true: {st:?}");
}
