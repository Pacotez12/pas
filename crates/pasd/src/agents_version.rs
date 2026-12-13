use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use pas_core::protocol::AgentKind;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command as AsyncCommand;

pub const UPDATE_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Debug, Clone)]
pub struct AgentBins {
    pub claude: PathBuf,
    pub codex: PathBuf,
    pub agy: PathBuf,
}

impl Default for AgentBins {
    fn default() -> Self {
        Self {
            claude: PathBuf::from("claude"),
            codex: PathBuf::from("codex"),
            agy: PathBuf::from("agy"),
        }
    }
}

impl AgentBins {
    pub fn for_agent(&self, agent: AgentKind) -> &Path {
        match agent {
            AgentKind::Claude => &self.claude,
            AgentKind::Codex => &self.codex,
            AgentKind::Agy => &self.agy,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentVersionInfo {
    pub agent: AgentKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default)]
    pub open_sessions: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open_warning: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentUpdateResult {
    pub agent: AgentKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub fn agent_display_name(agent: AgentKind) -> &'static str {
    match agent {
        AgentKind::Claude => "Claude",
        AgentKind::Codex => "Codex",
        AgentKind::Agy => "agy",
    }
}

pub fn open_sessions_warning(agent: AgentKind, count: usize) -> Option<String> {
    if count == 0 {
        return None;
    }
    let name = agent_display_name(agent);
    if count == 1 {
        Some(format!(
            "Hay 1 sesión de {name} abierta. Sigue con la versión vieja hasta que la reinicies."
        ))
    } else {
        Some(format!(
            "Hay {count} sesiones de {name} abiertas. Siguen con la versión vieja hasta que las reinicies."
        ))
    }
}

pub fn parse_version_output(raw: &str) -> Option<String> {
    for tok in raw.split_whitespace() {
        let cleaned =
            tok.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '.' && c != '-');
        let first_is_digit = cleaned.chars().next().is_some_and(|c| c.is_ascii_digit());
        if first_is_digit && cleaned.contains('.') {
            return Some(cleaned.to_string());
        }
    }
    None
}

/// Retries while the binary is being rewritten (ETXTBSY), e.g. right after an agent self-updates
/// or while another thread's fork still holds a write fd to it.
pub(crate) fn retry_text_busy<T>(mut f: impl FnMut() -> std::io::Result<T>) -> std::io::Result<T> {
    let mut tries = 0;
    loop {
        match f() {
            Err(e) if e.raw_os_error() == Some(26) && tries < 10 => {
                tries += 1;
                std::thread::sleep(Duration::from_millis(20));
            }
            r => return r,
        }
    }
}

pub fn read_agent_version(bin: &Path) -> Result<String, String> {
    let mut child = retry_text_busy(|| {
        Command::new(bin)
            .arg("--version")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
    })
    .map_err(|e| format!("No se pudo ejecutar {}: {e}", bin.display()))?;
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if child
            .try_wait()
            .map_err(|e| format!("No se pudo leer {}: {e}", bin.display()))?
            .is_some()
        {
            break;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            return Err(format!(
                "No pude leer la versión de {} dentro de 5 segundos.",
                bin.display()
            ));
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("No se pudo leer {}: {e}", bin.display()))?;
    if !out.status.success() {
        let code = out.status.code().unwrap_or(1);
        return Err(format!(
            "{} --version terminó con código {code}.",
            bin.display()
        ));
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    parse_version_output(&stdout)
        .or_else(|| parse_version_output(&stderr))
        .ok_or_else(|| format!("No se pudo leer la versión de {}.", bin.display()))
}

pub fn read_versions(
    bins: &AgentBins,
    open_counts: &[(AgentKind, usize)],
) -> Vec<AgentVersionInfo> {
    [AgentKind::Claude, AgentKind::Codex, AgentKind::Agy]
        .into_iter()
        .map(|agent| {
            let count = open_counts
                .iter()
                .find(|(a, _)| *a == agent)
                .map(|(_, c)| *c)
                .unwrap_or(0);
            let open_warning = open_sessions_warning(agent, count);
            match read_agent_version(bins.for_agent(agent)) {
                Ok(v) => AgentVersionInfo {
                    agent,
                    version: Some(v),
                    error: None,
                    open_sessions: count,
                    open_warning,
                },
                Err(err) => AgentVersionInfo {
                    agent,
                    version: None,
                    error: Some(err),
                    open_sessions: count,
                    open_warning,
                },
            }
        })
        .collect()
}

pub async fn run_agent_update<F>(
    agent: AgentKind,
    bin: &Path,
    timeout: Duration,
    mut on_line: F,
) -> AgentUpdateResult
where
    F: FnMut(String),
{
    let cmd_str = format!("{} update", agent.as_str());
    let mut child = match retry_text_busy(|| {
        AsyncCommand::new(bin)
            .arg("update")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
    }) {
        Ok(c) => c,
        Err(e) => {
            return AgentUpdateResult {
                agent,
                version: read_agent_version(bin).ok(),
                exit_code: None,
                error: Some(format!("No se pudo iniciar {cmd_str}: {e}.")),
            };
        }
    };

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();

    if let Some(out) = stdout {
        let tx_out = tx.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(out).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = tx_out.send(line);
            }
        });
    }
    if let Some(err) = stderr {
        let tx_err = tx.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(err).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = tx_err.send(line);
            }
        });
    }
    drop(tx);

    let deadline = tokio::time::sleep(timeout);
    tokio::pin!(deadline);

    let mut timed_out = false;
    let mut exit_code: Option<i32> = None;
    let mut stream_closed = false;

    loop {
        tokio::select! {
            _ = &mut deadline => {
                timed_out = true;
                let _ = child.kill().await;
                break;
            }
            maybe_line = rx.recv(), if !stream_closed => {
                match maybe_line {
                    Some(line) => on_line(line),
                    None => stream_closed = true,
                }
            }
            status = child.wait(), if stream_closed => {
                exit_code = status.ok().and_then(|s| s.code());
                break;
            }
        }
    }

    while let Ok(line) = rx.try_recv() {
        on_line(line);
    }

    let version = read_agent_version(bin).ok();
    if timed_out {
        return AgentUpdateResult {
            agent,
            version,
            exit_code: None,
            error: Some(format!(
                "{cmd_str} tardó más de 5 minutos y se detuvo. Podés correrlo vos en una terminal."
            )),
        };
    }

    let error = match exit_code {
        Some(0) => None,
        Some(code) => Some(format!(
            "{cmd_str} terminó con código {code}. Mirá la salida de arriba; podés correrlo vos en una terminal."
        )),
        None => Some(format!(
            "{cmd_str} se interrumpió. Mirá la salida de arriba; podés correrlo vos en una terminal."
        )),
    };

    AgentUpdateResult {
        agent,
        version,
        exit_code,
        error,
    }
}

#[cfg(test)]
mod retry_tests {
    use super::retry_text_busy;

    #[test]
    fn retries_text_busy_then_succeeds() {
        let mut calls = 0;
        let r = retry_text_busy(|| {
            calls += 1;
            if calls < 3 {
                Err(std::io::Error::from_raw_os_error(26))
            } else {
                Ok(calls)
            }
        });
        assert_eq!(r.unwrap(), 3);
    }

    #[test]
    fn other_errors_are_not_retried() {
        let mut calls = 0;
        let r: std::io::Result<()> = retry_text_busy(|| {
            calls += 1;
            Err(std::io::Error::from_raw_os_error(2))
        });
        assert!(r.is_err());
        assert_eq!(calls, 1);
    }
}
