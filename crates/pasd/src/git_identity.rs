use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

#[derive(Clone, Debug, Serialize)]
pub struct GitIdentity {
    pub host: String,
    pub provider: String,
    pub account: Option<String>,
    pub repo: Option<String>,
    pub commit_name: Option<String>,
    pub commit_email: Option<String>,
    pub source: Option<String>,
    pub mismatch: bool,
    pub email_check: EmailCheck,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EmailCheck {
    NotChecked,
    Match,
    Mismatch,
}

static CACHE: OnceLock<Mutex<HashMap<PathBuf, (Instant, GitIdentity)>>> = OnceLock::new();

pub fn identity_for_path(path: &Path) -> Result<GitIdentity, String> {
    let root = git(path, &["rev-parse", "--show-toplevel"])
        .unwrap_or_else(|| path.to_path_buf().to_string_lossy().into_owned());
    let root = PathBuf::from(root.trim());
    if let Some((at, value)) = CACHE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap()
        .get(&root)
        .cloned()
    {
        if at.elapsed() < Duration::from_secs(60) {
            return Ok(value);
        }
    }
    let remote = git(&root, &["config", "--get", "remote.origin.url"]);
    let (host, repo, provider) = parse_remote(remote.as_deref());
    let name = git(&root, &["config", "--get", "user.name"]);
    let email = git(&root, &["config", "--get", "user.email"]);
    let source = git(
        &root,
        &[
            "config",
            "--show-origin",
            "--get-regexp",
            "^user\\.(name|email)$",
        ],
    );
    let account = if provider == "github" {
        gh_account(&host)
    } else {
        None
    };
    let email_check = if provider == "github" {
        gh_mismatch(&email, &host)
    } else {
        EmailCheck::NotChecked
    };
    let value = GitIdentity {
        host,
        provider,
        account,
        repo,
        commit_name: name,
        commit_email: email,
        source,
        mismatch: email_check == EmailCheck::Mismatch,
        email_check,
    };
    CACHE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap()
        .insert(root, (Instant::now(), value.clone()));
    Ok(value)
}

fn git(cwd: &Path, args: &[&str]) -> Option<String> {
    command("git", cwd, args)
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
}

fn command(program: &str, cwd: &Path, args: &[&str]) -> Option<String> {
    let mut child = Command::new(program)
        .args(args)
        .current_dir(cwd)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        if child.try_wait().ok()?.is_some() {
            let output = child.wait_with_output().ok()?;
            let mut text = String::from_utf8(output.stdout).ok()?;
            text.push_str(&String::from_utf8(output.stderr).ok()?);
            return Some(text);
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            return None;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn parse_remote(remote: Option<&str>) -> (String, Option<String>, String) {
    let Some(raw) = remote else {
        return (String::new(), None, "none".into());
    };
    let clean = raw.trim().trim_end_matches('/').trim_end_matches(".git");
    let host_path = clean.split_once("://").map(|(_, x)| x).unwrap_or(clean);
    let (host, path) = host_path.split_once('/').unwrap_or((host_path, ""));
    let host = host.rsplit('@').next().unwrap_or(host).to_string();
    let parts: Vec<_> = path.split('/').filter(|p| !p.is_empty()).collect();
    let repo = (parts.len() >= 2)
        .then(|| format!("{}/{}", parts[parts.len() - 2], parts[parts.len() - 1]));
    let provider = match host.as_str() {
        "github.com" => "github",
        h if h.contains("gitlab") => "gitlab",
        h if h.contains("bitbucket") => "bitbucket",
        _ => "none",
    }
    .into();
    (host, repo, provider)
}

fn gh_account(host: &str) -> Option<String> {
    let output = command(
        "gh",
        Path::new("."),
        &["auth", "status", "--hostname", host],
    )?;
    output
        .lines()
        .find_map(|line| line.split(" account ").nth(1))
        .and_then(|v| v.split_whitespace().next())
        .map(str::to_owned)
}

fn gh_mismatch(email: &Option<String>, host: &str) -> EmailCheck {
    let Some(email) = email else {
        return EmailCheck::NotChecked;
    };
    let public = command("gh", Path::new("."), &["api", "user", "--hostname", host])
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.get("email").and_then(Value::as_str).map(str::to_owned));
    let raw = command(
        "gh",
        Path::new("."),
        &["api", "user/emails", "--hostname", host],
    );
    let Some(raw) = raw else {
        return EmailCheck::NotChecked;
    };
    let Ok(mut emails) = serde_json::from_str::<Vec<Value>>(&raw) else {
        return EmailCheck::NotChecked;
    };
    if let Some(public) = public {
        emails.push(Value::String(public));
    }
    if emails
        .iter()
        .filter_map(|v| {
            v.get("email")
                .and_then(Value::as_str)
                .or_else(|| v.as_str())
        })
        .any(|v| v.eq_ignore_ascii_case(email))
    {
        EmailCheck::Match
    } else {
        EmailCheck::Mismatch
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt, path::Path};
    use tempfile::TempDir;
    static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn repo() -> TempDir {
        let dir = tempfile::tempdir().unwrap();
        run(dir.path(), &["init", "-q"]);
        run(dir.path(), &["config", "user.name", "Usuario Prueba"]);
        run(dir.path(), &["config", "user.email", "prueba@example.test"]);
        run(
            dir.path(),
            &[
                "remote",
                "add",
                "origin",
                "https://github.com/example/project.git",
            ],
        );
        dir
    }

    fn run(cwd: &Path, args: &[&str]) {
        std::process::Command::new("git")
            .args(args)
            .current_dir(cwd)
            .status()
            .unwrap();
    }

    #[test]
    fn lee_repo_cuenta_y_detecta_correo_ajeno_con_gh_falso() {
        let _env_lock = ENV_LOCK.lock().unwrap();
        let dir = repo();
        let gh_dir = tempfile::tempdir().unwrap();
        fs::write(gh_dir.path().join("auth.txt"), "github.com\n  ✓ Logged in to github.com account usuario-prueba (keyring)\n  - Active account: true\n").unwrap();
        fs::write(
            gh_dir.path().join("user.json"),
            r#"{"login":"usuario-prueba","email":null}"#,
        )
        .unwrap();
        fs::write(
            gh_dir.path().join("emails.json"),
            r#"[{"email":"otra@example.test","primary":true,"verified":true}]"#,
        )
        .unwrap();
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/gh/gh");
        let fake = gh_dir.path().join("gh");
        fs::copy(fixture, &fake).unwrap();
        let mut perms = fs::metadata(&fake).unwrap().permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&fake, perms).unwrap();
        let old_path = std::env::var("PATH").unwrap_or_default();
        unsafe {
            std::env::set_var("PATH", format!("{}:{old_path}", gh_dir.path().display()));
            std::env::set_var("PAS_FAKE_GH_DIR", gh_dir.path());
        }

        let result = identity_for_path(dir.path()).unwrap();
        assert_eq!(result.host, "github.com");
        assert_eq!(result.account.as_deref(), Some("usuario-prueba"));
        assert_eq!(result.repo.as_deref(), Some("example/project"));
        assert!(result.mismatch);
    }

    #[test]
    fn no_avisa_si_el_correo_de_commit_esta_en_gh() {
        let _env_lock = ENV_LOCK.lock().unwrap();
        let dir = repo();
        let gh_dir = tempfile::tempdir().unwrap();
        fs::write(
            gh_dir.path().join("auth.txt"),
            "github.com account usuario-prueba\n",
        )
        .unwrap();
        fs::write(
            gh_dir.path().join("user.json"),
            r#"{"login":"usuario-prueba","email":null}"#,
        )
        .unwrap();
        fs::write(
            gh_dir.path().join("emails.json"),
            r#"[{"email":"prueba@example.test"}]"#,
        )
        .unwrap();
        let fake = gh_dir.path().join("gh");
        fs::copy(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/gh/gh"),
            &fake,
        )
        .unwrap();
        let mut perms = fs::metadata(&fake).unwrap().permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&fake, perms).unwrap();
        unsafe {
            std::env::set_var(
                "PATH",
                format!(
                    "{}:{}",
                    gh_dir.path().display(),
                    std::env::var("PATH").unwrap()
                ),
            );
            std::env::set_var("PAS_FAKE_GH_DIR", gh_dir.path());
        }
        assert!(!identity_for_path(dir.path()).unwrap().mismatch);
    }
}
