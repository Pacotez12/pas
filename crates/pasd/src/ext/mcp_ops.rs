use super::McpDef;
use pas_core::protocol::AgentKind;

fn secret_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    ["TOKEN", "KEY", "SECRET", "PASS", "AUTH"]
        .iter()
        .any(|needle| upper.contains(needle))
}

pub fn build_argv(def: &McpDef, to: AgentKind, name: &str) -> (Vec<String>, Vec<String>) {
    let mut skipped = def.secrets.clone();
    let safe_env = def
        .env
        .iter()
        .map(|(key, value)| {
            let value = if secret_name(key) || def.secrets.iter().any(|secret| secret == key) {
                None
            } else {
                value.clone()
            };
            (key.clone(), value)
        })
        .collect::<std::collections::BTreeMap<_, _>>();
    let argv = match to {
        AgentKind::Claude => vec!["claude".into(), "mcp".into(), "add-json".into(), "--scope".into(), "user".into(), name.into(), serde_json::json!({"command": def.command, "args": def.args, "url": def.url, "env": safe_env}).to_string()],
        AgentKind::Codex => { let mut a = vec!["codex".into(), "mcp".into(), "add".into(), name.into()]; for (k, v) in &safe_env { a.push("--env".into()); a.push(format!("{}={}", k, v.clone().unwrap_or_default())); } if let Some(url) = &def.url { a.extend(["--url".into(), url.clone()]); } else { a.push("--".into()); if let Some(c) = &def.command { a.push(c.clone()); } a.extend(def.args.clone()); } a },
        AgentKind::Agy => { let mut a = vec!["agy".into(), "mcp".into(), "add".into(), name.into()]; if let Some(c) = &def.command { a.push(c.clone()); a.extend(def.args.clone()); } else if let Some(url) = &def.url { a.extend(["--url".into(), url.clone()]); } a },
    };
    skipped.sort();
    skipped.dedup();
    (argv, skipped)
}
