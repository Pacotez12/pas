use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::Mutex;

pub use pas_core::protocol::SshPromptKind as PromptKind;
use pas_core::protocol::{SshHostState, SshPromptEvent};
use tokio::sync::oneshot;

use super::SshError;

pub fn classify(prompt: &str) -> PromptKind {
    let lower = prompt.to_ascii_lowercase();
    if lower.contains("remote host identification has changed")
        || (lower.contains("offending") && lower.contains("key"))
    {
        return PromptKind::HostKeyChanged;
    }
    if lower.contains("authenticity of host")
        || (lower.contains("continue connecting")
            && (lower.contains("yes/no") || lower.contains("fingerprint")))
    {
        return PromptKind::HostKeyNew;
    }
    if lower.contains("passphrase") {
        return PromptKind::Passphrase;
    }
    if lower.contains("verification code")
        || lower.contains("one-time")
        || lower.contains("otp")
        || lower.contains("authenticator")
        || lower.contains("2fa")
        || lower.contains("duo")
        || lower.contains("token")
    {
        return PromptKind::Otp;
    }
    PromptKind::Password
}

pub enum AskpassReply {
    Answer(String),
    Cancelled,
}

impl fmt::Debug for AskpassReply {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Answer(_) => f.write_str("Answer([REDACTED])"),
            Self::Cancelled => f.write_str("Cancelled"),
        }
    }
}

#[derive(Debug, Clone)]
pub struct AskpassContext {
    pub host_id: String,
    pub host_name: String,
    pub attempt_id: String,
}

struct PendingPrompt {
    attempt_id: String,
    kind: PromptKind,
    tx: oneshot::Sender<AskpassReply>,
}

#[derive(Default)]
pub struct PromptBroker {
    pending: Mutex<HashMap<String, PendingPrompt>>,
    tokens: Mutex<HashMap<String, AskpassContext>>,
    cancelled_attempts: Mutex<HashSet<String>>,
    no_gui_attempts: Mutex<HashSet<String>>,
}

impl PromptBroker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register_token(&self, ctx: AskpassContext) -> String {
        let token = random_hex();
        self.tokens
            .lock()
            .expect("tokens lock poisoned")
            .insert(token.clone(), ctx);
        token
    }

    pub fn unregister_token(&self, token: &str) {
        self.tokens
            .lock()
            .expect("tokens lock poisoned")
            .remove(token);
    }

    pub fn resolve_token(&self, token: &str) -> Option<AskpassContext> {
        self.tokens
            .lock()
            .expect("tokens lock poisoned")
            .get(token)
            .cloned()
    }

    pub fn begin_attempt(&self, attempt_id: &str) {
        self.cancelled_attempts
            .lock()
            .expect("cancelled_attempts lock poisoned")
            .remove(attempt_id);
        self.no_gui_attempts
            .lock()
            .expect("no_gui_attempts lock poisoned")
            .remove(attempt_id);
    }

    pub fn end_attempt(&self, attempt_id: &str) {
        self.cancelled_attempts
            .lock()
            .expect("cancelled_attempts lock poisoned")
            .remove(attempt_id);
        self.no_gui_attempts
            .lock()
            .expect("no_gui_attempts lock poisoned")
            .remove(attempt_id);
        let mut pending = self.pending.lock().expect("pending lock poisoned");
        pending.retain(|_, p| p.attempt_id != attempt_id);
    }

    pub fn was_cancelled(&self, attempt_id: &str) -> bool {
        self.cancelled_attempts
            .lock()
            .expect("cancelled_attempts lock poisoned")
            .contains(attempt_id)
    }

    pub fn was_no_gui(&self, attempt_id: &str) -> bool {
        self.no_gui_attempts
            .lock()
            .expect("no_gui_attempts lock poisoned")
            .contains(attempt_id)
    }

    pub fn request<F>(
        &self,
        host_id: &str,
        host_name: &str,
        attempt_id: &str,
        prompt: &str,
        has_gui: bool,
        emit: F,
    ) -> Result<oneshot::Receiver<AskpassReply>, SshError>
    where
        F: FnOnce(SshPromptEvent),
    {
        if !has_gui {
            self.no_gui_attempts
                .lock()
                .expect("no_gui_attempts lock poisoned")
                .insert(attempt_id.to_string());
            return Err(SshError::NoGuiForAskpass {
                host: host_name.to_string(),
            });
        }

        if self.was_cancelled(attempt_id) {
            let (tx, rx) = oneshot::channel();
            let _ = tx.send(AskpassReply::Cancelled);
            return Ok(rx);
        }

        let kind = classify(prompt);
        let request_id = random_hex();
        let (tx, rx) = oneshot::channel();
        self.pending
            .lock()
            .expect("pending lock poisoned")
            .insert(
                request_id.clone(),
                PendingPrompt {
                    attempt_id: attempt_id.to_string(),
                    kind,
                    tx,
                },
            );

        emit(SshPromptEvent {
            request_id,
            host: host_id.to_string(),
            text: prompt.to_string(),
            kind,
        });

        Ok(rx)
    }

    pub fn request_host_key_changed<F>(
        &self,
        host_id: &str,
        host_name: &str,
        attempt_id: &str,
        warning_text: &str,
        has_gui: bool,
        emit: F,
    ) -> Result<oneshot::Receiver<AskpassReply>, SshError>
    where
        F: FnOnce(SshPromptEvent),
    {
        if !has_gui {
            return Err(SshError::NoGuiForAskpass {
                host: host_name.to_string(),
            });
        }
        let request_id = random_hex();
        let (tx, rx) = oneshot::channel();
        self.pending
            .lock()
            .expect("pending lock poisoned")
            .insert(
                request_id.clone(),
                PendingPrompt {
                    attempt_id: attempt_id.to_string(),
                    kind: PromptKind::HostKeyChanged,
                    tx,
                },
            );

        emit(SshPromptEvent {
            request_id,
            host: host_id.to_string(),
            text: warning_text.to_string(),
            kind: PromptKind::HostKeyChanged,
        });

        Ok(rx)
    }

    pub fn answer(
        &self,
        request_id: &str,
        text: Option<String>,
        cancel: bool,
    ) -> Result<(), SshError> {
        let entry = self
            .pending
            .lock()
            .expect("pending lock poisoned")
            .remove(request_id)
            .ok_or_else(|| {
                SshError::Other("No hay ningún pedido SSH pendiente con ese id.".into())
            })?;

        let is_cancel = cancel
            || (text.is_none() && entry.kind != PromptKind::HostKeyChanged);

        let reply = if is_cancel {
            self.cancelled_attempts
                .lock()
                .expect("cancelled_attempts lock poisoned")
                .insert(entry.attempt_id);
            AskpassReply::Cancelled
        } else {
            AskpassReply::Answer(text.unwrap_or_default())
        };
        let _ = entry.tx.send(reply);
        Ok(())
    }
}

pub fn classify_askpass_failure(cancelled: bool, stderr: &str) -> SshHostState {
    if cancelled {
        return SshHostState::AuthFailed {
            message: "Autenticación cancelada.".into(),
        };
    }
    let detail = stderr
        .lines()
        .map(str::trim)
        .rfind(|l| !l.is_empty())
        .unwrap_or("Falló la autenticación SSH.")
        .to_string();
    SshHostState::AuthFailed { message: detail }
}

fn random_hex() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("falló getrandom");
    let mut out = String::with_capacity(32);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_key_prompt_classified_new_vs_changed() {
        let new_prompt = "The authenticity of host '[127.0.0.1]:2222 ([127.0.0.1]:2222)' can't be established.\nED25519 key fingerprint is SHA256:xyz.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? ";
        let changed_prompt = "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\n@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\nHost key verification failed.\n";
        assert_eq!(classify(new_prompt), PromptKind::HostKeyNew);
        assert_eq!(classify(changed_prompt), PromptKind::HostKeyChanged);
        assert_eq!(classify("alice@10.0.0.1's password: "), PromptKind::Password);
        assert_eq!(
            classify("Enter passphrase for key '/tmp/id_ed25519': "),
            PromptKind::Passphrase
        );
        assert_eq!(classify("Verification code: "), PromptKind::Otp);
    }

    #[tokio::test]
    async fn no_gui_askpass_message() {
        let broker = PromptBroker::new();
        let err = broker
            .request(
                "h1",
                "srv-alfa",
                "att-1",
                "root@192.0.2.10's password: ",
                false,
                |_| {},
            )
            .unwrap_err();
        assert_eq!(
            err.to_string(),
            "srv-alfa necesita una contraseña. Abrí pas para escribirla."
        );
    }

    #[tokio::test]
    async fn askpass_answer_never_persisted() {
        let secret = "S3cr3t_P@ssw0rd_Test_99182";
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("pas.db");
        let _store = crate::store::Store::open(&db_path).unwrap();
        let broker = PromptBroker::new();
        let mut events = Vec::new();
        let rx = broker
            .request(
                "h1",
                "srv",
                "att-1",
                "user@host's password: ",
                true,
                |ev| events.push(ev),
            )
            .unwrap();
        let req_id = events[0].request_id.clone();
        broker
            .answer(&req_id, Some(secret.to_string()), false)
            .unwrap();
        let reply = rx.await.unwrap();
        assert!(matches!(reply, AskpassReply::Answer(ref s) if s == secret));

        let db_bytes = std::fs::read(&db_path).unwrap();
        assert!(
            !String::from_utf8_lossy(&db_bytes).contains(secret),
            "answer leaked to sqlite db"
        );
        let events_json = serde_json::to_string(&events).unwrap();
        assert!(!events_json.contains(secret), "answer leaked to events");
    }

    #[tokio::test]
    async fn cancel_gives_auth_failed() {
        let state = classify_askpass_failure(true, "Permission denied");
        assert!(matches!(
            state,
            pas_core::protocol::SshHostState::AuthFailed { .. }
        ));
    }
}
