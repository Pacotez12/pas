use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::process::Stdio;
use std::time::{Duration, Instant};

use pas_core::protocol::{
    ERR_INVALID_PARAMS, ERR_WORKTREE_BRANCH_EXISTS, ERR_WORKTREE_CONFIRM_REQUIRED,
    ERR_WORKTREE_DIRTY_MAIN, ERR_WORKTREE_GIT_FAILED, ERR_WORKTREE_MERGE_CONFLICT,
    ERR_WORKTREE_WRONG_BASE, ProjectInfo, RpcError, WorktreeBranch, WorktreeBranchesResult,
    WorktreeCreateParams, WorktreeInfo, WorktreeListItem, WorktreeState, WorktreeStatus,
    WorktreeSuggestBranchParams, WorktreeSuggestBranchResult,
};

use crate::rpc::store_error_to_rpc;
use crate::store::{Store, StoreError};

#[derive(Debug, thiserror::Error)]
pub enum WorktreeError {
    #[error(transparent)]
    Store(#[from] StoreError),

    #[error(
        "No hay una carpeta configurada para crear worktrees. Configurá `worktrees_dir` o pasá `--data-dir`."
    )]
    NoWorktreesDir,

    #[error(
        "El repositorio está en HEAD desacoplado. Cambiá a una rama o indicá una rama base en \"Desde\"."
    )]
    DetachedHead,

    #[error(
        "La carpeta {} ya existe y está ocupada. Movela, borrala o elegí otro nombre de rama.",
        .path.display()
    )]
    TargetPathOccupied { path: PathBuf },

    #[error("La rama `{branch}` ya existe. Elegí otro nombre de rama.")]
    BranchAlreadyExists { branch: String },

    #[error(
        "La rama `{branch}` ya está abierta en {}. Abrí ese worktree o elegí otro nombre de rama.",
        .path.display()
    )]
    BranchAlreadyCheckedOut { branch: String, path: PathBuf },

    #[error(
        "El nombre de rama `{branch}` no es válido para git. Usá letras, números, guiones o barras."
    )]
    InvalidBranchName { branch: String },

    #[error("No existe la rama base `{base}` en el repositorio. Elegí una rama existente.")]
    BaseNotFound { base: String },

    #[error(
        "No se puede mergear {branch}: el repo principal está en la rama {current} en vez de {expected}. Cambiá a {expected} y volvé a intentar."
    )]
    WrongBaseBranch {
        branch: String,
        current: String,
        expected: String,
    },

    #[error(
        "No se puede mergear {branch}: el repo principal tiene cambios sin commitear. Commiteá o guardá esos cambios primero."
    )]
    DirtyMainRepo { branch: String },

    #[error(
        "No se pudo mergear {branch} porque hay conflictos en: {files}. Se canceló el merge sin tocar el repo; resolvé el conflicto a mano."
    )]
    MergeConflict { branch: String, files: String },

    #[error("{message}")]
    ConfirmLossRequired { message: String },

    #[error("Falló git {action}: {detail}. Revisá el estado del repositorio e intentá de nuevo.")]
    GitFailed {
        action: &'static str,
        detail: String,
    },

    #[error("No se pudo acceder a la carpeta del worktree: {0}. Revisá los permisos.")]
    Io(#[from] std::io::Error),
}

pub fn worktree_error_to_rpc(err: WorktreeError) -> RpcError {
    match err {
        WorktreeError::Store(e) => store_error_to_rpc(e),
        other => {
            let code = match other {
                WorktreeError::Store(_) => unreachable!(),
                WorktreeError::NoWorktreesDir
                | WorktreeError::DetachedHead
                | WorktreeError::InvalidBranchName { .. }
                | WorktreeError::BaseNotFound { .. }
                | WorktreeError::TargetPathOccupied { .. } => ERR_INVALID_PARAMS,
                WorktreeError::BranchAlreadyExists { .. }
                | WorktreeError::BranchAlreadyCheckedOut { .. } => ERR_WORKTREE_BRANCH_EXISTS,
                WorktreeError::WrongBaseBranch { .. } => ERR_WORKTREE_WRONG_BASE,
                WorktreeError::DirtyMainRepo { .. } => ERR_WORKTREE_DIRTY_MAIN,
                WorktreeError::MergeConflict { .. } => ERR_WORKTREE_MERGE_CONFLICT,
                WorktreeError::ConfirmLossRequired { .. } => ERR_WORKTREE_CONFIRM_REQUIRED,
                WorktreeError::GitFailed { .. } => ERR_WORKTREE_GIT_FAILED,
                WorktreeError::Io(_) => -32603,
            };
            RpcError {
                code,
                message: other.to_string(),
            }
        }
    }
}

pub fn expand_tilde(path: &Path) -> PathBuf {
    let s = path.to_string_lossy();
    if s == "~" {
        if let Some(home) = std::env::var_os("HOME").filter(|v| !v.is_empty()) {
            return PathBuf::from(home);
        }
    } else if let Some(rest) = s.strip_prefix("~/")
        && let Some(home) = std::env::var_os("HOME").filter(|v| !v.is_empty())
    {
        return PathBuf::from(home).join(rest);
    }
    path.to_path_buf()
}

pub fn git_repo_root(dir: &Path) -> Option<PathBuf> {
    let out = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["rev-parse", "--show-toplevel"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let trimmed = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(PathBuf::from(trimmed))
    }
}

pub fn suggest_branch(
    store: &Store,
    worktrees_dir: Option<&Path>,
    params: WorktreeSuggestBranchParams,
) -> Result<WorktreeSuggestBranchResult, WorktreeError> {
    let worktrees_dir = worktrees_dir.ok_or(WorktreeError::NoWorktreesDir)?;
    let project = store.get_project(&params.project_id)?;
    let base = current_branch(&project.path)?;
    let prefix = build_branch_proposal(params.agent.as_deref(), params.title.as_deref());
    let (branch, path) =
        pick_unique_branch_and_path(&project.path, worktrees_dir, &project.name, &prefix);
    Ok(WorktreeSuggestBranchResult { branch, base, path })
}

pub fn list_branches(
    store: &Store,
    project_id: &str,
    worktrees_dir: Option<&Path>,
) -> Result<WorktreeBranchesResult, WorktreeError> {
    let project = store.get_project(project_id)?;
    let current = current_branch(&project.path).ok();
    let out = Command::new("git")
        .arg("-C")
        .arg(&project.path)
        .args([
            "for-each-ref",
            "--format=%(refname:short)%09%(committerdate:unix)%09%(upstream:remotename)",
            "refs/heads",
        ])
        .output()?;
    if !out.status.success() {
        return Err(WorktreeError::GitFailed {
            action: "for-each-ref",
            detail: git_error_detail(&out),
        });
    }
    let worktrees = store.list_worktrees(project_id)?;
    let external_worktrees = git_worktree_paths(&project.path);
    let local_names: std::collections::HashSet<String> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|line| {
            line.split('\t')
                .next()
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(ToOwned::to_owned)
        })
        .collect();
    let mut details: Vec<WorktreeBranch> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|line| {
            let mut fields = line.split('\t');
            let name = fields.next()?.trim();
            if name.is_empty() {
                return None;
            }
            let last_commit_at = fields.next().and_then(|v| v.parse::<u64>().ok());
            let _upstream = fields.next().map(str::trim).filter(|v| !v.is_empty());
            let worktree_path = worktrees
                .iter()
                .find(|wt| wt.branch == name)
                .map(|wt| wt.path.clone())
                .or_else(|| external_worktrees.get(name).cloned());
            Some(WorktreeBranch {
                name: name.to_owned(),
                remote: None,
                current: current.as_deref() == Some(name),
                worktree_path,
                last_commit_at,
            })
        })
        .collect();
    let configured_remotes = Command::new("git")
        .arg("-C")
        .arg(&project.path)
        .arg("remote")
        .output()?;
    let remotes: Vec<String> = if configured_remotes.status.success() {
        String::from_utf8_lossy(&configured_remotes.stdout)
            .lines()
            .map(str::trim)
            .filter(|remote| !remote.is_empty())
            .map(ToOwned::to_owned)
            .collect()
    } else {
        Vec::new()
    };
    let remote_branches = Command::new("git")
        .arg("-C")
        .arg(&project.path)
        .args([
            "for-each-ref",
            "--format=%(refname:short)%09%(committerdate:unix)",
            "refs/remotes",
        ])
        .output()?;
    if remote_branches.status.success() {
        for line in String::from_utf8_lossy(&remote_branches.stdout).lines() {
            let mut fields = line.split('\t');
            let full = fields.next().unwrap_or_default();
            let Some((remote, name)) = full.split_once('/') else {
                continue;
            };
            if name.is_empty() || name == "HEAD" {
                continue;
            }
            if local_names.contains(name) {
                continue;
            }
            details.push(WorktreeBranch {
                name: name.to_owned(),
                remote: Some(remote.to_owned()),
                current: false,
                worktree_path: external_worktrees.get(name).cloned(),
                last_commit_at: fields.next().and_then(|v| v.parse().ok()),
            });
        }
    }
    details.sort_by_key(|branch| (branch.remote.is_some(), branch.name.clone()));
    let branches = details.iter().map(|branch| branch.name.clone()).collect();
    Ok(WorktreeBranchesResult {
        current,
        branches,
        remotes,
        branch_details: details,
        worktrees_root: worktrees_dir.map(|dir| dir.join(&project.name)),
    })
}

pub fn fetch_remote_with_timeout(repo: &Path, remote: &str, timeout: Duration) -> bool {
    let mut child = match Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["fetch", "--prune", remote])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => child,
        Err(_) => return false,
    };
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if started.elapsed() < timeout => {
                std::thread::sleep(Duration::from_millis(25))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

pub fn fetch_project_remote(
    store: &Store,
    project_id: &str,
    remote: &str,
) -> Result<bool, WorktreeError> {
    let project = store.get_project(project_id)?;
    Ok(fetch_remote_with_timeout(
        &project.path,
        remote,
        Duration::from_secs(5),
    ))
}

pub(crate) fn git_worktree_paths(repo: &Path) -> std::collections::HashMap<String, PathBuf> {
    let Ok(output) = Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["worktree", "list", "--porcelain"])
        .output()
    else {
        return std::collections::HashMap::new();
    };
    let mut result = std::collections::HashMap::new();
    let mut path: Option<PathBuf> = None;
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        if let Some(value) = line.strip_prefix("worktree ") {
            path = Some(PathBuf::from(value));
        }
        if let Some(value) = line.strip_prefix("branch refs/heads/") {
            if let Some(path) = path.take() {
                result.insert(value.to_owned(), path);
            }
        }
    }
    result
}

pub fn create(
    store: &Store,
    worktrees_dir: Option<&Path>,
    params: WorktreeCreateParams,
) -> Result<WorktreeInfo, WorktreeError> {
    create_with_runner(store, worktrees_dir, params, run_git)
}

pub fn create_with_runner<F>(
    store: &Store,
    worktrees_dir: Option<&Path>,
    params: WorktreeCreateParams,
    mut run_cmd: F,
) -> Result<WorktreeInfo, WorktreeError>
where
    F: FnMut(&Path, &[&str], &'static str) -> Result<String, WorktreeError>,
{
    let worktrees_dir = worktrees_dir.ok_or(WorktreeError::NoWorktreesDir)?;
    let project = store.get_project(&params.project_id)?;

    let base = match params
        .base
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(b) => {
            if !ref_exists(&project.path, b) {
                return Err(WorktreeError::BaseNotFound {
                    base: b.to_string(),
                });
            }
            b.to_string()
        }
        None => current_branch(&project.path)?,
    };

    let (branch, target_path, local_exists) = match params
        .branch
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(explicit) => {
            if !is_valid_branch_name(&project.path, explicit) {
                return Err(WorktreeError::InvalidBranchName {
                    branch: explicit.to_string(),
                });
            }
            let local_exists = local_branch_exists(&project.path, explicit);
            let path = worktree_path(worktrees_dir, &project.name, explicit);
            (explicit.to_string(), path, local_exists)
        }
        None => {
            let proposal = build_branch_proposal(params.agent.as_deref(), params.title.as_deref());
            let (branch, path) =
                pick_unique_branch_and_path(&project.path, worktrees_dir, &project.name, &proposal);
            (branch, path, false)
        }
    };

    if local_exists && let Some(existing) = git_worktree_paths(&project.path).get(&branch) {
        return Err(WorktreeError::BranchAlreadyCheckedOut {
            branch,
            path: existing.clone(),
        });
    }

    if target_path.exists() {
        return Err(WorktreeError::TargetPathOccupied { path: target_path });
    }

    if let Some(parent) = target_path.parent() {
        fs::create_dir_all(parent)?;
    }

    let remote_ref = params.remote.as_deref().filter(|v| !v.trim().is_empty());
    let mut args = vec!["worktree", "add"];
    // `--track` solo es válido al crear una rama nueva (`-b`).
    if remote_ref.is_some() && !local_exists {
        args.push("--track");
    }
    let target_path_text = target_path.to_string_lossy().into_owned();
    if local_exists {
        args.extend([target_path_text.as_str(), branch.as_str()]);
    } else {
        args.push("-b");
        args.extend([
            branch.as_str(),
            target_path_text.as_str(),
            remote_ref.unwrap_or(&base),
        ]);
    }
    run_cmd(&project.path, &args, "worktree add")?;

    let branch_owned = !local_exists;
    let info = store.insert_worktree(
        &project.id,
        &branch,
        &base,
        &target_path,
        None,
        branch_owned,
    )?;
    Ok(info)
}

pub fn list(store: &Store, project_id: &str) -> Result<Vec<WorktreeListItem>, WorktreeError> {
    let project = store.get_project(project_id)?;
    let worktrees = store.list_worktrees(project_id)?;
    let mut items = Vec::with_capacity(worktrees.len());
    for info in worktrees {
        let status = inspect_status(&project.path, &info);
        items.push(WorktreeListItem { info, status });
    }
    Ok(items)
}

pub fn merge(store: &Store, id: &str) -> Result<WorktreeInfo, WorktreeError> {
    let wt = store.get_worktree(id)?;
    if wt.state == WorktreeState::Removed {
        return Err(WorktreeError::Store(StoreError::WorktreeNotFound));
    }
    let project = store.get_project(&wt.project_id)?;

    let current = current_branch(&project.path)?;
    if current != wt.base {
        return Err(WorktreeError::WrongBaseBranch {
            branch: wt.branch,
            current,
            expected: wt.base,
        });
    }

    let dirty = porcelain_files(&project.path);
    if !dirty.is_empty() {
        return Err(WorktreeError::DirtyMainRepo { branch: wt.branch });
    }

    let output = Command::new("git")
        .arg("-C")
        .arg(&project.path)
        .args(["merge", "--no-edit", &wt.branch])
        .output()?;

    if !output.status.success() {
        let conflict_files = conflicted_files(&project.path);
        let _ = Command::new("git")
            .arg("-C")
            .arg(&project.path)
            .args(["merge", "--abort"])
            .output();

        if !conflict_files.is_empty() {
            return Err(WorktreeError::MergeConflict {
                branch: wt.branch,
                files: conflict_files.join(", "),
            });
        }
        let detail = git_error_detail(&output);
        return Err(WorktreeError::GitFailed {
            action: "merge",
            detail,
        });
    }

    let updated = store.set_worktree_state(&wt.id, WorktreeState::Merged)?;
    Ok(updated)
}

pub fn check_remove_allowed(
    store: &Store,
    id: &str,
    confirm_loss: bool,
) -> Result<(WorktreeInfo, ProjectInfo, WorktreeStatus), WorktreeError> {
    let wt = store.get_worktree(id)?;
    if wt.state == WorktreeState::Removed {
        return Err(WorktreeError::Store(StoreError::WorktreeNotFound));
    }
    let project = store.get_project(&wt.project_id)?;
    let status = inspect_status(&project.path, &wt);

    if !confirm_loss && status.at_risk {
        let message = format_loss_confirmation_message(&wt, &status);
        return Err(WorktreeError::ConfirmLossRequired { message });
    }
    Ok((wt, project, status))
}

pub fn perform_remove(
    store: &Store,
    wt: &WorktreeInfo,
    project: &ProjectInfo,
    status: &WorktreeStatus,
    confirm_loss: bool,
) -> Result<(), WorktreeError> {
    if status.missing {
        run_git(&project.path, &["worktree", "prune"], "worktree prune")?;
    } else if confirm_loss {
        run_git(
            &project.path,
            &["worktree", "remove", "--force", &wt.path.to_string_lossy()],
            "worktree remove",
        )?;
    } else {
        run_git(
            &project.path,
            &["worktree", "remove", &wt.path.to_string_lossy()],
            "worktree remove",
        )?;
    }

    if wt.branch_owned && local_branch_exists(&project.path, &wt.branch) {
        // Loss was already checked against the base above; `-d` would compare against
        // whatever the main repo has checked out and could fail after the folder is gone.
        if let Err(err) = run_git(&project.path, &["branch", "-D", &wt.branch], "branch") {
            tracing::warn!(
                worktree_id = %wt.id,
                branch = %wt.branch,
                error = %err,
                "la carpeta del worktree ya se borró, pero se conservó la rama"
            );
        }
    }

    store.set_worktree_state(&wt.id, WorktreeState::Removed)?;
    Ok(())
}

pub async fn run_teardown_if_needed(
    store: &Store,
    wt: &WorktreeInfo,
    project: &ProjectInfo,
    missing: bool,
    confirm_loss: bool,
) -> Result<(), WorktreeError> {
    if missing {
        return Ok(());
    }
    let local = store.get_setup_local(&project.id)?;
    let local_teardown = local
        .as_ref()
        .map(|c| c.teardown.clone())
        .unwrap_or_default();
    if let Ok(resolved) = crate::setup_config::load_setup(&project.path, local) {
        let trusted_repo = match resolved.repo_hash.as_deref() {
            Some(hash) => store.get_setup_trust(&project.id)?.as_deref() == Some(hash),
            None => true,
        };
        let teardown_cmds = if trusted_repo {
            resolved.teardown
        } else {
            local_teardown
        };
        if !teardown_cmds.is_empty() {
            let wt_name = wt
                .path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(&wt.branch);
            if let Err(message) = crate::setup_run::run_teardown(
                &wt.path,
                &project.path,
                &wt.branch,
                wt_name,
                &teardown_cmds,
                crate::setup_run::DEFAULT_STEP_TIMEOUT,
            )
            .await
            {
                if !confirm_loss {
                    return Err(WorktreeError::ConfirmLossRequired { message });
                }
            }
        }
    }
    Ok(())
}

pub fn remove(store: &Store, id: &str, confirm_loss: bool) -> Result<(), WorktreeError> {
    let (wt, project, status) = check_remove_allowed(store, id, confirm_loss)?;
    perform_remove(store, &wt, &project, &status, confirm_loss)
}

pub async fn remove_with_teardown(
    store: &Store,
    id: &str,
    confirm_loss: bool,
) -> Result<(), WorktreeError> {
    let (wt, project, status) = check_remove_allowed(store, id, confirm_loss)?;
    run_teardown_if_needed(store, &wt, &project, status.missing, confirm_loss).await?;
    let (wt, project, status) = check_remove_allowed(store, id, confirm_loss)?;
    perform_remove(store, &wt, &project, &status, confirm_loss)
}

fn format_loss_confirmation_message(wt: &WorktreeInfo, status: &WorktreeStatus) -> String {
    let mut parts: Vec<String> = Vec::new();
    let uncommitted = status.uncommitted.len();
    if uncommitted > 0 {
        parts.push(if uncommitted == 1 {
            "1 archivo sin commitear".to_string()
        } else {
            format!("{uncommitted} archivos sin commitear")
        });
    }
    if wt.branch_owned && status.ahead > 0 && !status.merged {
        parts.push(if status.ahead == 1 {
            format!("1 commit sin mergear en {}", wt.base)
        } else {
            format!("{} commits sin mergear en {}", status.ahead, wt.base)
        });
    }
    let ignored = status.ignored_files.len();
    if ignored > 0 {
        parts.push(if ignored == 1 {
            "1 archivo que git ignora y no está igual en el proyecto".to_string()
        } else {
            format!("{ignored} archivos que git ignora y no están iguales en el proyecto")
        });
    }
    if status.detached_commits > 0 {
        parts.push(if status.detached_commits == 1 {
            "1 commit que no está en ninguna rama".to_string()
        } else {
            format!(
                "{} commits que no están en ninguna rama",
                status.detached_commits
            )
        });
    }
    if let Some(ref err) = status.check_error {
        parts.push(format!("error al revisar con git ({err})"));
    }

    let detail = if parts.is_empty() {
        "posible pérdida de datos".to_string()
    } else {
        parts.join(", ")
    };
    format!(
        "No se puede borrar el worktree {}: tiene {detail}. Marcá la casilla para confirmar que se pierden o revisalo primero.",
        wt.branch
    )
}

const REGENERABLE_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".turbo",
    ".cache",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".gradle",
    ".dart_tool",
    "Pods",
    "vendor",
    "coverage",
];

const MAX_IGNORED_WALK_FILES: usize = 2000;

fn is_regenerable_file_name(name: &str) -> bool {
    name == ".DS_Store"
        || name.ends_with(".log")
        || name.ends_with(".pyc")
        || name.ends_with(".tsbuildinfo")
        || name.ends_with(".swp")
}

fn is_regenerable_path(rel: &str) -> bool {
    let trimmed = rel.trim_end_matches('/');
    let mut parts = trimmed.split('/').peekable();
    while let Some(seg) = parts.next() {
        if REGENERABLE_DIRS.contains(&seg) {
            return true;
        }
        if parts.peek().is_none() && !rel.ends_with('/') && is_regenerable_file_name(seg) {
            return true;
        }
    }
    false
}

fn files_differ(a: &Path, b: &Path) -> bool {
    let Ok(meta_a) = fs::symlink_metadata(a) else {
        return true;
    };
    if meta_a.file_type().is_symlink() {
        return false;
    }
    let Ok(meta_b) = fs::symlink_metadata(b) else {
        return true;
    };
    if meta_b.file_type().is_symlink() || !meta_b.is_file() {
        return true;
    }
    if meta_a.len() != meta_b.len() {
        return true;
    }
    match (fs::read(a), fs::read(b)) {
        (Ok(ba), Ok(bb)) => ba != bb,
        _ => true,
    }
}

fn dir_has_risky_ignored(wt_dir: &Path, repo_root: &Path, wt_root: &Path) -> bool {
    let mut stack = vec![wt_dir.to_path_buf()];
    let mut seen_files = 0usize;
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            return true;
        };
        for entry in entries {
            let Ok(entry) = entry else {
                return true;
            };
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                return true;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if meta.is_dir() {
                if REGENERABLE_DIRS.contains(&name.as_str()) {
                    continue;
                }
                stack.push(path);
                continue;
            }
            if !meta.is_file() || is_regenerable_file_name(&name) {
                continue;
            }
            seen_files += 1;
            if seen_files > MAX_IGNORED_WALK_FILES {
                return true;
            }
            let Ok(rel) = path.strip_prefix(wt_root) else {
                return true;
            };
            if files_differ(&path, &repo_root.join(rel)) {
                return true;
            }
        }
    }
    false
}

fn collect_risky_ignored(repo: &Path, wt_root: &Path, raw_ignored: Vec<String>) -> Vec<String> {
    let mut risky = Vec::new();
    for entry in raw_ignored {
        if is_regenerable_path(&entry) {
            continue;
        }
        let trimmed = entry.trim_end_matches('/');
        if trimmed.is_empty() {
            continue;
        }
        let wt_path = wt_root.join(trimmed);
        let Ok(meta) = fs::symlink_metadata(&wt_path) else {
            risky.push(entry);
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            if dir_has_risky_ignored(&wt_path, repo, wt_root) {
                risky.push(format!("{trimmed}/"));
            }
        } else if meta.is_file() && files_differ(&wt_path, &repo.join(trimmed)) {
            risky.push(trimmed.to_string());
        }
    }
    risky
}

fn inspect_status(repo: &Path, wt: &WorktreeInfo) -> WorktreeStatus {
    let missing = !wt.path.exists();
    let mut errors: Vec<String> = Vec::new();

    let (uncommitted, ignored_files) = if missing {
        (Vec::new(), Vec::new())
    } else {
        match porcelain_status_z(&wt.path) {
            Ok((unc, raw_ignored)) => (unc, collect_risky_ignored(repo, &wt.path, raw_ignored)),
            Err(err) => {
                errors.push(err);
                (Vec::new(), Vec::new())
            }
        }
    };

    let base_exists = ref_exists(repo, &wt.base);
    if wt.branch_owned && !base_exists {
        errors.push(format!(
            "No existe la rama base `{}`; no se puede saber si los commits ya están guardados.",
            wt.base
        ));
    }

    let branch_exists = local_branch_exists(repo, &wt.branch);
    let ahead = if branch_exists && base_exists {
        match commits_ahead_checked(repo, &wt.base, &wt.branch) {
            Ok(n) => n,
            Err(err) => {
                errors.push(err);
                0
            }
        }
    } else {
        0
    };

    let merged = if branch_exists && base_exists {
        if is_integrated(repo, &wt.branch, &wt.base) {
            true
        } else {
            let upstream = format!("{}@{{upstream}}", wt.base);
            ref_exists(repo, &upstream) && is_integrated(repo, &wt.branch, &upstream)
        }
    } else {
        false
    };

    let detached_commits = if missing {
        0
    } else {
        match count_detached_commits(&wt.path) {
            Ok(n) => n,
            Err(err) => {
                errors.push(err);
                0
            }
        }
    };

    let check_error = if errors.is_empty() {
        None
    } else {
        Some(errors.join(" "))
    };
    let at_risk = !uncommitted.is_empty()
        || !ignored_files.is_empty()
        || detached_commits > 0
        || check_error.is_some()
        || (wt.branch_owned && ahead > 0 && !merged);

    WorktreeStatus {
        uncommitted,
        ahead,
        merged,
        missing,
        ignored_files,
        detached_commits,
        check_error,
        at_risk,
    }
}

fn build_branch_proposal(agent: Option<&str>, title: Option<&str>) -> String {
    let agent_slug = agent.map(slugify).filter(|s| !s.is_empty());
    let title_slug = title.map(slugify).filter(|s| !s.is_empty());
    match (agent_slug, title_slug) {
        (Some(a), Some(t)) => format!("pas/{a}-{t}"),
        (Some(a), None) => format!("pas/{a}"),
        (None, Some(t)) => format!("pas/{t}"),
        (None, None) => "pas/sesion".to_string(),
    }
}

fn slugify(input: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in input.trim().chars() {
        let mapped = match ch.to_ascii_lowercase() {
            'a'..='z' | '0'..='9' => Some(ch.to_ascii_lowercase()),
            'á' | 'à' | 'ä' | 'â' | 'Á' | 'À' | 'Ä' | 'Â' => Some('a'),
            'é' | 'è' | 'ë' | 'ê' | 'É' | 'È' | 'Ë' | 'Ê' => Some('e'),
            'í' | 'ì' | 'ï' | 'î' | 'Í' | 'Ì' | 'Ï' | 'Î' => Some('i'),
            'ó' | 'ò' | 'ö' | 'ô' | 'Ó' | 'Ò' | 'Ö' | 'Ô' => Some('o'),
            'ú' | 'ù' | 'ü' | 'û' | 'Ú' | 'Ù' | 'Ü' | 'Û' => Some('u'),
            'ñ' | 'Ñ' => Some('n'),
            _ => None,
        };
        match mapped {
            Some(c) => {
                out.push(c);
                prev_dash = false;
            }
            None => {
                if !out.is_empty() && !prev_dash {
                    out.push('-');
                    prev_dash = true;
                }
            }
        }
        if out.len() >= 48 {
            break;
        }
    }
    out.trim_matches('-').to_string()
}

fn sanitize_dir_component(name: &str) -> String {
    let cleaned: String = name
        .trim()
        .chars()
        .map(|c| match c {
            '/' | '\\' | '\0' => '-',
            other => other,
        })
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "proyecto".to_string()
    } else {
        cleaned
    }
}

pub(crate) fn worktree_path(worktrees_dir: &Path, project_name: &str, branch: &str) -> PathBuf {
    let project_dir = sanitize_dir_component(project_name);
    let branch_dir = branch.replace(['/', '\\'], "-");
    worktrees_dir.join(project_dir).join(branch_dir)
}

fn pick_unique_branch_and_path(
    repo: &Path,
    worktrees_dir: &Path,
    project_name: &str,
    base_proposal: &str,
) -> (String, PathBuf) {
    let mut candidate = base_proposal.to_string();
    let mut suffix = 2u32;
    loop {
        let path = worktree_path(worktrees_dir, project_name, &candidate);
        if !local_branch_exists(repo, &candidate) && !path.exists() {
            return (candidate, path);
        }
        candidate = format!("{base_proposal}-{suffix}");
        suffix += 1;
    }
}

fn current_branch(repo: &Path) -> Result<String, WorktreeError> {
    let output = Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["symbolic-ref", "--short", "HEAD"])
        .output()?;
    if !output.status.success() {
        return Err(WorktreeError::DetachedHead);
    }
    let branch = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if branch.is_empty() {
        return Err(WorktreeError::DetachedHead);
    }
    Ok(branch)
}

pub(crate) fn local_branch_exists(repo: &Path, branch: &str) -> bool {
    let ref_name = format!("refs/heads/{branch}");
    Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["show-ref", "--verify", "--quiet", &ref_name])
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

pub(crate) fn ref_exists(repo: &Path, rev: &str) -> bool {
    Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["rev-parse", "--verify", "--quiet", rev])
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

pub(crate) fn rev_parse_commit(repo: &Path, rev: &str) -> Option<String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["rev-parse", "--verify", rev])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let sha = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if sha.is_empty() { None } else { Some(sha) }
}

pub(crate) fn is_valid_branch_name(repo: &Path, branch: &str) -> bool {
    Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["check-ref-format", "--branch", branch])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn porcelain_files(dir: &Path) -> Vec<String> {
    porcelain_status_z(dir).map(|(u, _)| u).unwrap_or_default()
}

fn porcelain_status_z(dir: &Path) -> Result<(Vec<String>, Vec<String>), String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(dir)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args([
            "status",
            "--porcelain=v1",
            "-z",
            "--ignored",
            "--untracked-files=normal",
        ])
        .output()
        .map_err(|e| format!("No se pudo ejecutar git status ({e}). Revisá el repositorio."))?;
    if !output.status.success() {
        return Err(format!(
            "No se pudo revisar el estado con git status ({}).",
            git_error_detail(&output)
        ));
    }

    let mut uncommitted = Vec::new();
    let mut ignored = Vec::new();
    let mut iter = output.stdout.split(|b| *b == 0);
    while let Some(raw) = iter.next() {
        if raw.len() < 4 {
            continue;
        }
        let status = &raw[..2];
        let path = String::from_utf8_lossy(&raw[3..]).into_owned();
        if status == b"!!" {
            ignored.push(path);
        } else {
            if matches!(status[0], b'R' | b'C') || matches!(status[1], b'R' | b'C') {
                // Con -z, renombres y copias traen el nombre original como siguiente registro.
                let _ = iter.next();
            }
            uncommitted.push(path);
        }
    }
    Ok((uncommitted, ignored))
}

fn conflicted_files(repo: &Path) -> Vec<String> {
    let Ok(output) = Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["diff", "--name-only", "--diff-filter=U"])
        .output()
    else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(ToOwned::to_owned)
        .collect()
}

fn commits_ahead_checked(repo: &Path, base: &str, branch: &str) -> Result<u32, String> {
    let range = format!("{base}..{branch}");
    let output = Command::new("git")
        .arg("-C")
        .arg(repo)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args(["rev-list", "--count", &range])
        .output()
        .map_err(|e| format!("No se pudo ejecutar git rev-list ({e})."))?;
    if !output.status.success() {
        return Err(format!(
            "No se pudo contar commits respecto de {base} ({}).",
            git_error_detail(&output)
        ));
    }
    String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse::<u32>()
        .map_err(|e| format!("Salida inválida de git rev-list ({e})."))
}

fn count_detached_commits(dir: &Path) -> Result<u32, String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(dir)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args([
            "rev-list",
            "--count",
            "HEAD",
            "--not",
            "--branches",
            "--remotes",
            "--tags",
        ])
        .output()
        .map_err(|e| format!("No se pudo ejecutar git rev-list para HEAD ({e})."))?;
    if !output.status.success() {
        return Err(format!(
            "No se pudo revisar si hay commits sueltos en HEAD ({}).",
            git_error_detail(&output)
        ));
    }
    String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse::<u32>()
        .map_err(|e| format!("Salida inválida de git rev-list para HEAD ({e})."))
}

fn is_integrated(repo: &Path, branch: &str, target: &str) -> bool {
    if is_ancestor(repo, branch, target) {
        return true;
    }
    let Some(target_tree) = rev_parse_commit(repo, &format!("{target}^{{tree}}")) else {
        return false;
    };
    let Ok(output) = Command::new("git")
        .arg("-C")
        .arg(repo)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args(["merge-tree", "--write-tree", target, branch])
        .output()
    else {
        return false;
    };
    if !output.status.success() {
        return false;
    }
    let merged_tree = String::from_utf8_lossy(&output.stdout)
        .lines()
        .next()
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    !merged_tree.is_empty() && merged_tree == target_tree
}

fn is_ancestor(repo: &Path, branch: &str, base: &str) -> bool {
    Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(["merge-base", "--is-ancestor", branch, base])
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn run_git(repo: &Path, args: &[&str], action: &'static str) -> Result<String, WorktreeError> {
    let output = Command::new("git")
        .arg("-C")
        .arg(repo)
        .args(args)
        .output()?;
    if !output.status.success() {
        return Err(WorktreeError::GitFailed {
            action,
            detail: git_error_detail(&output),
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn git_error_detail(output: &std::process::Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if !stderr.is_empty() {
        return stderr;
    }
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if !stdout.is_empty() {
        return stdout;
    }
    "código de salida distinto de cero".to_string()
}
