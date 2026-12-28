use std::collections::HashMap;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;
use std::process::Command;

use pas_core::protocol::{CreateParams, METHOD_PROJECT_ADD, Mode, ProjectInfo, Request};
use pasd::manager::Manager;
use pasd::ports::env::{Probe, port_env};
use pasd::ports::listen::{PlaceDef, PlaceKey, ProcRoot, attribute, scan_listening};
use pasd::ports::watch::{PlacePortsSnapshot, PortsWatcherRegistry};
use pasd::ports::{PortCfg, block, validate};
use pasd::rpc::dispatch;
use pasd::store::Store;
use serde_json::json;
use tempfile::tempdir;

fn free_port_base(size: u16) -> u16 {
    for base in (40000..=60000).step_by(50) {
        let listeners: Option<Vec<_>> = (0..size)
            .map(|offset| std::net::TcpListener::bind(("127.0.0.1", base + offset)))
            .collect::<Result<_, _>>()
            .ok();
        if listeners.is_some() {
            return base;
        }
    }
    panic!("no se encontró un rango de puertos libre para la prueba");
}

#[test]
fn main_is_index_0() {
    let cfg = PortCfg::default();
    assert_eq!(cfg.base, 8000);
    assert_eq!(cfg.size, 10);
    assert_eq!(block(cfg, 0), Some((8000, 8009)));
}

#[test]
fn worktree_1_block() {
    let cfg = PortCfg::default();
    assert_eq!(block(cfg, 1), Some((8010, 8019)));
}

#[test]
fn block_overflow_is_none() {
    let cfg = PortCfg {
        base: 8000,
        size: 10,
    };
    assert_eq!(block(cfg, 6000), None);
    let edge = PortCfg {
        base: 60000,
        size: 10,
    };
    assert_eq!(block(edge, 600), None);
}

#[test]
fn validate_rejects_base_below_1024() {
    let err = validate(PortCfg { base: 80, size: 10 }).unwrap_err();
    assert!(err.to_string().contains("1024"));
    assert!(err.to_string().contains("60000"));
}

#[test]
fn validate_rejects_size_51() {
    let err = validate(PortCfg {
        base: 8000,
        size: 51,
    })
    .unwrap_err();
    assert!(err.to_string().contains("2"));
    assert!(err.to_string().contains("50"));
}

#[test]
fn store_roundtrip_and_default() {
    let dir = tempdir().unwrap();
    let repo = dir.path().join("app");
    fs::create_dir_all(&repo).unwrap();
    Command::new("git")
        .args(["init", "-b", "main"])
        .current_dir(&repo)
        .output()
        .unwrap();
    let store = Store::open_in_memory().unwrap();
    let proj = store.add_project(Path::new(&repo), None).unwrap();

    // Default when no row exists
    let def = store.get_port_cfg(&proj.id).unwrap();
    assert_eq!(def, PortCfg::default());

    let custom = PortCfg {
        base: 9000,
        size: 15,
    };
    store.set_port_cfg(&proj.id, custom).unwrap();
    let loaded = store.get_port_cfg(&proj.id).unwrap();
    assert_eq!(loaded, custom);
}

#[test]
fn env_names_and_range() {
    let (vars, warnings) = port_env(Some((8010, 8019)), &|_| Probe::Free);
    assert!(warnings.is_empty());
    let map: HashMap<String, String> = vars.into_iter().collect();
    assert_eq!(
        map.get("PAS_PORT_RANGE").map(String::as_str),
        Some("8010-8019")
    );
    assert_eq!(map.get("PAS_PORT").map(String::as_str), Some("8010"));
    assert_eq!(map.get("PAS_PORT_2").map(String::as_str), Some("8011"));
    assert_eq!(map.get("PAS_PORT_10").map(String::as_str), Some("8019"));
}

#[test]
fn busy_other_skips_var_and_warns() {
    let (vars, warnings) = port_env(Some((8010, 8019)), &|p| {
        if p == 8012 {
            Probe::Other {
                comm: "node".into(),
                pid: 4242,
            }
        } else {
            Probe::Free
        }
    });
    let map: HashMap<String, String> = vars.into_iter().collect();
    assert!(!map.contains_key("PAS_PORT_3"));
    assert_eq!(warnings.len(), 1);
    assert_eq!(
        warnings[0].message,
        "El puerto 8012 lo usa otro programa (node, pid 4242); no te lo pasé como PAS_PORT_3."
    );
}

#[test]
fn busy_same_place_keeps_var() {
    let (vars, warnings) = port_env(Some((8010, 8012)), &|p| {
        if p == 8011 {
            Probe::SamePlace
        } else {
            Probe::Free
        }
    });
    assert!(warnings.is_empty());
    let map: HashMap<String, String> = vars.into_iter().collect();
    assert_eq!(map.get("PAS_PORT_2").map(String::as_str), Some("8011"));
}

#[test]
fn ignores_ephemeral_and_agent_listeners() {
    let place = PlaceKey {
        project_id: "p".into(),
        worktree_id: None,
        index: 0,
    };
    let root = tempdir().unwrap();
    fs::create_dir_all(root.path().join("123/cwd")).unwrap();
    symlink(
        root.path().join("123/cwd"),
        root.path().join("123/cwd-link"),
    )
    .ok();
    let places = [PlaceDef {
        place: place.clone(),
        path: root.path().join("123/cwd"),
    }];
    let listeners = vec![
        pasd::ports::listen::Listener {
            port: 38161,
            pid: 123,
            comm: "claude".into(),
            cmdline: "claude --acp".into(),
        },
        pasd::ports::listen::Listener {
            port: 5000,
            pid: 123,
            comm: "python".into(),
            cmdline: "python -m http.server 5000".into(),
        },
    ];
    let mut pids = HashMap::new();
    pids.insert(123, place.clone());
    let result = attribute(
        &ProcRoot(root.path().into()),
        &listeners,
        &places,
        PortCfg::default(),
        &pids,
        &HashMap::new(),
    );
    assert_eq!(result[&place].len(), 1);
    assert_eq!(result[&place][0].port, 5000);
}

#[test]
fn keeps_high_port_inside_assigned_block() {
    let place = PlaceKey {
        project_id: "p".into(),
        worktree_id: None,
        index: 0,
    };
    let root = tempdir().unwrap();
    fs::create_dir_all(root.path().join("123/cwd")).unwrap();
    let places = [PlaceDef {
        place: place.clone(),
        path: root.path().join("123/cwd"),
    }];
    let listeners = vec![pasd::ports::listen::Listener {
        port: 38161,
        pid: 123,
        comm: "python".into(),
        cmdline: "python -m http.server 38161".into(),
    }];
    let mut pids = HashMap::new();
    pids.insert(123, place.clone());
    let result = attribute(
        &ProcRoot(root.path().into()),
        &listeners,
        &places,
        PortCfg {
            base: 38160,
            size: 2,
        },
        &pids,
        &HashMap::new(),
    );
    assert_eq!(
        result[&place].iter().map(|p| p.port).collect::<Vec<_>>(),
        vec![38161]
    );
}

#[test]
fn no_block_no_vars() {
    let (vars, warnings) = port_env(None, &|_| Probe::Free);
    assert!(vars.is_empty());
    assert!(warnings.is_empty());
}

fn seed_proc_listener(
    root: &Path,
    pid: u32,
    uid: u32,
    inode: u64,
    port: u16,
    ipv6: bool,
    comm: &str,
    cmdline: &str,
    cwd: Option<&Path>,
) {
    let net_dir = root.join("net");
    fs::create_dir_all(&net_dir).unwrap();
    let hex_port = format!("{port:04X}");
    let line = format!(
        "   0: 00000000:{hex_port} 00000000:0000 0A 00000000:00000000 00:00000000 00000000  {uid}        0 {inode} 1 0000000000000000 100 0 0 10 0\n"
    );
    let net_file = net_dir.join(if ipv6 { "tcp6" } else { "tcp" });
    let prev = fs::read_to_string(&net_file).unwrap_or_else(|_| "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n".into());
    fs::write(&net_file, format!("{prev}{line}")).unwrap();

    let pdir = root.join(pid.to_string());
    let fddir = pdir.join("fd");
    fs::create_dir_all(&fddir).unwrap();
    let fd_name = if fddir.join("3").symlink_metadata().is_ok() {
        "4"
    } else {
        "3"
    };
    symlink(format!("socket:[{inode}]"), fddir.join(fd_name)).unwrap();
    fs::write(pdir.join("comm"), format!("{comm}\n")).unwrap();
    fs::write(pdir.join("cmdline"), cmdline.replace(' ', "\0")).unwrap();
    if let Some(c) = cwd {
        symlink(c, pdir.join("cwd")).unwrap();
    }
}

#[test]
fn parses_tcp_and_tcp6_listen_only() {
    let dir = tempdir().unwrap();
    let net_dir = dir.path().join("net");
    fs::create_dir_all(&net_dir).unwrap();
    // 01 = ESTABLISHED (ignored), 0A = LISTEN (8010 = 1F4A, 8011 = 1F4B)
    fs::write(
        net_dir.join("tcp"),
        "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n   0: 00000000:1F4A 00000000:0000 0A 0:0 0:0 0 1000 0 1001\n   1: 00000000:1F90 00000000:0000 01 0:0 0:0 0 1000 0 1002\n",
    )
    .unwrap();
    fs::write(
        net_dir.join("tcp6"),
        "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n   0: 00000000000000000000000000000000:1F4B 00000000000000000000000000000000:0000 0A 0:0 0:0 0 1000 0 1003\n",
    )
    .unwrap();

    let p1 = dir.path().join("101/fd");
    let p2 = dir.path().join("102/fd");
    fs::create_dir_all(&p1).unwrap();
    fs::create_dir_all(&p2).unwrap();
    symlink("socket:[1001]", p1.join("3")).unwrap();
    symlink("socket:[1002]", p1.join("4")).unwrap();
    symlink("socket:[1003]", p2.join("3")).unwrap();

    let list = scan_listening(&ProcRoot(dir.path().to_path_buf()), 1000);
    let ports: Vec<u16> = list.iter().map(|l| l.port).collect();
    assert_eq!(ports, vec![8010, 8011]);
}

#[test]
fn inode_to_pid() {
    let dir = tempdir().unwrap();
    seed_proc_listener(
        dir.path(),
        555,
        1000,
        9999,
        8010,
        false,
        "php",
        "php artisan serve",
        None,
    );
    let list = scan_listening(&ProcRoot(dir.path().to_path_buf()), 1000);
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].pid, 555);
    assert_eq!(list[0].comm, "php");
}

#[test]
fn vanished_pid_is_skipped() {
    let dir = tempdir().unwrap();
    let net_dir = dir.path().join("net");
    fs::create_dir_all(&net_dir).unwrap();
    fs::write(
        net_dir.join("tcp"),
        "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n   0: 00000000:1F4A 00000000:0000 0A 0:0 0:0 0 1000 0 7777\n",
    )
    .unwrap();
    // No /proc/999 dir -> no panic, returns empty
    let list = scan_listening(&ProcRoot(dir.path().to_path_buf()), 1000);
    assert!(list.is_empty());
}

#[test]
fn dual_stack_dedup() {
    let dir = tempdir().unwrap();
    seed_proc_listener(
        dir.path(),
        200,
        1000,
        111,
        8010,
        false,
        "node",
        "node server.js",
        None,
    );
    seed_proc_listener(
        dir.path(),
        200,
        1000,
        112,
        8010,
        true,
        "node",
        "node server.js",
        None,
    );
    let list = scan_listening(&ProcRoot(dir.path().to_path_buf()), 1000);
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].port, 8010);
}

#[test]
fn session_descendant_wins_over_cwd() {
    let dir = tempdir().unwrap();
    let main_dir = dir.path().join("proj");
    let wt_dir = dir.path().join("proj-wt");
    fs::create_dir_all(&main_dir).unwrap();
    fs::create_dir_all(&wt_dir).unwrap();

    // Child pid 302 has cwd=main_dir, but its parent 301 belongs to wt_1
    seed_proc_listener(
        dir.path(),
        302,
        1000,
        501,
        8010,
        false,
        "php",
        "php artisan serve",
        Some(&main_dir),
    );
    let list = scan_listening(&ProcRoot(dir.path().to_path_buf()), 1000);

    let p_main = PlaceKey {
        project_id: "p1".into(),
        worktree_id: None,
        index: 0,
    };
    let p_wt1 = PlaceKey {
        project_id: "p1".into(),
        worktree_id: Some("w1".into()),
        index: 1,
    };
    let places = vec![
        PlaceDef {
            place: p_main.clone(),
            path: main_dir,
        },
        PlaceDef {
            place: p_wt1.clone(),
            path: wt_dir,
        },
    ];
    let mut session_pids = HashMap::new();
    session_pids.insert(301, p_wt1.clone());
    let mut parents = HashMap::new();
    parents.insert(302, 301);

    let map = attribute(
        &ProcRoot(dir.path().to_path_buf()),
        &list,
        &places,
        PortCfg::default(),
        &session_pids,
        &parents,
    );
    assert_eq!(map[&p_wt1].len(), 1);
    assert!(map[&p_main].is_empty());
}

#[test]
fn cwd_longest_prefix_by_component() {
    let dir = tempdir().unwrap();
    let root_dir = dir.path().join("repo");
    let sub_wt = root_dir.join(".worktrees/wt1");
    fs::create_dir_all(&sub_wt).unwrap();

    seed_proc_listener(
        dir.path(),
        400,
        1000,
        601,
        8010,
        false,
        "vite",
        "vite",
        Some(&sub_wt),
    );
    let list = scan_listening(&ProcRoot(dir.path().to_path_buf()), 1000);

    let p_main = PlaceKey {
        project_id: "p1".into(),
        worktree_id: None,
        index: 0,
    };
    let p_wt1 = PlaceKey {
        project_id: "p1".into(),
        worktree_id: Some("w1".into()),
        index: 1,
    };
    let places = vec![
        PlaceDef {
            place: p_main.clone(),
            path: root_dir,
        },
        PlaceDef {
            place: p_wt1.clone(),
            path: sub_wt,
        },
    ];
    let map = attribute(
        &ProcRoot(dir.path().to_path_buf()),
        &list,
        &places,
        PortCfg::default(),
        &HashMap::new(),
        &HashMap::new(),
    );
    assert_eq!(map[&p_wt1].len(), 1);
    assert!(map[&p_main].is_empty());
}

#[test]
fn out_of_block_flag() {
    let dir = tempdir().unwrap();
    let wt_dir = dir.path().join("wt1");
    fs::create_dir_all(&wt_dir).unwrap();
    // Port 8000 is outside wt1's block (8010-8019)
    seed_proc_listener(
        dir.path(),
        500,
        1000,
        701,
        8000,
        false,
        "php",
        "php",
        Some(&wt_dir),
    );
    let list = scan_listening(&ProcRoot(dir.path().to_path_buf()), 1000);

    let p_wt1 = PlaceKey {
        project_id: "p1".into(),
        worktree_id: Some("w1".into()),
        index: 1,
    };
    let places = vec![PlaceDef {
        place: p_wt1.clone(),
        path: wt_dir,
    }];
    let map = attribute(
        &ProcRoot(dir.path().to_path_buf()),
        &list,
        &places,
        PortCfg::default(),
        &HashMap::new(),
        &HashMap::new(),
    );
    assert_eq!(map[&p_wt1].len(), 1);
    assert!(!map[&p_wt1][0].in_block);
}

#[test]
fn cmdline_truncated_120() {
    let dir = tempdir().unwrap();
    let long_cmd = "a".repeat(200);
    seed_proc_listener(
        dir.path(),
        600,
        1000,
        801,
        8010,
        false,
        "cmd",
        &long_cmd,
        None,
    );
    let list = scan_listening(&ProcRoot(dir.path().to_path_buf()), 1000);
    assert_eq!(list[0].cmdline.chars().count(), 120);
}

#[test]
fn no_watchers_no_reads() {
    let reg = PortsWatcherRegistry::new();
    assert_eq!(reg.watcher_count(), 0);
    assert!(reg.watched_projects().is_empty());
}

#[test]
fn two_watchers_one_leaves_keeps_reading() {
    let reg = PortsWatcherRegistry::new();
    let w1 = reg.add_watcher("p1".into());
    let _w2 = reg.add_watcher("p1".into());
    assert_eq!(reg.watcher_count(), 2);
    reg.remove_watcher(w1);
    assert_eq!(reg.watcher_count(), 1);
    assert_eq!(reg.watched_projects(), vec!["p1".to_string()]);
}

#[test]
fn emits_only_on_change() {
    let reg = PortsWatcherRegistry::new();
    let snap = vec![PlacePortsSnapshot {
        place: PlaceKey {
            project_id: "p1".into(),
            worktree_id: None,
            index: 0,
        },
        block: Some((8000, 8009)),
        listening: Vec::new(),
    }];
    assert!(reg.diff_and_update("p1", snap.clone()).is_some());
    assert!(reg.diff_and_update("p1", snap).is_none());
}

#[test]
fn set_invalid_returns_voseo_error() {
    let err = validate(PortCfg {
        base: 500,
        size: 10,
    })
    .unwrap_err();
    assert!(err.to_string().contains("tiene que estar entre"));
}

#[tokio::test]
async fn spawned_session_receives_pas_port_env() {
    let dir = tempdir().unwrap();
    let repo = dir.path().join("proj");
    fs::create_dir_all(&repo).unwrap();
    Command::new("git")
        .args(["init", "-b", "main"])
        .current_dir(&repo)
        .output()
        .unwrap();

    let db_path = dir.path().join("pas.db");
    let store = Store::open(&db_path).unwrap();
    let mgr = Manager::with_paths(50, store, None, None);
    let base = free_port_base(10);

    let add_resp = dispatch(
        &mgr,
        Request {
            jsonrpc: "2.0".into(),
            id: 1,
            method: METHOD_PROJECT_ADD.into(),
            params: json!({ "path": repo }),
        },
    )
    .await;
    let project: ProjectInfo = serde_json::from_value(add_resp.result.unwrap()).unwrap();
    let configured = dispatch(
        &mgr,
        Request {
            jsonrpc: "2.0".into(),
            id: 2,
            method: "ports.set".into(),
            params: json!({ "project_id": project.id, "base": base, "size": 10 }),
        },
    )
    .await;
    assert!(
        configured.error.is_none(),
        "ports.set: {:?}",
        configured.error
    );

    let session = mgr
        .create(CreateParams {
            command: vec![
                "sh".into(),
                "-c".into(),
                "echo PORT=$PAS_PORT RANGE=$PAS_PORT_RANGE; sleep 1".into(),
            ],
            cwd: repo,
            title: Some("env-check".into()),
            env: Default::default(),
            cols: 80,
            rows: 24,
            project_id: Some(project.id),
            account_id: None,
            mode: Mode::Terminal,
            worktree: None,
            worktree_id: None,
            parent_id: None,
            auto_close: false,
        })
        .unwrap();

    let mut found = false;
    for _ in 0..30 {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let txt = session.read(None);
        if txt.contains(&format!("PORT={base}"))
            && txt.contains(&format!("RANGE={base}-{}", base + 9))
        {
            found = true;
            break;
        }
    }
    assert!(
        found,
        "expected PAS_PORT & PAS_PORT_RANGE in session output"
    );
    let _ = mgr.kill(&session.info().id);
}
