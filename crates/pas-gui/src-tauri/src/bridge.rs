use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use pas_core::CoreError;
use pas_core::autostart::connect_or_spawn;
use pas_core::client::Client;
use pas_core::protocol::{
    AccountAddParams, AccountInfo, AccountQuota, AccountRemoveParams, AccountRenameParams,
    AcpAdapterStatus, AcpInstallParams, AgentKind, ChatEvent, ChatPermissionParams,
    ChatPromptParams, ClaudeConversation, ClaudeConversationsParams, CreateParams, CreateResult,
    DiscoveredAccount, DiscoveredProject, ERR_SESSION_NOT_FOUND, EVENT_ACCOUNT_SWITCH_DONE,
    EVENT_ACCOUNT_SWITCH_FAILED, EVENT_ACCOUNT_SWITCH_PENDING, EVENT_AGENTS_UPDATE_OUTPUT,
    EVENT_CHAT_EVENT, EVENT_CHECKPOINT_CHANGED, EVENT_NOTES_CHANGED, EVENT_PORTS_CHANGED,
    EVENT_POWER_CHANGED, EVENT_QUOTA_CHANGED, EVENT_QUOTA_WARNING, EVENT_RECURRING_CHANGED,
    EVENT_RESYNC, EVENT_SESSION_CREATED, EVENT_SESSION_FOCUS_REQUEST, EVENT_SESSION_OUTPUT,
    EVENT_SESSION_REMOVED, EVENT_SESSION_STATE, EVENT_SSH_PROMPT, EVENT_SSH_STATE,
    EVENT_SSH_TUNNELS, EVENT_WORKTREE_JOB, GroupCreateParams, GroupInfo, GroupRenameParams,
    GuiFocusParams, IdParams, InputParams, METHOD_ACCOUNT_ADD, METHOD_ACCOUNT_DISCOVER,
    METHOD_ACCOUNT_INSTALL_HOOKS, METHOD_ACCOUNT_LIST, METHOD_ACCOUNT_REMOVE,
    METHOD_ACCOUNT_RENAME, METHOD_ACCOUNT_UNINSTALL_HOOKS, METHOD_ACP_INSTALL, METHOD_ACP_STATUS,
    METHOD_CHAT_CANCEL, METHOD_CHAT_HISTORY, METHOD_CHAT_PERMISSION, METHOD_CHAT_PROMPT,
    METHOD_CHAT_TERMINAL_COMMAND, METHOD_CLAUDE_CONVERSATIONS, METHOD_GROUP_CREATE,
    METHOD_GROUP_LIST, METHOD_GROUP_RENAME, METHOD_GUI_FOCUS, METHOD_NOTIFY_STATUS,
    METHOD_OPEN_EXISTS, METHOD_OPEN_PATH, METHOD_PROJECT_ADD, METHOD_PROJECT_DISCOVER,
    METHOD_PROJECT_LIST, METHOD_PROJECT_MOVE, METHOD_PROJECT_REMOVE, METHOD_PROJECT_RENAME,
    METHOD_PROJECT_UNPIN, METHOD_QUICK_LIST, METHOD_QUICK_NEW, METHOD_QUICK_OPEN,
    METHOD_QUOTA_LIST, METHOD_QUOTA_REFRESH, METHOD_SESSION_CREATE, METHOD_SESSION_INPUT,
    METHOD_SESSION_KEEP, METHOD_SESSION_KILL, METHOD_SESSION_LIST, METHOD_SESSION_REMOVE,
    METHOD_SESSION_RESIZE, METHOD_SESSION_SNAPSHOT, METHOD_SESSION_SUBSCRIBE,
    METHOD_SESSION_SUBSCRIBE_ALL, METHOD_SESSION_UNSUBSCRIBE, METHOD_WORKTREE_BRANCHES,
    METHOD_WORKTREE_LIST, METHOD_WORKTREE_MERGE, METHOD_WORKTREE_REMOVE,
    METHOD_WORKTREE_SUGGEST_BRANCH, Notification, OpenExistsParams, OpenExistsResult,
    OpenPathParams, OpenTarget, PermissionChoice, ProjectAddParams, ProjectInfo, ProjectMoveParams,
    ProjectRenameParams, QuickInfo, QuickListParams, QuickOpenResult, QuickPlaceParams,
    ResizeParams, SessionInfo, SessionRemovedEvent, SnapshotResult, WorktreeBranchesParams,
    WorktreeBranchesResult, WorktreeInfo, WorktreeListItem, WorktreeListParams,
    WorktreeRemoveParams, WorktreeSuggestBranchParams, WorktreeSuggestBranchResult,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tokio::sync::{Mutex, mpsc, oneshot};
use tokio::task::JoinHandle;

pub const FRONTEND_EVENT_OUTPUT: &str = "pas://output";
pub const FRONTEND_EVENT_SNAPSHOT: &str = "pas://snapshot";
pub const FRONTEND_EVENT_STATE: &str = "pas://state";
pub const FRONTEND_EVENT_CREATED: &str = "pas://created";
pub const FRONTEND_EVENT_REMOVED: &str = "pas://removed";
pub const FRONTEND_EVENT_FOCUS_REQUEST: &str = "pas://focus_request";
pub const FRONTEND_EVENT_QUOTA_CHANGED: &str = "pas://quota_changed";
pub const FRONTEND_EVENT_QUOTA_WARNING: &str = "pas://quota_warning";
pub const FRONTEND_EVENT_POWER_CHANGED: &str = "pas://power_changed";
pub const FRONTEND_EVENT_ACCOUNT_SWITCH_PENDING: &str = "pas://account_switch_pending";
pub const FRONTEND_EVENT_ACCOUNT_SWITCH_DONE: &str = "pas://account_switch_done";
pub const FRONTEND_EVENT_ACCOUNT_SWITCH_FAILED: &str = "pas://account_switch_failed";
pub const FRONTEND_EVENT_CHAT: &str = "pas://chat_event";
pub const FRONTEND_EVENT_RESYNC: &str = "pas://resync";
pub const FRONTEND_EVENT_AGENTS_UPDATE_OUTPUT: &str = "pas://agents_update_output";
pub const FRONTEND_EVENT_PORTS_CHANGED: &str = "pas://ports_changed";
pub const FRONTEND_EVENT_CHECKPOINT_CHANGED: &str = "pas://checkpoint_changed";
pub const FRONTEND_EVENT_NOTES_CHANGED: &str = "pas://notes_changed";
pub const FRONTEND_EVENT_SCHEDULED_CHANGED: &str = "pas://scheduled_changed";
pub const FRONTEND_EVENT_RECURRING_CHANGED: &str = "pas://recurring_changed";
pub const FRONTEND_EVENT_SSH_PROMPT: &str = "pas://ssh_prompt";
pub const FRONTEND_EVENT_SSH_STATE: &str = "pas://ssh_state";
pub const FRONTEND_EVENT_SSH_TUNNELS: &str = "pas://ssh_tunnels";
pub const FRONTEND_EVENT_WORKTREE_JOB: &str = "pas://worktree_job";
pub const FRONTEND_EVENT_CONNECTION: &str = "pas://connection";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RemoteUpdateAction {
    Current,
    OfferUpdate { message: String },
    AskConfirmation { message: String },
}

pub fn route_host(host: Option<&str>) -> &str {
    host.unwrap_or("local")
}

pub fn tag_remote_event(host: &str, payload: Value) -> Value {
    match payload {
        Value::Object(mut object) => {
            object.insert("host".into(), Value::String(host.into()));
            Value::Object(object)
        }
        payload => json!({ "host": host, "payload": payload }),
    }
}

pub fn split_remote_request(params: Value) -> (Option<String>, Value) {
    let Value::Object(mut object) = params else {
        return (None, params);
    };
    let host = object
        .remove("remote_host")
        .and_then(|value| value.as_str().map(ToOwned::to_owned));
    (host, Value::Object(object))
}

pub fn reconnect_requests(subscribed: &[String]) -> Vec<(String, Value)> {
    let mut requests = vec![(METHOD_SESSION_SUBSCRIBE_ALL.to_string(), json!({}))];
    requests.extend(
        subscribed
            .iter()
            .cloned()
            .map(|id| (METHOD_SESSION_SUBSCRIBE.to_string(), json!({ "id": id }))),
    );
    requests.push((METHOD_SESSION_LIST.to_string(), json!({})));
    requests
}

pub fn remote_update_action(
    host: &str,
    local_version: &str,
    remote_version: &str,
    live_sessions: usize,
) -> RemoteUpdateAction {
    if local_version == remote_version {
        return RemoteUpdateAction::Current;
    }
    if live_sessions == 0 {
        RemoteUpdateAction::OfferUpdate {
            message: "Actualizar pas en el servidor".into(),
        }
    } else {
        RemoteUpdateAction::AskConfirmation {
            message: format!(
                "Hay {live_sessions} sesiones corriendo en {host}. Actualizar las cierra. ¿Seguir?"
            ),
        }
    }
}

pub fn session_id_from_params<'a>(method: &str, params: &'a Value) -> Option<&'a str> {
    if let Some(sid) = params.get("session_id").and_then(Value::as_str) {
        return Some(sid);
    }
    if method.starts_with("session.") || method.starts_with("chat.") {
        return params.get("id").and_then(Value::as_str);
    }
    None
}

const BACKOFF_MS: &[u64] = &[250, 500, 1_000, 2_000, 5_000];

pub trait EventSink: Send + Sync + 'static {
    fn emit(&self, event: &str, payload: Value);
}

enum SubCmd {
    Subscribe {
        id: String,
        reply: oneshot::Sender<Result<(), CoreError>>,
    },
    Unsubscribe {
        id: String,
        reply: oneshot::Sender<Result<(), CoreError>>,
    },
    Reconnect,
}

pub struct Bridge {
    socket_path: PathBuf,
    rpc_client: Mutex<Option<Client>>,
    remote_clients: Mutex<std::collections::HashMap<String, Client>>,
    remote_sockets: std::sync::Mutex<std::collections::HashMap<String, PathBuf>>,
    remote_subs: std::sync::Mutex<std::collections::HashMap<String, mpsc::UnboundedSender<SubCmd>>>,
    remote_loop_tasks: std::sync::Mutex<std::collections::HashMap<String, JoinHandle<()>>>,
    remote_session_hosts: Arc<std::sync::Mutex<std::collections::HashMap<String, String>>>,
    sink: Arc<dyn EventSink>,
    sub_tx: mpsc::UnboundedSender<SubCmd>,
    event_task: std::sync::Mutex<Option<JoinHandle<()>>>,
}

impl Bridge {
    pub fn new(socket_path: PathBuf, sink: Arc<dyn EventSink>) -> Self {
        let (sub_tx, sub_rx) = mpsc::unbounded_channel();
        let handle = tokio::runtime::Handle::try_current()
            .unwrap_or_else(|_| tauri::async_runtime::handle().inner().clone());
        let event_task = handle.spawn(run_event_loop(
            socket_path.clone(),
            Arc::clone(&sink),
            sub_rx,
        ));
        Self {
            socket_path,
            rpc_client: Mutex::new(None),
            remote_clients: Mutex::new(std::collections::HashMap::new()),
            remote_sockets: std::sync::Mutex::new(std::collections::HashMap::new()),
            remote_subs: std::sync::Mutex::new(std::collections::HashMap::new()),
            remote_loop_tasks: std::sync::Mutex::new(std::collections::HashMap::new()),
            remote_session_hosts: Arc::new(std::sync::Mutex::new(std::collections::HashMap::new())),
            sink,
            sub_tx,
            event_task: std::sync::Mutex::new(Some(event_task)),
        }
    }

    pub fn host_for_session(&self, session_id: &str) -> Option<String> {
        self.remote_session_hosts
            .lock()
            .ok()
            .and_then(|map| map.get(session_id).cloned())
    }

    pub fn register_remote_session(&self, session_id: &str, host: &str) {
        if let Ok(mut map) = self.remote_session_hosts.lock() {
            map.insert(session_id.to_string(), host.to_string());
        }
    }

    pub async fn disconnect_remote_host(&self, host: &str) {
        if let Ok(mut tasks) = self.remote_loop_tasks.lock()
            && let Some(handle) = tasks.remove(host)
        {
            handle.abort();
        }
        if let Ok(mut subs) = self.remote_subs.lock() {
            subs.remove(host);
        }
        if let Ok(mut sockets) = self.remote_sockets.lock() {
            sockets.remove(host);
        }
        if let Ok(mut sessions) = self.remote_session_hosts.lock() {
            sessions.retain(|_, h| h != host);
        }
        self.remote_clients.lock().await.remove(host);
    }

    pub async fn call_json(&self, method: &str, params: Value) -> Result<Value, CoreError> {
        let (explicit_host, clean_params) = split_remote_request(params);
        let routed_host = explicit_host.or_else(|| {
            session_id_from_params(method, &clean_params).and_then(|sid| self.host_for_session(sid))
        });
        if let Some(host) = routed_host {
            return self
                .call_json_for_host(Some(&host), None, method, clean_params)
                .await;
        }
        let disconnect_id = (method == "ssh.disconnect")
            .then(|| {
                clean_params
                    .get("id")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned)
            })
            .flatten();
        let res = self.call(method, clean_params).await;
        if res.is_ok()
            && let Some(host_id) = disconnect_id
        {
            self.disconnect_remote_host(&host_id).await;
        }
        res
    }

    pub async fn call_json_for_host(
        &self,
        host: Option<&str>,
        socket_path: Option<&std::path::Path>,
        method: &str,
        params: Value,
    ) -> Result<Value, CoreError> {
        let Some(host) = host else {
            return self.call_local(method, params).await;
        };
        let path = socket_path
            .map(PathBuf::from)
            .or_else(|| {
                self.remote_sockets
                    .lock()
                    .ok()
                    .and_then(|sockets| sockets.get(host).cloned())
            })
            .ok_or_else(|| {
                CoreError::Io(std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "Falta el socket del host remoto. Volvé a conectar el host.",
                ))
            })?;

        let mut clients = self.remote_clients.lock().await;
        let was_cached = clients.contains_key(host);
        if !was_cached {
            clients.insert(host.to_string(), Client::connect_socket(&path).await?);
        }
        let res: Result<Value, CoreError> = clients
            .get_mut(host)
            .expect("cliente remoto recién insertado")
            .call(method, params.clone())
            .await;

        let final_res: Result<Value, CoreError> = match res {
            Ok(val) => Ok(val),
            Err(CoreError::Io(_)) if was_cached => {
                clients.remove(host);
                let mut client = Client::connect_socket(&path).await?;
                let retry: Result<Value, CoreError> = client.call(method, params).await;
                if retry.is_ok() {
                    clients.insert(host.to_string(), client);
                }
                retry
            }
            Err(err @ CoreError::Io(_)) => {
                clients.remove(host);
                Err(err)
            }
            Err(err) => Err(err),
        };

        if let Ok(ref val) = final_res
            && matches!(method, "session.create" | "session.resume")
            && let Some(sid) = val.get("id").and_then(Value::as_str)
        {
            self.register_remote_session(sid, host);
        }
        final_res
    }

    pub fn register_remote_host(
        &self,
        host: String,
        socket_path: PathBuf,
        sink: Arc<dyn EventSink>,
    ) {
        if let Ok(mut sockets) = self.remote_sockets.lock() {
            sockets.insert(host.clone(), socket_path.clone());
        }
        if let Ok(mut tasks) = self.remote_loop_tasks.lock()
            && let Some(prev) = tasks.remove(&host)
        {
            prev.abort();
        }
        let (sub_tx, sub_rx) = mpsc::unbounded_channel();
        if let Ok(mut subs) = self.remote_subs.lock() {
            subs.insert(host.clone(), sub_tx);
        }
        let handle = tokio::runtime::Handle::current();
        let task = handle.spawn(run_remote_event_loop(
            socket_path,
            sink,
            host.clone(),
            sub_rx,
            Arc::clone(&self.remote_session_hosts),
        ));
        if let Ok(mut tasks) = self.remote_loop_tasks.lock() {
            tasks.insert(host, task);
        }
    }

    pub async fn call_remote_json(
        &self,
        host: &str,
        method: &str,
        params: Value,
    ) -> Result<Value, CoreError> {
        self.call_json_for_host(Some(host), None, method, params)
            .await
    }

    pub async fn remote_connect(&self, host: &str) -> Result<Value, CoreError> {
        let result: Value = self
            .call("ssh.remote_connect", json!({ "id": host }))
            .await?;
        let socket = result
            .get("socket_path")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                CoreError::Io(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "pasd no devolvió el socket remoto. Volvé a conectar el host.",
                ))
            })?;
        self.remote_clients.lock().await.remove(host);
        self.register_remote_host(
            host.to_string(),
            PathBuf::from(socket),
            Arc::clone(&self.sink),
        );
        Ok(result)
    }

    async fn call<P: Serialize + Clone, R: DeserializeOwned>(
        &self,
        method: &str,
        params: P,
    ) -> Result<R, CoreError> {
        let has_remote_sessions = self
            .remote_session_hosts
            .lock()
            .map(|m| !m.is_empty())
            .unwrap_or(false);
        if has_remote_sessions
            && let Ok(val) = serde_json::to_value(&params)
            && let Some(sid) = session_id_from_params(method, &val)
            && let Some(host) = self.host_for_session(sid)
        {
            let res = self
                .call_json_for_host(Some(&host), None, method, val)
                .await?;
            return serde_json::from_value(res).map_err(|e| {
                CoreError::Io(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    e.to_string(),
                ))
            });
        }
        self.call_local(method, params).await
    }

    async fn call_local<P: Serialize + Clone, R: DeserializeOwned>(
        &self,
        method: &str,
        params: P,
    ) -> Result<R, CoreError> {
        let mut guard = self.rpc_client.lock().await;
        let was_cached = guard.is_some();

        if guard.is_none() {
            *guard = Some(connect_or_spawn(&self.socket_path).await?);
        }

        let res = guard
            .as_mut()
            .expect("cliente RPC inicializado")
            .call(method, params.clone())
            .await;

        match res {
            Ok(val) => Ok(val),
            Err(CoreError::Io(_)) if was_cached => {
                *guard = None;
                let mut client = connect_or_spawn(&self.socket_path).await?;
                let retry = client.call(method, params).await;
                if retry.is_ok() {
                    *guard = Some(client);
                }
                retry
            }
            Err(err @ CoreError::Io(_)) => {
                *guard = None;
                Err(err)
            }
            Err(err) => Err(err),
        }
    }

    pub async fn list_projects(&self) -> Result<Vec<ProjectInfo>, CoreError> {
        self.call(METHOD_PROJECT_LIST, json!({})).await
    }

    pub async fn add_project(
        &self,
        path: PathBuf,
        name: Option<String>,
    ) -> Result<ProjectInfo, CoreError> {
        self.call(METHOD_PROJECT_ADD, ProjectAddParams { path, name })
            .await
    }

    pub async fn remove_project(&self, id: String) -> Result<(), CoreError> {
        let _: Value = self.call(METHOD_PROJECT_REMOVE, IdParams { id }).await?;
        Ok(())
    }

    pub async fn rename_project(&self, id: String, name: String) -> Result<ProjectInfo, CoreError> {
        self.call(METHOD_PROJECT_RENAME, ProjectRenameParams { id, name })
            .await
    }

    pub async fn move_project(
        &self,
        id: String,
        group_id: String,
    ) -> Result<ProjectInfo, CoreError> {
        self.call(METHOD_PROJECT_MOVE, ProjectMoveParams { id, group_id })
            .await
    }

    pub async fn unpin_project(&self, id: String) -> Result<ProjectInfo, CoreError> {
        self.call(METHOD_PROJECT_UNPIN, IdParams { id }).await
    }

    pub async fn list_groups(&self) -> Result<Vec<GroupInfo>, CoreError> {
        self.call(METHOD_GROUP_LIST, json!({})).await
    }

    pub async fn create_group(&self, name: String) -> Result<GroupInfo, CoreError> {
        self.call(METHOD_GROUP_CREATE, GroupCreateParams { name })
            .await
    }

    pub async fn rename_group(&self, id: String, name: String) -> Result<GroupInfo, CoreError> {
        self.call(METHOD_GROUP_RENAME, GroupRenameParams { id, name })
            .await
    }

    pub async fn list_sessions(&self) -> Result<Vec<SessionInfo>, CoreError> {
        self.call(METHOD_SESSION_LIST, json!({})).await
    }

    pub async fn quick_open(
        &self,
        project_id: String,
        worktree_id: Option<String>,
    ) -> Result<QuickOpenResult, CoreError> {
        self.call(
            METHOD_QUICK_OPEN,
            QuickPlaceParams {
                project_id,
                worktree_id,
            },
        )
        .await
    }

    pub async fn quick_new(
        &self,
        project_id: String,
        worktree_id: Option<String>,
    ) -> Result<QuickOpenResult, CoreError> {
        self.call(
            METHOD_QUICK_NEW,
            QuickPlaceParams {
                project_id,
                worktree_id,
            },
        )
        .await
    }

    pub async fn quick_list(&self, project_id: String) -> Result<Vec<QuickInfo>, CoreError> {
        self.call(METHOD_QUICK_LIST, QuickListParams { project_id })
            .await
    }

    pub async fn create_session(&self, params: CreateParams) -> Result<CreateResult, CoreError> {
        self.call(METHOD_SESSION_CREATE, params).await
    }

    pub async fn trust_get(
        &self,
        project_id: String,
        agent: AgentKind,
    ) -> Result<Value, CoreError> {
        self.call(
            "trust.get",
            json!({ "project_id": project_id, "agent": agent }),
        )
        .await
    }

    pub async fn trust_set(
        &self,
        project_id: String,
        agent: AgentKind,
        granted: bool,
    ) -> Result<(), CoreError> {
        let _: Value = self
            .call(
                "trust.set",
                json!({ "project_id": project_id, "agent": agent, "granted": granted }),
            )
            .await?;
        Ok(())
    }

    pub async fn kill_session(&self, id: String) -> Result<(), CoreError> {
        let _: Value = self.call(METHOD_SESSION_KILL, IdParams { id }).await?;
        Ok(())
    }

    pub async fn remove_session(&self, id: String) -> Result<(), CoreError> {
        let _: Value = self.call(METHOD_SESSION_REMOVE, IdParams { id }).await?;
        Ok(())
    }

    pub async fn keep_session(&self, id: String) -> Result<(), CoreError> {
        let _: Value = self.call(METHOD_SESSION_KEEP, IdParams { id }).await?;
        Ok(())
    }

    pub async fn gui_focus(
        &self,
        focused: bool,
        session_id: Option<String>,
    ) -> Result<(), CoreError> {
        let _: Value = self
            .call(
                METHOD_GUI_FOCUS,
                GuiFocusParams {
                    focused,
                    session_id,
                },
            )
            .await?;
        Ok(())
    }

    pub async fn quota_refresh(&self) -> Result<(), CoreError> {
        let _: Value = self.call(METHOD_QUOTA_REFRESH, json!({})).await?;
        Ok(())
    }

    pub async fn notify_status(&self) -> Result<bool, CoreError> {
        let v: pas_core::protocol::NotifyStatusResult =
            self.call(METHOD_NOTIFY_STATUS, json!({})).await?;
        Ok(v.available)
    }

    pub async fn claude_conversations(
        &self,
        cwd: PathBuf,
        account_id: Option<String>,
    ) -> Result<Vec<ClaudeConversation>, CoreError> {
        self.call(
            METHOD_CLAUDE_CONVERSATIONS,
            ClaudeConversationsParams { cwd, account_id },
        )
        .await
    }

    pub async fn list_accounts(&self) -> Result<Vec<AccountInfo>, CoreError> {
        self.call(METHOD_ACCOUNT_LIST, json!({})).await
    }

    pub async fn add_account(
        &self,
        agent: AgentKind,
        name: String,
        config_dir: Option<PathBuf>,
    ) -> Result<AccountInfo, CoreError> {
        self.call(
            METHOD_ACCOUNT_ADD,
            AccountAddParams {
                agent,
                name,
                config_dir,
            },
        )
        .await
    }

    pub async fn rename_account(&self, id: String, name: String) -> Result<AccountInfo, CoreError> {
        self.call(METHOD_ACCOUNT_RENAME, AccountRenameParams { id, name })
            .await
    }

    pub async fn remove_account(&self, id: String, delete_dir: bool) -> Result<(), CoreError> {
        let _: Value = self
            .call(
                METHOD_ACCOUNT_REMOVE,
                AccountRemoveParams { id, delete_dir },
            )
            .await?;
        Ok(())
    }

    pub async fn install_account_hooks(&self, id: String) -> Result<AccountInfo, CoreError> {
        self.call(METHOD_ACCOUNT_INSTALL_HOOKS, IdParams { id })
            .await
    }

    pub async fn uninstall_account_hooks(&self, id: String) -> Result<AccountInfo, CoreError> {
        self.call(METHOD_ACCOUNT_UNINSTALL_HOOKS, IdParams { id })
            .await
    }

    pub async fn list_quotas(&self) -> Result<Vec<AccountQuota>, CoreError> {
        self.call(METHOD_QUOTA_LIST, json!({})).await
    }

    pub async fn acp_status(&self) -> Result<Vec<AcpAdapterStatus>, CoreError> {
        self.call(METHOD_ACP_STATUS, json!({})).await
    }

    pub async fn acp_install(&self, agent: AgentKind) -> Result<AcpAdapterStatus, CoreError> {
        self.call(METHOD_ACP_INSTALL, AcpInstallParams { agent })
            .await
    }

    pub async fn chat_prompt(&self, id: String, text: String) -> Result<(), CoreError> {
        let _: Value = self
            .call(METHOD_CHAT_PROMPT, ChatPromptParams { id, text })
            .await?;
        Ok(())
    }

    pub async fn chat_permission(
        &self,
        id: String,
        request_id: String,
        choice: PermissionChoice,
    ) -> Result<(), CoreError> {
        let _: Value = self
            .call(
                METHOD_CHAT_PERMISSION,
                ChatPermissionParams {
                    id,
                    request_id,
                    choice,
                },
            )
            .await?;
        Ok(())
    }

    pub async fn chat_cancel(&self, id: String) -> Result<(), CoreError> {
        let _: Value = self.call(METHOD_CHAT_CANCEL, IdParams { id }).await?;
        Ok(())
    }

    pub async fn chat_history(&self, id: String) -> Result<Vec<ChatEvent>, CoreError> {
        self.call(METHOD_CHAT_HISTORY, IdParams { id }).await
    }

    pub async fn chat_search(
        &self,
        id: String,
        q: String,
        who: String,
    ) -> Result<Value, CoreError> {
        self.call("chat.search", json!({ "id": id, "q": q, "who": who }))
            .await
    }

    pub async fn search_global(&self, q: String, limit: usize) -> Result<Value, CoreError> {
        self.call("search.global", json!({ "q": q, "limit": limit }))
            .await
    }

    pub async fn reset_search_index(&self) -> Result<(), CoreError> {
        let _: Value = self.call("search.reset_index", json!({})).await?;
        Ok(())
    }

    pub async fn chat_terminal_command(
        &self,
        id: String,
    ) -> Result<Option<Vec<String>>, CoreError> {
        self.call(METHOD_CHAT_TERMINAL_COMMAND, IdParams { id })
            .await
    }

    pub async fn worktree_suggest_branch(
        &self,
        params: WorktreeSuggestBranchParams,
    ) -> Result<WorktreeSuggestBranchResult, CoreError> {
        self.call(METHOD_WORKTREE_SUGGEST_BRANCH, params).await
    }

    pub async fn worktree_branches(
        &self,
        project_id: String,
    ) -> Result<WorktreeBranchesResult, CoreError> {
        self.call(
            METHOD_WORKTREE_BRANCHES,
            WorktreeBranchesParams { project_id },
        )
        .await
    }

    pub async fn worktree_list(
        &self,
        project_id: String,
    ) -> Result<Vec<WorktreeListItem>, CoreError> {
        self.call(METHOD_WORKTREE_LIST, WorktreeListParams { project_id })
            .await
    }

    pub async fn worktree_merge(&self, id: String) -> Result<WorktreeInfo, CoreError> {
        self.call(METHOD_WORKTREE_MERGE, IdParams { id }).await
    }

    pub async fn worktree_remove(&self, id: String, confirm_loss: bool) -> Result<(), CoreError> {
        let _: Value = self
            .call(
                METHOD_WORKTREE_REMOVE,
                WorktreeRemoveParams { id, confirm_loss },
            )
            .await?;
        Ok(())
    }

    pub async fn open_path(
        &self,
        path: PathBuf,
        line: Option<u32>,
        target: OpenTarget,
    ) -> Result<(), CoreError> {
        let _: Value = self
            .call(METHOD_OPEN_PATH, OpenPathParams { path, line, target })
            .await?;
        Ok(())
    }

    pub async fn open_exists(
        &self,
        cwd: PathBuf,
        path: String,
    ) -> Result<OpenExistsResult, CoreError> {
        self.call(METHOD_OPEN_EXISTS, OpenExistsParams { cwd, path })
            .await
    }

    pub async fn discover_projects(&self) -> Result<Vec<DiscoveredProject>, CoreError> {
        let mut client = connect_or_spawn(&self.socket_path).await?;
        client.call(METHOD_PROJECT_DISCOVER, json!({})).await
    }

    pub async fn discover_accounts(&self) -> Result<Vec<DiscoveredAccount>, CoreError> {
        let mut client = connect_or_spawn(&self.socket_path).await?;
        client.call(METHOD_ACCOUNT_DISCOVER, json!({})).await
    }

    pub async fn session_input(&self, id: String, data_b64: String) -> Result<(), CoreError> {
        let _: Value = self
            .call(METHOD_SESSION_INPUT, InputParams { id, data_b64 })
            .await?;
        Ok(())
    }

    pub async fn session_resize(&self, id: String, cols: u16, rows: u16) -> Result<(), CoreError> {
        let _: Value = self
            .call(METHOD_SESSION_RESIZE, ResizeParams { id, cols, rows })
            .await?;
        Ok(())
    }

    pub async fn session_snapshot(&self, id: String) -> Result<SnapshotResult, CoreError> {
        self.call(METHOD_SESSION_SNAPSHOT, IdParams { id }).await
    }

    pub async fn subscribe(&self, id: String) -> Result<(), CoreError> {
        let (reply_tx, reply_rx) = oneshot::channel();
        let tx = self
            .host_for_session(&id)
            .and_then(|host| {
                self.remote_subs
                    .lock()
                    .ok()
                    .and_then(|subs| subs.get(&host).cloned())
            })
            .unwrap_or_else(|| self.sub_tx.clone());
        tx.send(SubCmd::Subscribe {
            id,
            reply: reply_tx,
        })
        .map_err(|_| CoreError::NotRunning)?;
        reply_rx.await.map_err(|_| CoreError::NotRunning)?
    }

    pub async fn unsubscribe(&self, id: String) -> Result<(), CoreError> {
        let (reply_tx, reply_rx) = oneshot::channel();
        let tx = self
            .host_for_session(&id)
            .and_then(|host| {
                self.remote_subs
                    .lock()
                    .ok()
                    .and_then(|subs| subs.get(&host).cloned())
            })
            .unwrap_or_else(|| self.sub_tx.clone());
        tx.send(SubCmd::Unsubscribe {
            id,
            reply: reply_tx,
        })
        .map_err(|_| CoreError::NotRunning)?;
        reply_rx.await.map_err(|_| CoreError::NotRunning)?
    }

    pub fn reconnect(&self) {
        let _ = self.sub_tx.send(SubCmd::Reconnect);
        if let Ok(subs) = self.remote_subs.lock() {
            for tx in subs.values() {
                let _ = tx.send(SubCmd::Reconnect);
            }
        }
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.event_task.lock()
            && let Some(handle) = guard.take()
        {
            handle.abort();
        }
        if let Ok(mut tasks) = self.remote_loop_tasks.lock() {
            for (_, handle) in tasks.drain() {
                handle.abort();
            }
        }
    }
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn backoff_duration(attempt: usize) -> Duration {
    let idx = attempt.min(BACKOFF_MS.len() - 1);
    Duration::from_millis(BACKOFF_MS[idx])
}

async fn run_event_loop(
    socket_path: PathBuf,
    sink: Arc<dyn EventSink>,
    mut sub_rx: mpsc::UnboundedReceiver<SubCmd>,
) {
    let mut subscribed: HashSet<String> = HashSet::new();
    let mut attempt: usize = 0;
    let mut emitted_disconnected = false;

    loop {
        let mut client = match connect_or_spawn(&socket_path).await {
            Ok(c) => c,
            Err(err) => {
                tracing::debug!("no se pudo conectar al canal de eventos de pasd: {err}");
                if !emitted_disconnected {
                    sink.emit(FRONTEND_EVENT_CONNECTION, json!("disconnected"));
                    emitted_disconnected = true;
                }
                if !sleep_with_sub_queue(backoff_duration(attempt), &mut sub_rx, &mut subscribed)
                    .await
                {
                    return;
                }
                attempt = attempt.saturating_add(1);
                continue;
            }
        };

        if let Err(err) = client
            .call::<_, Value>(METHOD_SESSION_SUBSCRIBE_ALL, json!({}))
            .await
        {
            tracing::debug!("falló session.subscribe_all: {err}");
            if !emitted_disconnected {
                sink.emit(FRONTEND_EVENT_CONNECTION, json!("disconnected"));
                emitted_disconnected = true;
            }
            if !sleep_with_sub_queue(backoff_duration(attempt), &mut sub_rx, &mut subscribed).await
            {
                return;
            }
            attempt = attempt.saturating_add(1);
            continue;
        }

        attempt = 0;
        sink.emit(FRONTEND_EVENT_CONNECTION, json!("connected"));

        // Re-suscribir sesiones activas tras una reconexión.
        let mut dead_ids = Vec::new();
        let mut resub_io_err = false;
        for id in &subscribed {
            match client
                .call::<_, Value>(METHOD_SESSION_SUBSCRIBE, IdParams { id: id.clone() })
                .await
            {
                Ok(_) => {}
                Err(CoreError::Rpc {
                    code: ERR_SESSION_NOT_FOUND,
                    ..
                }) => {
                    dead_ids.push(id.clone());
                }
                Err(CoreError::Io(_)) => {
                    resub_io_err = true;
                    break;
                }
                Err(err) => {
                    tracing::debug!("error re-suscribiendo sesión {id}: {err}");
                }
            }
        }
        for id in dead_ids {
            subscribed.remove(&id);
        }
        if resub_io_err {
            sink.emit(FRONTEND_EVENT_CONNECTION, json!("disconnected"));
            emitted_disconnected = true;
            if !sleep_with_sub_queue(backoff_duration(attempt), &mut sub_rx, &mut subscribed).await
            {
                return;
            }
            attempt = attempt.saturating_add(1);
            continue;
        }

        if let Ok(sessions) = client
            .call::<_, Vec<SessionInfo>>(METHOD_SESSION_LIST, json!({}))
            .await
        {
            for session in sessions {
                sink.emit(
                    FRONTEND_EVENT_STATE,
                    json!({
                        "id": session.id,
                        "state": session.state,
                        "last_line": session.last_line,
                        "waiting_summary": session.waiting_summary,
                    }),
                );
            }
        }

        loop {
            tokio::select! {
                ev = client.next_event() => {
                    match ev {
                        Ok(Some(notif)) => {
                            forward_notification(&sink, &mut subscribed, notif, None);
                        }
                        Ok(None) | Err(_) => {
                            break;
                        }
                    }
                }
                cmd = sub_rx.recv() => {
                    let Some(cmd) = cmd else {
                        return;
                    };
                    match cmd {
                        SubCmd::Subscribe { id, reply } => {
                            let res = client
                                .call::<_, Value>(
                                    METHOD_SESSION_SUBSCRIBE,
                                    IdParams { id: id.clone() },
                                )
                                .await
                                .map(|_| ());
                            let broken = matches!(res, Err(CoreError::Io(_)));
                            if res.is_ok() {
                                subscribed.insert(id);
                            }
                            let _ = reply.send(res);
                            if broken {
                                break;
                            }
                        }
                        SubCmd::Unsubscribe { id, reply } => {
                            subscribed.remove(&id);
                            let res = client
                                .call::<_, Value>(METHOD_SESSION_UNSUBSCRIBE, IdParams { id })
                                .await
                                .map(|_| ());
                            let broken = matches!(res, Err(CoreError::Io(_)));
                            let _ = reply.send(res);
                            if broken {
                                break;
                            }
                        }
                        SubCmd::Reconnect => {}
                    }
                }
            }
        }

        sink.emit(FRONTEND_EVENT_CONNECTION, json!("disconnected"));
        emitted_disconnected = true;
        if !sleep_with_sub_queue(backoff_duration(attempt), &mut sub_rx, &mut subscribed).await {
            return;
        }
        attempt = attempt.saturating_add(1);
    }
}

async fn sleep_with_sub_queue(
    dur: Duration,
    sub_rx: &mut mpsc::UnboundedReceiver<SubCmd>,
    subscribed: &mut HashSet<String>,
) -> bool {
    let sleep = tokio::time::sleep(dur);
    tokio::pin!(sleep);

    loop {
        tokio::select! {
            _ = &mut sleep => return true,
            cmd = sub_rx.recv() => {
                let Some(cmd) = cmd else {
                    return false;
                };
                match cmd {
                    SubCmd::Subscribe { id, reply } => {
                        subscribed.insert(id);
                        let _ = reply.send(Err(CoreError::NotRunning));
                    }
                    SubCmd::Unsubscribe { id, reply } => {
                        subscribed.remove(&id);
                        let _ = reply.send(Ok(()));
                    }
                    SubCmd::Reconnect => return true,
                }
            }
        }
    }
}

async fn run_remote_event_loop(
    socket_path: PathBuf,
    sink: Arc<dyn EventSink>,
    host: String,
    mut sub_rx: mpsc::UnboundedReceiver<SubCmd>,
    remote_session_hosts: Arc<std::sync::Mutex<std::collections::HashMap<String, String>>>,
) {
    let mut subscribed: HashSet<String> = HashSet::new();
    let mut attempt: usize = 0;

    loop {
        let mut client = match Client::connect_socket(&socket_path).await {
            Ok(c) => c,
            Err(_) => {
                if !sleep_with_sub_queue(backoff_duration(attempt), &mut sub_rx, &mut subscribed)
                    .await
                {
                    return;
                }
                attempt = attempt.saturating_add(1);
                continue;
            }
        };

        if client
            .call::<_, Value>(METHOD_SESSION_SUBSCRIBE_ALL, json!({}))
            .await
            .is_err()
        {
            if !sleep_with_sub_queue(backoff_duration(attempt), &mut sub_rx, &mut subscribed).await
            {
                return;
            }
            attempt = attempt.saturating_add(1);
            continue;
        }

        let mut dead_ids = Vec::new();
        let mut resub_io_err = false;
        for id in &subscribed {
            match client
                .call::<_, Value>(METHOD_SESSION_SUBSCRIBE, IdParams { id: id.clone() })
                .await
            {
                Ok(_) => {}
                Err(CoreError::Rpc { code, .. }) if code == ERR_SESSION_NOT_FOUND => {
                    dead_ids.push(id.clone());
                }
                Err(CoreError::Io(_)) => {
                    resub_io_err = true;
                    break;
                }
                Err(_) => {}
            }
        }
        for id in dead_ids {
            subscribed.remove(&id);
        }
        if resub_io_err {
            if !sleep_with_sub_queue(backoff_duration(attempt), &mut sub_rx, &mut subscribed).await
            {
                return;
            }
            attempt = attempt.saturating_add(1);
            continue;
        }

        attempt = 0;
        if let Ok(sessions) = client
            .call::<_, Vec<SessionInfo>>(METHOD_SESSION_LIST, json!({}))
            .await
        {
            if let Ok(mut map) = remote_session_hosts.lock() {
                map.retain(|_, h| h != &host);
                for session in &sessions {
                    map.insert(session.id.clone(), host.clone());
                }
            }
            for session in sessions {
                sink.emit(
                    FRONTEND_EVENT_STATE,
                    tag_remote_event(
                        &host,
                        json!({
                            "id": session.id,
                            "state": session.state,
                            "last_line": session.last_line,
                            "waiting_summary": session.waiting_summary,
                        }),
                    ),
                );
            }
        }
        sink.emit(FRONTEND_EVENT_RESYNC, tag_remote_event(&host, json!({})));

        loop {
            tokio::select! {
                ev = client.next_event() => {
                    match ev {
                        Ok(Some(notif)) => {
                            if notif.method == EVENT_SESSION_CREATED
                                && let Some(sid) = notif.params.get("info").and_then(|i| i.get("id")).and_then(Value::as_str)
                                && let Ok(mut map) = remote_session_hosts.lock()
                            {
                                map.insert(sid.to_string(), host.clone());
                            } else if notif.method == EVENT_SESSION_REMOVED
                                && let Some(sid) = notif.params.get("id").and_then(Value::as_str)
                                && let Ok(mut map) = remote_session_hosts.lock()
                            {
                                map.remove(sid);
                            }
                            forward_notification(&sink, &mut subscribed, notif, Some(&host));
                        }
                        Ok(None) | Err(_) => break,
                    }
                }
                cmd = sub_rx.recv() => {
                    let Some(cmd) = cmd else {
                        return;
                    };
                    match cmd {
                        SubCmd::Subscribe { id, reply } => {
                            let res = client
                                .call::<_, Value>(
                                    METHOD_SESSION_SUBSCRIBE,
                                    IdParams { id: id.clone() },
                                )
                                .await
                                .map(|_| ());
                            let broken = matches!(res, Err(CoreError::Io(_)));
                            if res.is_ok() {
                                subscribed.insert(id);
                            }
                            let _ = reply.send(res);
                            if broken {
                                break;
                            }
                        }
                        SubCmd::Unsubscribe { id, reply } => {
                            subscribed.remove(&id);
                            let res = client
                                .call::<_, Value>(METHOD_SESSION_UNSUBSCRIBE, IdParams { id })
                                .await
                                .map(|_| ());
                            let broken = matches!(res, Err(CoreError::Io(_)));
                            let _ = reply.send(res);
                            if broken {
                                break;
                            }
                        }
                        SubCmd::Reconnect => {}
                    }
                }
            }
        }

        if !sleep_with_sub_queue(backoff_duration(attempt), &mut sub_rx, &mut subscribed).await {
            return;
        }
        attempt = attempt.saturating_add(1);
    }
}

fn forward_notification(
    sink: &Arc<dyn EventSink>,
    subscribed: &mut HashSet<String>,
    notif: Notification,
    host: Option<&str>,
) {
    let payload = |value: Value| host.map_or(value.clone(), |name| tag_remote_event(name, value));
    match notif.method.as_str() {
        EVENT_SESSION_OUTPUT => sink.emit(FRONTEND_EVENT_OUTPUT, payload(notif.params)),
        METHOD_SESSION_SNAPSHOT => sink.emit(FRONTEND_EVENT_SNAPSHOT, payload(notif.params)),
        EVENT_SESSION_STATE => sink.emit(FRONTEND_EVENT_STATE, payload(notif.params)),
        EVENT_SESSION_CREATED => sink.emit(FRONTEND_EVENT_CREATED, payload(notif.params)),
        EVENT_SESSION_REMOVED => {
            if let Ok(ev) = serde_json::from_value::<SessionRemovedEvent>(notif.params.clone()) {
                subscribed.remove(&ev.id);
            }
            sink.emit(FRONTEND_EVENT_REMOVED, payload(notif.params));
        }
        EVENT_SESSION_FOCUS_REQUEST => {
            sink.emit(FRONTEND_EVENT_FOCUS_REQUEST, payload(notif.params))
        }
        EVENT_QUOTA_CHANGED => sink.emit(FRONTEND_EVENT_QUOTA_CHANGED, payload(notif.params)),
        EVENT_QUOTA_WARNING => sink.emit(FRONTEND_EVENT_QUOTA_WARNING, payload(notif.params)),
        EVENT_POWER_CHANGED => sink.emit(FRONTEND_EVENT_POWER_CHANGED, payload(notif.params)),
        EVENT_ACCOUNT_SWITCH_PENDING => {
            sink.emit(FRONTEND_EVENT_ACCOUNT_SWITCH_PENDING, payload(notif.params))
        }
        EVENT_ACCOUNT_SWITCH_DONE => {
            sink.emit(FRONTEND_EVENT_ACCOUNT_SWITCH_DONE, payload(notif.params))
        }
        EVENT_ACCOUNT_SWITCH_FAILED => {
            sink.emit(FRONTEND_EVENT_ACCOUNT_SWITCH_FAILED, payload(notif.params))
        }
        EVENT_CHAT_EVENT => sink.emit(FRONTEND_EVENT_CHAT, payload(notif.params)),
        EVENT_RESYNC => sink.emit(FRONTEND_EVENT_RESYNC, payload(notif.params)),
        EVENT_AGENTS_UPDATE_OUTPUT => {
            sink.emit(FRONTEND_EVENT_AGENTS_UPDATE_OUTPUT, payload(notif.params))
        }
        EVENT_PORTS_CHANGED => sink.emit(FRONTEND_EVENT_PORTS_CHANGED, payload(notif.params)),
        EVENT_CHECKPOINT_CHANGED => {
            sink.emit(FRONTEND_EVENT_CHECKPOINT_CHANGED, payload(notif.params))
        }
        EVENT_NOTES_CHANGED => sink.emit(FRONTEND_EVENT_NOTES_CHANGED, payload(notif.params)),
        "scheduled.changed" => sink.emit(FRONTEND_EVENT_SCHEDULED_CHANGED, payload(notif.params)),
        EVENT_RECURRING_CHANGED => {
            sink.emit(FRONTEND_EVENT_RECURRING_CHANGED, payload(notif.params))
        }
        EVENT_SSH_PROMPT => sink.emit(FRONTEND_EVENT_SSH_PROMPT, payload(notif.params)),
        EVENT_SSH_STATE => sink.emit(FRONTEND_EVENT_SSH_STATE, payload(notif.params)),
        EVENT_SSH_TUNNELS => sink.emit(FRONTEND_EVENT_SSH_TUNNELS, payload(notif.params)),
        EVENT_WORKTREE_JOB => sink.emit(FRONTEND_EVENT_WORKTREE_JOB, payload(notif.params)),
        "pr.changed" => sink.emit("pas://pr_changed", notif.params),
        "pr.queue_warning" => sink.emit("pas://pr_queue_warning", notif.params),
        other => {
            tracing::debug!("notificación desconocida de pasd: {other}");
        }
    }
}

#[cfg(test)]
mod contract_tests {
    use super::*;

    #[test]
    fn bridge_routes_by_host() {
        assert_eq!(route_host(Some("lab")), "lab");
    }
    #[test]
    fn remote_events_tagged_with_host() {
        assert_eq!(tag_remote_event("lab", json!({"x": 1}))["host"], "lab");
    }
    #[test]
    fn remote_request_removes_routing_metadata() {
        let (host, params) = split_remote_request(json!({
            "remote_host": "lab",
            "path": "/srv/app"
        }));
        assert_eq!(host.as_deref(), Some("lab"));
        assert_eq!(params, json!({ "path": "/srv/app" }));
    }
    #[test]
    fn reconnect_resubscribes_and_gets_current_state() {
        let requests = reconnect_requests(&["s1".into()]);
        assert_eq!(requests[0].0, METHOD_SESSION_SUBSCRIBE_ALL);
        assert_eq!(requests.last().unwrap().0, METHOD_SESSION_LIST);
    }
    #[test]
    fn version_mismatch_offers_update_not_auto() {
        assert!(matches!(
            remote_update_action("lab", "1", "2", 0),
            RemoteUpdateAction::OfferUpdate { .. }
        ));
    }
    #[test]
    fn update_with_live_sessions_asks() {
        assert_eq!(
            remote_update_action("lab", "1", "2", 3),
            RemoteUpdateAction::AskConfirmation {
                message: "Hay 3 sesiones corriendo en lab. Actualizar las cierra. ¿Seguir?".into()
            }
        );
    }

    #[test]
    fn resolves_session_id_from_params_and_routes_remote_host() {
        assert_eq!(
            session_id_from_params("session.rename", &json!({ "id": "s-1", "title": "x" })),
            Some("s-1")
        );
        assert_eq!(
            session_id_from_params("git.identity", &json!({ "session_id": "s-2" })),
            Some("s-2")
        );
        assert_eq!(
            session_id_from_params("ssh.disconnect", &json!({ "id": "host-1" })),
            None
        );
    }
}
