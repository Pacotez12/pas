use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::store::{ConfigHostSyncEntry, Store, StoredSshHost};

use super::SshError;

pub const RESOLVE_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Resolved {
    pub hostname: String,
    pub user: String,
    pub port: u16,
}

pub fn default_ssh_config_path() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .map(|h| PathBuf::from(h).join(".ssh").join("config"))
}

pub fn parse_config_hosts(path: &Path) -> Vec<String> {
    let mut visited = HashSet::new();
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    parse_file(path, &mut visited, &mut seen, &mut out);
    out
}

fn parse_file(
    path: &Path,
    visited: &mut HashSet<PathBuf>,
    seen: &mut HashSet<String>,
    out: &mut Vec<String>,
) {
    let Ok(canon) = fs::canonicalize(path) else {
        return;
    };
    if !visited.insert(canon) {
        return;
    }
    let Ok(content) = fs::read_to_string(path) else {
        return;
    };
    let base_dir = path.parent().unwrap_or_else(|| Path::new("."));

    for raw_line in content.lines() {
        let tokens = tokenize_ssh_config_line(raw_line);
        let Some((keyword, args)) = tokens.split_first() else {
            continue;
        };
        if keyword.eq_ignore_ascii_case("include") {
            for pattern in args {
                for inc_path in expand_include_pattern(base_dir, pattern) {
                    parse_file(&inc_path, visited, seen, out);
                }
            }
        } else if keyword.eq_ignore_ascii_case("host") {
            for pat in args {
                if !pat.is_empty()
                    && !pat.contains('*')
                    && !pat.contains('?')
                    && !pat.starts_with('!')
                    && seen.insert(pat.clone())
                {
                    out.push(pat.clone());
                }
            }
        }
    }
}

fn tokenize_ssh_config_line(line: &str) -> Vec<String> {
    let trimmed = line.trim_start();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return Vec::new();
    }

    let mut tokens = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut saw_keyword = false;
    let mut chars = trimmed.chars().peekable();

    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                in_quotes = false;
            } else {
                cur.push(c);
            }
            continue;
        }
        if c == '"' {
            in_quotes = true;
            continue;
        }
        if c == '#' && cur.is_empty() {
            break;
        }
        if c == '=' && !saw_keyword && !cur.is_empty() {
            tokens.push(std::mem::take(&mut cur));
            saw_keyword = true;
            continue;
        }
        if c.is_whitespace() {
            if !cur.is_empty() {
                tokens.push(std::mem::take(&mut cur));
                saw_keyword = true;
            }
            continue;
        }
        cur.push(c);
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    tokens
}

fn expand_include_pattern(base_dir: &Path, pattern: &str) -> Vec<PathBuf> {
    let expanded = if pattern == "~" {
        std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(pattern))
    } else if let Some(rest) = pattern.strip_prefix("~/") {
        std::env::var_os("HOME")
            .map(|h| PathBuf::from(h).join(rest))
            .unwrap_or_else(|| PathBuf::from(pattern))
    } else {
        let p = Path::new(pattern);
        if p.is_absolute() {
            p.to_path_buf()
        } else {
            base_dir.join(p)
        }
    };

    let mut current_paths: Vec<PathBuf> = if expanded.is_absolute() {
        vec![PathBuf::from("/")]
    } else {
        vec![PathBuf::from(".")]
    };

    let mut components = expanded.components().peekable();
    if matches!(components.peek(), Some(Component::RootDir)) {
        components.next();
    }

    for comp in components {
        let seg = comp.as_os_str().to_string_lossy();
        let has_glob = seg.contains('*') || seg.contains('?');
        let mut next_paths = Vec::new();
        for dir in &current_paths {
            if !has_glob {
                let candidate = dir.join(comp.as_os_str());
                if candidate.exists() {
                    next_paths.push(candidate);
                }
            } else if let Ok(entries) = fs::read_dir(dir) {
                let mut matched: Vec<PathBuf> = entries
                    .flatten()
                    .filter_map(|e| {
                        let name = e.file_name();
                        let name_str = name.to_string_lossy();
                        if glob_match(&seg, &name_str) {
                            Some(e.path())
                        } else {
                            None
                        }
                    })
                    .collect();
                matched.sort();
                next_paths.extend(matched);
            }
        }
        current_paths = next_paths;
        if current_paths.is_empty() {
            break;
        }
    }

    current_paths.into_iter().filter(|p| p.is_file()).collect()
}

fn glob_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let mut dp = vec![vec![false; t.len() + 1]; p.len() + 1];
    dp[0][0] = true;
    for i in 1..=p.len() {
        if p[i - 1] == '*' {
            dp[i][0] = dp[i - 1][0];
        }
    }
    for i in 1..=p.len() {
        for j in 1..=t.len() {
            dp[i][j] = match p[i - 1] {
                '*' => dp[i - 1][j] || dp[i][j - 1],
                '?' => dp[i - 1][j - 1],
                c => dp[i - 1][j - 1] && c == t[j - 1],
            };
        }
    }
    dp[p.len()][t.len()]
}

pub fn build_ssh_g_args(config: Option<&Path>, alias: &str) -> Vec<String> {
    let mut args = vec!["-G".to_string()];
    if let Some(cfg) = config {
        args.push("-F".to_string());
        args.push(cfg.to_string_lossy().into_owned());
    }
    args.push("--".to_string());
    args.push(alias.to_string());
    args
}

pub fn resolve(config: Option<&Path>, alias: &str) -> Result<Resolved, SshError> {
    resolve_with_timeout(config, alias, RESOLVE_TIMEOUT)
}

pub fn resolve_with_timeout(
    config: Option<&Path>,
    alias: &str,
    timeout: Duration,
) -> Result<Resolved, SshError> {
    if alias.is_empty() || alias.chars().any(|c| c == '\0' || c == '\n' || c == '\r') {
        return Err(SshError::ConfigResolve {
            alias: alias.to_string(),
            detail: "alias inválido.".into(),
        });
    }

    let args = build_ssh_g_args(config, alias);
    let mut child = Command::new("ssh")
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| SshError::ConfigResolve {
            alias: alias.to_string(),
            detail: ensure_trailing_dot(&e.to_string()),
        })?;

    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();
    let stdout_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(ref mut r) = stdout_pipe {
            let _ = r.read_to_end(&mut buf);
        }
        buf
    });
    let stderr_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(ref mut r) = stderr_pipe {
            let _ = r.read_to_end(&mut buf);
        }
        buf
    });

    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(SshError::ConfigResolve {
                        alias: alias.to_string(),
                        detail: "superó el límite de 5 s.".into(),
                    });
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(SshError::ConfigResolve {
                    alias: alias.to_string(),
                    detail: ensure_trailing_dot(&e.to_string()),
                });
            }
        }
    };

    let stdout_bytes = stdout_handle.join().unwrap_or_default();
    let stderr_bytes = stderr_handle.join().unwrap_or_default();

    if !status.success() {
        let stderr_text = String::from_utf8_lossy(&stderr_bytes);
        let stdout_text = String::from_utf8_lossy(&stdout_bytes);
        let first_line = stderr_text
            .lines()
            .chain(stdout_text.lines())
            .map(str::trim)
            .find(|l| !l.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("ssh -G salió con código {}", status.code().unwrap_or(-1)));
        return Err(SshError::ConfigResolve {
            alias: alias.to_string(),
            detail: ensure_trailing_dot(&first_line),
        });
    }

    let stdout_text = String::from_utf8_lossy(&stdout_bytes);
    parse_ssh_g_output(alias, &stdout_text)
}

fn ensure_trailing_dot(s: &str) -> String {
    let trimmed = s.trim();
    if trimmed.ends_with('.') {
        trimmed.to_string()
    } else {
        format!("{trimmed}.")
    }
}

fn parse_ssh_g_output(alias: &str, out: &str) -> Result<Resolved, SshError> {
    let mut hostname = None;
    let mut user = None;
    let mut port: Option<u16> = None;

    for line in out.lines() {
        let Some((key, val)) = line.split_once(' ') else {
            continue;
        };
        let val = val.trim();
        match key {
            "hostname" => hostname = Some(val.to_string()),
            "user" => user = Some(val.to_string()),
            "port" => {
                if let Ok(p) = val.parse::<u16>() {
                    port = Some(p);
                }
            }
            _ => {}
        }
    }

    let Some(hostname) = hostname.filter(|h| !h.is_empty()) else {
        return Err(SshError::ConfigResolve {
            alias: alias.to_string(),
            detail: "falta hostname en la salida de ssh -G.".into(),
        });
    };

    Ok(Resolved {
        hostname,
        user: user.unwrap_or_default(),
        port: port.unwrap_or(22),
    })
}

pub fn refresh_hosts_from_config(
    store: &Store,
    config_path: Option<&Path>,
) -> Result<Vec<StoredSshHost>, SshError> {
    let resolved_path = config_path
        .map(Path::to_path_buf)
        .or_else(default_ssh_config_path);
    let aliases = resolved_path
        .as_deref()
        .filter(|p| p.exists())
        .map(parse_config_hosts)
        .unwrap_or_default();

    let mut entries = Vec::with_capacity(aliases.len());
    for alias in aliases {
        match resolve(resolved_path.as_deref(), &alias) {
            Ok(r) => entries.push(ConfigHostSyncEntry {
                alias,
                hostname: r.hostname,
                user: r.user,
                port: r.port,
                config_error: None,
            }),
            Err(err) => entries.push(ConfigHostSyncEntry {
                alias: alias.clone(),
                hostname: alias,
                user: String::new(),
                port: 22,
                config_error: Some(err.to_string()),
            }),
        }
    }

    store
        .ssh_hosts_sync_config(&entries)
        .map_err(|e| SshError::Other(e.to_string()))
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::time::{Duration, Instant};

    use pas_core::protocol::SshHostSource;
    use tempfile::tempdir;

    use super::*;
    use crate::store::Store;

    #[test]
    fn config_hosts_follow_include_skip_wildcards() {
        let d = tempdir().unwrap();
        fs::create_dir_all(d.path().join("conf.d")).unwrap();
        fs::write(
            d.path().join("conf.d/01.conf"),
            "Host alpha\n  HostName 10.0.0.1\nHost beta\n  HostName 10.0.0.2\n",
        )
        .unwrap();
        fs::write(
            d.path().join("config"),
            "Include conf.d/*.conf\nHost gamma delta\n  HostName 10.0.0.3\nHost *.prod !bastion web-?\n  User u\nHost alpha\n  User dup\nHost *\n  ServerAliveInterval 30\n",
        )
        .unwrap();

        let hosts = parse_config_hosts(&d.path().join("config"));
        assert_eq!(hosts, vec!["alpha", "beta", "gamma", "delta"]);
    }

    #[test]
    fn missing_include_ignored() {
        let d = tempdir().unwrap();
        fs::write(
            d.path().join("config"),
            "Include does-not-exist/*.conf\nInclude missing.conf\nHost solo\n  HostName 127.0.0.1\n",
        )
        .unwrap();

        let hosts = parse_config_hosts(&d.path().join("config"));
        assert_eq!(hosts, vec!["solo"]);
    }

    #[test]
    fn resolve_uses_ssh_g_with_timeout() {
        let d = tempdir().unwrap();
        let cfg = d.path().join("config");
        fs::write(
            &cfg,
            "Host mi-srv\n  HostName 10.1.2.3\n  User deploy\n  Port 2202\n",
        )
        .unwrap();

        let start = Instant::now();
        let r = resolve(Some(&cfg), "mi-srv").unwrap();
        assert_eq!(r.hostname, "10.1.2.3");
        assert_eq!(r.user, "deploy");
        assert_eq!(r.port, 2202);
        assert!(start.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn manual_host_not_overwritten_by_refresh() {
        let d = tempdir().unwrap();
        let cfg = d.path().join("config");
        fs::write(
            &cfg,
            "Host srv\n  HostName 10.0.0.10\n  User cfguser\n  Port 22\n",
        )
        .unwrap();

        let store = Store::open_in_memory().unwrap();
        let manual = store
            .ssh_host_add_manual(
                Some("srv"),
                "192.0.2.50",
                "manuser",
                2222,
                Some("echo prep"),
            )
            .unwrap();
        assert_eq!(manual.source, SshHostSource::Manual);

        refresh_hosts_from_config(&store, Some(&cfg)).unwrap();

        let all = store.ssh_hosts_list().unwrap();
        let manual_after = all.iter().find(|h| h.id == manual.id).unwrap();
        assert_eq!(manual_after.source, SshHostSource::Manual);
        assert_eq!(manual_after.hostname, "192.0.2.50");
        assert_eq!(manual_after.user, "manuser");
        assert_eq!(manual_after.port, 2222);
        assert_eq!(manual_after.pre_connect.as_deref(), Some("echo prep"));

        let cfg_host = all
            .iter()
            .find(|h| h.source == SshHostSource::Config && h.alias.as_deref() == Some("srv"))
            .unwrap();
        assert_eq!(cfg_host.hostname, "10.0.0.10");
    }

    #[test]
    fn alias_after_double_dash() {
        let d = tempdir().unwrap();
        let cfg = d.path().join("config");
        let marker = d.path().join("flag_executed");
        fs::write(&cfg, "Host normal\n  HostName 10.0.0.1\n").unwrap();

        let bad_alias = format!("-oProxyCommand=touch {}", marker.display());
        let args = build_ssh_g_args(Some(&cfg), &bad_alias);
        let dd_idx = args.iter().position(|a| a == "--").unwrap();
        assert_eq!(args[dd_idx + 1], bad_alias);

        let _ = resolve(Some(&cfg), &bad_alias);
        assert!(!marker.exists(), "alias was interpreted as ssh option");
    }
}
