use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::Path;
use std::time::{Duration, Instant};

pub const DEFAULT_GRACE: Duration = Duration::from_secs(3);
const POLL_INTERVAL: Duration = Duration::from_millis(100);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcRow {
    pub pid: u32,
    pub ppid: u32,
    pub pgid: u32,
    pub start_time: u64,
    pub comm: String,
    pub zombie: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KillOutcome {
    Exited,
    Unverifiable,
}

fn parse_stat_line(stat: &str) -> Option<ProcRow> {
    let lparen = stat.find('(')?;
    let rparen = stat.rfind(')')?;
    if rparen <= lparen {
        return None;
    }
    let pid: u32 = stat[..lparen].trim().parse().ok()?;
    let comm = stat[lparen + 1..rparen].to_string();
    let rest: Vec<&str> = stat[rparen + 1..].split_whitespace().collect();
    // rest[0] = state (field 3), rest[1] = ppid (field 4), rest[2] = pgid (field 5), rest[19] = starttime (field 22)
    if rest.len() <= 19 {
        return None;
    }
    let zombie = rest[0] == "Z";
    let ppid: u32 = rest[1].parse().ok()?;
    let pgid: u32 = rest[2].parse().ok()?;
    let start_time: u64 = rest[19].parse().ok()?;
    Some(ProcRow {
        pid,
        ppid,
        pgid,
        start_time,
        comm,
        zombie,
    })
}

pub fn snapshot(proc_root: &Path) -> io::Result<Vec<ProcRow>> {
    let entries = fs::read_dir(proc_root)?;
    let mut rows = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if !name_str.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let stat_path = entry.path().join("stat");
        let Ok(content) = fs::read_to_string(&stat_path) else {
            continue;
        };
        if let Some(row) = parse_stat_line(&content) {
            rows.push(row);
        }
    }
    Ok(rows)
}

pub fn descendants(rows: &[ProcRow], root: u32) -> Vec<ProcRow> {
    let mut by_pid: HashMap<u32, &ProcRow> = HashMap::new();
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for row in rows {
        if by_pid.contains_key(&row.pid) {
            continue;
        }
        by_pid.insert(row.pid, row);
        children.entry(row.ppid).or_default().push(row.pid);
    }

    let Some(root_row) = by_pid.get(&root) else {
        return Vec::new();
    };
    if root_row.zombie {
        return Vec::new();
    }

    let mut out = Vec::new();
    let mut visited = HashSet::new();
    visited.insert(root);

    fn dfs<'a>(
        pid: u32,
        children: &HashMap<u32, Vec<u32>>,
        by_pid: &HashMap<u32, &'a ProcRow>,
        visited: &mut HashSet<u32>,
        out: &mut Vec<ProcRow>,
    ) {
        if let Some(kids) = children.get(&pid) {
            for &kid in kids {
                if visited.insert(kid) {
                    dfs(kid, children, by_pid, visited, out);
                    if let Some(row) = by_pid.get(&kid) {
                        out.push((*row).clone());
                    }
                }
            }
        }
    }

    dfs(root, &children, &by_pid, &mut visited, &mut out);
    out
}

fn send_signal(pid: u32, sig: i32) {
    if pid == 0 || pid > i32::MAX as u32 {
        return;
    }
    unsafe {
        libc::kill(pid as libc::pid_t, sig);
    }
}

fn alive_matching<'a>(
    targets: &'a [(u32, u64, String)],
    rows: &[ProcRow],
) -> Vec<&'a (u32, u64, String)> {
    let map: HashMap<u32, &ProcRow> = rows.iter().map(|r| (r.pid, r)).collect();
    targets
        .iter()
        .filter(|(pid, start_time, _)| {
            map.get(pid)
                .is_some_and(|r| !r.zombie && r.start_time == *start_time)
        })
        .collect()
}

pub async fn kill_tree(root_pid: u32, grace: Duration) -> KillOutcome {
    kill_tree_with_proc_root(Path::new("/proc"), root_pid, grace).await
}

pub async fn kill_tree_with_proc_root(
    proc_root: &Path,
    root_pid: u32,
    grace: Duration,
) -> KillOutcome {
    let initial = match snapshot(proc_root) {
        Ok(rows) => rows,
        Err(err) => {
            tracing::warn!(root_pid, error = %err, "no se pudo leer /proc para kill_tree");
            return KillOutcome::Unverifiable;
        }
    };

    let Some(root_row) = initial.iter().find(|r| r.pid == root_pid).cloned() else {
        return KillOutcome::Exited;
    };
    if root_row.zombie {
        return KillOutcome::Exited;
    }

    let mut targets: Vec<(u32, u64, String)> = descendants(&initial, root_pid)
        .into_iter()
        .map(|r| (r.pid, r.start_time, r.comm))
        .collect();
    targets.push((root_row.pid, root_row.start_time, root_row.comm));

    for (pid, _, comm) in &targets {
        tracing::info!(pid = *pid, comm = %comm, "enviando SIGTERM al árbol de sesión");
        send_signal(*pid, libc::SIGTERM);
    }

    let deadline = Instant::now() + grace;
    loop {
        if Instant::now() >= deadline {
            break;
        }
        tokio::time::sleep(POLL_INTERVAL).await;
        let rows = match snapshot(proc_root) {
            Ok(rows) => rows,
            Err(err) => {
                tracing::warn!(root_pid, error = %err, "no se pudo releer /proc durante espera de kill_tree");
                return KillOutcome::Unverifiable;
            }
        };
        if alive_matching(&targets, &rows).is_empty() {
            return KillOutcome::Exited;
        }
    }

    let final_rows = match snapshot(proc_root) {
        Ok(rows) => rows,
        Err(err) => {
            tracing::warn!(root_pid, error = %err, "no se pudo releer /proc para SIGKILL");
            return KillOutcome::Unverifiable;
        }
    };
    for (pid, _, comm) in alive_matching(&targets, &final_rows) {
        tracing::info!(pid = *pid, comm = %comm, "enviando SIGKILL al árbol de sesión");
        send_signal(*pid, libc::SIGKILL);
    }

    KillOutcome::Exited
}
