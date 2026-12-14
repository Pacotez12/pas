use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use pas_core::protocol::{
    GithubItem, ProjectCloneParams, ProjectCreateParams, WorktreeFromIssueResult, WorktreeInfo,
};

use crate::store::{Store, StoreError};
use crate::worktree;

#[derive(Debug, thiserror::Error)]
pub enum ProjectOpsError {
    #[error(
        "La URL del repositorio está vacía o no es válida. Usá una URL de Git o GitHub válida."
    )]
    InvalidUrl,
    #[error("El nombre `{0}` no es válido. Usá un nombre de repositorio sin espacios ni `..`.")]
    InvalidName(String),
    #[error("El destino {} está ocupado. Elegí una carpeta inexistente o vacía.", .0.display())]
    DestinationBusy(PathBuf),
    #[error("El destino {} no es una carpeta válida. Crealo o elegí otra ruta.", .0.display())]
    InvalidDestination(PathBuf),
    #[error("Falló git {action}: {detail}. Revisá la URL, los permisos y volvé a intentar.")]
    Git {
        action: &'static str,
        detail: String,
    },
    #[error("{0}")]
    Store(#[from] StoreError),
    #[error("{0}")]
    Gh(String),
    #[error("No encontré el worktree creado. Revisá el repositorio e intentá de nuevo.")]
    Worktree,
}

fn git(cwd: Option<&Path>, args: &[&str], action: &'static str) -> Result<(), ProjectOpsError> {
    let mut command = Command::new("git");
    if let Some(cwd) = cwd {
        command.current_dir(cwd);
    }
    let out = command
        .args(args)
        .output()
        .map_err(|e| ProjectOpsError::Git {
            action,
            detail: e.to_string(),
        })?;
    if out.status.success() {
        Ok(())
    } else {
        Err(ProjectOpsError::Git {
            action,
            detail: text(&out.stderr),
        })
    }
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).trim().to_owned()
}

fn validate_dest(dest: &Path) -> Result<(), ProjectOpsError> {
    if dest
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(ProjectOpsError::InvalidDestination(dest.to_owned()));
    }
    if dest.exists() {
        if !dest.is_dir()
            || fs::read_dir(dest)
                .map_err(|_| ProjectOpsError::InvalidDestination(dest.to_owned()))?
                .next()
                .is_some()
        {
            return Err(ProjectOpsError::DestinationBusy(dest.to_owned()));
        }
    } else if let Some(parent) = dest.parent() {
        if !parent.exists() || !parent.is_dir() {
            return Err(ProjectOpsError::InvalidDestination(dest.to_owned()));
        }
    }
    Ok(())
}

pub fn clone_project(
    store: &Store,
    p: ProjectCloneParams,
) -> Result<pas_core::protocol::ProjectInfo, ProjectOpsError> {
    let source = p.url.trim();
    let looks_like_url =
        source.contains("://") || source.starts_with("git@") || source.starts_with("ssh:");
    if source.is_empty()
        || source.contains(' ')
        || source.starts_with('-')
        || (!looks_like_url && !Path::new(source).exists())
    {
        return Err(ProjectOpsError::InvalidUrl);
    }
    validate_dest(&p.dest)?;
    let dest = p.dest.to_string_lossy().into_owned();
    let out = Command::new("git")
        .args(["clone", "--", &p.url, &dest])
        .output()
        .map_err(|e| ProjectOpsError::Git {
            action: "clone",
            detail: e.to_string(),
        })?;
    if !out.status.success() {
        return Err(ProjectOpsError::Git {
            action: "clone",
            detail: text(&out.stderr),
        });
    }
    store.add_project(&p.dest, None).map_err(Into::into)
}

pub fn create_project(
    store: &Store,
    p: ProjectCreateParams,
) -> Result<pas_core::protocol::ProjectInfo, ProjectOpsError> {
    let name = p.name.trim();
    if name.is_empty()
        || name.contains('/')
        || name.contains('\\')
        || name.contains("..")
        || name.chars().any(char::is_control)
    {
        return Err(ProjectOpsError::InvalidName(p.name));
    }
    validate_dest(&p.dest)?;
    fs::create_dir_all(&p.dest).map_err(|e| ProjectOpsError::Git {
        action: "crear carpeta",
        detail: e.to_string(),
    })?;
    if p.git_init || p.github_private {
        git(Some(&p.dest), &["init"], "init")?;
    }
    if p.github_private {
        let dest = p.dest.to_string_lossy().into_owned();
        run_gh(
            &p.dest,
            &[
                "repo",
                "create",
                name,
                "--private",
                "--source",
                &dest,
                "--remote",
                "origin",
            ],
        )?;
        if p.git_init {
            git(
                Some(&p.dest),
                &["commit", "--allow-empty", "-m", "Initial commit"],
                "commit",
            )?;
            git(Some(&p.dest), &["push", "-u", "origin", "HEAD"], "push")?;
        }
    }
    store.add_project(&p.dest, Some(name)).map_err(Into::into)
}

fn run_gh(cwd: &Path, args: &[&str]) -> Result<std::process::Output, ProjectOpsError> {
    let program = std::env::var_os("PAS_GH_BIN").unwrap_or_else(|| "gh".into());
    let out = Command::new(program)
        .current_dir(cwd)
        .args(args)
        .output()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                ProjectOpsError::Gh(
                    "No encontré gh. Instalalo y corré gh auth login; después volvé a intentar."
                        .into(),
                )
            } else {
                ProjectOpsError::Gh(format!(
                    "No pude ejecutar gh: {e}. Revisá la instalación y volvé a intentar."
                ))
            }
        })?;
    if out.status.success() {
        Ok(out)
    } else {
        let detail = text(&out.stderr);
        Err(ProjectOpsError::Gh(if detail.is_empty() {
            "gh falló. Revisá que tengas sesión con gh auth login y volvé a intentar.".into()
        } else {
            format!("gh falló: {detail}. Revisá gh auth status y volvé a intentar.")
        }))
    }
}

pub fn github_list(
    store: &Store,
    project_id: &str,
    kind: &str,
    query: Option<&str>,
) -> Result<Vec<GithubItem>, ProjectOpsError> {
    if kind != "pr" && kind != "issue" {
        return Err(ProjectOpsError::Gh(
            "El tipo de GitHub no es válido. Usá `pr` o `issue` y volvé a intentar.".into(),
        ));
    }
    let project = store.get_project(project_id)?;
    let sub = if kind == "pr" { "pr" } else { "issue" };
    let fields = if kind == "pr" {
        "number,title,author,headRefName,url,updatedAt"
    } else {
        "number,title,author,url,updatedAt"
    };
    let mut args = vec![
        sub, "list", "--state", "open", "--limit", "50", "--json", fields,
    ];
    if let Some(q) = query.filter(|q| !q.trim().is_empty()) {
        args.extend(["--search", q]);
    }
    let out = run_gh(&project.path, &args)?;
    let rows: Vec<serde_json::Value> = serde_json::from_slice(&out.stdout).map_err(|_| {
        ProjectOpsError::Gh(
            "gh devolvió una respuesta inválida. Actualizá gh y volvé a intentar.".into(),
        )
    })?;
    Ok(rows
        .into_iter()
        .map(|row| GithubItem {
            number: row["number"].as_u64().unwrap_or_default(),
            title: row["title"].as_str().unwrap_or_default().to_owned(),
            author: row["author"]["login"]
                .as_str()
                .or_else(|| row["author"].as_str())
                .unwrap_or_default()
                .to_owned(),
            branch: row["headRefName"].as_str().map(ToOwned::to_owned),
            url: row["url"].as_str().unwrap_or_default().to_owned(),
            updated: row["updatedAt"].as_str().unwrap_or_default().to_owned(),
        })
        .collect())
}

pub fn worktree_from_pr(
    store: &Store,
    worktrees_dir: Option<&Path>,
    project_id: &str,
    number: u64,
) -> Result<WorktreeInfo, ProjectOpsError> {
    let project = store.get_project(project_id)?;
    let branch = match run_gh(
        &project.path,
        &["pr", "view", &number.to_string(), "--json", "headRefName"],
    ) {
        Ok(output) => {
            let value: serde_json::Value =
                serde_json::from_slice(&output.stdout).map_err(|_| {
                    ProjectOpsError::Gh(
                        "gh devolvió un PR inválido. Actualizá gh y volvé a intentar.".into(),
                    )
                })?;
            value["headRefName"]
                .as_str()
                .filter(|name| !name.trim().is_empty())
                .map(ToOwned::to_owned)
                .ok_or_else(|| {
                    ProjectOpsError::Gh(
                        "El PR no informa su rama. Revisá el PR y volvé a intentar.".into(),
                    )
                })?
        }
        Err(ProjectOpsError::Gh(message)) if message.starts_with("No encontré gh") => {
            format!("pas/pr-{number}")
        }
        Err(error) => return Err(error),
    };
    let remote = format!("refs/remotes/origin/pas-pr-{number}");
    git(
        Some(&project.path),
        &["fetch", "origin", &format!("pull/{number}/head:{remote}")],
        "fetch del PR",
    )?;
    worktree::create(
        store,
        worktrees_dir,
        pas_core::protocol::WorktreeCreateParams {
            project_id: project_id.into(),
            branch: Some(branch),
            base: None,
            agent: Some("github".into()),
            title: Some(format!("PR {number}")),
            remote: Some(remote),
        },
    )
    .map_err(|e| {
        ProjectOpsError::Gh(format!(
            "No pude crear el worktree del PR: {e}. Revisá el remoto y volvé a intentar."
        ))
    })
}

pub fn worktree_from_issue(
    store: &Store,
    worktrees_dir: Option<&Path>,
    project_id: &str,
    number: u64,
) -> Result<WorktreeFromIssueResult, ProjectOpsError> {
    let project = store.get_project(project_id)?;
    let out = run_gh(
        &project.path,
        &["issue", "view", &number.to_string(), "--json", "title,body"],
    )?;
    let item: serde_json::Value = serde_json::from_slice(&out.stdout).map_err(|_| {
        ProjectOpsError::Gh(
            "gh devolvió un issue inválido. Actualizá gh y volvé a intentar.".into(),
        )
    })?;
    let title = item["title"].as_str().unwrap_or_default().to_owned();
    let body = item["body"].as_str().unwrap_or_default().to_owned();
    let slug = title
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .split('-')
        .filter(|s| !s.is_empty())
        .take(6)
        .collect::<Vec<_>>()
        .join("-");
    let branch = format!("{number}-{slug}");
    let wt = worktree::create(
        store,
        worktrees_dir,
        pas_core::protocol::WorktreeCreateParams {
            project_id: project_id.into(),
            branch: Some(branch),
            base: None,
            agent: Some("github".into()),
            title: Some(title.clone()),
            remote: None,
        },
    )
    .map_err(|e| {
        ProjectOpsError::Gh(format!(
            "No pude crear el worktree del issue: {e}. Revisá la rama base y volvé a intentar."
        ))
    })?;
    Ok(WorktreeFromIssueResult {
        worktree: wt,
        title: title.clone(),
        body: body.clone(),
        first_message: format!("# {title}\n\n{body}"),
    })
}
