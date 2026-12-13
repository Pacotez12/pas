use std::io::Read;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

use pas_core::protocol::{
    ERR_INVALID_PARAMS, ERR_ORIGIN_EXISTS, ERR_PROJECT_NOT_FOUND, GhAccount, GhRepo, ProjectInfo,
    RepoAssociateMode, RepoAssociateParams, RepoAssociateResult, RepoFolderState,
    RepoInspectResult, RpcError,
};
use serde::Deserialize;

use crate::pr::gh::{GhError, GhRunner};
use crate::remote::read_origin_url;
use crate::store::{Store, StoreError};

const GH_TIMEOUT: Duration = Duration::from_secs(20);
const GIT_LOCAL_TIMEOUT: Duration = Duration::from_secs(30);
const GIT_FETCH_TIMEOUT: Duration = Duration::from_secs(120);
const GIT_CLONE_TIMEOUT: Duration = Duration::from_secs(600);

#[derive(Debug, thiserror::Error)]
pub enum RepoAssociateError {
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(
        "No hay cuentas de GitHub conectadas. Corré gh auth login en una terminal y volvé a abrir esto."
    )]
    NoAccounts,
    #[error("{0}")]
    InvalidInput(String),
    #[error(
        "Esta carpeta está dentro del repo {}. Asociá ese repo en lugar de una subcarpeta.",
        toplevel.display()
    )]
    NestedInRepo { toplevel: PathBuf },
    #[error(
        "Esta carpeta ya tiene un remoto origin distinto ({existing}). Confirmá si querés reemplazarlo."
    )]
    OriginExists { existing: String },
    #[error("{0}")]
    CommandFailed(String),
}

impl RepoAssociateError {
    pub fn into_rpc_error(self) -> RpcError {
        match self {
            Self::Store(err) => crate::rpc::store_error_to_rpc(err),
            Self::OriginExists { .. } => RpcError {
                code: ERR_ORIGIN_EXISTS,
                message: self.to_string(),
            },
            Self::InvalidInput(_)
            | Self::NoAccounts
            | Self::NestedInRepo { .. }
            | Self::CommandFailed(_) => RpcError {
                code: ERR_INVALID_PARAMS,
                message: self.to_string(),
            },
        }
    }
}

pub fn validate_gh_account(account: &str) -> Result<&str, RepoAssociateError> {
    if is_valid_github_segment(account) {
        Ok(account)
    } else {
        Err(RepoAssociateError::InvalidInput(
            "La cuenta de GitHub no es válida. Elegí una de la lista y volvé a intentar.".into(),
        ))
    }
}

pub fn validate_name_with_owner(repo: &str) -> Result<(&str, &str), RepoAssociateError> {
    let Some((owner, name)) = repo.split_once('/') else {
        return Err(RepoAssociateError::InvalidInput(
            "El repositorio debe tener el formato dueño/nombre. Elegí uno de la lista y volvé a intentar.".into(),
        ));
    };
    if !is_valid_github_segment(owner) || !is_valid_github_segment(name) {
        return Err(RepoAssociateError::InvalidInput(
            "El nombre del repositorio contiene caracteres inválidos. Elegí uno válido y volvé a intentar.".into(),
        ));
    }
    Ok((owner, name))
}

fn is_valid_github_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment != "."
        && segment != ".."
        && !segment.starts_with('-')
        && segment
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

pub fn list_gh_accounts(
    gh: &dyn GhRunner,
    cwd: &Path,
) -> Result<Vec<GhAccount>, RepoAssociateError> {
    let output = gh
        .run(cwd, &["auth", "status"], GH_TIMEOUT)
        .map_err(map_gh_error)?;
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let accounts = parse_gh_auth_status(&combined);
    if accounts.is_empty() {
        return Err(RepoAssociateError::NoAccounts);
    }
    Ok(accounts)
}

fn parse_gh_auth_status(text: &str) -> Vec<GhAccount> {
    let mut current_host = String::from("github.com");
    let mut accounts: Vec<GhAccount> = Vec::new();

    for raw_line in text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !raw_line.starts_with(char::is_whitespace)
            && !trimmed.contains(' ')
            && trimmed.contains('.')
        {
            current_host = trimmed.to_owned();
            continue;
        }
        if let Some(after) = trimmed.split(" account ").nth(1) {
            if let Some(login) = after.split_whitespace().next() {
                let login = login.trim_matches(|c: char| {
                    !c.is_ascii_alphanumeric() && c != '-' && c != '_' && c != '.'
                });
                if is_valid_github_segment(login)
                    && !accounts
                        .iter()
                        .any(|a| a.host == current_host && a.login == login)
                {
                    accounts.push(GhAccount {
                        login: login.to_owned(),
                        host: current_host.clone(),
                        active: false,
                    });
                }
            }
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("- Active account:") {
            let active = rest.trim().eq_ignore_ascii_case("true");
            if let Some(last) = accounts.last_mut() {
                last.active = active;
            }
        }
    }

    if accounts.len() == 1 && !accounts[0].active {
        accounts[0].active = true;
    }
    accounts
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawGhRepo {
    name_with_owner: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    is_private: bool,
    #[serde(default)]
    pushed_at: Option<String>,
}

pub fn list_gh_repos(
    gh: &dyn GhRunner,
    cwd: &Path,
    account: &str,
) -> Result<Vec<GhRepo>, RepoAssociateError> {
    let account = validate_gh_account(account)?;
    let output = gh
        .run(
            cwd,
            &[
                "repo",
                "list",
                account,
                "--json",
                "nameWithOwner,description,isPrivate,pushedAt",
                "--limit",
                "100",
            ],
            GH_TIMEOUT,
        )
        .map_err(map_gh_error)?;

    if !output.status.success() {
        let detail = combine_output(&output);
        if is_no_auth_detail(&detail) {
            return Err(RepoAssociateError::NoAccounts);
        }
        return Err(RepoAssociateError::CommandFailed(classify_remote_error(
            &detail,
            "No pude listar los repositorios de GitHub.",
        )));
    }

    let raw: Vec<RawGhRepo> = serde_json::from_slice(&output.stdout).map_err(|_| {
        RepoAssociateError::CommandFailed(
            "No pude leer la lista de repositorios que devolvió gh. Volvé a intentar.".into(),
        )
    })?;

    let mut repos: Vec<GhRepo> = raw
        .into_iter()
        .filter(|r| validate_name_with_owner(&r.name_with_owner).is_ok())
        .map(|r| GhRepo {
            name_with_owner: r.name_with_owner,
            description: r.description.unwrap_or_default().trim().to_owned(),
            is_private: r.is_private,
            pushed_at: r.pushed_at.unwrap_or_default(),
        })
        .collect();

    repos.sort_by(|a, b| b.pushed_at.cmp(&a.pushed_at));
    Ok(repos)
}

pub fn inspect_project_folder(
    store: &Store,
    project_id: &str,
) -> Result<RepoInspectResult, RepoAssociateError> {
    let project = store.get_project(project_id)?;
    inspect_project_path(&project)
}

pub fn inspect_project_path(
    project: &ProjectInfo,
) -> Result<RepoInspectResult, RepoAssociateError> {
    if !project.path.is_dir() {
        return Err(RepoAssociateError::InvalidInput(format!(
            "La carpeta del proyecto no existe ({}). Revisá que siga en disco y volvé a intentar.",
            project.path.display()
        )));
    }

    let _is_repo_root = detect_repo_root(&project.path)?;

    if let Some(origin_url) = read_origin_url(&project.path) {
        return Ok(RepoInspectResult {
            project_id: project.id.clone(),
            path: project.path.clone(),
            folder_state: RepoFolderState::HasOrigin,
            origin_url: Some(origin_url),
        });
    }

    let empty = is_dir_empty(&project.path).map_err(StoreError::Io)?;
    Ok(RepoInspectResult {
        project_id: project.id.clone(),
        path: project.path.clone(),
        folder_state: if empty {
            RepoFolderState::Empty
        } else {
            RepoFolderState::HasFiles
        },
        origin_url: None,
    })
}

pub fn associate_project_repo(
    store: &Store,
    gh: &dyn GhRunner,
    params: &RepoAssociateParams,
) -> Result<RepoAssociateResult, RepoAssociateError> {
    validate_name_with_owner(&params.repo)?;
    let project = store.get_project(&params.project_id)?;
    let (mode, origin_url) =
        associate_project_path(&project, gh, &params.repo, params.replace_origin)?;
    let updated = store.sync_project_remote_group(&project.id)?;
    Ok(RepoAssociateResult {
        project: updated,
        mode,
        origin_url,
    })
}

pub fn associate_project_path(
    project: &ProjectInfo,
    gh: &dyn GhRunner,
    repo: &str,
    replace_origin: bool,
) -> Result<(RepoAssociateMode, String), RepoAssociateError> {
    validate_name_with_owner(repo)?;
    if !project.path.is_dir() {
        return Err(RepoAssociateError::InvalidInput(format!(
            "La carpeta del proyecto no existe ({}). Revisá que siga en disco y volvé a intentar.",
            project.path.display()
        )));
    }

    let is_repo_root = detect_repo_root(&project.path)?;

    let existing_origin = read_origin_url(&project.path);
    if let Some(existing) = existing_origin.as_deref()
        && !replace_origin
    {
        return Err(RepoAssociateError::OriginExists {
            existing: existing.to_owned(),
        });
    }

    let url = resolve_repo_url(gh, &project.path, repo)?;

    let mode = if let Some(prev_origin) = existing_origin.as_deref() {
        run_git_checked(
            &project.path,
            &["remote", "set-url", "origin", &url],
            GIT_LOCAL_TIMEOUT,
            "No pude actualizar el remoto origin.",
        )?;
        if let Err(err) = run_git_checked(
            &project.path,
            &["fetch", "origin"],
            GIT_FETCH_TIMEOUT,
            "No pude traer el historial desde GitHub.",
        ) {
            let _ = run_git_with_timeout(
                &project.path,
                &["remote", "set-url", "origin", prev_origin],
                GIT_LOCAL_TIMEOUT,
            );
            return Err(err);
        }
        RepoAssociateMode::Connected
    } else if is_dir_empty(&project.path).map_err(StoreError::Io)? {
        run_git_checked(
            &project.path,
            &["clone", &url, "."],
            GIT_CLONE_TIMEOUT,
            "No pude clonar el repositorio en esta carpeta.",
        )?;
        RepoAssociateMode::Cloned
    } else {
        if !is_repo_root {
            run_git_checked(
                &project.path,
                &["init"],
                GIT_LOCAL_TIMEOUT,
                "No pude inicializar git en esta carpeta.",
            )?;
        }
        run_git_checked(
            &project.path,
            &["remote", "add", "origin", &url],
            GIT_LOCAL_TIMEOUT,
            "No pude agregar el remoto origin.",
        )?;
        if let Err(err) = run_git_checked(
            &project.path,
            &["fetch", "origin"],
            GIT_FETCH_TIMEOUT,
            "No pude traer el historial desde GitHub.",
        ) {
            let _ = run_git_with_timeout(
                &project.path,
                &["remote", "remove", "origin"],
                GIT_LOCAL_TIMEOUT,
            );
            return Err(err);
        }
        RepoAssociateMode::Connected
    };

    Ok((mode, url))
}

fn detect_repo_root(path: &Path) -> Result<bool, RepoAssociateError> {
    let output = run_git_with_timeout(path, &["rev-parse", "--show-toplevel"], GIT_LOCAL_TIMEOUT)?;
    if !output.status.success() {
        let detail = combine_output(&output);
        let lower = detail.to_ascii_lowercase();
        if lower.contains("not a git repository") || lower.contains("no es un repositorio git") {
            return Ok(false);
        }
        return Err(RepoAssociateError::CommandFailed(classify_remote_error(
            &detail,
            "No pude revisar el estado git de la carpeta.",
        )));
    }
    let raw = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if raw.is_empty() {
        return Ok(false);
    }
    let toplevel = PathBuf::from(raw);
    let toplevel_canon = std::fs::canonicalize(&toplevel).unwrap_or(toplevel);
    let path_canon = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    if toplevel_canon != path_canon {
        return Err(RepoAssociateError::NestedInRepo {
            toplevel: toplevel_canon,
        });
    }
    Ok(true)
}

fn resolve_repo_url(
    gh: &dyn GhRunner,
    cwd: &Path,
    repo: &str,
) -> Result<String, RepoAssociateError> {
    let use_ssh = match gh.run(cwd, &["config", "get", "git_protocol"], GH_TIMEOUT) {
        Ok(out) if out.status.success() => String::from_utf8_lossy(&out.stdout)
            .trim()
            .eq_ignore_ascii_case("ssh"),
        Ok(_) => false,
        Err(GhError::Missing) => return Err(map_gh_error(GhError::Missing)),
        Err(_) => false,
    };

    let view = gh
        .run(
            cwd,
            &["repo", "view", repo, "--json", "url,sshUrl"],
            GH_TIMEOUT,
        )
        .map_err(map_gh_error)?;
    if !view.status.success() {
        let detail = combine_output(&view);
        if is_no_auth_detail(&detail) {
            return Err(RepoAssociateError::NoAccounts);
        }
        return Err(RepoAssociateError::CommandFailed(classify_remote_error(
            &detail,
            "No pude consultar el repositorio en GitHub.",
        )));
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct RepoUrls {
        #[serde(default)]
        url: Option<String>,
        #[serde(default)]
        ssh_url: Option<String>,
    }

    let urls: RepoUrls = serde_json::from_slice(&view.stdout).map_err(|_| {
        RepoAssociateError::CommandFailed(
            "No pude leer la dirección del repositorio que devolvió gh. Volvé a intentar.".into(),
        )
    })?;

    let picked = if use_ssh {
        urls.ssh_url.or(urls.url)
    } else {
        urls.url.or(urls.ssh_url)
    }
    .map(|u| u.trim().to_owned())
    .filter(|u| !u.is_empty() && !u.starts_with('-'))
    .ok_or_else(|| {
        RepoAssociateError::CommandFailed(
            "GitHub no devolvió una dirección válida para este repositorio. Revisá los permisos y volvé a intentar.".into(),
        )
    })?;

    Ok(picked)
}

fn is_dir_empty(path: &Path) -> std::io::Result<bool> {
    Ok(std::fs::read_dir(path)?.next().is_none())
}

fn run_git_checked(
    cwd: &Path,
    args: &[&str],
    timeout: Duration,
    fallback_prefix: &str,
) -> Result<(), RepoAssociateError> {
    let output = run_git_with_timeout(cwd, args, timeout)?;
    if output.status.success() {
        return Ok(());
    }
    let detail = combine_output(&output);
    Err(RepoAssociateError::CommandFailed(classify_remote_error(
        &detail,
        fallback_prefix,
    )))
}

fn run_git_with_timeout(
    cwd: &Path,
    args: &[&str],
    timeout: Duration,
) -> Result<Output, RepoAssociateError> {
    run_git_program_with_timeout(Path::new("git"), cwd, args, timeout)
}

pub fn run_git_program_with_timeout(
    program: &Path,
    cwd: &Path,
    args: &[&str],
    timeout: Duration,
) -> Result<Output, RepoAssociateError> {
    let mut child = Command::new(program)
        .process_group(0)
        .current_dir(cwd)
        .env("LC_ALL", "C")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                RepoAssociateError::CommandFailed(
                    "No encontré git instalado. Instalalo y volvé a intentar.".into(),
                )
            } else {
                RepoAssociateError::CommandFailed(format!(
                    "No pude ejecutar git: {e}. Revisá el entorno y volvé a intentar."
                ))
            }
        })?;

    let mut stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();
    let out = std::thread::spawn(move || {
        let mut b = Vec::new();
        stdout.read_to_end(&mut b).map(|_| b)
    });
    let err = std::thread::spawn(move || {
        let mut b = Vec::new();
        stderr.read_to_end(&mut b).map(|_| b)
    });

    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait().map_err(|e| {
            RepoAssociateError::CommandFailed(format!(
                "Falló la espera de git: {e}. Volvé a intentar."
            ))
        })? {
            if out.is_finished() && err.is_finished() {
                return Ok(Output {
                    status,
                    stdout: out.join().unwrap_or(Ok(Vec::new())).unwrap_or_default(),
                    stderr: err.join().unwrap_or(Ok(Vec::new())).unwrap_or_default(),
                });
            }
        }
        if start.elapsed() >= timeout {
            unsafe {
                libc::kill(-(child.id() as i32), libc::SIGKILL);
            }
            let _ = child.kill();
            let _ = child.wait();
            return Err(RepoAssociateError::CommandFailed(
                "git tardó demasiado en responder y cancelé la operación. Revisá tu conexión a internet y volvé a intentar.".into(),
            ));
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn map_gh_error(err: GhError) -> RepoAssociateError {
    match err {
        GhError::Missing => RepoAssociateError::CommandFailed(
            "No encontré gh. Instalalo (https://cli.github.com) y corré gh auth login en una terminal.".into(),
        ),
        GhError::Timeout => RepoAssociateError::CommandFailed(
            "GitHub tardó demasiado en responder. Revisá tu conexión y volvé a intentar.".into(),
        ),
        GhError::Io(e) => RepoAssociateError::CommandFailed(format!(
            "No pude ejecutar gh: {e}. Revisá la instalación y volvé a intentar."
        )),
    }
}

fn combine_output(output: &Output) -> String {
    format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    )
    .trim()
    .to_owned()
}

fn is_no_auth_detail(detail: &str) -> bool {
    let lower = detail.to_ascii_lowercase();
    lower.contains("not logged into")
        || lower.contains("gh auth login")
        || lower.contains("no github hosts")
}

fn classify_remote_error(detail: &str, fallback_prefix: &str) -> String {
    let lower = detail.to_ascii_lowercase();
    if lower.contains("could not resolve host")
        || lower.contains("failed to connect")
        || lower.contains("network is unreachable")
        || lower.contains("connection refused")
        || lower.contains("connection timed out")
        || lower.contains("error connecting")
        || lower.contains("temporary failure in name resolution")
    {
        return "No me pude conectar con GitHub. Revisá tu conexión a internet y volvé a intentar."
            .into();
    }
    if lower.contains("repository not found")
        || lower.contains("could not resolve to a repository")
        || lower.contains("http 404")
        || lower.contains("does not exist")
    {
        return "No encontré ese repositorio en GitHub. Verificá que exista y que tengas acceso con esta cuenta.".into();
    }
    if lower.contains("permission denied")
        || lower.contains("authentication failed")
        || lower.contains("http 403")
        || lower.contains("http 401")
        || lower.contains("permission to")
        || lower.contains("could not read from remote repository")
    {
        return "GitHub rechazó el permiso para acceder al repositorio. Revisá tu sesión con gh auth status o tu clave SSH y volvé a intentar.".into();
    }
    let first_line = detail
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("Error desconocido");
    format!("{fallback_prefix} ({first_line}). Revisá la configuración y volvé a intentar.")
}

pub fn project_not_found_code() -> i32 {
    ERR_PROJECT_NOT_FOUND
}
