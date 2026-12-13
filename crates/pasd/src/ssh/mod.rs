pub mod askpass;
pub mod hosts;
pub mod master;
pub mod remote_agents;
pub mod remote_install;
pub mod remote_link;
pub mod terminal;
pub mod tunnels;
pub mod upload;

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use pas_core::protocol::{
    ERR_INVALID_PARAMS, EVENT_SSH_PROMPT, EVENT_SSH_STATE, EVENT_SSH_TUNNELS, Notification,
    RpcError, SshHostAddParams, SshHostState, SshHostUpdateParams, SshHostView, SshStateEvent,
    SshTunnelAddParams, SshTunnelConfig, SshTunnelState, SshTunnelView,
};
use serde_json::json;
use tokio::process::Command as TokioCommand;
use tokio::sync::{Notify, broadcast};
use tokio::task::JoinHandle;

use crate::proctree;
use crate::store::{Store, StoredSshHost};

use self::askpass::{AskpassContext, AskpassReply, PromptBroker};
use self::master::{
    AttemptOutcome, SshRuntimeEnv, default_runtime_ssh_dir, exit_master, known_hosts_target,
    run_pre_connect_command, run_ssh_keygen_remove, socket_path_for_host, start_master_attempt,
};

#[derive(Debug, thiserror::Error)]
pub enum SshError {
    #[error("No pude leer la configuración SSH de {alias}: {detail}")]
    ConfigResolve { alias: String, detail: String },

    #[error("No encontré ese host SSH. Actualizá la lista y volvé a intentar.")]
    HostNotFound,

    #[error("Host SSH inválido: {0}")]
    InvalidHost(String),

    #[error(
        "El comando de antes de conectar falló (código {code}): {last_line}. Revisalo en los ajustes del host."
    )]
    PreConnectFailed { code: i32, last_line: String },

    #[error("El comando de antes de conectar superó los 60 s. Revisalo en los ajustes del host.")]
    PreConnectTimeout,

    #[error("{host} necesita una contraseña. Abrí pas para escribirla.")]
    NoGuiForAskpass { host: String },

    #[error("El puerto local {port} ya está en uso. Elegí otro.")]
    BusyLocalPort { port: u16 },

    #[error("No se pueden subir symlinks en esta etapa. Elegí el archivo real.")]
    SymlinkRejected,

    #[error("No se pueden subir carpetas en esta etapa. Elegí un archivo.")]
    DirectoryRejected,

    #[error("El archivo cambió mientras se leía. Volvé a intentar cuando no se esté modificando.")]
    FileChangedWhileReading,

    #[error("La subida quedó incompleta (esperado {expected} bytes, remoto {actual} bytes).")]
    UploadSizeMismatch { expected: u64, actual: u64 },

    #[error("Para abrirlo en VS Code, agregá este host a tu ~/.ssh/config.")]
    VscodeManualHostNeedsAlias,

    #[error("No encontré el túnel solicitado.")]
    TunnelNotFound,

    #[error("El host no está conectado. Conectalo primero.")]
    NotConnected,

    #[error("{0}")]
    Other(String),
}

pub fn ssh_error_to_rpc(err: SshError) -> RpcError {
    RpcError {
        code: ERR_INVALID_PARAMS,
        message: err.to_string(),
    }
}

struct HostRuntime {
    state: SshHostState,
    master_pid: Option<u32>,
    socket_path: Option<PathBuf>,
    generation: u64,
    task: Option<JoinHandle<()>>,
    disconnect_signal: Option<Arc<Notify>>,
    tunnel_states: HashMap<String, SshTunnelState>,
    terminal_session_ids: Vec<String>,
    pre_connect_log: Vec<String>,
    remote_forward: Option<tokio::process::Child>,
}

impl Default for HostRuntime {
    fn default() -> Self {
        Self {
            state: SshHostState::Disconnected,
            master_pid: None,
            socket_path: None,
            generation: 0,
            task: None,
            disconnect_signal: None,
            tunnel_states: HashMap::new(),
            terminal_session_ids: Vec::new(),
            pre_connect_log: Vec::new(),
            remote_forward: None,
        }
    }
}

pub struct SshManager {
    store: Arc<Store>,
    events_tx: broadcast::Sender<Notification>,
    env: RwLock<SshRuntimeEnv>,
    runtimes: Mutex<HashMap<String, HostRuntime>>,
    broker: Arc<PromptBroker>,
}

impl SshManager {
    pub fn new(store: Arc<Store>, events_tx: broadcast::Sender<Notification>) -> Arc<Self> {
        Self::with_events_and_env(store, events_tx, SshRuntimeEnv::default())
    }

    pub fn with_env(store: Arc<Store>, env: SshRuntimeEnv) -> Arc<Self> {
        let (events_tx, _) = broadcast::channel(256);
        Self::with_events_and_env(store, events_tx, env)
    }

    pub fn with_events_and_env(
        store: Arc<Store>,
        events_tx: broadcast::Sender<Notification>,
        env: SshRuntimeEnv,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            events_tx,
            env: RwLock::new(env),
            runtimes: Mutex::new(HashMap::new()),
            broker: Arc::new(PromptBroker::new()),
        })
    }

    pub fn env(&self) -> SshRuntimeEnv {
        self.env.read().expect("env lock poisoned").clone()
    }

    pub fn set_pas_socket_path(&self, path: Option<PathBuf>) {
        self.env.write().expect("env lock poisoned").pas_socket_path = path;
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<Notification> {
        self.events_tx.subscribe()
    }

    pub fn has_gui(&self) -> bool {
        self.events_tx.receiver_count() > 0
    }

    fn emit(&self, method: &str, params: serde_json::Value) {
        let _ = self.events_tx.send(Notification::new(method, params));
    }

    fn emit_state(&self, host_id: &str, state: &SshHostState) {
        self.emit(
            EVENT_SSH_STATE,
            json!(SshStateEvent {
                id: host_id.to_string(),
                state: state.clone(),
            }),
        );
    }

    /// Cambia el estado solo si el ciclo de conexión `generation` sigue vigente.
    /// Un ciclo viejo (el usuario desconectó o reconectó) no puede pisar el estado.
    fn set_state_if_current(&self, generation: u64, host_id: &str, state: SshHostState) -> bool {
        {
            let mut map = self.runtimes.lock().expect("runtimes lock poisoned");
            let rt = map.entry(host_id.to_string()).or_default();
            if rt.generation != generation {
                return false;
            }
            rt.state = state.clone();
        }
        self.emit_state(host_id, &state);
        true
    }

    fn set_state(&self, host_id: &str, state: SshHostState) {
        {
            let mut map = self.runtimes.lock().expect("runtimes lock poisoned");
            let rt = map.entry(host_id.to_string()).or_default();
            rt.state = state.clone();
        }
        self.emit_state(host_id, &state);
    }

    pub fn master_pid(&self, host_id: &str) -> Option<u32> {
        self.runtimes
            .lock()
            .expect("runtimes lock poisoned")
            .get(host_id)
            .and_then(|rt| rt.master_pid)
    }

    pub fn master_socket(&self, host_id: &str) -> Option<PathBuf> {
        self.runtimes
            .lock()
            .expect("runtimes lock poisoned")
            .get(host_id)
            .and_then(|rt| rt.socket_path.clone())
    }

    pub fn get_connected_target(
        &self,
        host_id: &str,
    ) -> Result<(StoredSshHost, PathBuf, SshRuntimeEnv), SshError> {
        let host = self
            .store
            .ssh_host_get(host_id)
            .map_err(|_| SshError::HostNotFound)?;
        let sock = {
            let map = self.runtimes.lock().expect("runtimes lock poisoned");
            let rt = map.get(host_id).ok_or(SshError::NotConnected)?;
            if !matches!(rt.state, SshHostState::Connected) {
                return Err(SshError::NotConnected);
            }
            rt.socket_path.clone().ok_or(SshError::NotConnected)?
        };
        Ok((host, sock, self.env()))
    }

    pub async fn remote_probe(
        &self,
        host_id: &str,
    ) -> Result<remote_install::RemoteProbeResult, SshError> {
        let (host, socket, env) = self.get_connected_target(host_id)?;
        let binary_size_bytes = remote_agents::local_remote_binary("pasd")
            .ok()
            .and_then(|p| fs::metadata(p).ok().map(|m| m.len()))
            .and_then(|pasd_len| {
                remote_agents::local_remote_binary("pas")
                    .ok()
                    .and_then(|p| fs::metadata(p).ok().map(|m| pasd_len + m.len()))
            });
        tokio::task::block_in_place(|| {
            let mut executor = remote_install::SshRemoteInstallExecutor::new(&host, &socket, &env);
            remote_install::probe_with_executor(
                &mut executor,
                remote_agents::REMOTE_VERSION,
                binary_size_bytes,
            )
        })
    }

    pub async fn remote_install(&self, host_id: &str) -> Result<(), SshError> {
        let (host, socket, env) = self.get_connected_target(host_id)?;
        let pasd = remote_agents::local_remote_binary("pasd")?;
        let pas = remote_agents::local_remote_binary("pas")?;
        tokio::task::block_in_place(|| {
            let mut executor = remote_install::SshRemoteInstallExecutor::new(&host, &socket, &env);
            remote_install::install_with_executor(
                &mut executor,
                remote_agents::REMOTE_VERSION,
                &pasd,
                &pas,
            )
        })?;
        // Stop any older remote pasd instance so the next connect uses the new version cleanly.
        let stop_old = format!(
            "for p in $(pgrep -f \"$HOME/.local/share/pas-remote/.*/pasd\" 2>/dev/null || true); do args=$(tr '\\0' ' ' < \"/proc/$p/cmdline\" 2>/dev/null || true); case \"$args\" in *\"pas-remote/{}/pasd\"*) ;; *) kill \"$p\" 2>/dev/null || true ;; esac; done",
            remote_agents::REMOTE_VERSION
        );
        let _ = run_control_command(&host, &socket, &env, stop_old).await;
        Ok(())
    }

    pub async fn remote_connect(self: &Arc<Self>, host_id: &str) -> Result<PathBuf, SshError> {
        let _ = self.connect(host_id, true)?;
        let deadline = Instant::now() + Duration::from_secs(90);
        let (host, master_socket, env) = loop {
            if let Ok(target) = self.get_connected_target(host_id) {
                break target;
            }
            if Instant::now() >= deadline {
                return Err(SshError::NotConnected);
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        };
        let home = remote_home(&host, &master_socket, &env).await?;
        let plan = remote_agents::build_remote_connection_plan(
            host_id,
            remote_agents::REMOTE_VERSION,
            &env.runtime_dir
                .clone()
                .unwrap_or(default_runtime_ssh_dir()?),
            &home,
        )?;
        let start = remote_link::build_remote_start_command(&plan.version_dir, &plan.remote_socket);
        run_control_command(&host, &master_socket, &env, start).await?;
        wait_remote_socket(&host, &master_socket, &env, &plan.remote_socket).await?;

        if let Some(parent) = plan.local_socket.parent() {
            master::ensure_runtime_dir_0700(parent)?;
        }
        let previous_forward = {
            let mut map = self.runtimes.lock().expect("runtimes lock poisoned");
            map.entry(host_id.to_string())
                .or_default()
                .remote_forward
                .take()
        };
        if let Some(mut previous_forward) = previous_forward {
            let _ = previous_forward.kill().await;
        }
        let _ = fs::remove_file(&plan.local_socket);
        let args = remote_link::build_socket_forward_args(
            &host,
            &master_socket,
            &plan.local_socket,
            &plan.remote_socket,
            &env,
        );
        let child = TokioCommand::new("ssh")
            .args(args)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| SshError::Other(format!("No pude abrir el forward remoto: {e}")))?;
        wait_for_local_socket(&plan.local_socket).await?;
        let mut map = self.runtimes.lock().expect("runtimes lock poisoned");
        map.entry(host_id.to_string()).or_default().remote_forward = Some(child);
        Ok(plan.local_socket)
    }

    pub fn register_terminal_session(&self, host_id: &str, session_id: &str) {
        let mut map = self.runtimes.lock().expect("runtimes lock poisoned");
        let rt = map.entry(host_id.to_string()).or_default();
        if !rt.terminal_session_ids.iter().any(|s| s == session_id) {
            rt.terminal_session_ids.push(session_id.to_string());
        }
    }

    pub fn unregister_terminal_session(&self, host_id: &str, session_id: &str) {
        let mut map = self.runtimes.lock().expect("runtimes lock poisoned");
        if let Some(rt) = map.get_mut(host_id) {
            rt.terminal_session_ids.retain(|s| s != session_id);
        }
    }

    pub fn is_host_disconnected(&self, host_id: &str) -> bool {
        let map = self.runtimes.lock().expect("runtimes lock poisoned");
        map.get(host_id)
            .is_none_or(|rt| !matches!(rt.state, SshHostState::Connected))
    }

    pub fn tunnel_add(&self, params: SshTunnelAddParams) -> Result<SshTunnelView, SshError> {
        tunnels::validate_tunnel_config(
            params.local_port,
            &params.remote_host,
            params.remote_port,
        )?;
        let mut host = self
            .store
            .ssh_host_get(&params.host_id)
            .map_err(|_| SshError::HostNotFound)?;

        if host
            .tunnels
            .iter()
            .any(|t| t.local_port == params.local_port)
        {
            return Err(SshError::BusyLocalPort {
                port: params.local_port,
            });
        }

        let mut bytes = [0u8; 4];
        getrandom::fill(&mut bytes).expect("falló getrandom");
        let tunnel_id = format!(
            "tun_{:02x}{:02x}{:02x}{:02x}",
            bytes[0], bytes[1], bytes[2], bytes[3]
        );
        let cfg = SshTunnelConfig {
            id: tunnel_id.clone(),
            local_port: params.local_port,
            remote_host: params.remote_host.trim().to_string(),
            remote_port: params.remote_port,
            is_web: params.is_web,
            enabled: params.enabled,
        };
        host.tunnels.push(cfg.clone());
        self.store
            .ssh_host_set_tunnels(&host.id, &host.tunnels)
            .map_err(|e| SshError::Other(e.to_string()))?;

        let mut t_state = SshTunnelState::Stopped;
        if params.enabled
            && let Ok((h, sock, env)) = self.get_connected_target(&host.id)
        {
            match tunnels::forward_tunnel(&h, &sock, &env, &cfg) {
                Ok(()) => t_state = SshTunnelState::Active,
                Err(err) => {
                    t_state = SshTunnelState::Error {
                        message: err.to_string(),
                    };
                }
            }
        }

        {
            let mut map = self.runtimes.lock().expect("runtimes lock poisoned");
            map.entry(host.id.clone())
                .or_default()
                .tunnel_states
                .insert(tunnel_id.clone(), t_state.clone());
        }
        self.emit(EVENT_SSH_TUNNELS, json!({ "host_id": host.id }));

        Ok(SshTunnelView {
            id: cfg.id.clone(),
            local_port: cfg.local_port,
            remote_host: cfg.remote_host.clone(),
            remote_port: cfg.remote_port,
            is_web: cfg.is_web,
            enabled: cfg.enabled,
            state: t_state,
            open_url: tunnels::open_url_for_tunnel(&cfg),
        })
    }

    pub fn tunnel_remove(&self, host_id: &str, tunnel_id: &str) -> Result<(), SshError> {
        let mut host = self
            .store
            .ssh_host_get(host_id)
            .map_err(|_| SshError::HostNotFound)?;
        let Some(pos) = host.tunnels.iter().position(|t| t.id == tunnel_id) else {
            return Err(SshError::TunnelNotFound);
        };
        let removed = host.tunnels.remove(pos);
        if let Ok((h, sock, env)) = self.get_connected_target(host_id) {
            let _ = tunnels::cancel_tunnel(&h, &sock, &env, &removed);
        }
        self.store
            .ssh_host_set_tunnels(host_id, &host.tunnels)
            .map_err(|e| SshError::Other(e.to_string()))?;
        {
            let mut map = self.runtimes.lock().expect("runtimes lock poisoned");
            if let Some(rt) = map.get_mut(host_id) {
                rt.tunnel_states.remove(tunnel_id);
            }
        }
        self.emit(EVENT_SSH_TUNNELS, json!({ "host_id": host_id }));
        Ok(())
    }

    pub fn tunnel_start(&self, host_id: &str, tunnel_id: &str) -> Result<SshTunnelView, SshError> {
        let mut host = self
            .store
            .ssh_host_get(host_id)
            .map_err(|_| SshError::HostNotFound)?;
        let Some(tun) = host.tunnels.iter_mut().find(|t| t.id == tunnel_id) else {
            return Err(SshError::TunnelNotFound);
        };
        tun.enabled = true;
        let cfg = tun.clone();
        self.store
            .ssh_host_set_tunnels(host_id, &host.tunnels)
            .map_err(|e| SshError::Other(e.to_string()))?;

        let (h, sock, env) = self.get_connected_target(host_id)?;
        let res = tunnels::forward_tunnel(&h, &sock, &env, &cfg);
        let t_state = match &res {
            Ok(()) => SshTunnelState::Active,
            Err(err) => SshTunnelState::Error {
                message: err.to_string(),
            },
        };
        {
            let mut map = self.runtimes.lock().expect("runtimes lock poisoned");
            map.entry(host_id.to_string())
                .or_default()
                .tunnel_states
                .insert(tunnel_id.to_string(), t_state.clone());
        }
        self.emit(EVENT_SSH_TUNNELS, json!({ "host_id": host_id }));
        res?;

        Ok(SshTunnelView {
            id: cfg.id.clone(),
            local_port: cfg.local_port,
            remote_host: cfg.remote_host.clone(),
            remote_port: cfg.remote_port,
            is_web: cfg.is_web,
            enabled: cfg.enabled,
            state: t_state,
            open_url: tunnels::open_url_for_tunnel(&cfg),
        })
    }

    pub fn tunnel_stop(&self, host_id: &str, tunnel_id: &str) -> Result<SshTunnelView, SshError> {
        let mut host = self
            .store
            .ssh_host_get(host_id)
            .map_err(|_| SshError::HostNotFound)?;
        let Some(tun) = host.tunnels.iter_mut().find(|t| t.id == tunnel_id) else {
            return Err(SshError::TunnelNotFound);
        };
        tun.enabled = false;
        let cfg = tun.clone();
        self.store
            .ssh_host_set_tunnels(host_id, &host.tunnels)
            .map_err(|e| SshError::Other(e.to_string()))?;

        if let Ok((h, sock, env)) = self.get_connected_target(host_id) {
            let _ = tunnels::cancel_tunnel(&h, &sock, &env, &cfg);
        }
        let t_state = SshTunnelState::Stopped;
        {
            let mut map = self.runtimes.lock().expect("runtimes lock poisoned");
            map.entry(host_id.to_string())
                .or_default()
                .tunnel_states
                .insert(tunnel_id.to_string(), t_state.clone());
        }
        self.emit(EVENT_SSH_TUNNELS, json!({ "host_id": host_id }));

        Ok(SshTunnelView {
            id: cfg.id.clone(),
            local_port: cfg.local_port,
            remote_host: cfg.remote_host.clone(),
            remote_port: cfg.remote_port,
            is_web: cfg.is_web,
            enabled: cfg.enabled,
            state: t_state,
            open_url: tunnels::open_url_for_tunnel(&cfg),
        })
    }

    pub fn tunnel_open_url(&self, host_id: &str, tunnel_id: &str) -> Result<String, SshError> {
        let host = self
            .store
            .ssh_host_get(host_id)
            .map_err(|_| SshError::HostNotFound)?;
        let tun = host
            .tunnels
            .iter()
            .find(|t| t.id == tunnel_id)
            .ok_or(SshError::TunnelNotFound)?;
        tunnels::open_url_for_tunnel(tun)
            .ok_or_else(|| SshError::Other("Este túnel no corresponde a un puerto web.".into()))
    }

    pub async fn upload(
        &self,
        host_or_id: &str,
        local_path: &Path,
        remote_dir: &str,
    ) -> Result<upload::UploadResult, SshError> {
        let host = self.find_host(host_or_id)?;
        let (h, sock, env) = self.get_connected_target(&host.id)?;
        upload::upload_file(&h, &sock, &env, local_path, remote_dir).await
    }

    pub fn list_views(&self) -> Result<Vec<SshHostView>, SshError> {
        let rows = self
            .store
            .ssh_hosts_list()
            .map_err(|e| SshError::Other(e.to_string()))?;
        let map = self.runtimes.lock().expect("runtimes lock poisoned");
        Ok(rows
            .into_iter()
            .map(|row| {
                let id = row.id.clone();
                build_host_view(row, map.get(&id))
            })
            .collect())
    }

    pub fn get_view(&self, id: &str) -> Result<SshHostView, SshError> {
        let row = self
            .store
            .ssh_host_get(id)
            .map_err(|_| SshError::HostNotFound)?;
        let map = self.runtimes.lock().expect("runtimes lock poisoned");
        Ok(build_host_view(row, map.get(id)))
    }

    pub fn find_host(&self, host_or_id: &str) -> Result<StoredSshHost, SshError> {
        self.store
            .ssh_host_find(host_or_id)
            .map_err(|_| SshError::HostNotFound)
    }

    pub fn host_add(&self, params: SshHostAddParams) -> Result<SshHostView, SshError> {
        let row = self
            .store
            .ssh_host_add_manual(
                params.name.as_deref(),
                &params.hostname,
                &params.user,
                params.port,
                params.pre_connect.as_deref(),
            )
            .map_err(|e| SshError::InvalidHost(e.to_string()))?;
        let id = row.id.clone();
        let map = self.runtimes.lock().expect("runtimes lock poisoned");
        Ok(build_host_view(row, map.get(&id)))
    }

    pub fn host_update(&self, params: SshHostUpdateParams) -> Result<SshHostView, SshError> {
        let row = self.store.ssh_host_update(&params).map_err(|e| match e {
            crate::store::StoreError::SshHostNotFound => SshError::HostNotFound,
            other => SshError::InvalidHost(other.to_string()),
        })?;
        let id = row.id.clone();
        let map = self.runtimes.lock().expect("runtimes lock poisoned");
        Ok(build_host_view(row, map.get(&id)))
    }

    pub async fn host_remove(&self, id: &str) -> Result<(), SshError> {
        let _ = self.disconnect(id).await;
        self.store.ssh_host_remove(id).map_err(|e| match e {
            crate::store::StoreError::SshHostNotFound => SshError::HostNotFound,
            other => SshError::Other(other.to_string()),
        })?;
        self.runtimes
            .lock()
            .expect("runtimes lock poisoned")
            .remove(id);
        Ok(())
    }

    pub fn refresh(&self, config_path: Option<&Path>) -> Result<Vec<SshHostView>, SshError> {
        let env_cfg = self.env().ssh_config_path;
        let cfg = config_path.or(env_cfg.as_deref());
        let rows = hosts::refresh_hosts_from_config(&self.store, cfg)?;
        let map = self.runtimes.lock().expect("runtimes lock poisoned");
        Ok(rows
            .into_iter()
            .map(|row| {
                let id = row.id.clone();
                build_host_view(row, map.get(&id))
            })
            .collect())
    }

    pub fn answer_prompt(
        &self,
        request_id: &str,
        text: Option<String>,
        cancel: bool,
    ) -> Result<(), SshError> {
        self.broker.answer(request_id, text, cancel)
    }

    pub async fn handle_askpass(
        &self,
        token: &str,
        prompt: &str,
        has_gui: bool,
    ) -> Result<Option<String>, SshError> {
        let ctx = self
            .broker
            .resolve_token(token)
            .ok_or_else(|| SshError::Other("Sesión askpass desconocida o expirada.".into()))?;
        let events_tx = self.events_tx.clone();
        let rx = self.broker.request(
            &ctx.host_id,
            &ctx.host_name,
            &ctx.attempt_id,
            prompt,
            has_gui,
            move |ev| {
                let _ = events_tx.send(Notification::new(EVENT_SSH_PROMPT, json!(ev)));
            },
        )?;
        match rx.await {
            Ok(AskpassReply::Answer(ans)) => Ok(Some(ans)),
            Ok(AskpassReply::Cancelled) | Err(_) => Ok(None),
        }
    }

    pub fn connect(self: &Arc<Self>, id: &str, _has_gui: bool) -> Result<SshHostView, SshError> {
        let host = self
            .store
            .ssh_host_get(id)
            .map_err(|_| SshError::HostNotFound)?;
        let env = self.env();
        let runtime_dir = match env.runtime_dir.clone() {
            Some(d) => d,
            None => default_runtime_ssh_dir()?,
        };
        let socket_path = socket_path_for_host(&runtime_dir, &host.id)?;

        let disconnect_signal = Arc::new(Notify::new());
        let generation;
        {
            let mut map = self.runtimes.lock().expect("runtimes lock poisoned");
            let rt = map.entry(host.id.clone()).or_default();
            if let Some(prev) = rt.task.take() {
                prev.abort();
            }
            if let Some(prev_sig) = rt.disconnect_signal.take() {
                prev_sig.notify_one();
            }
            rt.generation += 1;
            generation = rt.generation;
            rt.state = SshHostState::Connecting;
            rt.socket_path = Some(socket_path.clone());
            rt.disconnect_signal = Some(Arc::clone(&disconnect_signal));
        }

        self.emit_state(&host.id, &SshHostState::Connecting);

        let mgr = Arc::clone(self);
        let host_id = host.id.clone();
        let handle = tokio::spawn(async move {
            mgr.run_connection_loop(host_id, socket_path, env, generation, disconnect_signal)
                .await;
        });

        {
            let mut map = self.runtimes.lock().expect("runtimes lock poisoned");
            if let Some(rt) = map.get_mut(&host.id)
                && rt.generation == generation
            {
                rt.task = Some(handle);
            } else {
                handle.abort();
            }
        }

        self.get_view(&host.id)
    }

    #[cfg(test)]
    pub async fn connect_and_wait_initial(self: &Arc<Self>, id: &str) {
        let _ = self.connect(id, true);
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if let Ok(view) = self.get_view(id)
                && !matches!(view.state, SshHostState::Connecting)
            {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    async fn run_connection_loop(
        self: Arc<Self>,
        host_id: String,
        socket_path: PathBuf,
        env: SshRuntimeEnv,
        generation: u64,
        disconnect_signal: Arc<Notify>,
    ) {
        let mut ladder_attempt: usize = 0;

        loop {
            if !self.is_generation_active(&host_id, generation) {
                return;
            }
            let Ok(host) = self.store.ssh_host_get(&host_id) else {
                return;
            };

            if let Some(ref pre_cmd) = host.pre_connect {
                let pre_fut = run_pre_connect_command(pre_cmd, env.pre_connect_timeout);
                let res = tokio::select! {
                    r = pre_fut => r,
                    _ = disconnect_signal.notified() => return,
                };
                match res {
                    Ok(lines) => {
                        let mut map = self.runtimes.lock().expect("runtimes lock poisoned");
                        if let Some(rt) = map.get_mut(&host_id) {
                            rt.pre_connect_log = lines;
                        }
                    }
                    Err(err) => {
                        self.set_state_if_current(
                            generation,
                            &host_id,
                            SshHostState::Error {
                                message: err.to_string(),
                            },
                        );
                        return;
                    }
                }
            }

            let attempt_id = format!("{host_id}-{generation}-{ladder_attempt}");
            self.broker.begin_attempt(&attempt_id);
            let token = self.broker.register_token(AskpassContext {
                host_id: host.id.clone(),
                host_name: host.name.clone(),
                attempt_id: attempt_id.clone(),
            });

            let broker_c = Arc::clone(&self.broker);
            let att_c = attempt_id.clone();
            let check_cancelled = move || broker_c.was_cancelled(&att_c);
            let broker_g = Arc::clone(&self.broker);
            let att_g = attempt_id.clone();
            let check_no_gui = move || broker_g.was_no_gui(&att_g);

            let outcome = tokio::select! {
                out = start_master_attempt(
                    &host,
                    &socket_path,
                    &env,
                    Some(&token),
                    &check_cancelled,
                    &check_no_gui,
                ) => out,
                _ = disconnect_signal.notified() => {
                    self.broker.unregister_token(&token);
                    self.broker.end_attempt(&attempt_id);
                    exit_master(&host, &socket_path, &env);
                    let _ = fs::remove_file(&socket_path);
                    return;
                }
            };

            match outcome {
                AttemptOutcome::Connected {
                    pid,
                    mut child,
                    stderr_task,
                } => {
                    let stale_generation = {
                        let mut map = self.runtimes.lock().expect("runtimes lock poisoned");
                        if let Some(rt) = map.get_mut(&host_id) {
                            if rt.generation != generation {
                                true
                            } else {
                                rt.master_pid = pid;
                                rt.socket_path = Some(socket_path.clone());
                                rt.state = SshHostState::Connected;
                                false
                            }
                        } else {
                            true
                        }
                    };
                    if stale_generation {
                        if let Some(p) = pid {
                            proctree::kill_tree(p, Duration::from_millis(500)).await;
                        }
                        let _ = child.wait().await;
                        self.broker.unregister_token(&token);
                        self.broker.end_attempt(&attempt_id);
                        return;
                    }
                    self.emit_state(&host_id, &SshHostState::Connected);
                    let connected_at = Instant::now();

                    // Restore active tunnels on connect/reconnect
                    self.restore_tunnels_for_host(&host_id, &socket_path, &env)
                        .await;

                    tokio::select! {
                        _ = child.wait() => {
                            let _ = stderr_task.await;
                        }
                        _ = disconnect_signal.notified() => {
                            exit_master(&host, &socket_path, &env);
                            if let Some(p) = pid {
                                proctree::kill_tree(p, Duration::from_millis(500)).await;
                            }
                            let _ = child.wait().await;
                            let _ = stderr_task.await;
                            self.broker.unregister_token(&token);
                            self.broker.end_attempt(&attempt_id);
                            let _ = fs::remove_file(&socket_path);
                            return;
                        }
                    }

                    if let Some(p) = pid {
                        proctree::kill_tree(p, Duration::from_millis(500)).await;
                    }
                    let _ = fs::remove_file(&socket_path);
                    self.broker.unregister_token(&token);
                    self.broker.end_attempt(&attempt_id);

                    if !self.is_generation_active(&host_id, generation) {
                        return;
                    }

                    {
                        let mut map = self.runtimes.lock().expect("runtimes lock poisoned");
                        if let Some(rt) = map.get_mut(&host_id) {
                            rt.master_pid = None;
                            for state in rt.tunnel_states.values_mut() {
                                *state = SshTunnelState::Stopped;
                            }
                        }
                    }
                    self.emit(EVENT_SSH_TUNNELS, json!({ "host_id": host_id }));

                    if connected_at.elapsed() >= env.stable_reset_duration {
                        ladder_attempt = 0;
                    }
                }
                AttemptOutcome::Failed {
                    state,
                    retryable,
                    host_key_changed_stderr,
                } => {
                    self.broker.unregister_token(&token);

                    if let Some(ref changed_stderr) = host_key_changed_stderr {
                        let events_tx = self.events_tx.clone();
                        let rx_res = self.broker.request_host_key_changed(
                            &host.id,
                            &host.name,
                            &attempt_id,
                            changed_stderr,
                            self.has_gui(),
                            move |ev| {
                                let _ =
                                    events_tx.send(Notification::new(EVENT_SSH_PROMPT, json!(ev)));
                            },
                        );
                        let confirmed = match rx_res {
                            Ok(rx) => {
                                tokio::select! {
                                    r = rx => matches!(r, Ok(AskpassReply::Answer(_))),
                                    _ = disconnect_signal.notified() => {
                                        self.broker.end_attempt(&attempt_id);
                                        return;
                                    }
                                }
                            }
                            Err(_) => false,
                        };
                        self.broker.end_attempt(&attempt_id);
                        if confirmed {
                            if let Some(target) = known_hosts_target(&host, changed_stderr)
                                && let Err(err) =
                                    run_ssh_keygen_remove(&target, env.known_hosts_path.as_deref())
                            {
                                self.set_state_if_current(
                                    generation,
                                    &host_id,
                                    SshHostState::Error {
                                        message: err.to_string(),
                                    },
                                );
                                return;
                            }
                            continue;
                        } else {
                            self.set_state_if_current(
                                generation,
                                &host_id,
                                SshHostState::Error {
                                    message: "La clave del host cambió. Conexión cancelada.".into(),
                                },
                            );
                            return;
                        }
                    }

                    self.broker.end_attempt(&attempt_id);

                    if !retryable {
                        self.set_state_if_current(generation, &host_id, state);
                        return;
                    }
                }
            }

            if ladder_attempt >= env.reconnect_delays.len() {
                self.set_state_if_current(
                    generation,
                    &host_id,
                    SshHostState::ReconnectFailed {
                        message: "No se pudo reconectar después de 10 intentos.".into(),
                    },
                );
                return;
            }

            let delay_secs = env.reconnect_delays[ladder_attempt];
            ladder_attempt += 1;
            if !self.set_state_if_current(
                generation,
                &host_id,
                SshHostState::Reconnecting {
                    attempt: ladder_attempt as u32,
                    retry_in_secs: delay_secs,
                },
            ) {
                return;
            }

            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(delay_secs)) => {}
                _ = disconnect_signal.notified() => return,
            }
        }
    }

    fn is_generation_active(&self, host_id: &str, generation: u64) -> bool {
        self.runtimes
            .lock()
            .expect("runtimes lock poisoned")
            .get(host_id)
            .is_some_and(|rt| rt.generation == generation)
    }

    pub async fn disconnect(&self, id: &str) -> Result<SshHostView, SshError> {
        let host = self
            .store
            .ssh_host_get(id)
            .map_err(|_| SshError::HostNotFound)?;
        let env = self.env();

        let (task, sig, pid, socket_path, mut remote_forward) = {
            let mut map = self.runtimes.lock().expect("runtimes lock poisoned");
            let rt = map.entry(id.to_string()).or_default();
            rt.generation += 1;
            rt.state = SshHostState::Disconnected;
            for st in rt.tunnel_states.values_mut() {
                *st = SshTunnelState::Stopped;
            }
            (
                rt.task.take(),
                rt.disconnect_signal.take(),
                rt.master_pid.take(),
                rt.socket_path.take(),
                rt.remote_forward.take(),
            )
        };

        if let Some(s) = sig {
            // notify_one deja el aviso guardado si el ciclo está en medio de un intento.
            s.notify_one();
        }
        if let Some(ref sock) = socket_path {
            exit_master(&host, sock, &env);
        }
        if let Some(p) = pid {
            proctree::kill_tree(p, Duration::from_millis(500)).await;
        }
        if let Some(h) = task {
            let _ = tokio::time::timeout(Duration::from_secs(2), h).await;
        }
        if let Some(child) = remote_forward.as_mut() {
            let _ = child.kill().await;
        }
        if let Some(ref sock) = socket_path {
            let _ = fs::remove_file(sock);
        }

        self.emit_state(id, &SshHostState::Disconnected);
        self.get_view(id)
    }

    pub async fn disconnect_all(&self) {
        let ids: Vec<String> = {
            self.runtimes
                .lock()
                .expect("runtimes lock poisoned")
                .keys()
                .cloned()
                .collect()
        };
        for id in ids {
            let _ = self.disconnect(&id).await;
        }
    }

    async fn restore_tunnels_for_host(
        &self,
        host_id: &str,
        socket_path: &Path,
        env: &SshRuntimeEnv,
    ) {
        let Ok(host) = self.store.ssh_host_get(host_id) else {
            return;
        };
        if host.tunnels.is_empty() {
            return;
        }
        let mut new_states = HashMap::new();
        for tun in &host.tunnels {
            if tun.enabled {
                let st = match tunnels::forward_tunnel(&host, socket_path, env, tun) {
                    Ok(()) => SshTunnelState::Active,
                    Err(err) => SshTunnelState::Error {
                        message: err.to_string(),
                    },
                };
                new_states.insert(tun.id.clone(), st);
            } else {
                new_states.insert(tun.id.clone(), SshTunnelState::Stopped);
            }
        }
        {
            let mut map = self.runtimes.lock().expect("runtimes lock poisoned");
            if let Some(rt) = map.get_mut(host_id) {
                rt.tunnel_states = new_states;
            }
        }
        self.emit(EVENT_SSH_TUNNELS, json!({ "host_id": host_id }));
    }
}

async fn run_control_command(
    host: &StoredSshHost,
    master_socket: &Path,
    env: &SshRuntimeEnv,
    command: String,
) -> Result<std::process::Output, SshError> {
    let mut args = master::build_control_args(host, master_socket, env, &[]);
    args.push(command);
    TokioCommand::new("ssh")
        .args(args)
        .stdin(std::process::Stdio::null())
        .output()
        .await
        .map_err(|e| SshError::Other(format!("No pude ejecutar el comando remoto: {e}")))
}

async fn remote_home(
    host: &StoredSshHost,
    master_socket: &Path,
    env: &SshRuntimeEnv,
) -> Result<PathBuf, SshError> {
    let output = run_control_command(
        host,
        master_socket,
        env,
        remote_link::build_remote_home_command().into(),
    )
    .await?;
    if !output.status.success() {
        return Err(SshError::Other(format!(
            "No pude ubicar HOME en el servidor: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )));
    }
    let home = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let path = PathBuf::from(home);
    if !path.is_absolute() {
        return Err(SshError::Other(
            "El servidor devolvió un HOME inválido.".into(),
        ));
    }
    Ok(path)
}

async fn wait_remote_socket(
    host: &StoredSshHost,
    master_socket: &Path,
    env: &SshRuntimeEnv,
    socket: &Path,
) -> Result<(), SshError> {
    let command = format!("test -S {}", shell_quote(&socket.display().to_string()));
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        if run_control_command(host, master_socket, env, command.clone())
            .await
            .is_ok_and(|output| output.status.success())
        {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    Err(SshError::Other(
        "pasd remoto no creó su socket. Revisá la instalación y volvé a intentar.".into(),
    ))
}

async fn wait_for_local_socket(socket: &Path) -> Result<(), SshError> {
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        if socket.exists() {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    Err(SshError::Other(
        "El forward remoto no creó el socket local. Volvé a conectar el host.".into(),
    ))
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\\', "'\\\\'").replace('\'', "'\\''"))
}

fn build_host_view(row: StoredSshHost, rt: Option<&HostRuntime>) -> SshHostView {
    let state = rt
        .map(|r| r.state.clone())
        .unwrap_or(SshHostState::Disconnected);
    let tunnels = row
        .tunnels
        .into_iter()
        .map(|t| {
            let t_state = rt
                .and_then(|r| r.tunnel_states.get(&t.id))
                .cloned()
                .unwrap_or(SshTunnelState::Stopped);
            let open_url = tunnels::open_url_for_tunnel(&t);
            SshTunnelView {
                id: t.id,
                local_port: t.local_port,
                remote_host: t.remote_host,
                remote_port: t.remote_port,
                is_web: t.is_web,
                enabled: t.enabled,
                state: t_state,
                open_url,
            }
        })
        .collect();
    let terminal_session_ids = rt
        .map(|r| r.terminal_session_ids.clone())
        .unwrap_or_default();
    SshHostView {
        id: row.id,
        name: row.name,
        source: row.source,
        alias: row.alias,
        hostname: row.hostname,
        user: row.user,
        port: row.port,
        pre_connect: row.pre_connect,
        config_error: row.config_error,
        state,
        tunnels,
        terminal_session_ids,
    }
}

#[cfg(test)]
pub(crate) mod test_support {
    use std::net::TcpListener;
    use std::path::{Path, PathBuf};
    use std::process::{Child, Command, Stdio};
    use std::time::{Duration, Instant};

    use pas_core::protocol::{EVENT_SSH_PROMPT, SshHostState, SshPromptEvent};
    use tempfile::TempDir;
    use tokio::sync::broadcast;

    use super::SshManager;
    use super::master::SshRuntimeEnv;

    pub struct TestSshd {
        pub _dir: TempDir,
        pub port: u16,
        pub user: String,
        pub user_key: PathBuf,
        child: Child,
    }

    impl TestSshd {
        pub async fn start_with_pubkey(strict_host_key: bool) -> Self {
            let _ = strict_host_key;
            let dir = tempfile::tempdir().unwrap();
            let host_key = dir.path().join("host_ed25519");
            let user_key = dir.path().join("user_ed25519");
            let auth_keys = dir.path().join("authorized_keys");

            assert!(
                Command::new("ssh-keygen")
                    .args(["-q", "-t", "ed25519", "-N", "", "-f"])
                    .arg(&host_key)
                    .status()
                    .unwrap()
                    .success()
            );
            assert!(
                Command::new("ssh-keygen")
                    .args(["-q", "-t", "ed25519", "-N", "", "-f"])
                    .arg(&user_key)
                    .status()
                    .unwrap()
                    .success()
            );

            let pub_key = std::fs::read_to_string(user_key.with_extension("pub")).unwrap();
            std::fs::write(&auth_keys, pub_key).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&auth_keys, std::fs::Permissions::from_mode(0o600))
                    .unwrap();
            }

            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            drop(listener);

            let user = std::env::var("USER").unwrap_or_else(|_| "root".into());
            let cfg_path = dir.path().join("sshd_config");
            let pid_path = dir.path().join("sshd.pid");
            std::fs::write(
                &cfg_path,
                format!(
                    "Port {port}\n\
                     ListenAddress 127.0.0.1\n\
                     HostKey {}\n\
                     AuthorizedKeysFile {}\n\
                     PidFile {}\n\
                     PasswordAuthentication no\n\
                     KbdInteractiveAuthentication no\n\
                     PubkeyAuthentication yes\n\
                     StrictModes no\n\
                     UsePAM no\n\
                     PrintMotd no\n\
                     AllowTcpForwarding yes\n\
                     Subsystem sftp internal-sftp\n",
                    host_key.display(),
                    auth_keys.display(),
                    pid_path.display()
                ),
            )
            .unwrap();

            let sshd_bin = if Path::new("/usr/bin/sshd").exists() {
                "/usr/bin/sshd"
            } else {
                "/usr/sbin/sshd"
            };
            let child = Command::new(sshd_bin)
                .args(["-D", "-e", "-f"])
                .arg(&cfg_path)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .expect("failed to spawn test sshd");

            // Wait until sshd is accepting TCP connections
            let deadline = Instant::now() + Duration::from_secs(5);
            while Instant::now() < deadline {
                if std::net::TcpStream::connect(("127.0.0.1", port)).is_ok() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(30));
            }

            Self {
                _dir: dir,
                port,
                user,
                user_key,
                child,
            }
        }

        pub fn runtime_env(&self, known_hosts: &Path, runtime_dir: PathBuf) -> SshRuntimeEnv {
            let pas_bin = ensure_pas_cli_bin();
            SshRuntimeEnv {
                ssh_config_path: Some(PathBuf::from("/dev/null")),
                known_hosts_path: Some(known_hosts.to_path_buf()),
                runtime_dir: Some(runtime_dir),
                askpass_bin: Some(pas_bin),
                pas_socket_path: None,
                extra_ssh_options: vec![
                    "-i".into(),
                    self.user_key.to_string_lossy().into_owned(),
                    "-o".into(),
                    "IdentitiesOnly=yes".into(),
                ],
                clear_ssh_auth_sock: true,
                pre_connect_timeout: Duration::from_secs(5),
                stable_reset_duration: Duration::from_secs(60),
                reconnect_delays: vec![0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
                server_alive_interval_secs: 5,
                server_alive_count_max: 2,
            }
        }
    }

    pub fn ensure_pas_cli_bin() -> PathBuf {
        use std::sync::OnceLock;
        static PAS_BIN: OnceLock<PathBuf> = OnceLock::new();
        PAS_BIN
            .get_or_init(|| {
                if let Ok(p) = crate::hooks_install::find_pas_bin() {
                    return p;
                }
                let workspace_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                    .parent()
                    .unwrap()
                    .parent()
                    .unwrap()
                    .to_path_buf();
                let status = Command::new("cargo")
                    .args(["build", "-p", "pas-cli", "--quiet"])
                    .current_dir(&workspace_root)
                    .status()
                    .expect("failed to build pas-cli");
                assert!(status.success(), "cargo build -p pas-cli failed");
                let target_dir = std::env::var_os("CARGO_TARGET_DIR")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| workspace_root.join("target"));
                target_dir.join("debug").join("pas")
            })
            .clone()
    }

    impl Drop for TestSshd {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }

    pub async fn recv_prompt(
        rx: &mut broadcast::Receiver<pas_core::protocol::Notification>,
    ) -> SshPromptEvent {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            let ev = tokio::time::timeout_at(deadline, rx.recv())
                .await
                .expect("timeout waiting for ssh.prompt")
                .unwrap();
            if ev.method == EVENT_SSH_PROMPT {
                return serde_json::from_value(ev.params).unwrap();
            }
        }
    }

    pub async fn wait_for_connected(mgr: &SshManager, host_id: &str) {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
        while tokio::time::Instant::now() < deadline {
            if let Ok(v) = mgr.get_view(host_id)
                && matches!(v.state, SshHostState::Connected)
            {
                return;
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        panic!(
            "host {host_id} did not reach Connected; state = {:?}",
            mgr.get_view(host_id).map(|v| v.state)
        );
    }
}
