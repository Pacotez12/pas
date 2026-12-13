use std::path::PathBuf;

use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UsageEvent {
    pub ts: i64,
    pub cwd: Option<PathBuf>,
    pub turn: bool,
    pub input: u64,
    pub cached_input: u64,
    pub cache_write: u64,
    pub output: u64,
    pub dedupe_id: Option<String>,
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct CodexCtx {
    pub cwd: Option<PathBuf>,
}

#[derive(Debug, thiserror::Error)]
pub enum ParseError {
    #[error("invalid json")]
    InvalidJson,
}

fn parse_json_line(line: &str) -> Result<Option<Value>, ParseError> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    serde_json::from_str::<Value>(trimmed)
        .map(Some)
        .map_err(|_| ParseError::InvalidJson)
}

fn parse_timestamp(v: Option<&Value>) -> Option<i64> {
    let v = v?;
    if let Some(n) = v.as_i64() {
        return Some(if n > 1_000_000_000_000 { n / 1000 } else { n });
    }
    v.as_str()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| dt.timestamp())
}

fn non_empty_path(v: Option<&Value>) -> Option<PathBuf> {
    v.and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

fn is_claude_user_turn(message: Option<&Value>) -> bool {
    let Some(content) = message.and_then(|m| m.get("content")) else {
        return false;
    };
    match content {
        Value::String(s) => !s.is_empty(),
        Value::Array(items) => {
            !items.is_empty()
                && items
                    .iter()
                    .any(|item| item.get("type").and_then(Value::as_str) != Some("tool_result"))
        }
        _ => false,
    }
}

pub fn parse_claude_line(line: &str) -> Result<Option<UsageEvent>, ParseError> {
    let Some(v) = parse_json_line(line)? else {
        return Ok(None);
    };
    let Some(kind) = v.get("type").and_then(Value::as_str) else {
        return Ok(None);
    };
    let cwd = non_empty_path(v.get("cwd"));
    match kind {
        "user" => {
            if !is_claude_user_turn(v.get("message")) {
                return Ok(None);
            }
            let Some(ts) = parse_timestamp(v.get("timestamp")) else {
                return Ok(None);
            };
            Ok(Some(UsageEvent {
                ts,
                cwd,
                turn: true,
                input: 0,
                cached_input: 0,
                cache_write: 0,
                output: 0,
                dedupe_id: None,
            }))
        }
        "assistant" => {
            let Some(msg) = v.get("message") else {
                return Ok(None);
            };
            let Some(usage) = msg.get("usage").filter(|u| u.is_object()) else {
                return Ok(None);
            };
            let Some(ts) = parse_timestamp(v.get("timestamp")) else {
                return Ok(None);
            };
            let dedupe_id = msg
                .get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            Ok(Some(UsageEvent {
                ts,
                cwd,
                turn: false,
                input: usage
                    .get("input_tokens")
                    .and_then(Value::as_u64)
                    .unwrap_or(0),
                cached_input: usage
                    .get("cache_read_input_tokens")
                    .and_then(Value::as_u64)
                    .unwrap_or(0),
                cache_write: usage
                    .get("cache_creation_input_tokens")
                    .and_then(Value::as_u64)
                    .unwrap_or(0),
                output: usage
                    .get("output_tokens")
                    .and_then(Value::as_u64)
                    .unwrap_or(0),
                dedupe_id,
            }))
        }
        _ => Ok(None),
    }
}

pub fn parse_codex_line(line: &str, ctx: &mut CodexCtx) -> Result<Option<UsageEvent>, ParseError> {
    let Some(v) = parse_json_line(line)? else {
        return Ok(None);
    };
    let Some(kind) = v.get("type").and_then(Value::as_str) else {
        return Ok(None);
    };
    let payload = v.get("payload");
    match kind {
        "session_meta" | "turn_context" => {
            if let Some(cwd) =
                non_empty_path(payload.and_then(|p| p.get("cwd")).or_else(|| v.get("cwd")))
            {
                ctx.cwd = Some(cwd);
            }
            Ok(None)
        }
        "event_msg" => {
            let Some(payload) = payload else {
                return Ok(None);
            };
            let Some(ev_type) = payload.get("type").and_then(Value::as_str) else {
                return Ok(None);
            };
            match ev_type {
                "task_started" => {
                    let Some(ts) = parse_timestamp(v.get("timestamp")) else {
                        return Ok(None);
                    };
                    Ok(Some(UsageEvent {
                        ts,
                        cwd: ctx.cwd.clone(),
                        turn: true,
                        input: 0,
                        cached_input: 0,
                        cache_write: 0,
                        output: 0,
                        dedupe_id: None,
                    }))
                }
                "token_count" => {
                    let Some(last) = payload
                        .get("info")
                        .and_then(|i| i.get("last_token_usage"))
                        .filter(|u| u.is_object())
                    else {
                        return Ok(None);
                    };
                    let Some(ts) = parse_timestamp(v.get("timestamp")) else {
                        return Ok(None);
                    };
                    let raw_input = last
                        .get("input_tokens")
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    let cached_input = last
                        .get("cached_input_tokens")
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    Ok(Some(UsageEvent {
                        ts,
                        cwd: ctx.cwd.clone(),
                        turn: false,
                        // En Codex JSONL, input_tokens ya incluye cached_input_tokens.
                        input: raw_input.saturating_sub(cached_input),
                        cached_input,
                        cache_write: last
                            .get("cache_write_input_tokens")
                            .and_then(Value::as_u64)
                            .unwrap_or(0),
                        output: last
                            .get("output_tokens")
                            .and_then(Value::as_u64)
                            .unwrap_or(0),
                        dedupe_id: None,
                    }))
                }
                _ => Ok(None),
            }
        }
        _ => Ok(None),
    }
}

pub fn parse_agy_line(line: &str) -> Result<Option<UsageEvent>, ParseError> {
    let Some(v) = parse_json_line(line)? else {
        return Ok(None);
    };
    let Some(kind) = v.get("type").and_then(Value::as_str) else {
        return Ok(None);
    };
    let ts_val = v.get("created_at").or_else(|| v.get("timestamp"));
    match kind {
        "USER_INPUT" => {
            let Some(ts) = parse_timestamp(ts_val) else {
                return Ok(None);
            };
            Ok(Some(UsageEvent {
                ts,
                cwd: None,
                turn: true,
                input: 0,
                cached_input: 0,
                cache_write: 0,
                output: 0,
                dedupe_id: None,
            }))
        }
        "PLANNER_RESPONSE" => {
            let Some(ts) = parse_timestamp(ts_val) else {
                return Ok(None);
            };
            Ok(Some(UsageEvent {
                ts,
                cwd: None,
                turn: false,
                input: v.get("input_tokens").and_then(Value::as_u64).unwrap_or(0),
                cached_input: v
                    .get("cache_read_tokens")
                    .and_then(Value::as_u64)
                    .unwrap_or(0),
                cache_write: 0,
                output: v.get("output_tokens").and_then(Value::as_u64).unwrap_or(0),
                dedupe_id: None,
            }))
        }
        _ => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_usage_fields() {
        let line = r#"{"type":"assistant","timestamp":"2026-12-01T10:05:00Z","cwd":"/tmp/app","message":{"id":"msg_A","role":"assistant","content":[{"type":"text","text":"hola"}],"usage":{"input_tokens":10,"cache_creation_input_tokens":100,"cache_read_input_tokens":1000,"output_tokens":5}}}"#;
        let ev = parse_claude_line(line)
            .unwrap()
            .expect("should emit usage event");
        assert_eq!(ev.ts, 1_796_119_500);
        assert_eq!(ev.cwd, Some(PathBuf::from("/tmp/app")));
        assert!(!ev.turn);
        assert_eq!(ev.input, 10);
        assert_eq!(ev.cache_write, 100);
        assert_eq!(ev.cached_input, 1000);
        assert_eq!(ev.output, 5);
        assert_eq!(ev.dedupe_id.as_deref(), Some("msg_A"));
    }

    #[test]
    fn claude_tool_result_only_is_not_turn() {
        let user_prompt = r#"{"type":"user","timestamp":"2026-12-01T10:00:00Z","cwd":"/tmp/app","message":{"role":"user","content":"revisá esto"}}"#;
        let ev = parse_claude_line(user_prompt)
            .unwrap()
            .expect("user string is a turn");
        assert!(ev.turn);
        assert_eq!(ev.cwd, Some(PathBuf::from("/tmp/app")));
        assert_eq!(ev.output, 0);

        let tool_only = r#"{"type":"user","timestamp":"2026-12-01T10:06:00Z","cwd":"/tmp/app","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}"#;
        assert_eq!(parse_claude_line(tool_only).unwrap(), None);

        let mixed = r#"{"type":"user","timestamp":"2026-12-01T10:07:00Z","cwd":"/tmp/app","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"},{"type":"text","text":"seguí"}]}}"#;
        let ev_mixed = parse_claude_line(mixed)
            .unwrap()
            .expect("mixed content is a turn");
        assert!(ev_mixed.turn);
    }

    #[test]
    fn codex_sums_last_not_total() {
        let mut ctx = CodexCtx::default();
        let line = r#"{"timestamp":"2026-12-01T10:00:02Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":20,"cached_input_tokens":5,"cache_write_input_tokens":2,"output_tokens":3},"total_token_usage":{"input_tokens":999999,"cached_input_tokens":888888,"output_tokens":777777}}}}"#;
        let ev = parse_codex_line(line, &mut ctx)
            .unwrap()
            .expect("should emit codex tokens");
        assert!(!ev.turn);
        assert_eq!(ev.input, 15);
        assert_eq!(ev.cached_input, 5);
        assert_eq!(ev.cache_write, 2);
        assert_eq!(ev.output, 3);

        let saturating_line = r#"{"timestamp":"2026-12-01T10:00:03Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":3,"cached_input_tokens":10,"cache_write_input_tokens":0,"output_tokens":1}}}}"#;
        let ev_sat = parse_codex_line(saturating_line, &mut ctx)
            .unwrap()
            .expect("should emit saturating codex tokens");
        assert_eq!(ev_sat.input, 0);
        assert_eq!(ev_sat.cached_input, 10);

        let task_started = r#"{"timestamp":"2026-12-01T10:00:01Z","type":"event_msg","payload":{"type":"task_started"}}"#;
        let ev_turn = parse_codex_line(task_started, &mut ctx)
            .unwrap()
            .expect("task_started is turn");
        assert!(ev_turn.turn);
        assert_eq!(ev_turn.output, 0);
    }

    #[test]
    fn codex_cwd_from_session_meta_then_turn_context() {
        let mut ctx = CodexCtx::default();
        let meta = r#"{"timestamp":"2026-12-01T10:00:00Z","type":"session_meta","payload":{"cwd":"/tmp/bc"}}"#;
        assert_eq!(parse_codex_line(meta, &mut ctx).unwrap(), None);
        assert_eq!(ctx.cwd, Some(PathBuf::from("/tmp/bc")));

        let tok1 = r#"{"timestamp":"2026-12-01T10:00:02Z","type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":1,"cached_input_tokens":0,"cache_write_input_tokens":0,"output_tokens":1}}}}"#;
        let ev1 = parse_codex_line(tok1, &mut ctx).unwrap().unwrap();
        assert_eq!(ev1.cwd, Some(PathBuf::from("/tmp/bc")));

        let tc = r#"{"timestamp":"2026-12-01T10:10:00Z","type":"turn_context","payload":{"cwd":"/tmp/b"}}"#;
        assert_eq!(parse_codex_line(tc, &mut ctx).unwrap(), None);
        assert_eq!(ctx.cwd, Some(PathBuf::from("/tmp/b")));

        let ev2 = parse_codex_line(tok1, &mut ctx).unwrap().unwrap();
        assert_eq!(ev2.cwd, Some(PathBuf::from("/tmp/b")));
    }

    #[test]
    fn agy_planner_response_tokens() {
        let line = r#"{"type":"PLANNER_RESPONSE","created_at":"2026-12-01T10:20:05Z","input_tokens":100,"cache_read_tokens":50,"output_tokens":9}"#;
        let ev = parse_agy_line(line)
            .unwrap()
            .expect("should emit agy tokens");
        assert_eq!(ev.ts, 1_796_120_405);
        assert!(!ev.turn);
        assert_eq!(ev.input, 100);
        assert_eq!(ev.cached_input, 50);
        assert_eq!(ev.cache_write, 0);
        assert_eq!(ev.output, 9);
        assert_eq!(ev.cwd, None);
    }

    #[test]
    fn agy_user_input_is_turn() {
        let line =
            r#"{"type":"USER_INPUT","created_at":"2026-12-01T10:20:00Z","content":"secreto"}"#;
        let ev = parse_agy_line(line).unwrap().expect("should emit agy turn");
        assert_eq!(ev.ts, 1_796_120_400);
        assert!(ev.turn);
        assert_eq!(ev.output, 0);
    }

    #[test]
    fn unknown_line_is_none_not_error() {
        assert_eq!(
            parse_claude_line(r#"{"type":"summary","summary":"x"}"#).unwrap(),
            None
        );
        assert_eq!(parse_claude_line("   ").unwrap(), None);

        let mut ctx = CodexCtx::default();
        assert_eq!(
            parse_codex_line(r#"{"timestamp":"2026-12-01T10:00:00Z","type":"event_msg","payload":{"type":"agent_message","message":"hi"}}"#, &mut ctx).unwrap(),
            None
        );
        assert_eq!(
            parse_codex_line(r#"{"timestamp":"2026-12-01T10:00:00Z","type":"event_msg","payload":{"type":"token_count","info":null}}"#, &mut ctx).unwrap(),
            None
        );

        assert_eq!(
            parse_agy_line(r#"{"type":"TOOL_CALL","created_at":"2026-12-01T10:20:00Z"}"#).unwrap(),
            None
        );
    }

    #[test]
    fn bad_json_is_error() {
        assert!(parse_claude_line("{{{{ no es json").is_err());
        let mut ctx = CodexCtx::default();
        assert!(parse_codex_line("not json", &mut ctx).is_err());
        assert!(parse_agy_line("[broken").is_err());
    }
}
