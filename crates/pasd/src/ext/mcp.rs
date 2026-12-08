use pas_core::protocol::{AccountInfo, AgentKind};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
pub struct McpDef {
    pub kind: String,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub url: Option<String>,
    pub env: BTreeMap<String, Option<String>>,
    pub secrets: Vec<String>,
}
#[derive(Debug, Clone, Serialize)]
pub struct McpRow {
    pub name: String,
    pub kind: String,
    pub defs: BTreeMap<String, Option<McpDef>>,
}

fn secret_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    ["TOKEN", "KEY", "SECRET", "PASS", "AUTH"]
        .iter()
        .any(|needle| upper.contains(needle))
}
fn parse_defs(value: Value) -> BTreeMap<String, McpDef> {
    let map = value
        .get("mcpServers")
        .and_then(Value::as_object)
        .or_else(|| value.get("mcp_servers").and_then(Value::as_object));
    let Some(map) = map else {
        return BTreeMap::new();
    };
    map.iter()
        .map(|(name, value)| {
            let command = value
                .get("command")
                .and_then(Value::as_str)
                .map(str::to_string);
            let args = value
                .get("args")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let url = value.get("url").and_then(Value::as_str).map(str::to_string);
            let mut env = BTreeMap::new();
            let mut secrets = Vec::new();
            if let Some(obj) = value.get("env").and_then(Value::as_object) {
                for (key, val) in obj {
                    let secret = secret_name(key);
                    if secret {
                        secrets.push(key.clone());
                    }
                    env.insert(
                        key.clone(),
                        if secret {
                            None
                        } else {
                            val.as_str().map(str::to_string)
                        },
                    );
                }
            }
            if value
                .get("headers")
                .and_then(Value::as_object)
                .is_some_and(|h| h.contains_key("Authorization"))
            {
                secrets.push("Authorization".into());
            }
            let kind = if url.is_some() { "remoto" } else { "local" }.into();
            (
                name.clone(),
                McpDef {
                    kind,
                    command,
                    args,
                    url,
                    env,
                    secrets,
                },
            )
        })
        .collect()
}

fn read_json(path: &Path) -> Value {
    for attempt in 0..2 {
        if let Ok(bytes) = fs::read(path) {
            if let Ok(value) = serde_json::from_slice(&bytes) {
                return value;
            }
        }
        if attempt == 0 {
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
    }
    Value::Null
}
fn read_toml(path: &Path) -> Value {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| toml::from_str::<toml::Value>(&s).ok())
        .map(|v| serde_json::to_value(v).unwrap_or(Value::Null))
        .unwrap_or(Value::Null)
}

pub fn scan_mcp(home: &Path, accounts: &[AccountInfo]) -> std::io::Result<Vec<McpRow>> {
    let mut all: BTreeMap<String, McpRow> = BTreeMap::new();
    for account in accounts {
        let value = match account.agent {
            AgentKind::Claude => read_json(&account.config_dir.join(".claude.json")),
            AgentKind::Codex => {
                let raw = read_toml(&account.config_dir.join("config.toml"));
                let servers = raw
                    .get("mcp_servers")
                    .cloned()
                    .unwrap_or(Value::Object(Default::default()));
                serde_json::json!({"mcp_servers": servers})
            }
            AgentKind::Agy => read_json(&account.config_dir.join("mcp_config.json")),
        };
        for (name, def) in parse_defs(value) {
            all.entry(name.clone())
                .or_insert_with(|| McpRow {
                    name: name.clone(),
                    kind: def.kind.clone(),
                    defs: BTreeMap::new(),
                })
                .defs
                .insert(account.agent.as_str().into(), Some(def));
        }
    }
    let claude = read_json(&home.join(".claude.json"));
    for (name, def) in parse_defs(claude.clone()) {
        all.entry(name.clone())
            .or_insert_with(|| McpRow {
                name: name.clone(),
                kind: def.kind.clone(),
                defs: BTreeMap::new(),
            })
            .defs
            .insert("claude".into(), Some(def));
    }
    if let Some(projects) = claude.get("projects").and_then(Value::as_object) {
        for project in projects.values() {
            for (name, def) in parse_defs(project.clone()) {
                all.entry(name.clone())
                    .or_insert_with(|| McpRow {
                        name: name.clone(),
                        kind: def.kind.clone(),
                        defs: BTreeMap::new(),
                    })
                    .defs
                    .insert("claude".into(), Some(def));
            }
        }
    }
    Ok(all.into_values().collect())
}
