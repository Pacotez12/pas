use super::rules::{Commit, GitRule, Violation, check_rules};
use std::{path::Path, process::Command};

#[derive(Debug, serde::Serialize)]
pub struct PrDraft {
    pub base: String,
    pub title: String,
    pub commits: Vec<Commit>,
    pub violations: Vec<Violation>,
}

pub fn prepare(
    base: &str,
    commits: Vec<Commit>,
    rules: &[GitRule],
    paths: &[String],
) -> Result<PrDraft, regex::Error> {
    let violations = check_rules(rules, &commits, paths)?;
    let title = commits
        .first()
        .and_then(|commit| commit.message.lines().next())
        .unwrap_or_default()
        .to_owned();
    Ok(PrDraft {
        base: base.to_owned(),
        title,
        commits,
        violations,
    })
}

pub fn prepare_repo(cwd: &Path, base: &str, rules: &[GitRule]) -> Result<PrDraft, String> {
    let fail = || {
        "No pude leer los commits de la rama. Revisá la rama base y volvé a intentar.".to_owned()
    };
    if base.is_empty() || base.starts_with('-') || base.chars().any(char::is_control) {
        return Err(fail());
    }
    let range = format!("{base}..HEAD");
    let output = Command::new("git")
        .current_dir(cwd)
        .args([
            "log",
            "--reverse",
            "--format=%H%x00%B%x00",
            "--end-of-options",
            &range,
        ])
        .output()
        .map_err(|_| fail())?;
    if !output.status.success() {
        return Err(fail());
    }
    let mut pieces = output.stdout.split(|b| *b == 0);
    let mut commits = Vec::new();
    while let (Some(id), Some(message)) = (pieces.next(), pieces.next()) {
        let id = String::from_utf8_lossy(id).trim().to_owned();
        if id.is_empty() {
            break;
        }
        commits.push(Commit {
            id,
            message: String::from_utf8_lossy(message).trim_end().to_owned(),
        });
    }
    let output = Command::new("git")
        .current_dir(cwd)
        .args(["diff", "--name-only", "-z", "--end-of-options", &range])
        .output()
        .map_err(|_| fail())?;
    if !output.status.success() {
        return Err(fail());
    }
    let paths = output
        .stdout
        .split(|b| *b == 0)
        .filter(|s| !s.is_empty())
        .map(|s| String::from_utf8_lossy(s).into_owned())
        .collect::<Vec<_>>();
    prepare(base, commits, rules, &paths).map_err(|_| "Una regla tiene una expresión regular inválida. Corregila en Ajustes y volvé a intentar.".to_owned())
}
