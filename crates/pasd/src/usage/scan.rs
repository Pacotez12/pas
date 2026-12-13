use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Seek, SeekFrom};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use chrono::{Local, TimeZone, Timelike};
use pas_core::protocol::{AccountInfo, AgentKind};
use serde_json::Value;

use crate::store::{Store, StoreError, UsageFileState, UsageHourlyDelta};
use crate::usage::attribute::{Attributor, ProjectId};
use crate::usage::parse::{CodexCtx, parse_agy_line, parse_claude_line, parse_codex_line};

const MAX_USAGE_LINE_BYTES: usize = 64 * 1024 * 1024;
const BATCH_COMMIT_LINES: usize = 5000;
const CLAUDE_DEDUPE_WINDOW: usize = 500;
pub const USAGE_PARSER_VERSION: i64 = 2;

#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct ScanReport {
    pub files: usize,
    pub lines: usize,
    pub unreadable: BTreeMap<String, u32>,
}

#[derive(Debug)]
struct SourceFile {
    path: PathBuf,
    agent: AgentKind,
    account_id: Option<String>,
    agy_cwd: Option<PathBuf>,
}

pub fn local_hour_start(ts: i64) -> i64 {
    // shortcut: cambio de zona horaria de la máquina — las horas guardadas quedan en la zona del escaneo.
    Local
        .timestamp_opt(ts, 0)
        .earliest()
        .map(|dt| ts - (dt.minute() as i64 * 60 + dt.second() as i64))
        .unwrap_or_else(|| ts - ts.rem_euclid(3600))
}

fn now_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

pub fn scan(
    store: &Store,
    accounts: &[AccountInfo],
    projects: &[(ProjectId, PathBuf, Vec<PathBuf>)],
    full: bool,
) -> Result<ScanReport, StoreError> {
    scan_with_home(store, accounts, projects, None, full)
}

pub fn scan_with_home(
    store: &Store,
    accounts: &[AccountInfo],
    projects: &[(ProjectId, PathBuf, Vec<PathBuf>)],
    home_dir: Option<&Path>,
    full: bool,
) -> Result<ScanReport, StoreError> {
    if full {
        store.usage_clear_all()?;
    }

    let sources = collect_sources(accounts, home_dir);
    let seen_paths: Vec<PathBuf> = sources.iter().map(|s| s.path.clone()).collect();
    if !full && store.usage_parser_version()? < USAGE_PARSER_VERSION {
        store.usage_reset_for_parser_upgrade(&seen_paths)?;
    }

    let mut attributor = Attributor::new(projects);
    let mut report = ScanReport::default();

    for src in sources {
        report.files += 1;
        scan_single_file(store, &src, &mut attributor, &mut report)?;
    }

    store.usage_clear_missing_unreadable(&seen_paths)?;
    store.usage_mark_scanned_with_version(now_unix_secs(), USAGE_PARSER_VERSION)?;
    Ok(report)
}

fn collect_sources(accounts: &[AccountInfo], home_dir: Option<&Path>) -> Vec<SourceFile> {
    let mut seen_dirs: HashSet<(String, PathBuf)> = HashSet::new();
    let mut deduped: Vec<&AccountInfo> = Vec::new();
    for acc in accounts {
        let canon = fs::canonicalize(&acc.config_dir).unwrap_or_else(|_| acc.config_dir.clone());
        if seen_dirs.insert((acc.agent.as_str().to_string(), canon)) {
            deduped.push(acc);
        }
    }

    let mut out = Vec::new();
    let mut has_agy_account = false;

    for acc in deduped {
        match acc.agent {
            AgentKind::Claude => collect_claude_sources(&acc.config_dir, &acc.id, &mut out),
            AgentKind::Codex => collect_codex_sources(&acc.config_dir, &acc.id, &mut out),
            AgentKind::Agy => {
                has_agy_account = true;
                collect_agy_sources(&acc.config_dir, Some(acc.id.as_str()), &mut out);
            }
        }
    }

    if !has_agy_account {
        let home = home_dir
            .map(Path::to_path_buf)
            .or_else(|| std::env::var_os("HOME").map(PathBuf::from));
        if let Some(home) = home {
            collect_agy_sources(&home.join(".gemini"), None, &mut out);
        }
    }

    out
}

fn collect_claude_sources(config_dir: &Path, account_id: &str, out: &mut Vec<SourceFile>) {
    let Ok(project_dirs) = fs::read_dir(config_dir.join("projects")) else {
        return;
    };
    for proj_entry in project_dirs.flatten() {
        let proj_path = proj_entry.path();
        if !proj_path.is_dir() {
            continue;
        }
        let Ok(files) = fs::read_dir(&proj_path) else {
            continue;
        };
        for file_entry in files.flatten() {
            let path = file_entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("jsonl") && path.is_file() {
                let canonical = fs::canonicalize(&path).unwrap_or(path);
                out.push(SourceFile {
                    path: canonical,
                    agent: AgentKind::Claude,
                    account_id: Some(account_id.to_string()),
                    agy_cwd: None,
                });
            }
        }
    }
}

fn collect_codex_sources(config_dir: &Path, account_id: &str, out: &mut Vec<SourceFile>) {
    let mut files = Vec::new();
    walk_codex_rollouts(&config_dir.join("sessions"), 6, &mut files);
    for path in files {
        let canonical = fs::canonicalize(&path).unwrap_or(path);
        out.push(SourceFile {
            path: canonical,
            agent: AgentKind::Codex,
            account_id: Some(account_id.to_string()),
            agy_cwd: None,
        });
    }
}

fn walk_codex_rollouts(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth == 0 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            walk_codex_rollouts(&path, depth - 1, out);
        } else if let Some(name) = path.file_name().and_then(|n| n.to_str())
            && name.starts_with("rollout-")
            && name.ends_with(".jsonl")
            && path.is_file()
        {
            out.push(path);
        }
    }
}

fn collect_agy_sources(config_dir: &Path, account_id: Option<&str>, out: &mut Vec<SourceFile>) {
    let base = config_dir.join("antigravity-cli");
    let workspaces = read_agy_history(&base.join("history.jsonl"));
    let Ok(convs) = fs::read_dir(base.join("brain")) else {
        return;
    };
    for entry in convs.flatten() {
        let conv_dir = entry.path();
        if !conv_dir.is_dir() {
            continue;
        }
        let conv_id = entry.file_name().to_string_lossy().into_owned();
        let transcript = conv_dir.join(".system_generated/logs/transcript.jsonl");
        if transcript.is_file() {
            let canonical = fs::canonicalize(&transcript).unwrap_or(transcript);
            out.push(SourceFile {
                path: canonical,
                agent: AgentKind::Agy,
                account_id: account_id.map(str::to_string),
                agy_cwd: workspaces.get(&conv_id).cloned(),
            });
        }
    }
}

fn read_agy_history(history_path: &Path) -> HashMap<String, PathBuf> {
    let mut map = HashMap::new();
    let Ok(file) = File::open(history_path) else {
        return map;
    };
    let mut logged = false;
    let _ = read_complete_lines_bounded(BufReader::new(file), |res| match res {
        LineChunk::Line(bytes, _) => {
            let text = String::from_utf8_lossy(bytes);
            let trimmed = text.trim();
            if trimmed.is_empty() {
                return;
            }
            let Ok(v) = serde_json::from_str::<Value>(trimmed) else {
                if !logged {
                    tracing::warn!(path = %history_path.display(), "línea inválida en history.jsonl de agy");
                    logged = true;
                }
                return;
            };
            let Some(id) = v
                .get("conversationId")
                .or_else(|| v.get("id"))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            else {
                return;
            };
            if let Some(ws) = v
                .get("workspace")
                .or_else(|| v.get("cwd"))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                map.insert(id.to_string(), PathBuf::from(ws));
            }
        }
        LineChunk::Oversized(_) => {
            if !logged {
                tracing::warn!(path = %history_path.display(), "línea gigante en history.jsonl de agy");
                logged = true;
            }
        }
    });
    map
}

fn scan_single_file(
    store: &Store,
    src: &SourceFile,
    attributor: &mut Attributor,
    report: &mut ScanReport,
) -> Result<(), StoreError> {
    let meta = match fs::metadata(&src.path) {
        Ok(m) => m,
        Err(err) => {
            tracing::warn!(path = %src.path.display(), error = %err, "no pude leer metadata del log");
            inc_unreadable(report, src.agent);
            return Ok(());
        }
    };

    let inode = meta.ino() as i64;
    let size = meta.len() as i64;

    let mut state = match store.usage_get_file(&src.path)? {
        Some(mut existing) => {
            if existing.inode != inode || size < existing.offset {
                store.usage_reset_file(existing.file_id)?;
                existing.offset = 0;
                existing.last_ids.clear();
                existing.last_cwd = None;
                existing.unreadable = false;
            }
            existing.inode = inode;
            existing.size = size;
            existing.account_id = src.account_id.clone();
            existing
        }
        None => UsageFileState {
            file_id: 0,
            path: src.path.clone(),
            agent: src.agent,
            account_id: src.account_id.clone(),
            inode,
            size,
            offset: 0,
            last_ids: Vec::new(),
            last_cwd: None,
            unreadable: false,
        },
    };

    if size == state.offset {
        if state.unreadable {
            inc_unreadable(report, src.agent);
        }
        return Ok(());
    }

    let mut file = match File::open(&src.path) {
        Ok(f) => f,
        Err(err) => {
            tracing::warn!(path = %src.path.display(), error = %err, "no pude abrir archivo de uso");
            state.unreadable = true;
            let _ = store.usage_commit_batch(&mut state, &[]);
            inc_unreadable(report, src.agent);
            return Ok(());
        }
    };

    if let Err(err) = file.seek(SeekFrom::Start(state.offset as u64)) {
        tracing::warn!(path = %src.path.display(), error = %err, "no pude posicionar lectura de archivo de uso");
        state.unreadable = true;
        let _ = store.usage_commit_batch(&mut state, &[]);
        inc_unreadable(report, src.agent);
        return Ok(());
    }

    let mut seen_queue: VecDeque<String> = state.last_ids.iter().cloned().collect();
    let mut seen_set: HashSet<String> = state.last_ids.iter().cloned().collect();
    let mut codex_ctx = CodexCtx {
        cwd: state.last_cwd.clone(),
    };
    let mut deltas: HashMap<
        (i64, Option<String>, Option<String>, Option<String>),
        UsageHourlyDelta,
    > = HashMap::new();
    let mut current_offset = state.offset;
    let mut batch_lines = 0usize;
    let mut file_had_error = state.unreadable;
    let mut logged_error = false;
    let mut pending_commit_error: Option<StoreError> = None;

    let read_res = read_complete_lines_bounded(
        BufReader::with_capacity(64 * 1024, file),
        |chunk| {
            if pending_commit_error.is_some() {
                return;
            }
            match chunk {
                LineChunk::Oversized(byte_len) => {
                    current_offset += byte_len as i64;
                    report.lines += 1;
                    batch_lines += 1;
                    if !logged_error {
                        tracing::warn!(path = %src.path.display(), "línea supera 64 MiB, salteada");
                        logged_error = true;
                    }
                }
                LineChunk::Line(bytes, byte_len) => {
                    current_offset += byte_len as i64;
                    report.lines += 1;
                    batch_lines += 1;

                    let line_str = String::from_utf8_lossy(bytes);
                    let parsed = match src.agent {
                        AgentKind::Claude => parse_claude_line(&line_str),
                        AgentKind::Codex => parse_codex_line(&line_str, &mut codex_ctx),
                        AgentKind::Agy => parse_agy_line(&line_str),
                    };

                    match parsed {
                        Err(_) => {
                            if !logged_error {
                                tracing::warn!(path = %src.path.display(), "archivo de uso con línea inválida");
                                logged_error = true;
                            }
                            file_had_error = true;
                        }
                        Ok(None) => {}
                        Ok(Some(ev)) => {
                            let is_dupe = src.agent == AgentKind::Claude
                                && ev
                                    .dedupe_id
                                    .as_ref()
                                    .is_some_and(|id| seen_set.contains(id));
                            if !is_dupe {
                                if src.agent == AgentKind::Claude
                                    && let Some(ref id) = ev.dedupe_id
                                {
                                    seen_set.insert(id.clone());
                                    seen_queue.push_back(id.clone());
                                    if seen_queue.len() > CLAUDE_DEDUPE_WINDOW
                                        && let Some(old) = seen_queue.pop_front()
                                    {
                                        seen_set.remove(&old);
                                    }
                                }

                                let effective_cwd = match src.agent {
                                    AgentKind::Agy => src.agy_cwd.as_deref(),
                                    AgentKind::Claude | AgentKind::Codex => ev.cwd.as_deref(),
                                };
                                let (project_id, worktree_path, folder_path) = match effective_cwd {
                                    Some(c) => attributor.attribute_usage(c),
                                    None => (None, None, None),
                                };
                                let wt_str =
                                    worktree_path.map(|p| p.to_string_lossy().into_owned());
                                let folder_str =
                                    folder_path.map(|p| p.to_string_lossy().into_owned());
                                let hour = local_hour_start(ev.ts);
                                let key =
                                    (hour, project_id.clone(), wt_str.clone(), folder_str.clone());
                                let entry = deltas.entry(key).or_insert_with(|| UsageHourlyDelta {
                                    hour,
                                    project_id,
                                    worktree_path: wt_str,
                                    folder_path: folder_str,
                                    agent: src.agent,
                                    account_id: src.account_id.clone(),
                                    turns: 0,
                                    input: 0,
                                    cached_input: 0,
                                    cache_write: 0,
                                    output: 0,
                                });
                                if ev.turn {
                                    entry.turns += 1;
                                }
                                entry.input += ev.input;
                                entry.cached_input += ev.cached_input;
                                entry.cache_write += ev.cache_write;
                                entry.output += ev.output;
                            }
                        }
                    }
                }
            }

            if batch_lines >= BATCH_COMMIT_LINES {
                state.offset = current_offset;
                state.last_ids = seen_queue.iter().cloned().collect();
                state.last_cwd = codex_ctx.cwd.clone();
                state.unreadable = file_had_error;
                let batch: Vec<_> = deltas.drain().map(|(_, v)| v).collect();
                if let Err(err) = store.usage_commit_batch(&mut state, &batch) {
                    pending_commit_error = Some(err);
                }
                batch_lines = 0;
            }
        },
    );

    if let Some(err) = pending_commit_error {
        return Err(err);
    }

    if let Err(err) = read_res {
        if !logged_error {
            tracing::warn!(path = %src.path.display(), error = %err, "error leyendo archivo de uso");
        }
        file_had_error = true;
    }

    state.offset = current_offset;
    state.last_ids = seen_queue.into_iter().collect();
    state.last_cwd = codex_ctx.cwd;
    state.unreadable = file_had_error;
    let remaining: Vec<_> = deltas.into_values().collect();
    store.usage_commit_batch(&mut state, &remaining)?;

    if file_had_error {
        inc_unreadable(report, src.agent);
    }
    Ok(())
}

fn inc_unreadable(report: &mut ScanReport, agent: AgentKind) {
    *report
        .unreadable
        .entry(agent.as_str().to_string())
        .or_insert(0) += 1;
}

enum LineChunk<'a> {
    Line(&'a [u8], usize),
    Oversized(usize),
}

/// Reads complete `\n`-terminated lines only. Any trailing bytes without a newline
/// are left untouched so partially written lines wait until the next scan.
fn read_complete_lines_bounded<R: BufRead>(
    mut reader: R,
    mut on_chunk: impl FnMut(LineChunk<'_>),
) -> io::Result<()> {
    let mut buf = Vec::new();
    let mut oversized = false;
    let mut oversized_bytes = 0usize;

    loop {
        let avail = reader.fill_buf()?;
        if avail.is_empty() {
            break;
        }

        if let Some(nl) = avail.iter().position(|&b| b == b'\n') {
            let chunk = &avail[..nl];
            let consumed = nl + 1;
            if oversized {
                let total = oversized_bytes.saturating_add(consumed);
                on_chunk(LineChunk::Oversized(total));
                oversized = false;
                oversized_bytes = 0;
            } else if buf.len().saturating_add(chunk.len()) > MAX_USAGE_LINE_BYTES {
                let total = buf.len().saturating_add(consumed);
                buf.clear();
                on_chunk(LineChunk::Oversized(total));
            } else {
                let total = buf.len().saturating_add(consumed);
                buf.extend_from_slice(chunk);
                if buf.last() == Some(&b'\r') {
                    buf.pop();
                }
                on_chunk(LineChunk::Line(&buf, total));
                buf.clear();
            }
            reader.consume(consumed);
        } else {
            let len = avail.len();
            if oversized {
                oversized_bytes = oversized_bytes.saturating_add(len);
            } else if buf.len().saturating_add(len) > MAX_USAGE_LINE_BYTES {
                oversized_bytes = buf.len().saturating_add(len);
                oversized = true;
                buf.clear();
            } else {
                buf.extend_from_slice(avail);
            }
            reader.consume(len);
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use pas_core::protocol::AgentKind;
    use serde_json::{Value, json};
    use std::fs::{self, OpenOptions};
    use std::io::Write;
    use tempfile::tempdir;

    fn acc(id: &str, agent: AgentKind, config_dir: &Path) -> AccountInfo {
        AccountInfo {
            id: id.into(),
            agent,
            name: id.into(),
            config_dir: config_dir.to_path_buf(),
            owned: false,
            created_at: 0,
            hooks_installed: false,
            identity: None,
            color: String::new(),
        }
    }

    fn write_jsonl(path: &Path, rows: &[Value]) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut s = String::new();
        for r in rows {
            s.push_str(&r.to_string());
            s.push('\n');
        }
        fs::write(path, s).unwrap();
    }

    fn claude_asst(id: &str, cwd: &Path, ts: &str, out: u64) -> Value {
        json!({
            "type": "assistant",
            "timestamp": ts,
            "cwd": cwd,
            "message": {
                "id": id,
                "role": "assistant",
                "content": [{"type": "text", "text": "SECRETO_UNIT_TEST"}],
                "usage": {
                    "input_tokens": 1,
                    "cache_creation_input_tokens": 0,
                    "cache_read_input_tokens": 0,
                    "output_tokens": out
                }
            }
        })
    }

    fn total_output(store: &Store) -> u64 {
        store
            .usage_query_rows(0, 4_102_444_800, None, None)
            .unwrap()
            .into_iter()
            .map(|r| r.output)
            .sum()
    }

    #[test]
    fn appended_lines_only_counted_once() {
        let root = tempdir().unwrap();
        let store = Store::open_in_memory().unwrap();
        let cdir = root.path().join("claude");
        let proj = root.path().join("proj");
        fs::create_dir_all(&proj).unwrap();
        let file = cdir.join("projects/p/s1.jsonl");
        write_jsonl(
            &file,
            &[claude_asst("m1", &proj, "2026-12-01T10:00:00Z", 5)],
        );

        let accounts = vec![
            acc("a1", AgentKind::Claude, &cdir),
            acc("ag", AgentKind::Agy, &root.path().join("agy")),
        ];
        let projects = vec![("p1".into(), proj.clone(), vec![])];

        scan_with_home(&store, &accounts, &projects, Some(root.path()), false).unwrap();
        assert_eq!(total_output(&store), 5);

        let mut f = OpenOptions::new().append(true).open(&file).unwrap();
        writeln!(f, "{}", claude_asst("m2", &proj, "2026-12-01T10:01:00Z", 8)).unwrap();

        scan_with_home(&store, &accounts, &projects, Some(root.path()), false).unwrap();
        assert_eq!(total_output(&store), 13);
    }

    #[test]
    fn partial_last_line_waits() {
        let root = tempdir().unwrap();
        let store = Store::open_in_memory().unwrap();
        let cdir = root.path().join("claude");
        let proj = root.path().join("proj");
        fs::create_dir_all(&proj).unwrap();
        let file = cdir.join("projects/p/s1.jsonl");
        write_jsonl(
            &file,
            &[claude_asst("m1", &proj, "2026-12-01T10:00:00Z", 5)],
        );

        let line2 = claude_asst("m2", &proj, "2026-12-01T10:01:00Z", 10).to_string();
        let (a, b) = line2.split_at(line2.len() / 2);
        OpenOptions::new()
            .append(true)
            .open(&file)
            .unwrap()
            .write_all(a.as_bytes())
            .unwrap();

        let accounts = vec![
            acc("a1", AgentKind::Claude, &cdir),
            acc("ag", AgentKind::Agy, &root.path().join("agy")),
        ];
        let projects = vec![("p1".into(), proj.clone(), vec![])];

        scan_with_home(&store, &accounts, &projects, Some(root.path()), false).unwrap();
        assert_eq!(total_output(&store), 5);

        OpenOptions::new()
            .append(true)
            .open(&file)
            .unwrap()
            .write_all(format!("{b}\n").as_bytes())
            .unwrap();
        scan_with_home(&store, &accounts, &projects, Some(root.path()), false).unwrap();
        assert_eq!(total_output(&store), 15);
    }

    #[test]
    fn truncated_file_rescanned_without_dupes() {
        let root = tempdir().unwrap();
        let store = Store::open_in_memory().unwrap();
        let cdir = root.path().join("claude");
        let proj = root.path().join("proj");
        fs::create_dir_all(&proj).unwrap();
        let file = cdir.join("projects/p/s1.jsonl");
        write_jsonl(
            &file,
            &[
                claude_asst("m1", &proj, "2026-12-01T10:00:00Z", 10),
                claude_asst("m2", &proj, "2026-12-01T10:01:00Z", 20),
            ],
        );
        let accounts = vec![
            acc("a1", AgentKind::Claude, &cdir),
            acc("ag", AgentKind::Agy, &root.path().join("agy")),
        ];
        let projects = vec![("p1".into(), proj.clone(), vec![])];

        scan_with_home(&store, &accounts, &projects, Some(root.path()), false).unwrap();
        assert_eq!(total_output(&store), 30);

        write_jsonl(
            &file,
            &[claude_asst("m3", &proj, "2026-12-01T10:02:00Z", 4)],
        );
        scan_with_home(&store, &accounts, &projects, Some(root.path()), false).unwrap();
        assert_eq!(total_output(&store), 4);
    }

    #[test]
    fn inode_change_rescanned() {
        let root = tempdir().unwrap();
        let store = Store::open_in_memory().unwrap();
        let cdir = root.path().join("claude");
        let proj = root.path().join("proj");
        fs::create_dir_all(&proj).unwrap();
        let file = cdir.join("projects/p/s1.jsonl");
        write_jsonl(
            &file,
            &[claude_asst("m1", &proj, "2026-12-01T10:00:00Z", 7)],
        );

        let accounts = vec![
            acc("a1", AgentKind::Claude, &cdir),
            acc("ag", AgentKind::Agy, &root.path().join("agy")),
        ];
        let projects = vec![("p1".into(), proj.clone(), vec![])];

        scan_with_home(&store, &accounts, &projects, Some(root.path()), false).unwrap();
        assert_eq!(total_output(&store), 7);

        let tmp = cdir.join("projects/p/s1.jsonl.new");
        write_jsonl(
            &tmp,
            &[
                claude_asst("m1", &proj, "2026-12-01T10:00:00Z", 7),
                claude_asst("m4", &proj, "2026-12-01T10:03:00Z", 99),
            ],
        );
        fs::rename(&tmp, &file).unwrap();

        scan_with_home(&store, &accounts, &projects, Some(root.path()), false).unwrap();
        assert_eq!(total_output(&store), 106);
    }

    #[test]
    fn claude_dupes_across_two_scans() {
        let root = tempdir().unwrap();
        let store = Store::open_in_memory().unwrap();
        let cdir = root.path().join("claude");
        let proj = root.path().join("proj");
        fs::create_dir_all(&proj).unwrap();
        let file = cdir.join("projects/p/s1.jsonl");
        write_jsonl(
            &file,
            &[claude_asst("m1", &proj, "2026-12-01T10:00:00Z", 11)],
        );

        let accounts = vec![
            acc("a1", AgentKind::Claude, &cdir),
            acc("ag", AgentKind::Agy, &root.path().join("agy")),
        ];
        let projects = vec![("p1".into(), proj.clone(), vec![])];

        scan_with_home(&store, &accounts, &projects, Some(root.path()), false).unwrap();
        assert_eq!(total_output(&store), 11);

        let mut f = OpenOptions::new().append(true).open(&file).unwrap();
        writeln!(
            f,
            "{}",
            claude_asst("m1", &proj, "2026-12-01T10:00:00Z", 11)
        )
        .unwrap();

        scan_with_home(&store, &accounts, &projects, Some(root.path()), false).unwrap();
        assert_eq!(total_output(&store), 11);
    }

    #[test]
    fn deleted_file_keeps_rows() {
        let root = tempdir().unwrap();
        let store = Store::open_in_memory().unwrap();
        let cdir = root.path().join("claude");
        let proj = root.path().join("proj");
        fs::create_dir_all(&proj).unwrap();
        let file = cdir.join("projects/p/s1.jsonl");
        write_jsonl(
            &file,
            &[claude_asst("m1", &proj, "2026-12-01T10:00:00Z", 12)],
        );

        let accounts = vec![
            acc("a1", AgentKind::Claude, &cdir),
            acc("ag", AgentKind::Agy, &root.path().join("agy")),
        ];
        let projects = vec![("p1".into(), proj, vec![])];

        scan_with_home(&store, &accounts, &projects, Some(root.path()), false).unwrap();
        assert_eq!(total_output(&store), 12);

        fs::remove_file(&file).unwrap();
        scan_with_home(&store, &accounts, &projects, Some(root.path()), false).unwrap();
        assert_eq!(total_output(&store), 12);
    }

    #[test]
    fn full_rescan_reattributes() {
        let root = tempdir().unwrap();
        let store = Store::open_in_memory().unwrap();
        let cdir = root.path().join("claude");
        let proj = root.path().join("proj");
        fs::create_dir_all(&proj).unwrap();
        let file = cdir.join("projects/p/s1.jsonl");
        write_jsonl(
            &file,
            &[claude_asst("m1", &proj, "2026-12-01T10:00:00Z", 15)],
        );

        let accounts = vec![
            acc("a1", AgentKind::Claude, &cdir),
            acc("ag", AgentKind::Agy, &root.path().join("agy")),
        ];

        scan_with_home(&store, &accounts, &[], Some(root.path()), false).unwrap();
        let rows = store
            .usage_query_rows(0, 4_102_444_800, None, None)
            .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].project_id, None);

        let projects = vec![("p1".into(), proj, vec![])];
        scan_with_home(&store, &accounts, &projects, Some(root.path()), false).unwrap();
        let rows_inc = store
            .usage_query_rows(0, 4_102_444_800, None, None)
            .unwrap();
        assert_eq!(rows_inc[0].project_id, None);

        scan_with_home(&store, &accounts, &projects, Some(root.path()), true).unwrap();
        let rows_full = store
            .usage_query_rows(0, 4_102_444_800, None, None)
            .unwrap();
        assert_eq!(rows_full.len(), 1);
        assert_eq!(rows_full[0].project_id.as_deref(), Some("p1"));
    }

    #[test]
    fn huge_line_skipped_not_oom() {
        let root = tempdir().unwrap();
        let store = Store::open_in_memory().unwrap();
        let cdir = root.path().join("claude");
        let proj = root.path().join("proj");
        fs::create_dir_all(&proj).unwrap();
        let file = cdir.join("projects/p/huge.jsonl");
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        {
            let mut f = fs::File::create(&file).unwrap();
            let prefix = br#"{"type":"user","timestamp":"2026-12-01T10:00:00Z","message":{"role":"user","content":""#;
            f.write_all(prefix).unwrap();
            let chunk = vec![b'x'; 1024 * 1024];
            for _ in 0..66 {
                f.write_all(&chunk).unwrap();
            }
            f.write_all(b"\"}\n").unwrap();
            writeln!(
                f,
                "{}",
                claude_asst("m1", &proj, "2026-12-01T10:05:00Z", 21)
            )
            .unwrap();
        }

        let accounts = vec![
            acc("a1", AgentKind::Claude, &cdir),
            acc("ag", AgentKind::Agy, &root.path().join("agy")),
        ];
        let projects = vec![("p1".into(), proj, vec![])];
        scan_with_home(&store, &accounts, &projects, Some(root.path()), false).unwrap();
        assert_eq!(total_output(&store), 21);
    }

    #[test]
    fn same_config_dir_scanned_once() {
        let root = tempdir().unwrap();
        let store = Store::open_in_memory().unwrap();
        let cdir = root.path().join("claude");
        let proj = root.path().join("proj");
        fs::create_dir_all(&proj).unwrap();
        write_jsonl(
            &cdir.join("projects/p/s1.jsonl"),
            &[claude_asst("m1", &proj, "2026-12-01T10:00:00Z", 9)],
        );

        let accounts = vec![
            acc("first", AgentKind::Claude, &cdir),
            acc("second", AgentKind::Claude, &cdir),
            acc("ag", AgentKind::Agy, &root.path().join("agy")),
        ];
        let projects = vec![("p1".into(), proj, vec![])];
        scan_with_home(&store, &accounts, &projects, Some(root.path()), false).unwrap();
        let rows = store
            .usage_query_rows(0, 4_102_444_800, None, None)
            .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].output, 9);
        assert_eq!(rows[0].account_id.as_deref(), Some("first"));
    }

    #[test]
    fn no_message_text_in_db() {
        let root = tempdir().unwrap();
        let db_path = root.path().join("pas.db");
        let store = Store::open(&db_path).unwrap();
        let cdir = root.path().join("claude");
        let proj = root.path().join("proj");
        fs::create_dir_all(&proj).unwrap();
        write_jsonl(
            &cdir.join("projects/p/s1.jsonl"),
            &[
                json!({"type":"user","timestamp":"2026-12-01T10:00:00Z","cwd":proj,"message":{"role":"user","content":"SECRETO_UNIT_TEST"}}),
                claude_asst("m1", &proj, "2026-12-01T10:05:00Z", 3),
            ],
        );
        let accounts = vec![
            acc("a1", AgentKind::Claude, &cdir),
            acc("ag", AgentKind::Agy, &root.path().join("agy")),
        ];
        let projects = vec![("p1".into(), proj, vec![])];
        scan_with_home(&store, &accounts, &projects, Some(root.path()), false).unwrap();
        drop(store);

        let bytes = fs::read(&db_path).unwrap();
        let secret = b"SECRETO_UNIT_TEST";
        assert!(!bytes.windows(secret.len()).any(|w| w == secret));
    }

    #[test]
    fn retention_400_days() {
        let store = Store::open_in_memory().unwrap();
        let now = 1_796_688_000i64;
        let old_hour = now - 401 * 86_400;
        let fresh_hour = now - 10 * 86_400;
        let mut st = crate::store::UsageFileState {
            file_id: 0,
            path: PathBuf::from("/tmp/f.jsonl"),
            agent: AgentKind::Claude,
            account_id: Some("a1".into()),
            inode: 1,
            size: 10,
            offset: 10,
            last_ids: vec![],
            last_cwd: None,
            unreadable: false,
        };
        store
            .usage_commit_batch(
                &mut st,
                &[
                    crate::store::UsageHourlyDelta {
                        hour: old_hour,
                        project_id: None,
                        worktree_path: None,
                        folder_path: None,
                        agent: AgentKind::Claude,
                        account_id: Some("a1".into()),
                        turns: 1,
                        input: 1,
                        cached_input: 0,
                        cache_write: 0,
                        output: 50,
                    },
                    crate::store::UsageHourlyDelta {
                        hour: fresh_hour,
                        project_id: None,
                        worktree_path: None,
                        folder_path: None,
                        agent: AgentKind::Claude,
                        account_id: Some("a1".into()),
                        turns: 1,
                        input: 1,
                        cached_input: 0,
                        cache_write: 0,
                        output: 25,
                    },
                ],
            )
            .unwrap();

        store.usage_prune_older_than(now - 400 * 86_400).unwrap();
        assert_eq!(total_output(&store), 25);
    }
}
