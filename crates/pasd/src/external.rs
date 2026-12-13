use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use pas_core::protocol::{AccountInfo, AgentKind, ExternalConversation, ProjectInfo};
use serde_json::Value;

const MAX_LINE: usize = 10 * 1024 * 1024;
type CachedExternal = (u64, u64, Vec<ExternalConversation>);
static READ_CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedExternal>>> = OnceLock::new();

pub fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
pub fn is_recent(modified_at: i64) -> bool {
    now_unix().saturating_sub(modified_at) < 60
}

fn value_lines(path: &Path) -> impl Iterator<Item = Value> {
    let lines = fs::File::open(path)
        .ok()
        .map(BufReader::new)
        .into_iter()
        .flat_map(|r| r.lines().map_while(Result::ok));
    lines.filter_map(|line| {
        if line.len() > MAX_LINE {
            None
        } else {
            serde_json::from_str(&line).ok()
        }
    })
}

fn text(value: Option<&Value>) -> String {
    value
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .chars()
        .take(80)
        .collect()
}
fn full_text(value: Option<&Value>) -> String {
    value
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_string()
}
fn timestamp(v: Option<&Value>, fallback: i64) -> i64 {
    if let Some(n) = v.and_then(Value::as_i64) {
        return n;
    }
    v.and_then(Value::as_str)
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|t| t.timestamp())
        .unwrap_or(fallback)
}

#[derive(Default)]
struct RolloutMeta {
    id: String,
    cwd: PathBuf,
    title: String,
    last_message: String,
    modified_at: i64,
}

fn parse_codex_rollout(path: &Path) -> RolloutMeta {
    let mut meta = RolloutMeta {
        modified_at: file_mtime(path),
        ..Default::default()
    };
    for v in value_lines(path) {
        if meta.id.is_empty()
            && let Some(id) = v
                .get("payload")
                .and_then(|p| p.get("id"))
                .or_else(|| v.get("id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        {
            meta.id = id.to_string();
        }
        if meta.cwd.as_os_str().is_empty()
            && let Some(c) = v
                .get("payload")
                .and_then(|p| p.get("cwd"))
                .or_else(|| v.get("cwd"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        {
            meta.cwd = PathBuf::from(c);
        }
        if v.get("type").and_then(Value::as_str) == Some("event_msg") {
            let msg_type = v
                .get("payload")
                .and_then(|p| p.get("type"))
                .and_then(Value::as_str);
            let msg = v.get("payload").and_then(|p| p.get("message"));
            if msg_type == Some("user_message") && meta.title.is_empty() {
                meta.title = text(msg);
            }
            if matches!(msg_type, Some("agent_message" | "user_message")) {
                let candidate = text(msg);
                if !candidate.is_empty() {
                    meta.last_message = candidate;
                }
            }
        } else if let Some(msg) = v.get("payload").and_then(|p| p.get("message")) {
            let candidate = text(Some(msg));
            if !candidate.is_empty() {
                meta.last_message = candidate;
            }
        }
    }
    meta
}

pub fn read_codex_conversations(index: &Path, rollouts: &[PathBuf]) -> Vec<ExternalConversation> {
    let mut out = Vec::new();
    let parsed: Vec<(&PathBuf, RolloutMeta)> = rollouts
        .iter()
        .map(|p| (p, parse_codex_rollout(p)))
        .collect();
    let mut seen_ids = HashSet::new();

    for v in value_lines(index) {
        let id = full_text(v.get("id"));
        if id.is_empty() {
            continue;
        }
        seen_ids.insert(id.clone());
        let suffix = format!("-{id}");
        let matched = parsed
            .iter()
            .find(|(p, m)| {
                m.id == id
                    || p.file_stem()
                        .and_then(|s| s.to_str())
                        .is_some_and(|st| st == id || st.ends_with(&suffix))
            })
            .or_else(|| (parsed.len() == 1 && parsed[0].1.id.is_empty()).then(|| &parsed[0]));

        let last = matched
            .map(|(_, m)| m.last_message.clone())
            .unwrap_or_default();
        let mut cwd = PathBuf::from(full_text(v.get("cwd").or_else(|| v.get("workspace"))));
        if cwd.as_os_str().is_empty()
            && let Some((_, m)) = matched
        {
            cwd = m.cwd.clone();
        }
        let modified = timestamp(
            v.get("updated_at").or_else(|| v.get("updatedAt")),
            file_mtime(index),
        );
        out.push(ExternalConversation {
            agent: AgentKind::Codex,
            id,
            title: text(v.get("thread_name").or_else(|| v.get("title"))),
            last_message: last,
            cwd,
            project_id: None,
            account_id: None,
            modified_at: modified,
        });
    }

    // Formato viejo de Codex: rollouts en sessions/ sin entrada en session_index.jsonl.
    for (_, m) in parsed {
        if m.id.is_empty() || !seen_ids.insert(m.id.clone()) {
            continue;
        }
        out.push(ExternalConversation {
            agent: AgentKind::Codex,
            id: m.id,
            title: m.title,
            last_message: m.last_message,
            cwd: m.cwd,
            project_id: None,
            account_id: None,
            modified_at: m.modified_at,
        });
    }
    out
}

pub fn read_agy_conversations(history: &Path) -> Vec<ExternalConversation> {
    if let Some(cached) = cached(history) {
        return cached;
    }
    let values: Vec<_> = value_lines(history)
        .filter_map(|v| {
            let id = full_text(v.get("conversationId").or_else(|| v.get("id")));
            if id.is_empty() {
                return None;
            }
            let fallback = file_mtime(history);
            Some(ExternalConversation {
                agent: AgentKind::Agy,
                id,
                title: text(v.get("title").or_else(|| v.get("name"))),
                last_message: text(v.get("lastMessage").or_else(|| v.get("message"))),
                cwd: PathBuf::from(full_text(v.get("workspace").or_else(|| v.get("cwd")))),
                project_id: None,
                account_id: None,
                modified_at: timestamp(
                    v.get("updatedAt").or_else(|| v.get("updated_at")),
                    fallback,
                ),
            })
        })
        .collect();
    store_cached(history, values.clone());
    values
}

pub fn list_all(accounts: &[AccountInfo], projects: &[ProjectInfo]) -> Vec<ExternalConversation> {
    let mut out = Vec::new();
    for account in accounts {
        match account.agent {
            AgentKind::Claude => {
                let root = account.config_dir.join("projects");
                if let Ok(dirs) = fs::read_dir(root) {
                    for dir in dirs.flatten() {
                        if let Ok(files) = fs::read_dir(dir.path()) {
                            for file in files.flatten() {
                                if file.path().extension().and_then(|e| e.to_str()) != Some("jsonl")
                                {
                                    continue;
                                }
                                if let Some(mut item) = read_claude(&file.path()) {
                                    item.account_id = Some(account.id.clone());
                                    item.project_id = projects
                                        .iter()
                                        .find(|p| p.path == item.cwd)
                                        .map(|p| p.id.clone());
                                    out.push(item);
                                }
                            }
                        }
                    }
                }
            }
            AgentKind::Codex => {
                let index = account.config_dir.join("session_index.jsonl");
                let mut rollouts = Vec::new();
                collect_jsonl_files(&account.config_dir.join("sessions"), &mut rollouts, 6);
                let mut items = read_codex_conversations(&index, &rollouts);
                for item in &mut items {
                    item.account_id = Some(account.id.clone());
                    item.project_id = projects
                        .iter()
                        .find(|p| p.path == item.cwd)
                        .map(|p| p.id.clone());
                }
                out.extend(items);
            }
            AgentKind::Agy => {
                let history = account.config_dir.join("antigravity-cli/history.jsonl");
                let mut items = read_agy_conversations(&history);
                for item in &mut items {
                    item.account_id = Some(account.id.clone());
                    item.project_id = projects
                        .iter()
                        .find(|p| p.path == item.cwd)
                        .map(|p| p.id.clone());
                }
                out.extend(items);
            }
        }
    }
    let owned: HashSet<String> = accounts
        .iter()
        .filter(|a| a.owned)
        .map(|a| a.id.clone())
        .collect();
    let mut unique: HashMap<(String, String), ExternalConversation> = HashMap::new();
    for item in out {
        let key = (item.agent.as_str().to_string(), item.id.clone());
        let replace = match unique.get(&key) {
            None => true,
            Some(previous) => {
                let old_owned = previous
                    .account_id
                    .as_ref()
                    .is_some_and(|id| owned.contains(id));
                let new_owned = item
                    .account_id
                    .as_ref()
                    .is_some_and(|id| owned.contains(id));
                new_owned && !old_owned
            }
        };
        if replace {
            unique.insert(key, item);
        }
    }
    let mut out: Vec<_> = unique.into_values().collect();
    out.sort_by(|a, b| {
        b.modified_at
            .cmp(&a.modified_at)
            .then_with(|| a.id.cmp(&b.id))
    });
    out
}

fn read_claude(path: &Path) -> Option<ExternalConversation> {
    if let Some(mut cached) = cached(path) {
        return cached.pop();
    }
    let id = path.file_stem()?.to_string_lossy().to_string();
    let mut title = String::new();
    let mut last = String::new();
    let mut cwd = PathBuf::new();
    for v in value_lines(path) {
        if let Some(t) = v
            .get("customTitle")
            .or_else(|| v.get("aiTitle"))
            .and_then(Value::as_str)
        {
            title = t.to_string();
        }
        if let Some(c) = v.get("cwd").and_then(Value::as_str) {
            cwd = PathBuf::from(c);
        }
        if let Some(t) = v
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(|c| c.as_array())
            .and_then(|a| {
                a.iter()
                    .rev()
                    .find_map(|x| x.get("text").and_then(Value::as_str))
            })
        {
            last = t.to_string();
        }
    }
    let value = ExternalConversation {
        agent: AgentKind::Claude,
        id,
        title,
        last_message: last.chars().take(80).collect(),
        cwd,
        project_id: None,
        account_id: None,
        modified_at: file_mtime(path),
    };
    store_cached(path, vec![value.clone()]);
    Some(value)
}

fn cached(path: &Path) -> Option<Vec<ExternalConversation>> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_secs();
    let size = meta.len();
    READ_CACHE
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .ok()?
        .get(path)
        .and_then(|(mtime, len, value)| (*mtime == modified && *len == size).then(|| value.clone()))
}

fn store_cached(path: &Path, value: Vec<ExternalConversation>) {
    if let Ok(meta) = fs::metadata(path)
        && let Ok(modified) = meta
            .modified()
            .and_then(|t| t.duration_since(UNIX_EPOCH).map_err(std::io::Error::other))
        && let Ok(mut cache) = READ_CACHE.get_or_init(|| Mutex::new(HashMap::new())).lock()
    {
        cache.insert(path.to_path_buf(), (modified.as_secs(), meta.len(), value));
    }
}

fn file_mtime(path: &Path) -> i64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn collect_jsonl_files(dir: &Path, out: &mut Vec<PathBuf>, depth: usize) {
    if depth == 0 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_jsonl_files(&path, out, depth - 1);
        } else if path.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            out.push(path);
        }
    }
}
