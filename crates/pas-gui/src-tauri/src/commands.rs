use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};

use pas_core::protocol::{
    AccountInfo, AccountQuota, AcpAdapterStatus, AgentKind, ChatEvent, ClaudeConversation,
    CreateParams, CreateResult, DiscoveredAccount, DiscoveredProject, GroupInfo, Mode,
    OpenExistsResult, OpenTarget, PermissionChoice, ProjectInfo, SessionInfo, SnapshotResult,
    WorktreeBranchesResult, WorktreeCreateParams, WorktreeInfo, WorktreeListItem, WorktreeRequest,
    WorktreeSuggestBranchParams, WorktreeSuggestBranchResult,
};
use tauri::State;

use crate::bridge::Bridge;

#[tauri::command]
pub async fn list_projects(bridge: State<'_, Bridge>) -> Result<Vec<ProjectInfo>, String> {
    bridge.list_projects().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn add_project(
    bridge: State<'_, Bridge>,
    path: String,
    name: Option<String>,
) -> Result<ProjectInfo, String> {
    bridge
        .add_project(PathBuf::from(path), name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn remove_project(bridge: State<'_, Bridge>, id: String) -> Result<(), String> {
    bridge.remove_project(id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn rename_project(
    bridge: State<'_, Bridge>,
    id: String,
    name: String,
) -> Result<ProjectInfo, String> {
    bridge
        .rename_project(id, name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn move_project(
    bridge: State<'_, Bridge>,
    id: String,
    group_id: String,
) -> Result<ProjectInfo, String> {
    bridge
        .move_project(id, group_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn unpin_project(bridge: State<'_, Bridge>, id: String) -> Result<ProjectInfo, String> {
    bridge.unpin_project(id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn repo_gh_accounts(bridge: State<'_, Bridge>) -> Result<serde_json::Value, String> {
    bridge
        .call_json("repo.gh_accounts", serde_json::json!({}))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn repo_gh_repos(
    bridge: State<'_, Bridge>,
    account: String,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json("repo.gh_repos", serde_json::json!({ "account": account }))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn repo_inspect(
    bridge: State<'_, Bridge>,
    id: String,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json("repo.inspect", serde_json::json!({ "id": id }))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn repo_associate(
    bridge: State<'_, Bridge>,
    project_id: String,
    repo: String,
    replace_origin: Option<bool>,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json(
            "repo.associate",
            serde_json::json!({
                "project_id": project_id,
                "repo": repo,
                "replace_origin": replace_origin.unwrap_or(false),
            }),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_groups(bridge: State<'_, Bridge>) -> Result<Vec<GroupInfo>, String> {
    bridge.list_groups().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_group(bridge: State<'_, Bridge>, name: String) -> Result<GroupInfo, String> {
    bridge.create_group(name).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn rename_group(
    bridge: State<'_, Bridge>,
    id: String,
    name: String,
) -> Result<GroupInfo, String> {
    bridge
        .rename_group(id, name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_sessions(bridge: State<'_, Bridge>) -> Result<Vec<SessionInfo>, String> {
    bridge.list_sessions().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn quick_open(
    bridge: State<'_, Bridge>,
    project_id: String,
    worktree_id: Option<String>,
) -> Result<pas_core::protocol::QuickOpenResult, String> {
    bridge
        .quick_open(project_id, worktree_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn quick_new(
    bridge: State<'_, Bridge>,
    project_id: String,
    worktree_id: Option<String>,
) -> Result<pas_core::protocol::QuickOpenResult, String> {
    bridge
        .quick_new(project_id, worktree_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn quick_list(
    bridge: State<'_, Bridge>,
    project_id: String,
) -> Result<Vec<pas_core::protocol::QuickInfo>, String> {
    bridge
        .quick_list(project_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn create_session(
    bridge: State<'_, Bridge>,
    project_id: Option<String>,
    account_id: Option<String>,
    command: Vec<String>,
    title: Option<String>,
    cwd: String,
    cols: Option<u16>,
    rows: Option<u16>,
    mode: Option<Mode>,
    worktree: Option<WorktreeRequest>,
) -> Result<CreateResult, String> {
    bridge
        .create_session(CreateParams {
            command,
            cwd: PathBuf::from(cwd),
            title,
            env: BTreeMap::new(),
            cols: cols.unwrap_or(120),
            rows: rows.unwrap_or(40),
            project_id,
            account_id,
            mode: mode.unwrap_or(Mode::Terminal),
            worktree,
            parent_id: None,
            auto_close: false,
        })
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn trust_get(
    bridge: State<'_, Bridge>,
    project_id: String,
    agent: AgentKind,
) -> Result<serde_json::Value, String> {
    bridge
        .trust_get(project_id, agent)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn trust_set(
    bridge: State<'_, Bridge>,
    project_id: String,
    agent: AgentKind,
    granted: bool,
) -> Result<(), String> {
    bridge
        .trust_set(project_id, agent, granted)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn kill_session(bridge: State<'_, Bridge>, id: String) -> Result<(), String> {
    bridge.kill_session(id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn remove_session(bridge: State<'_, Bridge>, id: String) -> Result<(), String> {
    bridge.remove_session(id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn keep_session(bridge: State<'_, Bridge>, id: String) -> Result<(), String> {
    bridge.keep_session(id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn gui_focus(
    bridge: State<'_, Bridge>,
    focused: bool,
    session_id: Option<String>,
) -> Result<(), String> {
    bridge
        .gui_focus(focused, session_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn quota_refresh(bridge: State<'_, Bridge>) -> Result<(), String> {
    bridge.quota_refresh().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn notify_status(bridge: State<'_, Bridge>) -> Result<bool, String> {
    bridge.notify_status().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn claude_conversations(
    bridge: State<'_, Bridge>,
    cwd: String,
    account_id: Option<String>,
) -> Result<Vec<ClaudeConversation>, String> {
    bridge
        .claude_conversations(PathBuf::from(cwd), account_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_accounts(bridge: State<'_, Bridge>) -> Result<Vec<AccountInfo>, String> {
    bridge.list_accounts().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn add_account(
    bridge: State<'_, Bridge>,
    agent: AgentKind,
    name: String,
    config_dir: Option<String>,
) -> Result<AccountInfo, String> {
    let dir = config_dir
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    bridge
        .add_account(agent, name, dir)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn rename_account(
    bridge: State<'_, Bridge>,
    id: String,
    name: String,
) -> Result<AccountInfo, String> {
    bridge
        .rename_account(id, name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn remove_account(
    bridge: State<'_, Bridge>,
    id: String,
    delete_dir: bool,
) -> Result<(), String> {
    bridge
        .remove_account(id, delete_dir)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn install_account_hooks(
    bridge: State<'_, Bridge>,
    id: String,
) -> Result<AccountInfo, String> {
    bridge
        .install_account_hooks(id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn uninstall_account_hooks(
    bridge: State<'_, Bridge>,
    id: String,
) -> Result<AccountInfo, String> {
    bridge
        .uninstall_account_hooks(id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_quotas(bridge: State<'_, Bridge>) -> Result<Vec<AccountQuota>, String> {
    bridge.list_quotas().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_status(bridge: State<'_, Bridge>) -> Result<Vec<AcpAdapterStatus>, String> {
    bridge.acp_status().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn acp_install(
    bridge: State<'_, Bridge>,
    agent: AgentKind,
) -> Result<AcpAdapterStatus, String> {
    bridge.acp_install(agent).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn chat_prompt(
    bridge: State<'_, Bridge>,
    id: String,
    text: String,
) -> Result<(), String> {
    bridge
        .chat_prompt(id, text)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn chat_permission(
    bridge: State<'_, Bridge>,
    id: String,
    request_id: String,
    choice: PermissionChoice,
) -> Result<(), String> {
    bridge
        .chat_permission(id, request_id, choice)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn chat_cancel(bridge: State<'_, Bridge>, id: String) -> Result<(), String> {
    bridge.chat_cancel(id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn chat_history(bridge: State<'_, Bridge>, id: String) -> Result<Vec<ChatEvent>, String> {
    bridge.chat_history(id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn chat_search(
    bridge: State<'_, Bridge>,
    id: String,
    q: String,
    who: String,
) -> Result<serde_json::Value, String> {
    bridge
        .chat_search(id, q, who)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn search_global(
    bridge: State<'_, Bridge>,
    q: String,
    limit: usize,
) -> Result<serde_json::Value, String> {
    bridge
        .search_global(q, limit)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn search_reset_index(bridge: State<'_, Bridge>) -> Result<(), String> {
    bridge.reset_search_index().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn chat_terminal_command(
    bridge: State<'_, Bridge>,
    id: String,
) -> Result<Option<Vec<String>>, String> {
    bridge
        .chat_terminal_command(id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn worktree_suggest_branch(
    bridge: State<'_, Bridge>,
    project_id: String,
    agent: Option<String>,
    title: Option<String>,
) -> Result<WorktreeSuggestBranchResult, String> {
    bridge
        .worktree_suggest_branch(WorktreeSuggestBranchParams {
            project_id,
            agent,
            title,
        })
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn worktree_branches(
    bridge: State<'_, Bridge>,
    project_id: String,
) -> Result<WorktreeBranchesResult, String> {
    bridge
        .worktree_branches(project_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn worktree_create(
    bridge: State<'_, Bridge>,
    project_id: String,
    branch: Option<String>,
    base: Option<String>,
    agent: Option<String>,
    title: Option<String>,
    remote: Option<String>,
) -> Result<WorktreeInfo, String> {
    bridge
        .worktree_create(WorktreeCreateParams {
            project_id,
            branch,
            base,
            agent,
            title,
            remote,
        })
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn worktree_list(
    bridge: State<'_, Bridge>,
    project_id: String,
) -> Result<Vec<WorktreeListItem>, String> {
    bridge
        .worktree_list(project_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn worktree_merge(bridge: State<'_, Bridge>, id: String) -> Result<WorktreeInfo, String> {
    bridge.worktree_merge(id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn worktree_remove(
    bridge: State<'_, Bridge>,
    id: String,
    confirm_loss: bool,
) -> Result<(), String> {
    bridge
        .worktree_remove(id, confirm_loss)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn open_path(
    bridge: State<'_, Bridge>,
    path: String,
    line: Option<u32>,
    target: OpenTarget,
) -> Result<(), String> {
    bridge
        .open_path(PathBuf::from(path), line, target)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn open_exists(
    bridge: State<'_, Bridge>,
    cwd: String,
    path: String,
) -> Result<OpenExistsResult, String> {
    bridge
        .open_exists(PathBuf::from(cwd), path)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn discover_projects(
    bridge: State<'_, Bridge>,
) -> Result<Vec<DiscoveredProject>, String> {
    bridge.discover_projects().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn discover_accounts(
    bridge: State<'_, Bridge>,
) -> Result<Vec<DiscoveredAccount>, String> {
    bridge.discover_accounts().await.map_err(|e| e.to_string())
}

pub(crate) fn pas_data_dir_path() -> Result<PathBuf, String> {
    if let Some(xdg) = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
        return Ok(PathBuf::from(xdg).join("pas"));
    }
    if let Some(home) = std::env::var_os("HOME").filter(|v| !v.is_empty()) {
        return Ok(PathBuf::from(home).join(".local").join("share").join("pas"));
    }
    Err("No se encontró HOME ni XDG_DATA_HOME para ubicar los datos de pas.".into())
}

#[tauri::command]
pub fn pas_data_dir() -> Result<String, String> {
    Ok(pas_data_dir_path()?.to_string_lossy().into_owned())
}

fn resolve_visual_path(session_id: &str, file: &str) -> Result<PathBuf, String> {
    if session_id.is_empty()
        || session_id.contains('/')
        || session_id.contains('\\')
        || session_id == "."
        || session_id == ".."
    {
        return Err("Identificador de sesión inválido.".into());
    }
    let rel = Path::new(file);
    if rel.is_absolute()
        || rel.components().any(|c| {
            matches!(
                c,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err("Ruta de visual inválida.".into());
    }
    let chat_dir = pas_data_dir_path()?.join("chats").join(session_id);
    let canon_dir = std::fs::canonicalize(&chat_dir)
        .map_err(|err| format!("No se encontró la carpeta del chat: {err}"))?;
    let candidate = canon_dir.join(rel);
    let canon_file = std::fs::canonicalize(&candidate)
        .map_err(|err| format!("No se encontró el visual {file}: {err}"))?;
    if !canon_file.starts_with(&canon_dir) {
        return Err("El archivo está fuera de la carpeta del chat.".into());
    }
    Ok(canon_file)
}

#[tauri::command]
pub fn chat_read_visual(session_id: String, file: String) -> Result<String, String> {
    let path = resolve_visual_path(&session_id, &file)?;
    std::fs::read_to_string(&path).map_err(|err| format!("No se pudo leer el visual {file}: {err}"))
}

#[tauri::command]
pub fn chat_open_visual(session_id: String, file: String) -> Result<(), String> {
    let path = resolve_visual_path(&session_id, &file)?;
    #[cfg(target_os = "linux")]
    let status = std::process::Command::new("xdg-open").arg(&path).spawn();
    #[cfg(target_os = "macos")]
    let status = std::process::Command::new("open").arg(&path).spawn();
    #[cfg(target_os = "windows")]
    let status = std::process::Command::new("cmd")
        .args(["/C", "start", ""])
        .arg(&path)
        .spawn();
    status
        .map(|_| ())
        .map_err(|err| format!("No se pudo abrir el visual en el navegador: {err}"))
}

#[tauri::command]
pub fn default_agy_dir() -> Result<String, String> {
    if let Some(home) = std::env::var_os("HOME").filter(|v| !v.is_empty()) {
        return Ok(PathBuf::from(home)
            .join(".gemini")
            .to_string_lossy()
            .into_owned());
    }
    Err("No se encontró HOME para ubicar la carpeta de agy.".into())
}

#[tauri::command]
pub async fn session_input(
    bridge: State<'_, Bridge>,
    id: String,
    data_b64: String,
) -> Result<(), String> {
    bridge
        .session_input(id, data_b64)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn session_resize(
    bridge: State<'_, Bridge>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    bridge
        .session_resize(id, cols, rows)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn session_snapshot(
    bridge: State<'_, Bridge>,
    id: String,
) -> Result<SnapshotResult, String> {
    bridge.session_snapshot(id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn subscribe(bridge: State<'_, Bridge>, id: String) -> Result<(), String> {
    bridge.subscribe(id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn unsubscribe(bridge: State<'_, Bridge>, id: String) -> Result<(), String> {
    bridge.unsubscribe(id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn reconnect(bridge: State<'_, Bridge>) {
    bridge.reconnect();
}

fn layout_file_path() -> Result<PathBuf, String> {
    if let Some(xdg) = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
        return Ok(PathBuf::from(xdg).join("pas").join("gui-layout.json"));
    }
    if let Some(home) = std::env::var_os("HOME").filter(|v| !v.is_empty()) {
        return Ok(PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("pas")
            .join("gui-layout.json"));
    }
    Err("No se encontró HOME ni XDG_DATA_HOME para guardar el layout.".into())
}

#[tauri::command]
pub fn load_layout() -> Result<Option<String>, String> {
    let path = layout_file_path()?;
    match std::fs::read_to_string(&path) {
        Ok(content) => Ok(Some(content)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(format!(
            "No se pudo leer el layout guardado en {}: {err}",
            path.display()
        )),
    }
}

#[tauri::command]
pub fn save_layout(json: String) -> Result<(), String> {
    let path = layout_file_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|err| {
            format!(
                "No se pudo crear la carpeta {} para guardar el layout: {err}",
                parent.display()
            )
        })?;
    }
    std::fs::write(&path, json)
        .map_err(|err| format!("No se pudo guardar el layout en {}: {err}", path.display()))
}

#[tauri::command]
pub async fn terminal_settings(bridge: State<'_, Bridge>) -> Result<serde_json::Value, String> {
    bridge
        .call_json("terminal.settings", serde_json::json!({}))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn terminal_import_preview(
    bridge: State<'_, Bridge>,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json("terminal.import_preview", serde_json::json!({}))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn terminal_import_apply(
    bridge: State<'_, Bridge>,
    with_colors: bool,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json(
            "terminal.import_apply",
            serde_json::json!({ "with_colors": with_colors }),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn agents_versions(bridge: State<'_, Bridge>) -> Result<serde_json::Value, String> {
    bridge
        .call_json("agents.versions", serde_json::json!({}))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn agents_update(
    bridge: State<'_, Bridge>,
    agent: AgentKind,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json("agents.update", serde_json::json!({ "agent": agent }))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn read_keybindings(bridge: State<'_, Bridge>) -> Result<serde_json::Value, String> {
    bridge
        .call_json("config.read_keybindings", serde_json::json!({}))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn write_keybindings(bridge: State<'_, Bridge>, json: String) -> Result<(), String> {
    bridge
        .call_json(
            "config.write_keybindings",
            serde_json::json!({ "json": json }),
        )
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn rename_session(
    bridge: State<'_, Bridge>,
    id: String,
    title: String,
) -> Result<SessionInfo, String> {
    let val = bridge
        .call_json(
            "session.rename",
            serde_json::json!({ "id": id, "title": title }),
        )
        .await
        .map_err(|e| e.to_string())?;
    serde_json::from_value(val).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ports_get(
    bridge: State<'_, Bridge>,
    project_id: String,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json("ports.get", serde_json::json!({ "project_id": project_id }))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ports_set(
    bridge: State<'_, Bridge>,
    project_id: String,
    base: u16,
    size: u16,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json(
            "ports.set",
            serde_json::json!({ "project_id": project_id, "base": base, "size": size }),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ports_watch(
    bridge: State<'_, Bridge>,
    project_id: String,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json(
            "ports.watch",
            serde_json::json!({ "project_id": project_id }),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ports_unwatch(bridge: State<'_, Bridge>, watcher_id: u64) -> Result<(), String> {
    bridge
        .call_json(
            "ports.unwatch",
            serde_json::json!({ "watcher_id": watcher_id }),
        )
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn setup_get(
    bridge: State<'_, Bridge>,
    project_id: String,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json("setup.get", serde_json::json!({ "project_id": project_id }))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn setup_save(
    bridge: State<'_, Bridge>,
    project_id: String,
    target: String,
    config: serde_json::Value,
) -> Result<(), String> {
    bridge
        .call_json(
            "setup.save",
            serde_json::json!({ "project_id": project_id, "target": target, "config": config }),
        )
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn setup_trust(
    bridge: State<'_, Bridge>,
    project_id: String,
    hash: String,
) -> Result<(), String> {
    bridge
        .call_json(
            "setup.trust",
            serde_json::json!({ "project_id": project_id, "hash": hash }),
        )
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn setup_convert_orca_yaml(
    bridge: State<'_, Bridge>,
    project_id: String,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json(
            "setup.convert_orca_yaml",
            serde_json::json!({ "project_id": project_id }),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn setup_retry(
    bridge: State<'_, Bridge>,
    session_id: String,
    from_step: usize,
) -> Result<(), String> {
    bridge
        .call_json(
            "setup.retry",
            serde_json::json!({ "session_id": session_id, "from_step": from_step }),
        )
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn setup_skip_and_start(
    bridge: State<'_, Bridge>,
    session_id: String,
) -> Result<(), String> {
    bridge
        .call_json(
            "setup.skip_and_start",
            serde_json::json!({ "session_id": session_id }),
        )
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn setup_cancel(bridge: State<'_, Bridge>, session_id: String) -> Result<(), String> {
    bridge
        .call_json(
            "setup.cancel",
            serde_json::json!({ "session_id": session_id }),
        )
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn setup_test(
    bridge: State<'_, Bridge>,
    project_id: String,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json(
            "setup.test",
            serde_json::json!({ "project_id": project_id }),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn checkpoint_list(
    bridge: State<'_, Bridge>,
    session_id: String,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json(
            "checkpoint.list",
            serde_json::json!({ "session_id": session_id }),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn checkpoint_plan(
    bridge: State<'_, Bridge>,
    session_id: String,
    seq: u32,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json(
            "checkpoint.plan",
            serde_json::json!({ "session_id": session_id, "seq": seq }),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn checkpoint_restore(
    bridge: State<'_, Bridge>,
    session_id: String,
    seq: u32,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json(
            "checkpoint.restore",
            serde_json::json!({ "session_id": session_id, "seq": seq }),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn checkpoint_note(
    bridge: State<'_, Bridge>,
    session_id: String,
    seq: u32,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json(
            "checkpoint.note",
            serde_json::json!({ "session_id": session_id, "seq": seq }),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn session_send(
    bridge: State<'_, Bridge>,
    id: String,
    text: String,
    enter: bool,
) -> Result<(), String> {
    bridge
        .call_json(
            "session.send",
            serde_json::json!({ "id": id, "text": text, "enter": enter }),
        )
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn pas_rpc(
    bridge: State<'_, Bridge>,
    method: String,
    params: serde_json::Value,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json(&method, params)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ssh_remote_connect(
    bridge: State<'_, Bridge>,
    host_id: String,
) -> Result<serde_json::Value, String> {
    bridge
        .remote_connect(&host_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn pas_remote_rpc(
    bridge: State<'_, Bridge>,
    host: String,
    method: String,
    params: serde_json::Value,
) -> Result<serde_json::Value, String> {
    bridge
        .call_remote_json(&host, &method, params)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn pr_request(
    bridge: State<'_, Bridge>,
    method: String,
    params: serde_json::Value,
) -> Result<serde_json::Value, String> {
    match method.as_str() {
        "pr.prepare" | "pr.create" | "pr.refresh" | "pr.send_failure" | "pr.failure_log"
        | "pr.send_comment" | "git.rules.get" | "git.rules.set" => {}
        _ => return Err("No conozco esa acción del PR. Volvé a intentar.".into()),
    }
    bridge
        .call_json(&method, params)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn diff_get(
    bridge: State<'_, Bridge>,
    session_id: String,
    scope: serde_json::Value,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json(
            "diff.get",
            serde_json::json!({ "session_id": session_id, "scope": scope }),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn notes_list(
    bridge: State<'_, Bridge>,
    session_id: String,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json(
            "notes.list",
            serde_json::json!({ "session_id": session_id }),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn notes_create(
    bridge: State<'_, Bridge>,
    params: serde_json::Value,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json("notes.create", params)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn notes_update(
    bridge: State<'_, Bridge>,
    id: i64,
    body: String,
) -> Result<serde_json::Value, String> {
    bridge
        .call_json(
            "notes.update",
            serde_json::json!({ "id": id, "body": body }),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn notes_delete(bridge: State<'_, Bridge>, id: i64) -> Result<(), String> {
    bridge
        .call_json("notes.delete", serde_json::json!({ "id": id }))
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn notes_delete_sent(
    bridge: State<'_, Bridge>,
    session_id: String,
) -> Result<(), String> {
    bridge
        .call_json(
            "notes.delete_sent",
            serde_json::json!({ "session_id": session_id }),
        )
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn notes_mark_sent(bridge: State<'_, Bridge>, ids: Vec<i64>) -> Result<(), String> {
    bridge
        .call_json("notes.mark_sent", serde_json::json!({ "ids": ids }))
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn app_icon_set(
    app: tauri::AppHandle,
    bridge: State<'_, Bridge>,
    variant: String,
    custom_path: Option<String>,
) -> Result<(), String> {
    let icons_root = crate::app_icon::hicolor_icons_root()?;
    let data_dir = pas_data_dir_path()?;
    let custom_dest = crate::app_icon::custom_icon_path(&data_dir);
    let custom_ref = custom_path.as_deref().map(Path::new);

    let icon =
        crate::app_icon::prepare_and_apply_icon(&variant, custom_ref, &icons_root, &custom_dest)?;

    let current = bridge
        .call_json("config.appearance_get", serde_json::json!({}))
        .await
        .map_err(|e| e.to_string())?;
    let mut settings = current
        .get("settings")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));
    if let Some(obj) = settings.as_object_mut() {
        obj.insert("app_icon".to_string(), serde_json::Value::String(variant));
    } else {
        settings = serde_json::json!({ "app_icon": variant });
    }
    bridge
        .call_json("config.appearance_set", settings)
        .await
        .map_err(|e| e.to_string())?;

    for win in tauri::Manager::webview_windows(&app).values() {
        let _ = win.set_icon(icon.clone());
    }
    Ok(())
}

pub(crate) async fn apply_saved_icon_to_window(app: tauri::AppHandle, label: Option<String>) {
    let Some(bridge) = tauri::Manager::try_state::<Bridge>(&app) else {
        return;
    };
    let Ok(res) = bridge
        .call_json("config.appearance_get", serde_json::json!({}))
        .await
    else {
        return;
    };
    let Some(variant) = res
        .get("settings")
        .and_then(|s| s.get("app_icon"))
        .and_then(|v| v.as_str())
    else {
        return;
    };
    let Ok(data_dir) = pas_data_dir_path() else {
        return;
    };
    let Ok(icon) = crate::app_icon::saved_window_icon(variant, &data_dir) else {
        return;
    };
    match label {
        Some(target) => {
            if let Some(win) = tauri::Manager::get_webview_window(&app, &target) {
                let _ = win.set_icon(icon);
            }
        }
        None => {
            for win in tauri::Manager::webview_windows(&app).values() {
                let _ = win.set_icon(icon.clone());
            }
        }
    }
}
