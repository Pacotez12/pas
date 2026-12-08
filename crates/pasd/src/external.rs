use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};

use pas_core::protocol::{AccountInfo, AgentKind, ExternalConversation, ProjectInfo};
use serde_json::Value;

const MAX_LINE: usize = 10 * 1024 * 1024;
type CachedExternal = (u64, u64, Vec<ExternalConversation>);
static READ_CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedExternal>>> = OnceLock::new();

pub fn now_unix() -> i64 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs() as i64 }
pub fn is_recent(modified_at: i64) -> bool { now_unix().saturating_sub(modified_at) < 60 }

fn value_lines(path: &Path) -> impl Iterator<Item = Value> {
    let lines = fs::File::open(path).ok().map(BufReader::new).into_iter().flat_map(|r| r.lines().map_while(Result::ok));
    lines.filter_map(|line| if line.len() > MAX_LINE { None } else { serde_json::from_str(&line).ok() })
}

fn text(value: Option<&Value>) -> String {
    value.and_then(Value::as_str).unwrap_or_default().trim().chars().take(80).collect()
}
fn timestamp(v: Option<&Value>, fallback: i64) -> i64 {
    if let Some(n) = v.and_then(Value::as_i64) { return n; }
    v.and_then(Value::as_str).and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()).map(|t| t.timestamp()).unwrap_or(fallback)
}

pub fn read_codex_conversations(index: &Path, rollouts: &[PathBuf]) -> Vec<ExternalConversation> {
    let mut out = Vec::new();
    for v in value_lines(index) {
        let id = text(v.get("id")); if id.is_empty() { continue; }
        let rollout = rollouts.first().and_then(|p| value_lines(p).last());
        let last = rollout.as_ref().map(|r| text(r.get("payload").and_then(|p| p.get("message")))).unwrap_or_default();
        let modified = timestamp(v.get("updated_at").or_else(|| v.get("updatedAt")), file_mtime(index));
        out.push(ExternalConversation { agent: AgentKind::Codex, id, title: text(v.get("thread_name").or_else(|| v.get("title"))), last_message: last, cwd: PathBuf::from(text(v.get("cwd").or_else(|| v.get("workspace")))), project_id: None, account_id: None, modified_at: modified });
    }
    out
}

pub fn read_agy_conversations(history: &Path) -> Vec<ExternalConversation> {
    if let Some(cached) = cached(history) { return cached; }
    let values: Vec<_> = value_lines(history).filter_map(|v| {
        let id = text(v.get("conversationId").or_else(|| v.get("id"))); if id.is_empty() { return None; }
        let fallback = file_mtime(history);
        Some(ExternalConversation { agent: AgentKind::Agy, id, title: text(v.get("title").or_else(|| v.get("name"))), last_message: text(v.get("lastMessage").or_else(|| v.get("message"))), cwd: PathBuf::from(text(v.get("workspace").or_else(|| v.get("cwd")))), project_id: None, account_id: None, modified_at: timestamp(v.get("updatedAt").or_else(|| v.get("updated_at")), fallback) })
    }).collect();
    store_cached(history, values.clone());
    values
}

pub fn list_all(accounts: &[AccountInfo], projects: &[ProjectInfo]) -> Vec<ExternalConversation> {
    let mut out = Vec::new();
    for account in accounts {
        match account.agent {
            AgentKind::Claude => {
                let root = account.config_dir.join("projects");
                if let Ok(dirs) = fs::read_dir(root) { for dir in dirs.flatten() { if let Ok(files) = fs::read_dir(dir.path()) { for file in files.flatten() { if file.path().extension().and_then(|e| e.to_str()) != Some("jsonl") { continue; } if let Some(mut item) = read_claude(&file.path()) { item.account_id = Some(account.id.clone()); item.project_id = projects.iter().find(|p| p.path == item.cwd).map(|p| p.id.clone()); out.push(item); } } } } }
            }
            AgentKind::Codex => {
                let index = account.config_dir.join("session_index.jsonl");
                let mut rollouts = Vec::new();
                collect_jsonl_files(&account.config_dir.join("sessions"), &mut rollouts, 5);
                let mut items = read_codex_conversations(&index, &rollouts);
                for item in &mut items { item.account_id = Some(account.id.clone()); item.project_id = projects.iter().find(|p| p.path == item.cwd).map(|p| p.id.clone()); }
                out.extend(items);
            }
            AgentKind::Agy => { let history = account.config_dir.join("antigravity-cli/history.jsonl"); let mut items = read_agy_conversations(&history); for item in &mut items { item.account_id = Some(account.id.clone()); item.project_id = projects.iter().find(|p| p.path == item.cwd).map(|p| p.id.clone()); } out.extend(items); }
        }
    }
    let owned: HashSet<String> = accounts.iter().filter(|a| a.owned).map(|a| a.id.clone()).collect();
    let mut unique: HashMap<(String, String), ExternalConversation> = HashMap::new();
    for item in out {
        let key = (item.agent.as_str().to_string(), item.id.clone());
        let replace = match unique.get(&key) {
            None => true,
            Some(previous) => {
                let old_owned = previous.account_id.as_ref().is_some_and(|id| owned.contains(id));
                let new_owned = item.account_id.as_ref().is_some_and(|id| owned.contains(id));
                new_owned && !old_owned
            }
        };
        if replace {
            unique.insert(key, item);
        }
    }
    let mut out: Vec<_> = unique.into_values().collect();
    out.sort_by(|a, b| b.modified_at.cmp(&a.modified_at).then_with(|| a.id.cmp(&b.id)));
    out
}

fn read_claude(path: &Path) -> Option<ExternalConversation> {
    if let Some(mut cached) = cached(path) { return cached.pop(); }
    let id = path.file_stem()?.to_string_lossy().to_string(); let mut title = String::new(); let mut last = String::new(); let mut cwd = PathBuf::new();
    for v in value_lines(path) { if let Some(t) = v.get("customTitle").or_else(|| v.get("aiTitle")).and_then(Value::as_str) { title = t.to_string(); } if let Some(c) = v.get("cwd").and_then(Value::as_str) { cwd = PathBuf::from(c); } if let Some(t) = v.get("message").and_then(|m| m.get("content")).and_then(|c| c.as_array()).and_then(|a| a.iter().rev().find_map(|x| x.get("text").and_then(Value::as_str))) { last = t.to_string(); } }
    let value = ExternalConversation { agent: AgentKind::Claude, id, title, last_message: last.chars().take(80).collect(), cwd, project_id: None, account_id: None, modified_at: file_mtime(path) };
    store_cached(path, vec![value.clone()]);
    Some(value)
}

fn cached(path: &Path) -> Option<Vec<ExternalConversation>> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_secs();
    let size = meta.len();
    READ_CACHE.get_or_init(|| Mutex::new(HashMap::new())).lock().ok()?.get(path).and_then(|(mtime, len, value)|
        (*mtime == modified && *len == size).then(|| value.clone()))
}

fn store_cached(path: &Path, value: Vec<ExternalConversation>) {
    if let Ok(meta) = fs::metadata(path)
        && let Ok(modified) = meta.modified().and_then(|t| t.duration_since(UNIX_EPOCH).map_err(std::io::Error::other))
        && let Ok(mut cache) = READ_CACHE.get_or_init(|| Mutex::new(HashMap::new())).lock()
    { cache.insert(path.to_path_buf(), (modified.as_secs(), meta.len(), value)); }
}

fn file_mtime(path: &Path) -> i64 { fs::metadata(path).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64).unwrap_or(0) }

fn collect_jsonl_files(dir: &Path, out: &mut Vec<PathBuf>, depth: usize) {
    if depth == 0 { return; }
    let Ok(entries) = fs::read_dir(dir) else { return; };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() { collect_jsonl_files(&path, out, depth - 1); }
        else if path.extension().and_then(|e| e.to_str()) == Some("jsonl") { out.push(path); }
    }
}
