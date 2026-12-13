use std::io::{self, Read, Write};
use std::time::Duration;

use pas_core::CoreError;
use pas_core::client::Client;
use pas_core::protocol::{AgentKind, HookParams, METHOD_SESSION_HOOK};
use pas_core::socket::socket_path;
use serde_json::Value;

const HOOK_TIMEOUT: Duration = Duration::from_millis(300);
const MAX_STDIN_BYTES: usize = 1024 * 1024;

fn conversation_id_from_input(_agent: &str, input: &[u8]) -> Option<String> {
    serde_json::from_slice::<Value>(input)
        .ok()?
        .get("session_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

pub async fn run(agent: &str, event: &str) {
    // Drenar stdin en un hilo aparte sin esperarlo: si el agente deja stdin
    // abierto, el hook no se cuelga ni traba al agente.
    let (stdin_tx, stdin_rx) = std::sync::mpsc::sync_channel(1);
    let _ = std::thread::Builder::new()
        .name("pas-hook-stdin".into())
        .spawn(move || {
            let mut input = Vec::new();
            let _ = io::stdin()
                .lock()
                .take((MAX_STDIN_BYTES + 1) as u64)
                .read_to_end(&mut input);
            let _ = stdin_tx.send(input);
        });

    let session_id = stdin_rx
        .recv_timeout(HOOK_TIMEOUT)
        .ok()
        .and_then(|input| conversation_id_from_input(agent, &input))
        .or_else(|| {
            std::env::var("PAS_SESSION_ID")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        });

    if let (Some(id), Some(agent_kind), Ok(path)) =
        (session_id.clone(), AgentKind::parse(agent), socket_path())
    {
        let params = HookParams {
            id,
            agent: agent_kind,
            event: event.to_string(),
            prompt: None,
            conversation_id: session_id.clone(),
        };
        let _ = tokio::time::timeout(HOOK_TIMEOUT, async move {
            let mut client = Client::connect(&path).await?;
            let _: Value = client.call(METHOD_SESSION_HOOK, params).await?;
            Ok::<(), CoreError>(())
        })
        .await;
    }

    if let Some(reply) = hook_reply(agent, event) {
        let _ = writeln!(io::stdout().lock(), "{reply}");
    }
}

/// What the agent expects on stdout. agy reads `{}` on PreToolUse as a denial
/// and wants an empty decision on Stop (same replies Orca's hooks give).
fn hook_reply(agent: &str, event: &str) -> Option<&'static str> {
    match (agent, event) {
        ("agy", "PreToolUse") => None,
        ("agy", "Stop") => Some(r#"{"decision":""}"#),
        _ => Some("{}"),
    }
}

#[cfg(test)]
mod tests {
    use super::{conversation_id_from_input, hook_reply};

    #[test]
    fn extrae_session_id_del_json_del_agente() {
        assert_eq!(
            conversation_id_from_input("claude", br#"{"session_id":"conv-123"}"#),
            Some("conv-123".into())
        );
        assert_eq!(
            conversation_id_from_input("codex", br#"{"session_id":"codex-456"}"#),
            Some("codex-456".into())
        );
    }

    #[test]
    fn agy_pre_tool_use_prints_nothing_so_tools_are_not_denied() {
        assert_eq!(hook_reply("agy", "PreToolUse"), None);
        assert_eq!(hook_reply("agy", "Stop"), Some(r#"{"decision":""}"#));
        assert_eq!(hook_reply("agy", "PreInvocation"), Some("{}"));
        assert_eq!(hook_reply("claude", "PreToolUse"), Some("{}"));
    }
}
