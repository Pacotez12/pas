use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::PortCfg;
use super::block;

#[derive(Debug, Clone)]
pub struct ProcRoot(pub PathBuf);

impl Default for ProcRoot {
    fn default() -> Self {
        Self(PathBuf::from("/proc"))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Listener {
    pub port: u16,
    pub pid: u32,
    pub comm: String,
    pub cmdline: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct PlaceKey {
    pub project_id: String,
    pub worktree_id: Option<String>,
    pub index: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlaceDef {
    pub place: PlaceKey,
    pub path: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ListeningPort {
    pub port: u16,
    pub pid: u32,
    pub comm: String,
    pub cmdline: String,
    pub in_block: bool,
}

const MAX_CMDLINE_CHARS: usize = 120;

fn parse_proc_net_tcp(content: &str, uid: u32) -> HashMap<u64, u16> {
    let mut inode_to_port = HashMap::new();
    for line in content.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 10 {
            continue;
        }
        // st == 0A (TCP_LISTEN)
        if cols[3] != "0A" {
            continue;
        }
        let Ok(row_uid) = cols[7].parse::<u32>() else {
            continue;
        };
        if row_uid != uid {
            continue;
        }
        let Some((_addr_hex, port_hex)) = cols[1].split_once(':') else {
            continue;
        };
        let Ok(port) = u16::from_str_radix(port_hex, 16) else {
            continue;
        };
        let Ok(inode) = cols[9].parse::<u64>() else {
            continue;
        };
        if inode != 0 {
            inode_to_port.insert(inode, port);
        }
    }
    inode_to_port
}

fn read_cmdline_or_comm(proc_dir: &Path) -> (String, String) {
    let comm = fs::read_to_string(proc_dir.join("comm"))
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let cmdline = match fs::read(proc_dir.join("cmdline")) {
        Ok(bytes) if !bytes.is_empty() => {
            let joined: String = bytes
                .split(|b| *b == 0)
                .filter(|s| !s.is_empty())
                .map(|s| String::from_utf8_lossy(s).into_owned())
                .collect::<Vec<_>>()
                .join(" ");
            truncate_chars(&joined, MAX_CMDLINE_CHARS)
        }
        _ => truncate_chars(&comm, MAX_CMDLINE_CHARS),
    };
    (comm, cmdline)
}

fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        s.chars().take(max).collect()
    }
}

pub fn scan_listening(root: &ProcRoot, uid: u32) -> Vec<Listener> {
    let mut inode_to_port = HashMap::new();
    for file in ["net/tcp", "net/tcp6"] {
        if let Ok(content) = fs::read_to_string(root.0.join(file)) {
            inode_to_port.extend(parse_proc_net_tcp(&content, uid));
        }
    }
    if inode_to_port.is_empty() {
        return Vec::new();
    }

    let Ok(entries) = fs::read_dir(&root.0) else {
        return Vec::new();
    };

    let mut seen_ports: HashSet<(u16, u32)> = HashSet::new();
    let mut listeners = Vec::new();

    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if !name_str.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let Ok(pid) = name_str.parse::<u32>() else {
            continue;
        };
        let fd_dir = entry.path().join("fd");
        let Ok(fds) = fs::read_dir(&fd_dir) else {
            // Proceso de otro usuario o que ya terminó: se saltea en silencio.
            continue;
        };
        for fd in fds.flatten() {
            let Ok(target) = fs::read_link(fd.path()) else {
                continue;
            };
            let Some(target_str) = target.to_str() else {
                continue;
            };
            let Some(inner) = target_str
                .strip_prefix("socket:[")
                .and_then(|s| s.strip_suffix(']'))
            else {
                continue;
            };
            let Ok(inode) = inner.parse::<u64>() else {
                continue;
            };
            let Some(&port) = inode_to_port.get(&inode) else {
                continue;
            };
            if seen_ports.insert((port, pid)) {
                let (comm, cmdline) = read_cmdline_or_comm(&entry.path());
                listeners.push(Listener {
                    port,
                    pid,
                    comm,
                    cmdline,
                });
            }
        }
    }

    // Deduplicar dual-stack (:: y 0.0.0.0 en el mismo puerto)
    listeners.sort_by_key(|l| (l.port, l.pid));
    let mut dedup_port: HashSet<u16> = HashSet::new();
    listeners.retain(|l| dedup_port.insert(l.port));
    listeners
}

pub fn attribute(
    root: &ProcRoot,
    listeners: &[Listener],
    places: &[PlaceDef],
    cfg: PortCfg,
    session_pids: &HashMap<u32, PlaceKey>,
    proc_parents: &HashMap<u32, u32>,
) -> HashMap<PlaceKey, Vec<ListeningPort>> {
    let mut out: HashMap<PlaceKey, Vec<ListeningPort>> = HashMap::new();
    for p in places {
        out.insert(p.place.clone(), Vec::new());
    }

    let canon_places: Vec<(&PlaceDef, PathBuf)> = places
        .iter()
        .map(|p| {
            (
                p,
                fs::canonicalize(&p.path).unwrap_or_else(|_| p.path.clone()),
            )
        })
        .collect();

    for l in listeners {
        let matched_place = resolve_pid_place(l.pid, session_pids, proc_parents).or_else(|| {
            let cwd = fs::read_link(root.0.join(l.pid.to_string()).join("cwd")).ok()?;
            let canon_cwd = fs::canonicalize(&cwd).unwrap_or(cwd);
            longest_prefix_place(&canon_cwd, &canon_places)
        });

        let Some(place) = matched_place else {
            continue;
        };

        let in_block = block(cfg, place.index)
            .map(|(start, end)| l.port >= start && l.port <= end)
            .unwrap_or(false);
        if !in_block && (l.port >= 32768 || is_agent_listener(l)) {
            continue;
        }

        out.entry(place).or_default().push(ListeningPort {
            port: l.port,
            pid: l.pid,
            comm: l.comm.clone(),
            cmdline: l.cmdline.clone(),
            in_block,
        });
    }

    for list in out.values_mut() {
        list.sort_by_key(|p| p.port);
    }

    out
}

fn is_agent_listener(listener: &Listener) -> bool {
    let text = format!("{} {}", listener.comm, listener.cmdline).to_ascii_lowercase();
    ["claude", "codex", "agy", "antigravity"]
        .iter()
        .any(|name| text.contains(name))
        || (text.contains("node") && text.contains("acp"))
}

fn resolve_pid_place(
    mut pid: u32,
    session_pids: &HashMap<u32, PlaceKey>,
    proc_parents: &HashMap<u32, u32>,
) -> Option<PlaceKey> {
    let mut visited = HashSet::new();
    while pid > 1 && visited.insert(pid) {
        if let Some(place) = session_pids.get(&pid) {
            return Some(place.clone());
        }
        let Some(&ppid) = proc_parents.get(&pid) else {
            break;
        };
        pid = ppid;
    }
    None
}

fn longest_prefix_place(cwd: &Path, places: &[(&PlaceDef, PathBuf)]) -> Option<PlaceKey> {
    let mut best: Option<(usize, PlaceKey)> = None;
    for (def, place_path) in places {
        if cwd.starts_with(place_path) {
            let comps = place_path.components().count();
            if best.as_ref().is_none_or(|(b, _)| comps > *b) {
                best = Some((comps, def.place.clone()));
            }
        }
    }
    best.map(|(_, p)| p)
}
