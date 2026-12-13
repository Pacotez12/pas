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

trait ProcessBackend {
    fn snapshot(&self) -> io::Result<Vec<ProcRow>>;
    fn terminate(&self, pid: u32, force: bool);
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

fn snapshot_linux(proc_root: &Path) -> io::Result<Vec<ProcRow>> {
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

#[cfg(target_os = "linux")]
struct LinuxBackend<'a> {
    proc_root: &'a Path,
}

#[cfg(target_os = "linux")]
impl ProcessBackend for LinuxBackend<'_> {
    fn snapshot(&self) -> io::Result<Vec<ProcRow>> {
        snapshot_linux(self.proc_root)
    }

    fn terminate(&self, pid: u32, force: bool) {
        send_signal(pid, if force { libc::SIGKILL } else { libc::SIGTERM });
    }
}

#[cfg(target_os = "linux")]
pub fn snapshot(proc_root: &Path) -> io::Result<Vec<ProcRow>> {
    snapshot_linux(proc_root)
}

#[cfg(not(target_os = "linux"))]
pub fn snapshot(_proc_root: &Path) -> io::Result<Vec<ProcRow>> {
    platform::snapshot()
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

#[cfg(target_os = "linux")]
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
    #[cfg(target_os = "linux")]
    {
        return kill_tree_with_proc_root(Path::new("/proc"), root_pid, grace).await;
    }

    #[cfg(not(target_os = "linux"))]
    {
        return kill_tree_with_backend(&platform::Backend, root_pid, grace).await;
    }
}

pub async fn kill_tree_with_proc_root(
    proc_root: &Path,
    root_pid: u32,
    grace: Duration,
) -> KillOutcome {
    #[cfg(target_os = "linux")]
    let backend = LinuxBackend { proc_root };
    #[cfg(not(target_os = "linux"))]
    let backend = &platform::Backend;
    kill_tree_with_backend(&backend, root_pid, grace).await
}

async fn kill_tree_with_backend<B: ProcessBackend + Sync>(
    backend: &B,
    root_pid: u32,
    grace: Duration,
) -> KillOutcome {
    let initial = match backend.snapshot() {
        Ok(rows) => rows,
        Err(err) => {
            tracing::warn!(root_pid, error = %err, "no se pudo inspeccionar procesos para kill_tree");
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
        backend.terminate(*pid, false);
    }

    let deadline = Instant::now() + grace;
    loop {
        if Instant::now() >= deadline {
            break;
        }
        tokio::time::sleep(POLL_INTERVAL).await;
        let rows = match backend.snapshot() {
            Ok(rows) => rows,
            Err(err) => {
                tracing::warn!(root_pid, error = %err, "no se pudo reinspeccionar procesos durante espera de kill_tree");
                return KillOutcome::Unverifiable;
            }
        };
        if alive_matching(&targets, &rows).is_empty() {
            return KillOutcome::Exited;
        }
    }

    let final_rows = match backend.snapshot() {
        Ok(rows) => rows,
        Err(err) => {
            tracing::warn!(root_pid, error = %err, "no se pudo reinspeccionar procesos para la terminación forzada");
            return KillOutcome::Unverifiable;
        }
    };
    for (pid, _, comm) in alive_matching(&targets, &final_rows) {
        tracing::info!(pid = *pid, comm = %comm, "enviando SIGKILL al árbol de sesión");
        backend.terminate(*pid, true);
    }

    KillOutcome::Exited
}

#[cfg(not(target_os = "linux"))]
mod platform {
    use super::{ProcRow, ProcessBackend, io};

    #[cfg(target_os = "macos")]
    mod macos {
        use super::*;
        use std::mem::size_of;

        const PROC_PIDTBSDINFO: i32 = 3;
        const MAXCOMLEN: usize = 16;

        #[repr(C)]
        struct ProcBsdInfo {
            pbi_flags: u32,
            pbi_status: u32,
            pbi_xstatus: u32,
            pbi_pid: u32,
            pbi_ppid: u32,
            pbi_uid: u32,
            pbi_gid: u32,
            pbi_ruid: u32,
            pbi_rgid: u32,
            pbi_svuid: u32,
            pbi_svgid: u32,
            rfu_1: u32,
            pbi_comm: [u8; MAXCOMLEN],
            pbi_name: [u8; 2 * MAXCOMLEN],
            pbi_nfiles: u32,
            pbi_pgid: u32,
            pbi_pjobc: u32,
            e_tdev: u32,
            e_tpgid: u32,
            pbi_nice: i32,
            pbi_start_tvsec: u64,
            pbi_start_tvusec: u64,
        }

        #[link(name = "proc")]
        unsafe extern "C" {
            fn proc_listallpids(buffer: *mut libc::c_void, buffersize: i32) -> i32;
            fn proc_pidinfo(
                pid: libc::pid_t,
                flavor: i32,
                arg: u64,
                buffer: *mut libc::c_void,
                buffersize: i32,
            ) -> i32;
        }

        pub(super) struct Backend;

        impl ProcessBackend for Backend {
            fn snapshot(&self) -> io::Result<Vec<ProcRow>> {
                let count = unsafe { proc_listallpids(std::ptr::null_mut(), 0) };
                if count < 0 {
                    return Err(io::Error::last_os_error());
                }
                let mut pids = vec![0i32; count as usize];
                let bytes = (pids.len() * size_of::<libc::pid_t>()) as i32;
                let count = unsafe { proc_listallpids(pids.as_mut_ptr().cast(), bytes) };
                if count < 0 {
                    return Err(io::Error::last_os_error());
                }

                let mut rows = Vec::new();
                for pid in pids.into_iter().take(count as usize) {
                    let mut info = std::mem::MaybeUninit::<ProcBsdInfo>::zeroed();
                    let got = unsafe {
                        proc_pidinfo(
                            pid,
                            PROC_PIDTBSDINFO,
                            0,
                            info.as_mut_ptr().cast(),
                            size_of::<ProcBsdInfo>() as i32,
                        )
                    };
                    if got != size_of::<ProcBsdInfo>() as i32 {
                        continue;
                    }
                    let info = unsafe { info.assume_init() };
                    let end = info
                        .pbi_comm
                        .iter()
                        .position(|byte| *byte == 0)
                        .unwrap_or(info.pbi_comm.len());
                    rows.push(ProcRow {
                        pid: info.pbi_pid,
                        ppid: info.pbi_ppid,
                        pgid: info.pbi_pgid,
                        start_time: info.pbi_start_tvsec,
                        comm: String::from_utf8_lossy(&info.pbi_comm[..end]).into_owned(),
                        zombie: info.pbi_status == 5,
                    });
                }
                Ok(rows)
            }

            fn terminate(&self, pid: u32, force: bool) {
                if pid != 0 {
                    let signal = if force { libc::SIGKILL } else { libc::SIGTERM };
                    unsafe { libc::kill(pid as libc::pid_t, signal) };
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    mod windows {
        use super::*;
        use std::mem::{size_of, zeroed};

        type Handle = *mut std::ffi::c_void;
        const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
        const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
        const INVALID_HANDLE_VALUE: Handle = -1isize as Handle;

        #[repr(C)]
        struct FileTime {
            low: u32,
            high: u32,
        }

        #[repr(C)]
        struct ProcessEntry32W {
            dw_size: u32,
            cnt_usage: u32,
            th32_process_id: u32,
            th32_default_heap_id: usize,
            th32_module_id: u32,
            cnt_threads: u32,
            th32_parent_process_id: u32,
            pc_pri_class_base: i32,
            dw_flags: u32,
            sz_exe_file: [u16; 260],
        }

        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn CreateToolhelp32Snapshot(flags: u32, process_id: u32) -> Handle;
            fn Process32FirstW(snapshot: Handle, entry: *mut ProcessEntry32W) -> i32;
            fn Process32NextW(snapshot: Handle, entry: *mut ProcessEntry32W) -> i32;
            fn OpenProcess(access: u32, inherit: i32, process_id: u32) -> Handle;
            fn GetProcessTimes(
                process: Handle,
                creation: *mut FileTime,
                exit: *mut FileTime,
                kernel: *mut FileTime,
                user: *mut FileTime,
            ) -> i32;
            fn TerminateProcess(process: Handle, exit_code: u32) -> i32;
            fn CloseHandle(handle: Handle) -> i32;
        }

        fn close(handle: Handle) {
            if handle != INVALID_HANDLE_VALUE && !handle.is_null() {
                unsafe { CloseHandle(handle) };
            }
        }

        pub(super) struct Backend;

        impl ProcessBackend for Backend {
            fn snapshot(&self) -> io::Result<Vec<ProcRow>> {
                let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
                if snapshot == INVALID_HANDLE_VALUE {
                    return Err(io::Error::last_os_error());
                }
                let mut entry: ProcessEntry32W = unsafe { zeroed() };
                entry.dw_size = size_of::<ProcessEntry32W>() as u32;
                let mut rows = Vec::new();
                let mut ok = unsafe { Process32FirstW(snapshot, &mut entry) } != 0;
                while ok {
                    let pid = entry.th32_process_id;
                    let start_time = process_start_time(pid);
                    if let Some(start_time) = start_time {
                        let end = entry
                            .sz_exe_file
                            .iter()
                            .position(|unit| *unit == 0)
                            .unwrap_or(entry.sz_exe_file.len());
                        rows.push(ProcRow {
                            pid,
                            ppid: entry.th32_parent_process_id,
                            pgid: 0,
                            start_time,
                            comm: String::from_utf16_lossy(&entry.sz_exe_file[..end]),
                            zombie: false,
                        });
                    }
                    ok = unsafe { Process32NextW(snapshot, &mut entry) } != 0;
                }
                close(snapshot);
                Ok(rows)
            }

            fn terminate(&self, pid: u32, _force: bool) {
                let process =
                    unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | 0x0001, 0, pid) };
                if !process.is_null() {
                    unsafe { TerminateProcess(process, 1) };
                    close(process);
                }
            }
        }

        fn process_start_time(pid: u32) -> Option<u64> {
            let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
            if process.is_null() {
                return None;
            }
            let mut creation = FileTime { low: 0, high: 0 };
            let mut exit = FileTime { low: 0, high: 0 };
            let mut kernel = FileTime { low: 0, high: 0 };
            let mut user = FileTime { low: 0, high: 0 };
            let ok = unsafe {
                GetProcessTimes(process, &mut creation, &mut exit, &mut kernel, &mut user)
            } != 0;
            close(process);
            ok.then_some((u64::from(creation.high) << 32) | u64::from(creation.low))
        }
    }

    #[cfg(target_os = "macos")]
    pub(super) use macos::Backend;
    #[cfg(target_os = "windows")]
    pub(super) use windows::Backend;

    pub(super) fn snapshot() -> io::Result<Vec<ProcRow>> {
        ProcessBackend::snapshot(&Backend)
    }
}

#[cfg(test)]
mod backend_tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    struct TestBackend {
        snapshots: Mutex<Vec<Vec<ProcRow>>>,
        signals: Arc<Mutex<Vec<(u32, bool)>>>,
    }

    impl ProcessBackend for TestBackend {
        fn snapshot(&self) -> io::Result<Vec<ProcRow>> {
            Ok(self.snapshots.lock().unwrap().remove(0))
        }

        fn terminate(&self, pid: u32, force: bool) {
            self.signals.lock().unwrap().push((pid, force));
        }
    }

    #[tokio::test]
    async fn common_kill_tree_uses_backend_for_snapshot_and_termination() {
        let signals = Arc::new(Mutex::new(Vec::new()));
        let backend = TestBackend {
            snapshots: Mutex::new(vec![
                vec![
                    ProcRow {
                        pid: 10,
                        ppid: 1,
                        pgid: 10,
                        start_time: 100,
                        comm: "root".into(),
                        zombie: false,
                    },
                    ProcRow {
                        pid: 11,
                        ppid: 10,
                        pgid: 10,
                        start_time: 101,
                        comm: "child".into(),
                        zombie: false,
                    },
                ],
                vec![],
            ]),
            signals: Arc::clone(&signals),
        };

        assert_eq!(
            kill_tree_with_backend(&backend, 10, Duration::from_millis(1)).await,
            KillOutcome::Exited
        );
        assert_eq!(*signals.lock().unwrap(), vec![(11, false), (10, false)]);
    }
}
