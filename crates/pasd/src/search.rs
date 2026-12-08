use pas_core::protocol::ChatEvent;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Who {
    Any,
    User,
    Agent,
    Tool,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Hit {
    pub item_id: usize,
    pub ranges: Vec<(usize, usize)>,
}

/// Fold text for user-facing search. The explicit Latin map keeps this helper
/// dependency-free while matching the NFD-without-marks behavior for common UI text.
pub fn fold(text: &str) -> String {
    text.chars()
        .filter_map(|c| {
            let lower = c.to_lowercase().next().unwrap_or(c);
            Some(match lower {
                'á' | 'à' | 'ä' | 'â' | 'ã' | 'å' => 'a',
                'é' | 'è' | 'ë' | 'ê' => 'e',
                'í' | 'ì' | 'ï' | 'î' => 'i',
                'ó' | 'ò' | 'ö' | 'ô' | 'õ' => 'o',
                'ú' | 'ù' | 'ü' | 'û' => 'u',
                'ñ' => 'n',
                'ç' => 'c',
                'ý' | 'ÿ' => 'y',
                'ß' => 's',
                other => other,
            })
        })
        .collect()
}

pub fn search_session(events: &[ChatEvent], query: &str, who: Who) -> Vec<Hit> {
    let needle = fold(query);
    if needle.is_empty() {
        return Vec::new();
    }
    events
        .iter()
        .enumerate()
        .filter_map(|(item_id, event)| {
            let text = event_text(event)?;
            if !matches_who(event, who) {
                return None;
            }
            let folded = fold(text);
            let mut ranges = Vec::new();
            let mut from = 0;
            while let Some(offset) = folded[from..].find(&needle) {
                let start = from + offset;
                ranges.push((start, start + needle.chars().count()));
                from = start + needle.len();
                if from >= folded.len() {
                    break;
                }
            }
            (!ranges.is_empty()).then_some(Hit { item_id, ranges })
        })
        .collect()
}

pub mod index {
    use super::{event_text, fold};
    use pas_core::protocol::ChatEvent;
    use rusqlite::{Connection, params};
    use serde::Serialize;
    use std::collections::HashSet;
    use std::fs::{self, OpenOptions};
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicBool, Ordering};

    pub const INDEX_VERSION: i32 = 1;

    #[derive(Debug, Clone, Serialize)]
    pub struct GlobalHit {
        pub session_id: String,
        pub item_id: usize,
        pub who: String,
        pub ts: Option<i64>,
        pub snippet: String,
        pub count: usize,
    }

    pub struct SearchIndex {
        conn: Mutex<Connection>,
        needs_rebuild: AtomicBool,
        rebuilding: AtomicBool,
    }

    fn event_who(event: &ChatEvent) -> &'static str {
        match event {
            ChatEvent::UserMessage { .. } => "user",
            ChatEvent::ToolCall { .. } => "tool",
            _ => "agent",
        }
    }

    fn has_jsonl_files(dir: &Path) -> bool {
        let Ok(entries) = fs::read_dir(dir) else {
            return false;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                if has_jsonl_files(&path) {
                    return true;
                }
            } else if path.extension().and_then(|x| x.to_str()) == Some("jsonl") {
                return true;
            }
        }
        false
    }

    impl SearchIndex {
        pub fn open(path: impl AsRef<Path>) -> rusqlite::Result<Self> {
            Self::open_internal(path.as_ref(), None, false)
        }

        pub fn open_for_data_dir(
            path: impl AsRef<Path>,
            chats_dir: Option<&Path>,
        ) -> rusqlite::Result<Self> {
            Self::open_internal(path.as_ref(), chats_dir, true)
        }

        fn open_internal(
            path: &Path,
            chats_dir: Option<&Path>,
            initialize_empty_version: bool,
        ) -> rusqlite::Result<Self> {
            let existed = path.exists();
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).ok();
            }
            let conn = Connection::open(path)?;
            fs::set_permissions(path, fs::Permissions::from_mode(0o600)).ok();
            let version: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
            conn.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS search_events (session_id TEXT NOT NULL, item_id INTEGER NOT NULL, who TEXT NOT NULL, content TEXT NOT NULL, PRIMARY KEY(session_id,item_id)); CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(session_id UNINDEXED, item_id UNINDEXED, who UNINDEXED, content, tokenize='unicode61 remove_diacritics 2');")?;
            let needs_rebuild = if existed {
                version != INDEX_VERSION
            } else if initialize_empty_version && !chats_dir.is_some_and(has_jsonl_files) {
                conn.execute(&format!("PRAGMA user_version = {INDEX_VERSION}"), [])?;
                false
            } else {
                true
            };
            Ok(Self {
                conn: Mutex::new(conn),
                needs_rebuild: AtomicBool::new(needs_rebuild),
                rebuilding: AtomicBool::new(false),
            })
        }

        pub fn needs_rebuild(&self) -> bool {
            if self.needs_rebuild.load(Ordering::Acquire) {
                return true;
            }
            let Ok(conn) = self.conn.lock() else {
                return false;
            };
            conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i32>(0))
                .map(|v| v != INDEX_VERSION)
                .unwrap_or(false)
        }

        pub fn try_start_rebuild(&self) -> bool {
            if !self.needs_rebuild() {
                return false;
            }
            !self.rebuilding.swap(true, Ordering::AcqRel)
        }

        pub fn finish_rebuild(&self) {
            self.rebuilding.store(false, Ordering::Release);
        }

        pub fn index_event(
            &self,
            session_id: &str,
            item_id: usize,
            event: &ChatEvent,
        ) -> rusqlite::Result<()> {
            let Some(content) = event_text(event) else {
                return Ok(());
            };
            let who = event_who(event);
            let conn = self.conn.lock().expect("search index lock");
            let tx = conn.unchecked_transaction()?;
            tx.execute(
                "DELETE FROM search_fts WHERE session_id=?1 AND item_id=?2",
                params![session_id, item_id as i64],
            )?;
            tx.execute("INSERT OR REPLACE INTO search_events(session_id,item_id,who,content) VALUES (?1,?2,?3,?4)", params![session_id, item_id as i64, who, content])?;
            tx.execute(
                "INSERT INTO search_fts(session_id,item_id,who,content) VALUES (?1,?2,?3,?4)",
                params![session_id, item_id as i64, who, fold(content)],
            )?;
            tx.commit()
        }

        pub fn remove_session(&self, session_id: &str) -> rusqlite::Result<()> {
            let conn = self.conn.lock().expect("search index lock");
            let tx = conn.unchecked_transaction()?;
            tx.execute(
                "DELETE FROM search_events WHERE session_id=?1",
                [session_id],
            )?;
            tx.execute("DELETE FROM search_fts WHERE session_id=?1", [session_id])?;
            tx.commit()
        }

        pub fn rebuild(&self, chats_dir: impl AsRef<Path>) -> std::io::Result<()> {
            struct Entry {
                session_id: String,
                item_id: usize,
                who: &'static str,
                content: String,
                folded: String,
            }

            fn visit(
                dir: &Path,
                seen_sessions: &mut HashSet<String>,
                entries: &mut Vec<Entry>,
            ) -> std::io::Result<()> {
                if !dir.exists() {
                    return Ok(());
                }
                for entry in fs::read_dir(dir)? {
                    let path = entry?.path();
                    if path.is_dir() {
                        visit(&path, seen_sessions, entries)?;
                        continue;
                    }
                    if path.extension().and_then(|x| x.to_str()) != Some("jsonl") {
                        continue;
                    }
                    let session = path
                        .file_stem()
                        .and_then(|x| x.to_str())
                        .unwrap_or_default()
                        .to_string();
                    seen_sessions.insert(session.clone());
                    let file = OpenOptions::new().read(true).open(&path)?;
                    let reader = std::io::BufReader::new(file);
                    for (item_id, line) in std::io::BufRead::lines(reader).enumerate() {
                        let Ok(line) = line else {
                            continue;
                        };
                        let Ok(event) = serde_json::from_str::<ChatEvent>(&line) else {
                            continue;
                        };
                        let Some(content) = event_text(&event) else {
                            continue;
                        };
                        entries.push(Entry {
                            session_id: session.clone(),
                            item_id,
                            who: event_who(&event),
                            content: content.to_string(),
                            folded: fold(content),
                        });
                    }
                }
                Ok(())
            }

            let prior_sessions: HashSet<String> = {
                let conn = self.conn.lock().expect("search index lock");
                let mut stmt = conn
                    .prepare("SELECT DISTINCT session_id FROM search_events")
                    .map_err(std::io::Error::other)?;
                let rows = stmt
                    .query_map([], |r| r.get::<_, String>(0))
                    .map_err(std::io::Error::other)?;
                rows.filter_map(Result::ok).collect()
            };

            let mut seen_sessions = HashSet::new();
            let mut entries = Vec::new();
            visit(chats_dir.as_ref(), &mut seen_sessions, &mut entries)?;

            {
                let conn = self.conn.lock().expect("search index lock");
                let tx = conn
                    .unchecked_transaction()
                    .map_err(std::io::Error::other)?;
                for stale_session in prior_sessions.difference(&seen_sessions) {
                    tx.execute(
                        "DELETE FROM search_events WHERE session_id=?1",
                        [stale_session],
                    )
                    .map_err(std::io::Error::other)?;
                    tx.execute(
                        "DELETE FROM search_fts WHERE session_id=?1",
                        [stale_session],
                    )
                    .map_err(std::io::Error::other)?;
                }
                for item in &entries {
                    tx.execute(
                        "DELETE FROM search_fts WHERE session_id=?1 AND item_id=?2",
                        params![item.session_id, item.item_id as i64],
                    )
                    .map_err(std::io::Error::other)?;
                    tx.execute(
                        "INSERT OR REPLACE INTO search_events(session_id,item_id,who,content) VALUES (?1,?2,?3,?4)",
                        params![item.session_id, item.item_id as i64, item.who, item.content],
                    )
                    .map_err(std::io::Error::other)?;
                    tx.execute(
                        "INSERT INTO search_fts(session_id,item_id,who,content) VALUES (?1,?2,?3,?4)",
                        params![item.session_id, item.item_id as i64, item.who, item.folded],
                    )
                    .map_err(std::io::Error::other)?;
                }
                tx.execute(&format!("PRAGMA user_version = {INDEX_VERSION}"), [])
                    .map_err(std::io::Error::other)?;
                tx.commit().map_err(std::io::Error::other)?;
            }
            self.needs_rebuild.store(false, Ordering::Release);
            Ok(())
        }

        pub fn query(&self, query: &str, limit: usize) -> rusqlite::Result<Vec<GlobalHit>> {
            let terms: Vec<_> = query.split_whitespace().filter(|s| !s.is_empty()).collect();
            if terms.is_empty() {
                return Ok(Vec::new());
            }
            let escaped = terms
                .iter()
                .enumerate()
                .map(|(i, term)| {
                    format!(
                        "\"{}\"{}",
                        term.replace('"', "\"\""),
                        if i + 1 == terms.len() { "*" } else { "" }
                    )
                })
                .collect::<Vec<_>>()
                .join(" ");
            let conn = self.conn.lock().expect("search index lock");
            let mut stmt = conn.prepare("SELECT session_id,item_id,who,content FROM search_fts WHERE search_fts MATCH ?1 LIMIT ?2")?;
            let mut rows = stmt.query(params![fold(&escaped), limit as i64])?;
            let mut out = Vec::new();
            while let Some(row) = rows.next()? {
                out.push(GlobalHit {
                    session_id: row.get(0)?,
                    item_id: row.get::<_, i64>(1)? as usize,
                    who: row.get(2)?,
                    ts: None,
                    snippet: row.get(3)?,
                    count: 1,
                });
            }
            if out.is_empty()
                && query
                    .chars()
                    .any(|c| !c.is_alphanumeric() && !c.is_whitespace())
            {
                let pattern = format!("%{}%", fold(query));
                let mut fallback = conn.prepare("SELECT session_id,item_id,who,content FROM search_events WHERE lower(content) LIKE ?1 LIMIT ?2")?;
                let rows = fallback.query_map(params![pattern, limit as i64], |row| {
                    Ok(GlobalHit {
                        session_id: row.get(0)?,
                        item_id: row.get::<_, i64>(1)? as usize,
                        who: row.get(2)?,
                        ts: None,
                        snippet: row.get(3)?,
                        count: 1,
                    })
                })?;
                out = rows.collect::<rusqlite::Result<Vec<_>>>()?;
            }
            Ok(out)
        }
    }
}

fn matches_who(event: &ChatEvent, who: Who) -> bool {
    matches!(who, Who::Any)
        || matches!(
            (who, event),
            (Who::User, ChatEvent::UserMessage { .. })
                | (Who::Agent, ChatEvent::AgentChunk { .. })
                | (Who::Tool, ChatEvent::ToolCall { .. })
        )
}

fn event_text(event: &ChatEvent) -> Option<&str> {
    match event {
        ChatEvent::UserMessage { text } | ChatEvent::AgentChunk { text } => Some(text),
        ChatEvent::ToolCall { title, .. } => Some(title),
        ChatEvent::Error { message } => Some(message),
        _ => None,
    }
}
