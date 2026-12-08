use pas_core::protocol::AgentKind;
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Bracketed {
    Always,
    IfEnabled,
}
#[derive(Debug, Clone)]
pub struct AgentSendProfile {
    pub bracketed: Bracketed,
    pub settle_per_line: Duration,
    pub settle_max: Duration,
    pub enter_retry: Option<Duration>,
    pub ready: Option<&'static str>,
    pub ready_timeout: Duration,
    pub filter_osc_color: bool,
}
pub fn profile_for(agent: Option<AgentKind>) -> AgentSendProfile {
    match agent {
        Some(AgentKind::Agy) => AgentSendProfile {
            bracketed: Bracketed::Always,
            settle_per_line: Duration::from_millis(45),
            settle_max: Duration::from_secs(3),
            enter_retry: None,
            ready: Some(">"),
            ready_timeout: Duration::from_secs(20),
            filter_osc_color: true,
        },
        Some(AgentKind::Codex) => AgentSendProfile {
            bracketed: Bracketed::Always,
            settle_per_line: Duration::ZERO,
            settle_max: Duration::ZERO,
            enter_retry: Some(Duration::from_millis(1200)),
            ready: Some("›"),
            ready_timeout: Duration::from_secs(20),
            filter_osc_color: false,
        },
        Some(AgentKind::Claude) => AgentSendProfile {
            bracketed: Bracketed::Always,
            settle_per_line: Duration::ZERO,
            settle_max: Duration::ZERO,
            enter_retry: None,
            ready: Some(">"),
            ready_timeout: Duration::from_secs(20),
            filter_osc_color: false,
        },
        None => AgentSendProfile {
            bracketed: Bracketed::IfEnabled,
            settle_per_line: Duration::ZERO,
            settle_max: Duration::ZERO,
            enter_retry: None,
            ready: None,
            ready_timeout: Duration::ZERO,
            filter_osc_color: false,
        },
    }
}
pub fn wrap_paste(text: &str, on: bool) -> Vec<u8> {
    if !on {
        return text.as_bytes().to_vec();
    }
    let escaped = text.replace("\x1b[201~", "\x1b[201\x1b~");
    format!("\x1b[200~{escaped}\x1b[201~").into_bytes()
}
#[derive(Default)]
pub struct OscColorFilter {
    pending: Vec<u8>,
}
impl OscColorFilter {
    pub fn push(&mut self, bytes: &[u8]) -> Vec<u8> {
        self.pending.extend_from_slice(bytes);
        let mut out = Vec::new();
        let mut i = 0;
        while i < self.pending.len() {
            if self.pending[i..].starts_with(b"\x1b]10;")
                || self.pending[i..].starts_with(b"\x1b]11;")
            {
                let Some(end) = self.pending[i + 5..]
                    .iter()
                    .position(|b| *b == 7 || *b == 0x1b)
                else {
                    break;
                };
                let end = i + 5 + end;
                if self.pending[end] == 0x1b && self.pending.get(end + 1) == Some(&b'\\') {
                    self.pending.drain(i..end + 2);
                } else {
                    self.pending.drain(i..end + 1);
                }
                continue;
            }
            out.push(self.pending[i]);
            i += 1;
        }
        self.pending.drain(..i);
        out
    }
}
