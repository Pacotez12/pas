use std::collections::{HashMap, VecDeque};

pub fn read_failed_log(
    gh: &dyn super::gh::GhRunner,
    cwd: &std::path::Path,
    run: u64,
) -> Result<String, super::gh::PrError> {
    let run = run.to_string();
    let output = gh.run(
        cwd,
        &["run", "view", &run, "--log-failed"],
        std::time::Duration::from_secs(20),
    )?;
    if !output.status.success() {
        return Err(super::gh::PrError::Query);
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub fn clean_failure_log(log: &str) -> String {
    let bytes = log.as_bytes();
    let mut clean = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != 0x1b {
            clean.push(bytes[i]);
            i += 1;
            continue;
        }
        i += 1;
        if i >= bytes.len() {
            break;
        }
        match bytes[i] {
            b'[' => {
                i += 1;
                while i < bytes.len() {
                    let b = bytes[i];
                    i += 1;
                    if (0x40..=0x7e).contains(&b) {
                        break;
                    }
                }
            }
            b']' | b'P' | b'_' | b'^' => {
                i += 1;
                while i < bytes.len() {
                    if bytes[i] == 7 {
                        i += 1;
                        break;
                    }
                    if bytes[i] == 0x1b && bytes.get(i + 1) == Some(&b'\\') {
                        i += 2;
                        break;
                    }
                    i += 1;
                }
            }
            _ => i += 1,
        }
    }
    let clean = String::from_utf8_lossy(&clean);
    let lines: Vec<_> = clean.lines().collect();
    let tail = lines[lines.len().saturating_sub(80)..].join("\n");
    let mut start = tail.len().saturating_sub(16 * 1024);
    while !tail.is_char_boundary(start) {
        start += 1;
    }
    tail[start..].to_owned()
}

pub fn failure_message(name: &str, number: u64, log: &str) -> String {
    let tail = clean_failure_log(log);
    format!(
        "Falló el check «{name}» del PR #{number}. Log:\n```\n{}\n```\nArreglalo, corré los tests y hacé commit.",
        tail
    )
}

pub fn comment_message(path: &str, line: u64, text: &str) -> String {
    let prefix = format!("Comentario de revisión en {path}:{line}: ");
    if prefix.chars().count() + text.chars().count() > 64 {
        format!("{prefix}\n«{text}». Atendelo y hacé commit.")
    } else {
        format!("{prefix}«{text}». Atendelo y hacé commit.")
    }
}

#[derive(Default)]
pub struct Queue {
    sessions: HashMap<String, VecDeque<String>>,
}
#[derive(Clone, Copy)]
pub enum QueueState {
    Running,
    Waiting,
    Idle,
}
#[derive(Debug, thiserror::Error)]
#[error("La cola de esta sesión llegó a 20 mensajes. Esperá a que se envíen y volvé a intentar.")]
pub struct QueueFull;
impl Queue {
    pub fn enqueue(&mut self, session: &str, message: String) -> Result<(), QueueFull> {
        let queue = self.sessions.entry(session.to_owned()).or_default();
        if queue.len() >= 20 {
            return Err(QueueFull);
        }
        queue.push_back(message);
        Ok(())
    }
    pub fn take_ready(&mut self, session: &str, state: QueueState) -> Option<String> {
        if matches!(state, QueueState::Running) {
            return None;
        }
        let queue = self.sessions.get_mut(session)?;
        let message = queue.pop_front();
        if queue.is_empty() {
            self.sessions.remove(session);
        }
        message
    }
    pub fn discard(&mut self, session: &str) -> usize {
        self.sessions.remove(session).map_or(0, |q| q.len())
    }
}
