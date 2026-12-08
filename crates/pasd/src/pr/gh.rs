use std::os::unix::process::CommandExt;
use std::{
    io::Read,
    path::Path,
    process::{Command, Output, Stdio},
    time::{Duration, Instant},
};

#[derive(Debug, thiserror::Error)]
pub enum GhError {
    #[error("No encontré gh. Instalalo (https://cli.github.com) y corré gh auth login.")]
    Missing,
    #[error("GitHub no respondió en 20 s. Revisá tu conexión; reintento en el próximo ciclo.")]
    Timeout,
    #[error("No pude ejecutar gh. Revisá la instalación y volvé a intentar.")]
    Io(#[source] std::io::Error),
}

pub trait GhRunner {
    fn run(&self, cwd: &Path, args: &[&str], timeout: Duration) -> Result<Output, GhError>;
}

pub struct SystemGh;
pub struct ProgramGh(std::path::PathBuf);
impl ProgramGh {
    pub fn new(path: std::path::PathBuf) -> Self {
        Self(path)
    }
}

impl GhRunner for SystemGh {
    fn run(&self, cwd: &Path, args: &[&str], timeout: Duration) -> Result<Output, GhError> {
        ProgramGh::new("gh".into()).run(cwd, args, timeout)
    }
}

impl GhRunner for ProgramGh {
    fn run(&self, cwd: &Path, args: &[&str], timeout: Duration) -> Result<Output, GhError> {
        let mut child = crate::agents_version::retry_text_busy(|| {
            Command::new(&self.0)
                .process_group(0)
                .current_dir(cwd)
                .args(args)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
        })
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                GhError::Missing
            } else {
                GhError::Io(e)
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
        let mut status = None;
        loop {
            if status.is_none() {
                status = child.try_wait().map_err(GhError::Io)?;
            }
            if let Some(status) = status {
                if out.is_finished() && err.is_finished() {
                    return Ok(Output {
                        status,
                        stdout: out.join().unwrap().map_err(GhError::Io)?,
                        stderr: err.join().unwrap().map_err(GhError::Io)?,
                    });
                }
            }
            if start.elapsed() >= timeout {
                // The process owns this group, including children that inherited its pipes.
                unsafe {
                    libc::kill(-(child.id() as i32), libc::SIGKILL);
                }
                let _ = child.kill();
                let _ = child.wait();
                return Err(GhError::Timeout);
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct RepoRef {
    pub owner: String,
    pub name: String,
    pub default_branch: String,
}

#[derive(Debug, thiserror::Error)]
pub enum PrError {
    #[error(transparent)]
    Gh(#[from] GhError),
    #[error(
        "gh no tiene sesión en GitHub. Corré gh auth login en una terminal y volvé a intentar."
    )]
    NotLoggedIn,
    #[error("No encontré un remoto de GitHub. Revisá el remoto del proyecto y volvé a intentar.")]
    NoGithubRemote,
    #[error("No pude consultar los PR de GitHub. Revisá tu conexión y volvé a intentar.")]
    Query,
}

pub fn find_open_pr(
    gh: &dyn GhRunner,
    cwd: &Path,
    branch: &str,
) -> Result<Option<super::create::CreatedPr>, PrError> {
    let output = gh.run(
        cwd,
        &[
            "pr",
            "list",
            "--head",
            branch,
            "--state",
            "open",
            "--json",
            "number,url",
        ],
        Duration::from_secs(20),
    )?;
    if !output.status.success() {
        return Err(PrError::Query);
    }
    let values: Vec<serde_json::Value> =
        serde_json::from_slice(&output.stdout).map_err(|_| PrError::Query)?;
    values
        .first()
        .map(|value| {
            Ok(super::create::CreatedPr {
                number: value["number"].as_u64().ok_or(PrError::Query)?,
                url: value["url"].as_str().ok_or(PrError::Query)?.to_owned(),
            })
        })
        .transpose()
}

pub fn check_ready(gh: &dyn GhRunner, cwd: &Path) -> Result<RepoRef, PrError> {
    let timeout = Duration::from_secs(20);
    if !gh.run(cwd, &["auth", "status"], timeout)?.status.success() {
        return Err(PrError::NotLoggedIn);
    }
    let output = gh.run(
        cwd,
        &["repo", "view", "--json", "nameWithOwner,defaultBranchRef"],
        timeout,
    )?;
    if !output.status.success() {
        return Err(PrError::NoGithubRemote);
    }
    let value: serde_json::Value =
        serde_json::from_slice(&output.stdout).map_err(|_| PrError::NoGithubRemote)?;
    let (owner, name) = value["nameWithOwner"]
        .as_str()
        .and_then(|s| s.split_once('/'))
        .ok_or(PrError::NoGithubRemote)?;
    let default_branch = value["defaultBranchRef"]["name"]
        .as_str()
        .ok_or(PrError::NoGithubRemote)?;
    if owner.is_empty() || name.is_empty() || default_branch.is_empty() {
        return Err(PrError::NoGithubRemote);
    }
    Ok(RepoRef {
        owner: owner.into(),
        name: name.into(),
        default_branch: default_branch.into(),
    })
}
