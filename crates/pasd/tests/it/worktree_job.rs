use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use pas_core::protocol::{
    CreateParams, ERR_WORKTREE_BRANCH_EXISTS, METHOD_DAEMON_PING, METHOD_WORKTREE_CANCEL,
    METHOD_WORKTREE_JOB, METHOD_WORKTREE_START, Mode, Request, SetupConfig, SetupStepState,
    WorktreeCreateParams, WorktreeJob, WorktreeJobOutcome, WorktreeJobStepKind, WorktreeSource,
    WorktreeStartParams, WorktreeStartResult,
};
use pasd::config::Config;
use pasd::manager::Manager;
use pasd::notify::NoopNotifier;
use pasd::rpc;
use pasd::server;
use pasd::store::Store;
use pasd::worktree;
use pasd::worktree_job::{parse_git_progress, push_log_line, redact_credentials};
use serde_json::json;
use tempfile::TempDir;

use crate::ENV_LOCK;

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

struct TestRepoEnv {
    _tmp: TempDir,
    repo: PathBuf,
    _remote: PathBuf,
    worktrees_dir: PathBuf,
    mgr: Arc<Manager>,
    project_id: String,
}

fn setup_repo_env() -> TestRepoEnv {
    let tmp = TempDir::new().unwrap();
    let remote = tmp.path().join("remote.git");
    let repo = tmp.path().join("repo");
    let worktrees_dir = tmp.path().join("worktrees");
    fs::create_dir_all(&remote).unwrap();
    fs::create_dir_all(&repo).unwrap();
    fs::create_dir_all(&worktrees_dir).unwrap();

    git(&remote, &["init", "--bare", "-b", "main"]);
    git(&repo, &["init", "-b", "main"]);
    fs::write(repo.join("README.md"), "hola\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-m", "init"]);
    git(
        &repo,
        &["remote", "add", "origin", remote.to_str().unwrap()],
    );
    git(&repo, &["push", "-u", "origin", "main"]);

    let store = Store::open(&tmp.path().join("pas.db")).unwrap();
    let proj = store.add_project(&repo, Some("demo")).unwrap();
    let config = Config {
        worktrees_dir: Some(worktrees_dir.clone()),
        ..Config::default()
    };
    let mgr = Manager::with_config(500, store, None, None, config, Arc::new(NoopNotifier));

    TestRepoEnv {
        _tmp: tmp,
        repo,
        _remote: remote,
        worktrees_dir,
        mgr,
        project_id: proj.id,
    }
}

fn push_pr_ref(env: &TestRepoEnv, number: u64, branch: &str) {
    git(&env.repo, &["checkout", "-b", branch]);
    fs::write(env.repo.join("pr.txt"), format!("pr {number}\n")).unwrap();
    git(&env.repo, &["add", "."]);
    git(&env.repo, &["commit", "-m", "pr commit"]);
    git(
        &env.repo,
        &["push", "origin", &format!("HEAD:refs/pull/{number}/head")],
    );
    git(&env.repo, &["checkout", "main"]);
    git(&env.repo, &["branch", "-D", branch]);
}

fn write_fake_gh(dir: &Path, script: &str) -> PathBuf {
    let path = dir.join("fake-gh");
    fs::write(&path, script).unwrap();
    let mut perms = fs::metadata(&path).unwrap().permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&path, perms).unwrap();
    path
}

async fn wait_job_done(mgr: &Arc<Manager>, job_id: &str) -> WorktreeJob {
    let start = Instant::now();
    loop {
        let job = mgr.get_worktree_job(job_id).unwrap();
        if !matches!(job.outcome, WorktreeJobOutcome::Running) {
            return job;
        }
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "timeout esperando trabajo {job_id}: {job:?}"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

#[test]
fn avance_de_archivos() {
    let p = parse_git_progress("Updating files:  37% (3120/8400)\r").unwrap();
    assert_eq!(p.done, 3120);
    assert_eq!(p.total, 8400);
    assert!(parse_git_progress("Checking out files:  50% (10/20)").is_some());
    assert!(parse_git_progress("Receiving objects:  80% (8/10)").is_none());
    assert!(parse_git_progress("Resolving deltas:  40% (4/10)").is_none());

    let mut tail = vec!["$ git worktree add ...".to_string()];
    push_log_line(&mut tail, "Updating files:  10% (840/8400)".into(), true);
    push_log_line(&mut tail, "Updating files:  37% (3120/8400)".into(), true);
    assert_eq!(tail.len(), 2);
    assert_eq!(tail[1], "Updating files:  37% (3120/8400)");
}

#[test]
fn detalle_sin_credenciales() {
    let raw =
        "fatal: unable to access 'https://usuario:secreto123@github.com/org/repo.git/': failed";
    let clean = redact_credentials(raw);
    assert!(!clean.contains("usuario"));
    assert!(!clean.contains("secreto123"));
    assert!(clean.contains("https://github.com/org/repo.git/"));
}

#[tokio::test]
async fn start_responde_antes_de_que_termine_git() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::UnixStream;

    let _env_guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let env = setup_repo_env();
    let gh = write_fake_gh(
        env._tmp.path(),
        "#!/bin/sh\nsleep 3\necho '{\"headRefName\":\"feat/lento\",\"isCrossRepository\":false}'\n",
    );
    unsafe { std::env::set_var("PAS_GH_BIN", &gh) };

    let sock = env._tmp.path().join("pas.sock");
    let listener = server::bind(&sock).unwrap();
    let mgr_srv = Arc::clone(&env.mgr);
    let srv_task = tokio::spawn(async move {
        let _ = server::serve(listener, mgr_srv).await;
    });

    let stream = UnixStream::connect(&sock).await.unwrap();
    let (r, mut w) = stream.into_split();
    let mut lines = BufReader::new(r).lines();

    let started = Instant::now();
    let start_req = json!(Request {
        jsonrpc: "2.0".into(),
        id: 1,
        method: METHOD_WORKTREE_START.into(),
        params: json!(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Pr { number: 77 },
        }),
    });
    w.write_all(format!("{start_req}\n").as_bytes())
        .await
        .unwrap();
    let start_line = lines.next_line().await.unwrap().unwrap();
    let start_elapsed = started.elapsed();
    let start_resp: pas_core::protocol::Response = serde_json::from_str(&start_line).unwrap();
    let start_res: WorktreeStartResult =
        serde_json::from_value(start_resp.result.unwrap()).unwrap();
    assert!(
        start_elapsed < Duration::from_millis(500),
        "start tardó {start_elapsed:?}"
    );

    let ping_started = Instant::now();
    let ping_req = json!(Request {
        jsonrpc: "2.0".into(),
        id: 2,
        method: METHOD_DAEMON_PING.into(),
        params: json!({}),
    });
    w.write_all(format!("{ping_req}\n").as_bytes())
        .await
        .unwrap();
    let ping_line = lines.next_line().await.unwrap().unwrap();
    let ping_resp: pas_core::protocol::Response = serde_json::from_str(&ping_line).unwrap();
    assert!(ping_resp.error.is_none());
    assert!(ping_started.elapsed() < Duration::from_millis(500));

    let cancel_req = json!(Request {
        jsonrpc: "2.0".into(),
        id: 3,
        method: METHOD_WORKTREE_CANCEL.into(),
        params: json!({ "job_id": start_res.job_id }),
    });
    w.write_all(format!("{cancel_req}\n").as_bytes())
        .await
        .unwrap();
    let _ = lines.next_line().await.unwrap();

    let final_job = wait_job_done(&env.mgr, &start_res.job_id).await;
    assert!(matches!(final_job.outcome, WorktreeJobOutcome::Cancelled));
    srv_task.abort();
    unsafe { std::env::remove_var("PAS_GH_BIN") };
}

#[tokio::test]
async fn pr_recorre_los_pasos_y_termina() {
    let _env_guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let env = setup_repo_env();
    push_pr_ref(&env, 128, "feat/pr-128");
    let gh = write_fake_gh(
        env._tmp.path(),
        "#!/bin/sh\necho '{\"headRefName\":\"feat/pr-128\"}'\n",
    );
    unsafe { std::env::set_var("PAS_GH_BIN", &gh) };

    let res = env
        .mgr
        .start_worktree_job(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Pr { number: 128 },
        })
        .unwrap();
    let job = wait_job_done(&env.mgr, &res.job_id).await;

    assert_eq!(
        job.steps.iter().map(|s| s.kind).collect::<Vec<_>>(),
        vec![
            WorktreeJobStepKind::ReadPr,
            WorktreeJobStepKind::Fetch,
            WorktreeJobStepKind::Create,
        ]
    );
    assert!(job.steps.iter().all(|s| s.state == SetupStepState::Done));
    assert!(job.steps.iter().all(|s| s.ms.is_some()));
    match job.outcome {
        WorktreeJobOutcome::Done { worktree, .. } => {
            assert_eq!(worktree.branch, "feat/pr-128");
            assert!(worktree.path.exists());
        }
        other => panic!("esperaba Done, obtuve {other:?}"),
    }
    unsafe { std::env::remove_var("PAS_GH_BIN") };
}

fn install_blocking_post_checkout_hook(repo: &Path, pid_file: &Path) {
    let hooks_dir = repo.join(".git").join("hooks");
    fs::create_dir_all(&hooks_dir).unwrap();
    let hook = hooks_dir.join("post-checkout");
    fs::write(
        &hook,
        format!("#!/bin/sh\necho $$ > {}\nsleep 30\n", pid_file.display()),
    )
    .unwrap();
    let mut perms = fs::metadata(&hook).unwrap().permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&hook, perms).unwrap();
}

#[tokio::test]
async fn cancelar_mata_y_limpia() {
    let env = setup_repo_env();
    let pid_file = env._tmp.path().join("hook.pid");
    install_blocking_post_checkout_hook(&env.repo, &pid_file);

    let res = env
        .mgr
        .start_worktree_job(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Branch {
                branch: Some("feat/cancelada".into()),
                base: Some("main".into()),
                agent: None,
                title: None,
                remote: None,
            },
        })
        .unwrap();

    let deadline = Instant::now() + Duration::from_secs(3);
    while !pid_file.exists() && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(pid_file.exists(), "post-checkout hook no escribió su pid");
    let pid: i32 = fs::read_to_string(&pid_file)
        .unwrap()
        .trim()
        .parse()
        .unwrap();

    env.mgr.cancel_worktree_job(&res.job_id);
    let job = wait_job_done(&env.mgr, &res.job_id).await;
    assert!(matches!(job.outcome, WorktreeJobOutcome::Cancelled));

    tokio::time::sleep(Duration::from_millis(100)).await;
    let alive = unsafe { libc::kill(pid, 0) == 0 };
    assert!(!alive, "el proceso hook {pid} debería haber muerto");

    let wt_path = env.worktrees_dir.join("demo").join("feat-cancelada");
    assert!(
        !wt_path.exists(),
        "la carpeta del worktree cancelado no debe quedar"
    );
    let wt_list = git(&env.repo, &["worktree", "list", "--porcelain"]);
    assert!(
        !wt_list.contains("feat-cancelada"),
        "el worktree cancelado no debe quedar registrado: {wt_list}"
    );
    let branch_exists = Command::new("git")
        .arg("-C")
        .arg(&env.repo)
        .args([
            "show-ref",
            "--verify",
            "--quiet",
            "refs/heads/feat/cancelada",
        ])
        .status()
        .unwrap()
        .success();
    assert!(
        !branch_exists,
        "la rama creada por el trabajo cancelado debe borrarse"
    );

    // Cancelar un trabajo terminado no hace nada y no falla.
    let resp = rpc::dispatch(
        &env.mgr,
        Request {
            jsonrpc: "2.0".into(),
            id: 9,
            method: METHOD_WORKTREE_CANCEL.into(),
            params: json!({ "job_id": res.job_id }),
        },
    )
    .await;
    assert!(resp.error.is_none());
}

#[tokio::test]
async fn cancelar_no_borra_rama_previa() {
    let env = setup_repo_env();
    git(&env.repo, &["branch", "feat/previa"]);
    let before = git(&env.repo, &["rev-parse", "feat/previa"]);

    let pid_file = env._tmp.path().join("hook_prev.pid");
    install_blocking_post_checkout_hook(&env.repo, &pid_file);

    let res = env
        .mgr
        .start_worktree_job(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Branch {
                branch: Some("feat/previa".into()),
                base: None,
                agent: None,
                title: None,
                remote: None,
            },
        })
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    while !pid_file.exists() && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(pid_file.exists(), "post-checkout hook no escribió su pid");
    env.mgr.cancel_worktree_job(&res.job_id);
    let job = wait_job_done(&env.mgr, &res.job_id).await;
    assert!(matches!(job.outcome, WorktreeJobOutcome::Cancelled));

    let after = git(&env.repo, &["rev-parse", "feat/previa"]);
    assert_eq!(
        after, before,
        "la rama previa debe seguir intacta en el mismo commit"
    );
}

#[tokio::test]
async fn rama_abierta_informa_donde() {
    let env = setup_repo_env();
    let res = env
        .mgr
        .start_worktree_job(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Branch {
                branch: Some("main".into()),
                base: None,
                agent: None,
                title: None,
                remote: None,
            },
        })
        .unwrap();
    let job = wait_job_done(&env.mgr, &res.job_id).await;
    match job.outcome {
        WorktreeJobOutcome::Failed {
            code,
            existing_worktree,
            ..
        } => {
            assert_eq!(code, ERR_WORKTREE_BRANCH_EXISTS);
            assert_eq!(existing_worktree, Some(env.repo.clone()));
        }
        other => panic!("esperaba Failed con existing_worktree, obtuve {other:?}"),
    }
}

#[tokio::test]
async fn sin_red_falla_en_fetch() {
    let env = setup_repo_env();
    git(
        &env.repo,
        &[
            "remote",
            "set-url",
            "origin",
            "/tmp/pas-remoto-inexistente-xyz.git",
        ],
    );
    let res = env
        .mgr
        .start_worktree_job(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Branch {
                branch: Some("feat/remota".into()),
                base: None,
                agent: None,
                title: None,
                remote: Some("origin/feat/remota".into()),
            },
        })
        .unwrap();
    let job = wait_job_done(&env.mgr, &res.job_id).await;
    let fetch_step = job
        .steps
        .iter()
        .find(|s| s.kind == WorktreeJobStepKind::Fetch)
        .unwrap();
    assert_eq!(fetch_step.state, SetupStepState::Failed);
    assert!(matches!(job.outcome, WorktreeJobOutcome::Failed { .. }));
}

#[tokio::test]
async fn session_create_con_worktree_id_corre_la_preparacion_y_no_borra_si_falla() {
    let env = setup_repo_env();
    // Configurar setup local para comprobar que corre.
    let marker = env._tmp.path().join("setup-ran.txt");
    env.mgr
        .store()
        .set_setup_local(
            &env.project_id,
            &SetupConfig {
                setup: vec![format!("touch {}", marker.display())],
                wait_for_setup: false,
                ..SetupConfig::default()
            },
        )
        .unwrap();

    let wt = worktree::create(
        env.mgr.store(),
        Some(&env.worktrees_dir),
        WorktreeCreateParams {
            project_id: env.project_id.clone(),
            branch: Some("feat/adjunto".into()),
            base: Some("main".into()),
            agent: None,
            title: None,
            remote: None,
        },
    )
    .unwrap();

    // Si abrir la sesión falla (comando inexistente), el worktree NO se borra.
    let err = env.mgr.create(CreateParams {
        command: vec!["comando-que-no-existe-pas-test".into()],
        cwd: wt.path.clone(),
        title: Some("falla".into()),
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
    });
    assert!(err.is_err());
    assert!(
        wt.path.exists(),
        "el worktree adjunto no debe borrarse si falla la sesión"
    );

    // Ahora sí abrimos una sesión válida con worktree_id.
    let session = env
        .mgr
        .create(CreateParams {
            command: vec!["sleep".into(), "10".into()],
            cwd: wt.path.clone(),
            title: Some("valida".into()),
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
    assert_eq!(
        session.info().worktree.as_ref().map(|w| w.id.as_str()),
        Some(wt.id.as_str())
    );

    // Esperar a que corra la preparación.
    let deadline = Instant::now() + Duration::from_secs(5);
    while !marker.exists() && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(
        marker.exists(),
        "la preparación del proyecto debería correr con worktree_id"
    );
    let _ = env.mgr.kill(&session.info().id);
}

#[test]
fn rama_local_existente_con_remoto() {
    let env = setup_repo_env();
    // Crear rama local y remota con el mismo nombre.
    git(&env.repo, &["checkout", "-b", "feat/local-y-remota"]);
    fs::write(env.repo.join("f.txt"), "1\n").unwrap();
    git(&env.repo, &["add", "."]);
    git(&env.repo, &["commit", "-m", "branch commit"]);
    git(&env.repo, &["push", "-u", "origin", "feat/local-y-remota"]);
    git(&env.repo, &["checkout", "main"]);

    let wt = worktree::create(
        env.mgr.store(),
        Some(&env.worktrees_dir),
        WorktreeCreateParams {
            project_id: env.project_id.clone(),
            branch: Some("feat/local-y-remota".into()),
            base: None,
            agent: None,
            title: None,
            remote: Some("origin/feat/local-y-remota".into()),
        },
    )
    .expect("no debe fallar con --track cuando la rama local ya existe");
    assert!(wt.path.exists());
    assert_eq!(wt.branch, "feat/local-y-remota");
}

#[tokio::test]
async fn worktree_job_rpc_retorna_el_trabajo() {
    let env = setup_repo_env();
    let res = env
        .mgr
        .start_worktree_job(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Branch {
                branch: Some("feat/rpc".into()),
                base: Some("main".into()),
                agent: None,
                title: None,
                remote: None,
            },
        })
        .unwrap();
    let _ = wait_job_done(&env.mgr, &res.job_id).await;
    let resp = rpc::dispatch(
        &env.mgr,
        Request {
            jsonrpc: "2.0".into(),
            id: 42,
            method: METHOD_WORKTREE_JOB.into(),
            params: json!({ "job_id": res.job_id }),
        },
    )
    .await;
    assert!(resp.error.is_none());
    let job: WorktreeJob = serde_json::from_value(resp.result.unwrap()).unwrap();
    assert_eq!(job.id, res.job_id);
    assert!(matches!(job.outcome, WorktreeJobOutcome::Done { .. }));
}

#[tokio::test]
async fn colision_feat_slash_vs_feat_dash_no_borra_worktree_ajeno() {
    let env = setup_repo_env();
    let existing = worktree::create(
        env.mgr.store(),
        Some(&env.worktrees_dir),
        WorktreeCreateParams {
            project_id: env.project_id.clone(),
            branch: Some("feat-x".into()),
            base: Some("main".into()),
            agent: None,
            title: None,
            remote: None,
        },
    )
    .unwrap();
    let dirty_file = existing.path.join("no-borrar.txt");
    fs::write(&dirty_file, "trabajo sin commitear\n").unwrap();

    // `feat/x` mapea a la misma carpeta `feat-x`.
    let res = env
        .mgr
        .start_worktree_job(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Branch {
                branch: Some("feat/x".into()),
                base: Some("main".into()),
                agent: None,
                title: None,
                remote: None,
            },
        })
        .unwrap();
    let job = wait_job_done(&env.mgr, &res.job_id).await;
    assert!(matches!(job.outcome, WorktreeJobOutcome::Failed { .. }));
    assert!(
        dirty_file.exists(),
        "el archivo ajeno sin commitear debe seguir ahí"
    );
    assert_eq!(
        fs::read_to_string(&dirty_file).unwrap(),
        "trabajo sin commitear\n"
    );
}

#[tokio::test]
async fn carpeta_ocupada_falla_sin_borrarla() {
    let env = setup_repo_env();
    let occupied = env.worktrees_dir.join("demo").join("feat-ocupada");
    fs::create_dir_all(&occupied).unwrap();
    let marker = occupied.join("mio.txt");
    fs::write(&marker, "conservar\n").unwrap();

    let res = env
        .mgr
        .start_worktree_job(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Branch {
                branch: Some("feat/ocupada".into()),
                base: Some("main".into()),
                agent: None,
                title: None,
                remote: None,
            },
        })
        .unwrap();
    let job = wait_job_done(&env.mgr, &res.job_id).await;
    assert!(matches!(job.outcome, WorktreeJobOutcome::Failed { .. }));
    assert!(marker.exists(), "la carpeta ocupada no debe borrarse");
}

#[tokio::test]
async fn nieto_con_stderr_heredado_no_cuelga_el_trabajo() {
    let _env_guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let env = setup_repo_env();
    let gh = write_fake_gh(
        env._tmp.path(),
        "#!/bin/sh\nsetsid sleep 30 >/dev/null &\necho '{\"headRefName\":\"feat/nieto\",\"isCrossRepository\":false}'\nexit 0\n",
    );
    unsafe { std::env::set_var("PAS_GH_BIN", &gh) };

    let res = env
        .mgr
        .start_worktree_job(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Pr { number: 99 },
        })
        .unwrap();
    let started = Instant::now();
    let job = wait_job_done(&env.mgr, &res.job_id).await;
    assert!(
        started.elapsed() < Duration::from_secs(3),
        "el nieto con stderr heredado colgó el trabajo: {:?}",
        started.elapsed()
    );
    let read_step = job
        .steps
        .iter()
        .find(|s| s.kind == WorktreeJobStepKind::ReadPr)
        .unwrap();
    assert_eq!(read_step.state, SetupStepState::Done);
    unsafe { std::env::remove_var("PAS_GH_BIN") };
}

#[tokio::test]
async fn detalle_emite_comando_durante_fetch() {
    let _env_guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let env = setup_repo_env();
    let gh = write_fake_gh(
        env._tmp.path(),
        "#!/bin/sh\nsleep 0.4\necho '{\"headRefName\":\"feat/log\",\"isCrossRepository\":false}'\n",
    );
    unsafe { std::env::set_var("PAS_GH_BIN", &gh) };

    let mut rx = env.mgr.subscribe_events();
    let res = env
        .mgr
        .start_worktree_job(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Pr { number: 88 },
        })
        .unwrap();

    let mut saw_cmd_while_running = false;
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if let Ok(Ok(ev)) = tokio::time::timeout(Duration::from_millis(100), rx.recv()).await
            && ev.method == pas_core::protocol::EVENT_WORKTREE_JOB
        {
            let job: WorktreeJob = serde_json::from_value(ev.params).unwrap();
            if job.id == res.job_id
                && matches!(job.outcome, WorktreeJobOutcome::Running)
                && job.log_tail.iter().any(|l| l.starts_with("$ "))
            {
                saw_cmd_while_running = true;
                break;
            }
        }
    }
    env.mgr.cancel_worktree_job(&res.job_id);
    let _ = wait_job_done(&env.mgr, &res.job_id).await;
    assert!(
        saw_cmd_while_running,
        "el comando `$ ...` debe emitirse en vivo mientras corre"
    );
    unsafe { std::env::remove_var("PAS_GH_BIN") };
}

#[tokio::test]
async fn pr_de_fork_usa_rama_pas_pr_numero() {
    let _env_guard = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let env = setup_repo_env();
    push_pr_ref(&env, 200, "feat/fork-src");
    let gh = write_fake_gh(
        env._tmp.path(),
        "#!/bin/sh\necho '{\"headRefName\":\"main\",\"isCrossRepository\":true}'\n",
    );
    unsafe { std::env::set_var("PAS_GH_BIN", &gh) };

    let res = env
        .mgr
        .start_worktree_job(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Pr { number: 200 },
        })
        .unwrap();
    let job = wait_job_done(&env.mgr, &res.job_id).await;
    match job.outcome {
        WorktreeJobOutcome::Done { worktree, .. } => {
            assert_eq!(worktree.branch, "pas/pr-200");
        }
        other => panic!("PR de fork debe abrirse en pas/pr-200, obtuve {other:?}"),
    }
    unsafe { std::env::remove_var("PAS_GH_BIN") };
}

#[tokio::test]
async fn worktree_id_valida_project_id_y_no_bloquea_con_interrupted() {
    let env = setup_repo_env();
    let other_dir = env._tmp.path().join("otro-repo");
    fs::create_dir_all(&other_dir).unwrap();
    git(&other_dir, &["init", "-b", "main"]);
    fs::write(other_dir.join("a.txt"), "x\n").unwrap();
    git(&other_dir, &["add", "."]);
    git(&other_dir, &["commit", "-m", "init"]);
    let other_proj = env
        .mgr
        .store()
        .add_project(&other_dir, Some("otro"))
        .unwrap();

    let wt = worktree::create(
        env.mgr.store(),
        Some(&env.worktrees_dir),
        WorktreeCreateParams {
            project_id: env.project_id.clone(),
            branch: Some("feat/proj-check".into()),
            base: Some("main".into()),
            agent: None,
            title: None,
            remote: None,
        },
    )
    .unwrap();

    let mismatch = env.mgr.create(CreateParams {
        command: vec!["sleep".into(), "5".into()],
        cwd: wt.path.clone(),
        title: Some("mismatch".into()),
        env: BTreeMap::new(),
        cols: 80,
        rows: 24,
        project_id: Some(other_proj.id),
        account_id: None,
        mode: Mode::Terminal,
        worktree: None,
        worktree_id: Some(wt.id.clone()),
        parent_id: None,
        auto_close: false,
    });
    assert!(
        mismatch.is_err(),
        "debe fallar si project_id no coincide con el worktree"
    );
}

#[tokio::test]
async fn cancelar_no_hace_prune_de_otros_worktrees() {
    let env = setup_repo_env();
    // Crear otro worktree y mover su carpeta fuera (simula disco desmontado).
    let other_wt = worktree::create(
        env.mgr.store(),
        Some(&env.worktrees_dir),
        WorktreeCreateParams {
            project_id: env.project_id.clone(),
            branch: Some("feat/disco-afuera".into()),
            base: Some("main".into()),
            agent: None,
            title: None,
            remote: None,
        },
    )
    .unwrap();
    let moved_path = env._tmp.path().join("disco-afuera-movido");
    fs::rename(&other_wt.path, &moved_path).unwrap();

    // Cancelar un trabajo nuevo durante create.
    let pid_file = env._tmp.path().join("hook_prune.pid");
    install_blocking_post_checkout_hook(&env.repo, &pid_file);
    let res = env
        .mgr
        .start_worktree_job(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Branch {
                branch: Some("feat/otro-cancelado".into()),
                base: Some("main".into()),
                agent: None,
                title: None,
                remote: None,
            },
        })
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    while !pid_file.exists() && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    env.mgr.cancel_worktree_job(&res.job_id);
    let _ = wait_job_done(&env.mgr, &res.job_id).await;

    let wt_list = git(&env.repo, &["worktree", "list", "--porcelain"]);
    assert!(
        wt_list.contains("feat/disco-afuera"),
        "cancelar no debe hacer prune de otros worktrees faltantes: {wt_list}"
    );
}

#[tokio::test]
async fn job_id_incluye_pid_para_no_colisionar_tras_reinicio() {
    let env = setup_repo_env();
    let res = env
        .mgr
        .start_worktree_job(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Branch {
                branch: Some("feat/id-unico".into()),
                base: Some("main".into()),
                agent: None,
                title: None,
                remote: None,
            },
        })
        .unwrap();
    let _ = wait_job_done(&env.mgr, &res.job_id).await;
    assert_ne!(res.job_id, "wtj-1", "job_id no debe reiniciar en wtj-1");
    assert!(
        res.job_id
            .starts_with(&format!("wtj-{}-", std::process::id())),
        "job_id debe incluir pid y marca de tiempo: {}",
        res.job_id
    );
}

#[tokio::test]
async fn errores_de_fetch_create_y_gh_en_criollo_sin_salida_cruda() {
    let env = setup_repo_env();

    // 1. Fetch falla (remoto apuntando a carpeta inexistente).
    let dead_remote = env._tmp.path().join("no-existe.git");
    git(
        &env.repo,
        &["remote", "set-url", "origin", dead_remote.to_str().unwrap()],
    );
    let fetch_res = env
        .mgr
        .start_worktree_job(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Branch {
                branch: Some("feat/no-fetch".into()),
                base: None,
                agent: None,
                title: None,
                remote: Some("origin/main".into()),
            },
        })
        .unwrap();
    let fetch_job = wait_job_done(&env.mgr, &fetch_res.job_id).await;
    match fetch_job.outcome {
        WorktreeJobOutcome::Failed { message, .. } => {
            assert_eq!(
                message,
                "No pude llegar al remoto. Revisá tu conexión y que tengas acceso al repositorio, y reintentá."
            );
            assert!(
                fetch_job
                    .log_tail
                    .iter()
                    .any(|l| l.contains("no-existe.git") || l.contains("fatal:")),
                "el detalle crudo de git debe quedar en log_tail: {:?}",
                fetch_job.log_tail
            );
        }
        other => panic!("esperaba Failed en fetch, llegó {other:?}"),
    }

    // 2. Create falla con error de git (conflicto de ref feat/a vs feat/a/b en git worktree add).
    git(&env.repo, &["branch", "feat/conflict", "main"]);
    let create_res = env
        .mgr
        .start_worktree_job(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Branch {
                branch: Some("feat/conflict/sub".into()),
                base: Some("main".into()),
                agent: None,
                title: None,
                remote: None,
            },
        })
        .unwrap();
    let create_job = wait_job_done(&env.mgr, &create_res.job_id).await;
    match create_job.outcome {
        WorktreeJobOutcome::Failed { message, .. } => {
            assert_eq!(
                message,
                "Git no pudo crear la carpeta del worktree. Mirá el detalle y reintentá."
            );
            assert!(
                create_job
                    .log_tail
                    .iter()
                    .any(|l| l.contains("fatal:") || l.contains("error:")),
                "el detalle crudo de git debe quedar en log_tail: {:?}",
                create_job.log_tail
            );
        }
        other => panic!("esperaba Failed en create, llegó {other:?}"),
    }

    // 3. gh sin sesión conserva el aviso de gh auth login.
    let _env_guard = ENV_LOCK.lock().unwrap();
    let fake_gh = write_fake_gh(
        env._tmp.path(),
        "#!/bin/sh\necho 'To get started with GitHub CLI, please run: gh auth login' >&2\nexit 1\n",
    );
    let prev_gh = std::env::var_os("PAS_GH_BIN");
    unsafe { std::env::set_var("PAS_GH_BIN", &fake_gh) };
    let pr_res = env
        .mgr
        .start_worktree_job(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Pr { number: 42 },
        })
        .unwrap();
    let pr_job = wait_job_done(&env.mgr, &pr_res.job_id).await;
    match prev_gh {
        Some(v) => unsafe { std::env::set_var("PAS_GH_BIN", v) },
        None => unsafe { std::env::remove_var("PAS_GH_BIN") },
    }
    match pr_job.outcome {
        WorktreeJobOutcome::Failed { message, .. } => {
            assert!(
                message.contains("gh auth login"),
                "debe conservar el aviso de gh auth login: {message}"
            );
            assert!(
                !message.contains("To get started"),
                "no debe incluir la salida cruda de gh en inglés: {message}"
            );
        }
        other => panic!("esperaba Failed en gh sin sesión, llegó {other:?}"),
    }
}

#[tokio::test]
async fn pr_con_force_push_actualiza_la_ref_local() {
    let _env_guard = ENV_LOCK.lock().unwrap();
    let env = setup_repo_env();
    let fake_gh = write_fake_gh(
        env._tmp.path(),
        "#!/bin/sh\necho '{\"headRefName\":\"feat/force-pr\",\"isCrossRepository\":false}'\n",
    );
    let prev_gh = std::env::var_os("PAS_GH_BIN");
    unsafe { std::env::set_var("PAS_GH_BIN", &fake_gh) };

    // Primer commit del PR #77.
    push_pr_ref(&env, 77, "feat/force-pr");
    let first_res = env
        .mgr
        .start_worktree_job(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Pr { number: 77 },
        })
        .unwrap();
    let first_job = wait_job_done(&env.mgr, &first_res.job_id).await;
    assert!(
        matches!(first_job.outcome, WorktreeJobOutcome::Done { .. }),
        "primer fetch del PR debe andar: {:?}",
        first_job.outcome
    );

    // Reescribir refs/pull/77/head con un commit hermano (no fast-forward).
    git(&env.repo, &["checkout", "-b", "feat/force-pr-v2", "main"]);
    fs::write(env.repo.join("pr-v2.txt"), "commit hermano\n").unwrap();
    git(&env.repo, &["add", "."]);
    git(&env.repo, &["commit", "-m", "pr force pushed"]);
    let new_sha = git(&env.repo, &["rev-parse", "HEAD"]);
    git(
        &env.repo,
        &["push", "--force", "origin", "HEAD:refs/pull/77/head"],
    );
    git(&env.repo, &["checkout", "main"]);
    git(&env.repo, &["branch", "-D", "feat/force-pr-v2"]);

    // Segundo fetch del PR #77 debe actualizar refs/remotes/origin/pas-pr-77 al commit nuevo.
    let second_res = env
        .mgr
        .start_worktree_job(WorktreeStartParams {
            project_id: env.project_id.clone(),
            source: WorktreeSource::Pr { number: 77 },
        })
        .unwrap();
    let second_job = wait_job_done(&env.mgr, &second_res.job_id).await;
    match prev_gh {
        Some(v) => unsafe { std::env::set_var("PAS_GH_BIN", v) },
        None => unsafe { std::env::remove_var("PAS_GH_BIN") },
    }

    let local_ref = git(&env.repo, &["rev-parse", "refs/remotes/origin/pas-pr-77"]);
    assert_eq!(
        local_ref, new_sha,
        "refs/remotes/origin/pas-pr-77 debe apuntar al commit nuevo tras force-push; job={:?}",
        second_job.outcome
    );
}
