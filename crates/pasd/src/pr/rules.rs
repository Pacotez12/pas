#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RuleKind {
    Message,
    Path,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct GitRule {
    pub kind: RuleKind,
    pub pattern: String,
    pub is_regex: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Commit {
    pub id: String,
    pub message: String,
}

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
pub struct Violation {
    pub commit: Option<String>,
    pub rule: String,
    pub text: String,
}

pub fn check_rules(
    rules: &[GitRule],
    commits: &[Commit],
    paths: &[String],
) -> Result<Vec<Violation>, regex::Error> {
    let mut violations = Vec::new();
    for rule in rules {
        let regex = if rule.is_regex {
            Some(regex::Regex::new(&rule.pattern)?)
        } else {
            None
        };
        let matches = |text: &str| match &regex {
            Some(re) => re.is_match(text),
            None => text.contains(&rule.pattern),
        };
        match rule.kind {
            RuleKind::Message => {
                for commit in commits {
                    if matches(&commit.message) {
                        violations.push(Violation {
                            commit: Some(commit.id.clone()),
                            rule: rule.pattern.clone(),
                            text: format!(
                                "El commit {} tiene «{}». Corregilo antes de subir.",
                                commit.id, rule.pattern
                            ),
                        });
                    }
                }
            }
            RuleKind::Path => {
                for path in paths {
                    let found = match &regex {
                        Some(re) => re.is_match(path),
                        None => path.starts_with(&rule.pattern),
                    };
                    if found {
                        violations.push(Violation {
                            commit: None,
                            rule: rule.pattern.clone(),
                            text: format!(
                                "La ruta «{path}» coincide con «{}». Quitala antes de subir.",
                                rule.pattern
                            ),
                        });
                    }
                }
            }
        }
    }
    Ok(violations)
}
