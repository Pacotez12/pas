#![cfg(unix)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

use pas_core::client::Client;
use serde_json::{Value, json};
use tempfile::tempdir;

const TESTBED: &str = "scripts/ssh-testbed.sh";
const REMOTE_DIR: &str = ".local/share/pas-remote/0.1.0";
const REMOTE_SOCKET: &str = "/home/tester/.local/share/pas-remote/0.1.0/pasd.sock";

struct LocalPasd {
    repo: PathBuf,
    child: Option<Child>,
    socket: PathBuf,
    cache: PathBuf,
}

impl LocalPasd {
    fn start() -> Self {
        Self::start_with_mode(false)
    }

    fn start_offline() -> Self {
        Self::start_with_mode(true)
    }

    fn start_with_mode(offline: bool) -> Self {
        let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .canonicalize()
            .expect("raíz del repositorio");
        run_status(
            &repo.join(TESTBED),
            if offline {
                &["up", "--offline"]
            } else {
                &["up"]
            },
        );

        let root = tempdir().expect("directorio local de prueba").keep();
        let home = root.join("home");
        let ssh_dir = home.join(".ssh");
        fs::create_dir_all(&ssh_dir).unwrap();
        let cache = std::env::var_os("XDG_CACHE_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|v| PathBuf::from(v).join(".cache")))
            .expect("HOME o XDG_CACHE_HOME")
            .join("pas-ssh-test");
        fs::write(
            ssh_dir.join("config"),
            format!(
                "Host *\n  IdentityFile {}\n  IdentitiesOnly yes\n  UserKnownHostsFile {}\n  StrictHostKeyChecking accept-new\n",
                cache.join("id_ed25519").display(),
                cache.join("known_hosts").display()
            ),
        )
        .unwrap();

        let target_root = target_root(&repo);
        let socket = root.join("pasd.sock");
        let runtime_dir = root.join("runtime");
        fs::create_dir_all(&runtime_dir).unwrap();
        let child = Command::new(target_root.join("debug/pasd"))
            .args([
                "--socket",
                socket.to_str().unwrap(),
                "--data-dir",
                root.join("data").to_str().unwrap(),
            ])
            .env("HOME", &home)
            .env("XDG_CONFIG_HOME", home.join(".config"))
            .env("XDG_DATA_HOME", root.join("xdg-data"))
            .env("XDG_RUNTIME_DIR", &runtime_dir)
            .env("PAS_REMOTE_BIN_DIR", target_root.join("remote"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("pasd local");
        wait_until(|| socket.exists(), "socket de pasd local");
        Self {
            repo,
            child: Some(child),
            socket,
            cache,
        }
    }

    fn verify_remote_state(&self, command: &str) {
        let output = self.ssh(command);
        assert!(
            output.status.success(),
            "verificación SSH: {}",
            text(&output)
        );
    }

    fn verify_remote_network_is_offline(&self) {
        for command in [
            "curl --fail --silent --show-error --max-time 2 https://github.com",
            "timeout 3 getent hosts github.com",
        ] {
            let output = self.ssh(command);
            assert!(
                !output.status.success(),
                "la red no está aislada: {command}"
            );
        }
    }

    fn ssh(&self, command: &str) -> Output {
        let known_hosts = format!(
            "UserKnownHostsFile={}",
            self.cache.join("known_hosts").display()
        );
        let key = self.cache.join("id_ed25519");
        Command::new("ssh")
            .args([
                "-F",
                "/dev/null",
                "-o",
                "BatchMode=yes",
                "-o",
                "StrictHostKeyChecking=accept-new",
                "-o",
                known_hosts.as_str(),
                "-o",
                "IdentitiesOnly=yes",
                "-i",
                key.to_str().unwrap(),
                "-p",
                "2222",
                "tester@127.0.0.1",
                command,
            ])
            .output()
            .expect("ssh de verificación")
    }
}

impl Drop for LocalPasd {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        run_status(&self.repo.join(TESTBED), &["down"]);
    }
}

#[tokio::test]
#[ignore = "requiere podman y se ejecuta bajo demanda contra scripts/ssh-testbed.sh"]
async fn remote_install_forward_list_terminal_pause_and_reconnect() {
    let local = LocalPasd::start();
    let mut local_client = Client::connect_socket(&local.socket)
        .await
        .expect("pasd local");
    let host: Value = local_client.call("ssh.host_add", json!({
        "name": "servidor de prueba", "hostname": "127.0.0.1", "user": "tester", "port": 2222
    })).await.unwrap();
    let host_id = host["id"].as_str().unwrap().to_string();
    local_client
        .call::<_, Value>("ssh.connect", json!({"id": host_id}))
        .await
        .unwrap();
    wait_for_local_host(&mut local_client, &host_id).await;

    local_client
        .call::<_, Value>("ssh.remote_install", json!({"id": host_id}))
        .await
        .unwrap();
    local.verify_remote_state(&format!("test -f ~/{REMOTE_DIR}/.install-complete"));
    let link: Value = local_client
        .call("ssh.remote_connect", json!({"id": host_id}))
        .await
        .unwrap();
    local.verify_remote_state(&format!("test -S {REMOTE_SOCKET}"));
    let forwarded_socket = PathBuf::from(link["socket_path"].as_str().unwrap());
    wait_until(|| forwarded_socket.exists(), "socket local del forward");

    let mut remote_client = Client::connect_socket(&forwarded_socket).await.unwrap();
    let projects: Value = remote_client.call("project.list", json!({})).await.unwrap();
    assert!(projects.is_array());
    let created: Value = remote_client
        .call(
            "session.create",
            json!({
                "command": ["/bin/sh", "-c", "sleep 120"], "cwd": "/home/tester",
                "title": "terminal remota", "cols": 80, "rows": 24, "mode": "terminal"
            }),
        )
        .await
        .unwrap();
    let session_id = created["id"].as_str().unwrap().to_string();
    let listed: Vec<Value> = remote_client.call("session.list", json!({})).await.unwrap();
    assert!(listed.iter().any(|session| session["id"] == session_id));

    run_status(Path::new("podman"), &["pause", "pas-ssh-test"]);
    std::thread::sleep(Duration::from_secs(30));
    run_status(Path::new("podman"), &["unpause", "pas-ssh-test"]);
    let relink = wait_for_remote_reconnect(&mut local_client, &host_id).await;
    let socket = PathBuf::from(relink["socket_path"].as_str().unwrap());
    wait_until(|| socket.exists(), "socket local reconectado");
    let mut reconnected = Client::connect_socket(&socket).await.unwrap();
    let after: Vec<Value> = reconnected.call("session.list", json!({})).await.unwrap();
    assert!(after.iter().any(|session| session["id"] == session_id));
}

#[tokio::test]
#[ignore = "requiere podman y se ejecuta bajo demanda contra scripts/ssh-testbed.sh"]
async fn remote_install_works_without_internet() {
    let local = LocalPasd::start_offline();
    local.verify_remote_network_is_offline();
    let mut local_client = Client::connect_socket(&local.socket)
        .await
        .expect("pasd local");
    let host: Value = local_client.call("ssh.host_add", json!({
        "name": "servidor de prueba offline", "hostname": "127.0.0.1", "user": "tester", "port": 2222
    })).await.unwrap();
    let host_id = host["id"].as_str().unwrap().to_string();
    local_client
        .call::<_, Value>("ssh.connect", json!({"id": host_id}))
        .await
        .unwrap();
    wait_for_local_host(&mut local_client, &host_id).await;
    local_client
        .call::<_, Value>("ssh.remote_install", json!({"id": host_id}))
        .await
        .unwrap();
    local.verify_remote_state(&format!("test -f ~/{REMOTE_DIR}/.install-complete"));
    local_client
        .call::<_, Value>("ssh.remote_connect", json!({"id": host_id}))
        .await
        .unwrap();
}

async fn wait_for_local_host(client: &mut Client, id: &str) {
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut last_hosts = Vec::new();
    while Instant::now() < deadline {
        let hosts: Vec<Value> = client.call("ssh.hosts", json!({})).await.unwrap();
        last_hosts = hosts.clone();
        if hosts
            .iter()
            .any(|host| host["id"] == id && host["state"]["state"].as_str() == Some("connected"))
        {
            return;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    panic!("no apareció host SSH conectado: {last_hosts:?}");
}

async fn wait_for_remote_reconnect(client: &mut Client, id: &str) -> Value {
    let deadline = Instant::now() + Duration::from_secs(90);
    let mut last_state = Value::Null;
    loop {
        assert!(
            Instant::now() < deadline,
            "no se pudo reconectar el host remoto: {last_state}"
        );
        if let Ok(hosts) = client.call::<_, Vec<Value>>("ssh.hosts", json!({})).await {
            if let Some(host) = hosts.iter().find(|host| host["id"] == id) {
                last_state = host["state"].clone();
            }
        }
        if let Ok(value) = client.call("ssh.remote_connect", json!({"id": id})).await {
            return value;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

fn target_root(repo: &Path) -> PathBuf {
    let root = std::env::var_os("CARGO_TARGET_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| repo.join("target"));
    if root.is_absolute() {
        root
    } else {
        repo.join(root)
    }
}

fn wait_until(mut predicate: impl FnMut() -> bool, label: &str) {
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        if predicate() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    panic!("no apareció {label}");
}

fn run_status(program: &Path, args: &[&str]) {
    let output = Command::new(program)
        .args(args)
        .output()
        .expect("ejecutar comando");
    assert!(
        output.status.success(),
        "{}: {}",
        program.display(),
        text(&output)
    );
}

fn text(output: &Output) -> String {
    format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    )
}
