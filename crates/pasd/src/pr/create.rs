use super::{gh::GhRunner, rules::Violation};
use std::os::unix::fs::OpenOptionsExt;
use std::{
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};

pub trait GitRunner {
    fn push(&self, cwd: &Path, branch: &str) -> Result<(), String>;
}
pub struct SystemGit {
    executable: PathBuf,
}
impl SystemGit {
    pub fn new(executable: PathBuf) -> Self {
        Self { executable }
    }
}
impl Default for SystemGit {
    fn default() -> Self {
        Self::new(PathBuf::from("git"))
    }
}
impl GitRunner for SystemGit {
    fn push(&self, cwd: &Path, branch: &str) -> Result<(), String> {
        if branch.is_empty() || branch.starts_with('-') || branch.chars().any(char::is_control) {
            return Err("rama inválida".into());
        }
        let output = std::process::Command::new(&self.executable)
            .current_dir(cwd)
            .args(["push", "-u", "origin", branch])
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()
            .map_err(|e| e.to_string())?;
        if output.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&output.stderr).into_owned())
        }
    }
}
pub struct CreateRequest<'a> {
    pub base: &'a str,
    pub branch: &'a str,
    pub title: &'a str,
    pub body: &'a str,
    pub draft: bool,
}
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
pub struct CreatedPr {
    pub number: u64,
    pub url: String,
}
#[derive(Debug, thiserror::Error)]
pub enum CreateError {
    #[error("Los commits no cumplen tus reglas. Corregí los problemas antes de subir.")]
    Violations,
    #[error(
        "GitHub rechazó el push: la rama remota tiene commits que no tenés. Traelos con git pull --rebase en la terminal rápida y reintentá."
    )]
    PushRejected,
    #[error(
        "No pude preparar el cuerpo del PR. Revisá el espacio y los permisos temporales y reintentá."
    )]
    Temp,
    #[error("No pude abrir el PR en GitHub. Revisá la conexión y volvé a intentar.")]
    Gh,
    #[error(transparent)]
    GhCall(#[from] super::gh::GhError),
    #[error("La rama no es válida. Elegí una rama válida y volvé a intentar.")]
    InvalidBranch,
}
struct BodyFile(PathBuf);
impl Drop for BodyFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}
pub fn create(
    git: &dyn GitRunner,
    gh: &dyn GhRunner,
    cwd: &Path,
    request: &CreateRequest<'_>,
    violations: &[Violation],
) -> Result<CreatedPr, CreateError> {
    if !violations.is_empty() {
        return Err(CreateError::Violations);
    }
    if request.branch.is_empty()
        || request.branch.starts_with('-')
        || request.branch.chars().any(char::is_control)
    {
        return Err(CreateError::InvalidBranch);
    }
    git.push(cwd, request.branch)
        .map_err(|_| CreateError::PushRejected)?;
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|_| CreateError::Temp)?;
    let name: String = random.iter().map(|b| format!("{b:02x}")).collect();
    let path = std::env::temp_dir().join(format!("pas-pr-{name}"));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&path)
        .map_err(|_| CreateError::Temp)?;
    let body = BodyFile(path);
    file.write_all(request.body.as_bytes())
        .map_err(|_| CreateError::Temp)?;
    drop(file);
    let body_path = body.0.to_str().ok_or(CreateError::Temp)?;
    let mut args = vec![
        "pr",
        "create",
        "--base",
        request.base,
        "--head",
        request.branch,
        "--title",
        request.title,
        "--body-file",
        body_path,
    ];
    if request.draft {
        args.push("--draft");
    }
    let result = gh
        .run(cwd, &args, Duration::from_secs(20))
        .map_err(CreateError::GhCall)?;
    if !result.status.success() {
        return Err(CreateError::Gh);
    }
    let url = std::str::from_utf8(&result.stdout)
        .map_err(|_| CreateError::Gh)?
        .trim();
    let number = url
        .rsplit('/')
        .next()
        .and_then(|s| s.parse().ok())
        .ok_or(CreateError::Gh)?;
    Ok(CreatedPr {
        number,
        url: url.to_owned(),
    })
}
