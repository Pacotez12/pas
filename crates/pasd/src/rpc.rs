use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use pas_core::protocol::{
    AccountAddParams, AccountOrderParams, AccountRemoveParams, AccountRenameParams,
    AccountUpdateParams, AcpInstallParams, AgentsUpdateParams, ChatPermissionParams,
    ChatPromptParams, ChatSetModeParams, ChatSetModelParams, CheckpointListParams,
    CheckpointSeqParams, ClaudeConversationsParams, CreateParams, CreateResult, DiffGetParams,
    ERR_ACCOUNT_ALREADY_EXISTS, ERR_ACCOUNT_DIR_INVALID, ERR_ACCOUNT_NOT_FOUND,
    ERR_GROUP_ALREADY_EXISTS, ERR_GROUP_NOT_FOUND, ERR_HOOKS_CONFIG_INVALID, ERR_INVALID_PARAMS,
    ERR_METHOD_NOT_FOUND, ERR_NOT_A_GIT_REPO, ERR_PROJECT_ALREADY_EXISTS, ERR_PROJECT_NOT_FOUND,
    ERR_WORKTREE_NOT_FOUND, ExternalResumeParams, GithubListParams, GroupCreateParams,
    GroupRenameParams, GuiFocusParams, HookParams, IdParams, InputParams, KeybindingsWriteParams,
    ListParams, METHOD_ACCOUNT_ADD, METHOD_ACCOUNT_DISCOVER, METHOD_ACCOUNT_INSTALL_HOOKS,
    METHOD_ACCOUNT_LIST, METHOD_ACCOUNT_ORDER, METHOD_ACCOUNT_ORDER_GET, METHOD_ACCOUNT_REMOVE,
    METHOD_ACCOUNT_RENAME, METHOD_ACCOUNT_UNINSTALL_HOOKS, METHOD_ACCOUNT_UPDATE,
    METHOD_ACP_INSTALL, METHOD_ACP_STATUS, METHOD_AGENTS_UPDATE, METHOD_AGENTS_VERSIONS,
    METHOD_CHAT_CANCEL, METHOD_CHAT_HISTORY, METHOD_CHAT_PERMISSION, METHOD_CHAT_PROMPT,
    METHOD_CHAT_SET_MODE, METHOD_CHAT_SET_MODEL, METHOD_CHAT_TERMINAL_COMMAND,
    METHOD_CHECKPOINT_LIST, METHOD_CHECKPOINT_NOTE, METHOD_CHECKPOINT_PLAN,
    METHOD_CHECKPOINT_RESTORE, METHOD_CLAUDE_CONVERSATIONS, METHOD_CONFIG_READ_KEYBINDINGS,
    METHOD_CONFIG_WRITE_KEYBINDINGS, METHOD_CONVERSATION_ADOPT, METHOD_DAEMON_PING,
    METHOD_DIFF_GET, METHOD_EXTERNAL_LIST, METHOD_EXTERNAL_RESUME, METHOD_GITHUB_LIST,
    METHOD_GROUP_CREATE, METHOD_GROUP_LIST, METHOD_GROUP_RENAME, METHOD_GUI_FOCUS,
    METHOD_NOTES_CREATE, METHOD_NOTES_DELETE, METHOD_NOTES_DELETE_SENT, METHOD_NOTES_LIST,
    METHOD_NOTES_MARK_SENT, METHOD_NOTES_UPDATE, METHOD_NOTIFY_STATUS, METHOD_OPEN_EXISTS,
    METHOD_OPEN_PATH, METHOD_PORTS_GET, METHOD_PORTS_SET, METHOD_PORTS_UNWATCH, METHOD_PORTS_WATCH,
    METHOD_POWER_STATUS, METHOD_PROJECT_ADD, METHOD_PROJECT_CLONE, METHOD_PROJECT_CREATE,
    METHOD_PROJECT_DISCOVER, METHOD_PROJECT_LIST, METHOD_PROJECT_MOVE, METHOD_PROJECT_REMOVE,
    METHOD_PROJECT_RENAME, METHOD_PROJECT_UNPIN, METHOD_QUICK_LIST, METHOD_QUICK_NEW,
    METHOD_QUICK_OPEN, METHOD_QUOTA_LIST, METHOD_QUOTA_REFRESH, METHOD_QUOTA_REFRESH_NOW,
    METHOD_QUOTA_REFRESH_STATE, METHOD_QUOTA_REPORT, METHOD_RECURRING_CREATE,
    METHOD_RECURRING_DELETE, METHOD_RECURRING_LIST, METHOD_RECURRING_PREVIEW,
    METHOD_RECURRING_RUN_NOW, METHOD_RECURRING_SET_ENABLED, METHOD_RECURRING_SKIP_NEXT,
    METHOD_RECURRING_TRY, METHOD_RECURRING_UPDATE, METHOD_RECURRING_WEEK, METHOD_REPO_ASSOCIATE,
    METHOD_REPO_GH_ACCOUNTS, METHOD_REPO_GH_REPOS, METHOD_REPO_INSPECT,
    METHOD_SESSION_CANCEL_ACCOUNT_SWITCH, METHOD_SESSION_CLEAR_SCROLLBACK, METHOD_SESSION_CREATE,
    METHOD_SESSION_HOOK, METHOD_SESSION_INPUT, METHOD_SESSION_KEEP, METHOD_SESSION_KILL,
    METHOD_SESSION_LIST, METHOD_SESSION_READ, METHOD_SESSION_REMOVE, METHOD_SESSION_RENAME,
    METHOD_SESSION_RESIZE, METHOD_SESSION_RESUME, METHOD_SESSION_SEND, METHOD_SESSION_SNAPSHOT,
    METHOD_SESSION_SWITCH_ACCOUNT, METHOD_SESSION_TO_CHAT, METHOD_SESSION_WAIT,
    METHOD_SETUP_CANCEL, METHOD_SETUP_CONVERT_ORCA_YAML, METHOD_SETUP_GET, METHOD_SETUP_RETRY,
    METHOD_SETUP_SAVE, METHOD_SETUP_SKIP_AND_START, METHOD_SETUP_TEST, METHOD_SETUP_TRUST,
    METHOD_SSH_ANSWER, METHOD_SSH_ASKPASS, METHOD_SSH_CONNECT, METHOD_SSH_DISCONNECT,
    METHOD_SSH_HOST_ADD, METHOD_SSH_HOST_REMOVE, METHOD_SSH_HOST_UPDATE, METHOD_SSH_HOSTS,
    METHOD_SSH_OPEN_VSCODE, METHOD_SSH_REFRESH, METHOD_SSH_TERMINAL_OPEN, METHOD_SSH_TUNNEL_ADD,
    METHOD_SSH_TUNNEL_OPEN, METHOD_SSH_TUNNEL_REMOVE, METHOD_SSH_TUNNEL_START,
    METHOD_SSH_TUNNEL_STOP, METHOD_SSH_UPLOAD, METHOD_TERMINAL_IMPORT_APPLY,
    METHOD_TERMINAL_IMPORT_PREVIEW, METHOD_TERMINAL_SETTINGS, METHOD_USAGE_QUERY,
    METHOD_USAGE_RESCAN, METHOD_WORKER_AUTO_CLOSE, METHOD_WORKER_KEEP_OPEN,
    METHOD_WORKTREE_BRANCHES, METHOD_WORKTREE_CANCEL, METHOD_WORKTREE_CREATE,
    METHOD_WORKTREE_FETCH, METHOD_WORKTREE_FROM_ISSUE, METHOD_WORKTREE_FROM_PR,
    METHOD_WORKTREE_JOB, METHOD_WORKTREE_LIST, METHOD_WORKTREE_MERGE, METHOD_WORKTREE_REMOVE,
    METHOD_WORKTREE_START, METHOD_WORKTREE_SUGGEST_BRANCH, NotesCreateParams,
    NotesDeleteSentParams, NotesIdParams, NotesListParams, NotesMarkSentParams, NotesUpdateParams,
    OpenExistsParams, OpenPathParams, PingResult, PortsGetParams, PortsSetParams,
    PortsUnwatchParams, PortsWatchParams, ProjectAddParams, ProjectCloneParams,
    ProjectCreateParams, ProjectMoveParams, ProjectRenameParams, QuickListParams, QuickPlaceParams,
    QuotaRefreshStateParams, QuotaReportParams, ReadParams, ReadResult, RepoAssociateParams,
    RepoGhReposParams, Request, ResizeParams, Response, ResumeParams, RpcError, SendParams,
    SendResult, SessionRenameParams, SetupGetParams, SetupRetryParams, SetupSaveParams,
    SetupSessionParams, SetupTrustParams, SnapshotResult, SshAnswerParams, SshAskpassParams,
    SshAskpassResult, SshHostAddParams, SshHostUpdateParams, SshOpenVscodeParams,
    SshTerminalOpenParams, SshTunnelAddParams, SshTunnelIdParams, SshUploadParams,
    SwitchAccountParams, TerminalImportApplyParams, UsageQueryParams, UsageRescanParams,
    WaitParams, WorkerControlParams, WorktreeBranchesParams, WorktreeCreateParams,
    WorktreeFetchParams, WorktreeFromParams, WorktreeListParams, WorktreeRemoveParams,
    WorktreeSuggestBranchParams,
};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::accounts::{self, AccountHooksError};
use crate::claude;
use crate::config::{self, AppearanceSettings, GeneralSettings};
use crate::discover;
use crate::hooks_install::HooksInstallError;
use crate::manager::{Manager, session_error_to_rpc};
use crate::open;
use crate::project_ops;
use crate::ssh::ssh_error_to_rpc;
use crate::store::StoreError;
use crate::worktree;

pub async fn dispatch(mgr: &Manager, req: Request) -> Response {
    let id = req.id;
    match handle(mgr, req).await {
        Ok(val) => Response::ok(id, val),
        Err(err) => Response::err(id, err),
    }
}

async fn handle(mgr: &Manager, req: Request) -> Result<Value, RpcError> {
    match req.method.as_str() {
        "config.general_get" => {
            let path = config::Config::default_path().ok_or_else(|| RpcError {
                code: ERR_INVALID_PARAMS,
                message: "No encontré la ruta de configuración. Revisá HOME y XDG_CONFIG_HOME."
                    .into(),
            })?;
            let settings = config::read_general(&path).map_err(config_error_to_rpc)?;
            Ok(json!({ "settings": settings, "path": path }))
        }
        "config.general_set" => {
            let settings: GeneralSettings = parse_params(req.params)?;
            let path = config::Config::default_path().ok_or_else(|| RpcError {
                code: ERR_INVALID_PARAMS,
                message: "No encontré la ruta de configuración. Revisá HOME y XDG_CONFIG_HOME."
                    .into(),
            })?;
            config::write_general(&path, &settings).map_err(config_error_to_rpc)?;
            mgr.set_general_settings(&settings);
            Ok(json!({ "settings": settings, "path": path }))
        }
        METHOD_ACCOUNT_ORDER => {
            let params: AccountOrderParams = parse_params(req.params)?;
            let accounts = mgr
                .store()
                .set_account_order(params.agent, &params.accounts)
                .map_err(store_error_to_rpc)?;
            Ok(json!({ "agent": params.agent, "accounts": accounts }))
        }
        METHOD_ACCOUNT_ORDER_GET => {
            #[derive(serde::Deserialize)]
            struct Params {
                agent: pas_core::protocol::AgentKind,
            }
            let params: Params = parse_params(req.params)?;
            let accounts = mgr
                .store()
                .account_order(params.agent)
                .map_err(store_error_to_rpc)?;
            Ok(json!({ "agent": params.agent, "accounts": accounts }))
        }
        "config.appearance_get" => {
            let path = config::Config::default_path().ok_or_else(|| RpcError {
                code: ERR_INVALID_PARAMS,
                message: "No encontré la ruta de configuración. Revisá HOME y XDG_CONFIG_HOME."
                    .into(),
            })?;
            let settings = config::read_appearance(&path).map_err(config_error_to_rpc)?;
            Ok(json!({ "settings": settings, "path": path }))
        }
        "config.appearance_set" => {
            let settings: AppearanceSettings = parse_params(req.params)?;
            let path = config::Config::default_path().ok_or_else(|| RpcError {
                code: ERR_INVALID_PARAMS,
                message: "No encontré la ruta de configuración. Revisá HOME y XDG_CONFIG_HOME."
                    .into(),
            })?;
            config::write_appearance(&path, &settings).map_err(config_error_to_rpc)?;
            mgr.set_quota_warn_percent(settings.quota_warn_percent as f32);
            Ok(json!({ "settings": settings, "path": path }))
        }
        METHOD_POWER_STATUS => {
            Ok(serde_json::to_value(mgr.power_status()).unwrap_or_else(|_| json!({})))
        }
        "git.identity" => {
            #[derive(serde::Deserialize)]
            struct Params {
                session_id: String,
            }
            let params: Params = parse_params(req.params)?;
            let session = mgr.get(&params.session_id)?;
            let cwd = session.info().cwd;
            let identity =
                tokio::task::spawn_blocking(move || crate::git_identity::identity_for_path(&cwd))
                    .await
                    .map_err(|_| RpcError {
                        code: ERR_INVALID_PARAMS,
                        message: "No pude leer la identidad Git.".into(),
                    })?
                    .map_err(|message| RpcError {
                        code: ERR_INVALID_PARAMS,
                        message,
                    })?;
            Ok(serde_json::to_value(identity).unwrap_or_else(|_| json!({})))
        }
        "trust.get" => {
            #[derive(serde::Deserialize)]
            struct Params {
                project_id: String,
                agent: pas_core::protocol::AgentKind,
            }
            let p: Params = parse_params(req.params)?;
            let granted = mgr
                .store()
                .trust_get(&p.project_id, p.agent.as_str())
                .map_err(store_error_to_rpc)?;
            Ok(json!({"granted": granted}))
        }
        "trust.set" => {
            #[derive(serde::Deserialize)]
            struct Params {
                project_id: String,
                agent: pas_core::protocol::AgentKind,
                granted: bool,
            }
            let p: Params = parse_params(req.params)?;
            let project = mgr
                .store()
                .get_project(&p.project_id)
                .map_err(store_error_to_rpc)?;
            if p.granted {
                let home = std::env::var_os("HOME")
                    .map(std::path::PathBuf::from)
                    .ok_or_else(|| RpcError {
                        code: ERR_INVALID_PARAMS,
                        message:
                            "No encontré la carpeta de inicio. Revisá HOME y volvé a intentar."
                                .into(),
                    })?;
                let result = match p.agent {
                    pas_core::protocol::AgentKind::Claude => {
                        crate::agent_trust::mark_claude(&home.join(".claude.json"), &project.path)
                    }
                    pas_core::protocol::AgentKind::Agy => crate::agent_trust::mark_agy(
                        &home.join(".gemini/antigravity-cli/settings.json"),
                        &project.path,
                    ),
                    pas_core::protocol::AgentKind::Codex => crate::agent_trust::mark_codex(
                        &home.join(".codex/config.toml"),
                        &project.path,
                    ),
                };
                result.map_err(|e| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: e.to_string(),
                })?;
            }
            mgr.store()
                .trust_set(&p.project_id, p.agent.as_str(), p.granted)
                .map_err(store_error_to_rpc)?;
            Ok(json!({}))
        }
        "ext.list" => {
            let home = std::env::var_os("HOME")
                .map(std::path::PathBuf::from)
                .ok_or_else(|| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "No encontré la carpeta de inicio. Revisá HOME y volvé a intentar."
                        .into(),
                })?;
            let accounts = accounts::list_accounts(mgr.store()).map_err(store_error_to_rpc)?;
            let skills =
                tokio::task::spawn_blocking(move || crate::ext::scan_skills(&home, &accounts))
                    .await
                    .map_err(|_| RpcError {
                        code: ERR_INVALID_PARAMS,
                        message: "No pude leer las skills. Volvé a intentar.".into(),
                    })?
                    .map_err(|e| RpcError {
                        code: ERR_INVALID_PARAMS,
                        message: format!("No pude leer las skills: {e}. Volvé a intentar."),
                    })?;
            let home = std::env::var_os("HOME")
                .map(std::path::PathBuf::from)
                .unwrap();
            let accounts = accounts::list_accounts(mgr.store()).map_err(store_error_to_rpc)?;
            let mcp = tokio::task::spawn_blocking(move || crate::ext::scan_mcp(&home, &accounts))
                .await
                .map_err(|_| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "No pude leer los servidores MCP. Volvé a intentar.".into(),
                })?
                .map_err(|e| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: format!("No pude leer los servidores MCP: {e}. Volvé a intentar."),
                })?;
            Ok(json!({ "skills": skills, "mcp": mcp }))
        }
        "ext.skill_link" | "ext.skill_promote" | "ext.skill_diff" => {
            #[derive(serde::Deserialize)]
            struct Params {
                name: String,
                agent: pas_core::protocol::AgentKind,
            }
            let p: Params = parse_params(req.params)?;
            let home = std::env::var_os("HOME")
                .map(std::path::PathBuf::from)
                .ok_or_else(|| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "No encontré la carpeta de inicio. Revisá HOME y volvé a intentar."
                        .into(),
                })?;
            let value = match req.method.as_str() {
                "ext.skill_link" => {
                    crate::ext::skills_ops::link_skill(&home, &p.name, p.agent).map(|_| json!({}))
                }
                "ext.skill_promote" => {
                    crate::ext::skills_ops::promote_skill(&home, &p.name, p.agent)
                        .map(|_| json!({}))
                }
                _ => crate::ext::skills_ops::diff_skill(&home, &p.name, p.agent)
                    .map(|diff| json!({"diff": diff})),
            };
            value.map_err(|e| RpcError {
                code: ERR_INVALID_PARAMS,
                message: e.to_string(),
            })
        }
        "ext.mcp_preview" | "ext.mcp_copy" => {
            #[derive(serde::Deserialize)]
            struct Params {
                name: String,
                from: pas_core::protocol::AgentKind,
                to: pas_core::protocol::AgentKind,
            }
            let p: Params = parse_params(req.params)?;
            let home = std::env::var_os("HOME")
                .map(std::path::PathBuf::from)
                .ok_or_else(|| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "No encontré la carpeta de inicio. Revisá HOME y volvé a intentar."
                        .into(),
                })?;
            let accounts = accounts::list_accounts(mgr.store()).map_err(store_error_to_rpc)?;
            let rows = crate::ext::scan_mcp(&home, &accounts).map_err(|e| RpcError {
                code: ERR_INVALID_PARAMS,
                message: e.to_string(),
            })?;
            let row = rows
                .into_iter()
                .find(|r| r.name == p.name)
                .ok_or_else(|| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "No encontré ese servidor MCP. Actualizá la vista y volvé a intentar."
                        .into(),
                })?;
            let def = row.defs.get(p.from.as_str()).and_then(|d| d.as_ref()).ok_or_else(|| RpcError { code: ERR_INVALID_PARAMS, message: "La cuenta de origen no tiene ese servidor MCP. Actualizá la vista y volvé a intentar.".into() })?;
            let (argv, skipped_secrets) = crate::ext::mcp_ops::build_argv(def, p.to, &p.name);
            if req.method == "ext.mcp_copy" {
                let (program, args) = argv.split_first().ok_or_else(|| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message:
                        "No pude armar el comando MCP. Revisá la definición y volvé a intentar."
                            .into(),
                })?;
                let output = std::process::Command::new(program).args(args).output().map_err(|e| RpcError { code: ERR_INVALID_PARAMS, message: format!("No pude ejecutar {program}: {e}. Revisá que esté instalado y volvé a intentar.") })?;
                if !output.status.success() {
                    let detail = String::from_utf8_lossy(&output.stderr)
                        .lines()
                        .next()
                        .unwrap_or("el comando falló")
                        .to_string();
                    return Err(RpcError {
                        code: ERR_INVALID_PARAMS,
                        message: format!(
                            "{program} terminó con código {}: {detail}.",
                            output.status.code().unwrap_or(-1)
                        ),
                    });
                }
                Ok(json!({"skipped_secrets": skipped_secrets}))
            } else {
                Ok(json!({"argv": argv, "skipped_secrets": skipped_secrets}))
            }
        }
        "scheduled.create" => {
            #[derive(serde::Deserialize)]
            struct Params {
                session_id: String,
                text: String,
                trigger: Value,
            }
            let params: Params = parse_params(req.params)?;
            let text = params.text.trim();
            if text.is_empty() {
                return Err(RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "El mensaje está vacío. Escribí un mensaje y volvé a intentar.".into(),
                });
            }
            let due_at = params
                .trigger
                .get("at")
                .or_else(|| params.trigger.get("quota_reset"))
                .and_then(|v| v.get("ts"))
                .and_then(Value::as_i64)
                .ok_or_else(|| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "La hora no es válida. Elegí otra y volvé a intentar.".into(),
                })?;
            if due_at <= crate::quota::now_unix_secs() {
                return Err(RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "Esa hora ya pasó. Elegí una hora futura y volvé a intentar.".into(),
                });
            }
            let id = format!(
                "scheduled-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            );
            let trigger_json = params.trigger.to_string();
            mgr.get(&params.session_id)?;
            mgr.store()
                .scheduled_create_with_trigger(
                    &id,
                    &params.session_id,
                    text,
                    &trigger_json,
                    due_at,
                    crate::quota::now_unix_secs(),
                )
                .map_err(store_error_to_rpc)?;
            mgr.scheduled_changed(&id);
            Ok(json!({"id": id}))
        }
        "scheduled.update" => {
            #[derive(serde::Deserialize)]
            struct Params {
                id: String,
                text: Option<String>,
                trigger: Option<Value>,
            }
            let params: Params = parse_params(req.params)?;
            if params.text.as_ref().is_some_and(|s| s.trim().is_empty()) {
                return Err(RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "El mensaje está vacío. Escribí un mensaje y volvé a intentar.".into(),
                });
            }
            let trigger = match params.trigger.as_ref() {
                Some(v) => Some((
                    v.to_string(),
                    v.get("at")
                        .or_else(|| v.get("quota_reset"))
                        .and_then(|v| v.get("ts"))
                        .and_then(Value::as_i64)
                        .ok_or_else(|| RpcError {
                            code: ERR_INVALID_PARAMS,
                            message: "La hora no es válida. Elegí otra y volvé a intentar.".into(),
                        })?,
                )),
                None => None,
            };
            if trigger
                .as_ref()
                .is_some_and(|(_, ts)| *ts <= crate::quota::now_unix_secs())
            {
                return Err(RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "Esa hora ya pasó. Elegí una hora futura y volvé a intentar.".into(),
                });
            }
            if !mgr
                .store()
                .scheduled_update(
                    &params.id,
                    params.text.as_deref(),
                    trigger.as_ref().map(|(s, t)| (s.as_str(), *t)),
                )
                .map_err(store_error_to_rpc)?
            {
                return Err(RpcError { code: ERR_INVALID_PARAMS, message: "No encontré un mensaje programado pendiente. Revisá la lista y volvé a intentar.".into() });
            }
            mgr.scheduled_changed(&params.id);
            Ok(json!({}))
        }
        "scheduled.cancel" => {
            let params: IdParams = parse_params(req.params)?;
            if !mgr
                .store()
                .scheduled_cancel(&params.id)
                .map_err(store_error_to_rpc)?
            {
                return Err(RpcError { code: ERR_INVALID_PARAMS, message: "No encontré un mensaje programado pendiente. Revisá la lista y volvé a intentar.".into() });
            }
            mgr.scheduled_changed(&params.id);
            Ok(json!({}))
        }
        "scheduled.send_now" => {
            let params: IdParams = parse_params(req.params)?;
            mgr.scheduled_send_now(&params.id).await?;
            Ok(json!({}))
        }
        "scheduled.list" => {
            #[derive(serde::Deserialize)]
            struct Params {
                session_id: Option<String>,
            }
            let params: Params = parse_params(req.params)?;
            ok_json(
                mgr.store()
                    .scheduled_list(params.session_id.as_deref())
                    .map_err(store_error_to_rpc)?,
            )
        }
        "handoff.targets" => {
            #[derive(serde::Deserialize)]
            struct Params {
                session_id: String,
            }
            let p: Params = parse_params(req.params)?;
            mgr.get(&p.session_id)?;
            let open = mgr.list().into_iter().filter(|s| s.id != p.session_id && !matches!(s.state, pas_core::protocol::SessionState::Exited { .. })).map(|s| json!({"session_id":s.id,"title":s.title,"agent":s.command.first(),"project":s.cwd,"state":s.state,"enabled":matches!(s.state,pas_core::protocol::SessionState::Idle),"reason":if matches!(s.state,pas_core::protocol::SessionState::Idle){Value::Null}else{json!("La sesión está trabajando.")} })).collect::<Vec<_>>();
            Ok(json!({"open":open,"new":[]}))
        }
        "handoff.preview" => {
            #[derive(serde::Deserialize)]
            struct Params {
                session_id: String,
                text: String,
            }
            let p: Params = parse_params(req.params)?;
            let s = mgr.get(&p.session_id)?;
            let command = s.command_name();
            Ok(json!(crate::handoff::summary(
                &s.info().title,
                &command,
                &s.info().cwd.to_string_lossy(),
                "",
                &s.last_line().unwrap_or_default(),
                &[],
                &p.text
            )))
        }
        "handoff.send" => {
            #[derive(serde::Deserialize)]
            struct Params {
                session_id: String,
                target: Value,
                text: String,
                deliver: String,
            }
            let p: Params = parse_params(req.params)?;
            let _from = mgr.get(&p.session_id)?;
            let id = p
                .target
                .get("open")
                .and_then(|v| v.get("id"))
                .and_then(Value::as_str)
                .ok_or_else(|| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "Elegí una sesión abierta y volvé a intentar.".into(),
                })?;
            let target = mgr.get(id)?;
            crate::handoff::validate_target(Some(&target.state())).map_err(|message| RpcError {
                code: ERR_INVALID_PARAMS,
                message: message.into(),
            })?;
            if p.deliver == "compose" {
                return Ok(json!({"session_id": id}));
            }
            let text = crate::manager::expand_fake_arithmetic(&p.text);
            if target.info().mode == pas_core::protocol::Mode::Chat {
                target.chat_prompt(text).map_err(|e| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: e.to_string(),
                })?;
            } else {
                target
                    .send(&text, true)
                    .await
                    .map_err(session_error_to_rpc)?;
            }
            Ok(json!({"session_id":id}))
        }
        "git.rules.get" => {
            #[derive(serde::Deserialize)]
            struct Params {
                scope: String,
            }
            let params: Params = parse_params(req.params)?;
            ok_json(
                mgr.store()
                    .git_rules(&params.scope)
                    .map_err(store_error_to_rpc)?,
            )
        }
        "git.rules.set" => {
            #[derive(serde::Deserialize)]
            struct Params {
                scope: String,
                rules: Vec<crate::pr::rules::GitRule>,
            }
            let params: Params = parse_params(req.params)?;
            for rule in &params.rules {
                if rule.pattern.is_empty()
                    || (rule.is_regex && regex::Regex::new(&rule.pattern).is_err())
                {
                    return Err(RpcError { code: ERR_INVALID_PARAMS, message: "El patrón está vacío o la expresión regular no es válida. Corregilo y volvé a intentar.".into() });
                }
            }
            mgr.store()
                .set_git_rules(&params.scope, &params.rules)
                .map_err(store_error_to_rpc)?;
            Ok(json!({}))
        }
        "pr.prepare" => {
            #[derive(serde::Deserialize)]
            struct Params {
                session_id: String,
            }
            let params: Params = parse_params(req.params)?;
            let info = mgr.get(&params.session_id)?.info();
            let repo =
                crate::pr::gh::check_ready(&crate::pr::gh::SystemGh, &info.cwd).map_err(|e| {
                    RpcError {
                        code: ERR_INVALID_PARAMS,
                        message: e.to_string(),
                    }
                })?;
            let mut rules = mgr
                .store()
                .git_rules("global")
                .map_err(store_error_to_rpc)?;
            if let Some(project) = info.project_id {
                rules.extend(
                    mgr.store()
                        .git_rules(&format!("project:{project}"))
                        .map_err(store_error_to_rpc)?,
                );
            }
            let draft = crate::pr::prepare::prepare_repo(&info.cwd, &repo.default_branch, &rules)
                .map_err(|e| RpcError {
                code: ERR_INVALID_PARAMS,
                message: e,
            })?;
            ok_json(draft)
        }
        "pr.create" => {
            #[derive(serde::Deserialize)]
            struct Params {
                session_id: String,
                base: String,
                title: String,
                body: String,
                draft: bool,
            }
            let params: Params = parse_params(req.params)?;
            let info = mgr.get(&params.session_id)?.info();
            let branch = info.branch.ok_or_else(|| RpcError {
                code: ERR_INVALID_PARAMS,
                message: "La sesión no tiene una rama. Abrí una rama y volvé a intentar.".into(),
            })?;
            crate::pr::gh::check_ready(&crate::pr::gh::SystemGh, &info.cwd).map_err(|e| {
                RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: e.to_string(),
                }
            })?;
            if let Some(existing) =
                crate::pr::gh::find_open_pr(&crate::pr::gh::SystemGh, &info.cwd, &branch).map_err(
                    |e| RpcError {
                        code: ERR_INVALID_PARAMS,
                        message: e.to_string(),
                    },
                )?
            {
                return ok_json(existing);
            }
            let mut rules = mgr
                .store()
                .git_rules("global")
                .map_err(store_error_to_rpc)?;
            if let Some(project) = info.project_id {
                rules.extend(
                    mgr.store()
                        .git_rules(&format!("project:{project}"))
                        .map_err(store_error_to_rpc)?,
                );
            }
            let draft = crate::pr::prepare::prepare_repo(&info.cwd, &params.base, &rules).map_err(
                |message| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message,
                },
            )?;
            let request = crate::pr::create::CreateRequest {
                base: &params.base,
                branch: &branch,
                title: &params.title,
                body: &params.body,
                draft: params.draft,
            };
            let created = crate::pr::create::create(
                &crate::pr::create::SystemGit::default(),
                &crate::pr::gh::SystemGh,
                &info.cwd,
                &request,
                &draft.violations,
            )
            .map_err(|e| RpcError {
                code: ERR_INVALID_PARAMS,
                message: e.to_string(),
            })?;
            ok_json(created)
        }
        "pr.refresh" => {
            #[derive(serde::Deserialize)]
            struct Params {
                session_id: String,
            }
            let params: Params = parse_params(req.params)?;
            let info = mgr.get(&params.session_id)?.info();
            let branch = info.branch.ok_or_else(|| RpcError {
                code: ERR_INVALID_PARAMS,
                message: "La sesión no tiene una rama. Abrí una rama y volvé a intentar.".into(),
            })?;
            let gh = crate::pr::gh::SystemGh;
            let repo = crate::pr::gh::check_ready(&gh, &info.cwd).map_err(|e| RpcError {
                code: ERR_INVALID_PARAMS,
                message: e.to_string(),
            })?;
            let (state, comments) =
                crate::pr::watch::refresh(&gh, &info.cwd, &branch, &repo.owner, &repo.name)
                    .map_err(|e| RpcError {
                        code: ERR_INVALID_PARAMS,
                        message: e.to_string(),
                    })?;
            let snapshot = mgr.save_pr_snapshot(&params.session_id, state, comments);
            Ok(
                json!({ "state": snapshot.state, "comments": snapshot.comments, "sent": snapshot.sent }),
            )
        }
        "pr.send_comment" => {
            #[derive(serde::Deserialize)]
            struct Params {
                session_id: String,
                comment_id: u64,
            }
            let params: Params = parse_params(req.params)?;
            mgr.get(&params.session_id)?;
            let snapshot = mgr
                .pr_snapshot(&params.session_id)
                .ok_or_else(|| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "No encontré el estado del PR. Actualizalo y volvé a intentar.".into(),
                })?;
            let comment = snapshot
                .comments
                .iter()
                .find(|c| c.id == params.comment_id)
                .ok_or_else(|| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "No encontré ese comentario. Actualizá el PR y volvé a intentar."
                        .into(),
                })?;
            mgr.queue_pr_message(
                &params.session_id,
                crate::pr::send::comment_message(&comment.path, comment.line, &comment.body),
            )?;
            mgr.mark_pr_comment_sent(&params.session_id, params.comment_id);
            Ok(json!({}))
        }
        "pr.send_failure" | "pr.failure_log" => {
            #[derive(serde::Deserialize)]
            struct Params {
                session_id: String,
                check: String,
            }
            let params: Params = parse_params(req.params)?;
            let info = mgr.get(&params.session_id)?.info();
            let snapshot = mgr
                .pr_snapshot(&params.session_id)
                .ok_or_else(|| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "No encontré el estado del PR. Actualizalo y volvé a intentar.".into(),
                })?;
            let check = snapshot
                .state
                .checks
                .iter()
                .find(|c| c.name == params.check && c.state == crate::pr::watch::CheckState::Failed)
                .ok_or_else(|| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "No encontré ese check fallado. Actualizá el PR y volvé a intentar."
                        .into(),
                })?;
            let run = check.run_id.ok_or_else(|| RpcError {
                code: ERR_INVALID_PARAMS,
                message:
                    "No encontré la ejecución de ese check. Abrila en GitHub para revisar el error."
                        .into(),
            })?;
            let log = crate::pr::send::read_failed_log(&crate::pr::gh::SystemGh, &info.cwd, run)
                .map_err(|e| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: e.to_string(),
                })?;
            if req.method == "pr.failure_log" {
                return Ok(json!({ "log": crate::pr::send::clean_failure_log(&log) }));
            }
            mgr.queue_pr_message(
                &params.session_id,
                crate::pr::send::failure_message(&check.name, snapshot.state.number, &log),
            )?;
            Ok(json!({}))
        }
        METHOD_DAEMON_PING => ok_json(PingResult {
            version: env!("CARGO_PKG_VERSION").into(),
        }),
        METHOD_SESSION_CREATE => {
            let params: CreateParams = parse_params(req.params)?;
            let session = mgr.create(params)?;
            ok_json(CreateResult {
                id: session.info().id,
            })
        }
        METHOD_SESSION_LIST => {
            let params: ListParams = parse_params(req.params)?;
            ok_json(mgr.list_with_options(params.include_quick))
        }
        METHOD_QUICK_OPEN => {
            let params: QuickPlaceParams = parse_params(req.params)?;
            ok_json(mgr.quick_open(params.project_id.as_str(), params.worktree_id.as_deref())?)
        }
        METHOD_QUICK_NEW => {
            let params: QuickPlaceParams = parse_params(req.params)?;
            ok_json(mgr.quick_new(params.project_id.as_str(), params.worktree_id.as_deref())?)
        }
        METHOD_QUICK_LIST => {
            let params: QuickListParams = parse_params(req.params)?;
            ok_json(mgr.quick_list(&params.project_id)?)
        }
        METHOD_TERMINAL_SETTINGS => ok_json(mgr.terminal_settings()),
        METHOD_TERMINAL_IMPORT_PREVIEW => ok_json(mgr.terminal_import_preview()),
        METHOD_TERMINAL_IMPORT_APPLY => {
            let params: TerminalImportApplyParams = parse_params(req.params)?;
            ok_json(mgr.terminal_import_apply(params.with_colors)?)
        }
        METHOD_AGENTS_VERSIONS => ok_json(mgr.agents_versions()),
        METHOD_AGENTS_UPDATE => {
            let params: AgentsUpdateParams = parse_params(req.params)?;
            ok_json(mgr.agents_update(params.agent).await)
        }
        METHOD_CONFIG_READ_KEYBINDINGS => ok_json(mgr.read_keybindings()),
        METHOD_CONFIG_WRITE_KEYBINDINGS => {
            let params: KeybindingsWriteParams = parse_params(req.params)?;
            mgr.write_keybindings(&params.json)?;
            Ok(json!({}))
        }
        METHOD_SESSION_RENAME => {
            let params: SessionRenameParams = parse_params(req.params)?;
            ok_json(mgr.rename_session(&params.id, &params.title)?)
        }
        METHOD_PORTS_GET => {
            let params: PortsGetParams = parse_params(req.params)?;
            Ok(mgr.ports_get(&params.project_id)?)
        }
        METHOD_PORTS_SET => {
            let params: PortsSetParams = parse_params(req.params)?;
            Ok(mgr.ports_set(&params.project_id, params.base, params.size)?)
        }
        METHOD_PORTS_WATCH => {
            let params: PortsWatchParams = parse_params(req.params)?;
            let watcher_id = mgr.ports_watch(&params.project_id)?;
            Ok(json!({ "watcher_id": watcher_id }))
        }
        METHOD_PORTS_UNWATCH => {
            let params: PortsUnwatchParams = parse_params(req.params)?;
            mgr.ports_unwatch(params.watcher_id);
            Ok(json!({}))
        }
        METHOD_SESSION_SEND => {
            let params: SendParams = parse_params(req.params)?;
            let session = mgr.get(&params.id)?;
            let warning = session
                .send(&params.text, params.enter)
                .await
                .map_err(session_error_to_rpc)?;
            if let Some(out) = crate::quota_exhausted::detect_message(
                &session.read(None),
                session
                    .command_name()
                    .split('/')
                    .last()
                    .and_then(pas_core::protocol::AgentKind::parse),
                session.info().account_id.clone(),
                crate::quota::now_unix_secs(),
            ) {
                mgr.set_quota_out(&params.id, out);
            }
            ok_json(SendResult { warning })
        }
        METHOD_SESSION_INPUT => {
            let params: InputParams = parse_params(req.params)?;
            let bytes = STANDARD.decode(&params.data_b64).map_err(|_| RpcError {
                code: ERR_INVALID_PARAMS,
                message: "El campo `data_b64` no es base64 válido. Codificá los bytes en base64 estándar."
                    .into(),
            })?;
            let session = mgr.get(&params.id)?;
            session.input(&bytes).map_err(session_error_to_rpc)?;
            Ok(json!({}))
        }
        METHOD_SESSION_RESIZE => {
            let params: ResizeParams = parse_params(req.params)?;
            let session = mgr.get(&params.id)?;
            session
                .resize(params.cols, params.rows)
                .map_err(session_error_to_rpc)?;
            Ok(json!({}))
        }
        METHOD_SESSION_SNAPSHOT => {
            let params: IdParams = parse_params(req.params)?;
            let session = mgr.get(&params.id)?;
            let bytes = session.snapshot();
            ok_json(SnapshotResult {
                data_b64: STANDARD.encode(bytes),
            })
        }
        METHOD_SESSION_CLEAR_SCROLLBACK => {
            let params: IdParams = parse_params(req.params)?;
            let session = mgr.get(&params.id)?;
            session.clear_scrollback().map_err(session_error_to_rpc)?;
            mgr.persist_session_now(&session);
            Ok(json!({}))
        }
        METHOD_SESSION_READ => {
            let params: ReadParams = parse_params(req.params)?;
            let session = mgr.get(&params.id)?;
            ok_json(ReadResult {
                text: session.read(params.lines),
            })
        }
        METHOD_SESSION_WAIT => {
            let params: WaitParams = parse_params(req.params)?;
            let session = mgr.get(&params.id)?;
            let state = session
                .wait(params.until, Duration::from_millis(params.timeout_ms))
                .await
                .map_err(session_error_to_rpc)?;
            ok_json(state)
        }
        METHOD_SESSION_KEEP => {
            let params: IdParams = parse_params(req.params)?;
            mgr.keep_session(&params.id)?;
            ok_json(json!({}))
        }
        METHOD_WORKER_AUTO_CLOSE => {
            let params: WorkerControlParams = parse_params(req.params)?;
            mgr.worker_auto_close(&params)?;
            ok_json(json!({}))
        }
        METHOD_WORKER_KEEP_OPEN => {
            let params: WorkerControlParams = parse_params(req.params)?;
            mgr.worker_keep_open(&params)?;
            ok_json(json!({}))
        }
        METHOD_SESSION_KILL => {
            let params: IdParams = parse_params(req.params)?;
            mgr.kill(&params.id)?;
            Ok(json!({}))
        }
        METHOD_SESSION_REMOVE => {
            let params: IdParams = parse_params(req.params)?;
            mgr.remove(&params.id)?;
            Ok(json!({}))
        }
        METHOD_SESSION_RESUME => {
            let params: ResumeParams = parse_params(req.params)?;
            let session = mgr.resume_session(&params.id, params.account_id.as_deref())?;
            ok_json(CreateResult {
                id: session.info().id,
            })
        }
        METHOD_SESSION_SWITCH_ACCOUNT => {
            let params: SwitchAccountParams = parse_params(req.params)?;
            let session = mgr
                .switch_account(&params.session_id, &params.account)
                .await?;
            Ok(json!({ "id": session.info().id }))
        }
        METHOD_SESSION_CANCEL_ACCOUNT_SWITCH => {
            let params: IdParams = parse_params(req.params)?;
            mgr.cancel_account_switch(&params.id);
            Ok(json!({}))
        }
        METHOD_SESSION_TO_CHAT => {
            let params: IdParams = parse_params(req.params)?;
            let session = mgr.to_chat(&params.id)?;
            ok_json(session.info())
        }
        METHOD_SESSION_HOOK => {
            let params: HookParams = parse_params(req.params)?;
            mgr.apply_session_hook_with_conversation(
                &params.id,
                params.agent,
                &params.event,
                params.prompt.as_deref(),
                params.conversation_id.as_deref(),
            )?;
            Ok(json!({}))
        }
        METHOD_EXTERNAL_LIST => {
            #[derive(serde::Deserialize)]
            struct Params {
                #[serde(default = "default_days")]
                days: u32,
                #[serde(default = "default_limit")]
                limit: usize,
            }
            fn default_days() -> u32 {
                30
            }
            fn default_limit() -> usize {
                50
            }
            let p: Params = parse_params(req.params)?;
            let accounts = accounts::list_accounts(mgr.store()).map_err(store_error_to_rpc)?;
            let projects = mgr.store().list_projects().map_err(store_error_to_rpc)?;
            let mut items = crate::external::list_all(&accounts, &projects);
            let sessions = mgr.list_with_options(true);
            let is_registered = |item: &pas_core::protocol::ExternalConversation| {
                sessions.iter().any(|s| {
                    let same_conv = s.conversation_id.as_deref() == Some(item.id.as_str());
                    let same_account = match (&s.account_id, &item.account_id) {
                        (Some(a), Some(b)) => a == b,
                        (None, _) | (Some(_), None) => true,
                    };
                    same_conv && same_account
                })
            };
            let cutoff = crate::external::now_unix() - i64::from(p.days) * 86400;
            items.retain(|i| i.modified_at >= cutoff && !is_registered(i));
            items.sort_by(|a, b| {
                b.modified_at
                    .cmp(&a.modified_at)
                    .then_with(|| a.id.cmp(&b.id))
            });
            items.truncate(p.limit);
            Ok(serde_json::to_value(items).unwrap_or_else(|_| json!([])))
        }
        METHOD_EXTERNAL_RESUME | METHOD_CONVERSATION_ADOPT => {
            let p: ExternalResumeParams = parse_params(req.params)?;
            let result = crate::adoption::adopt_external(&mgr, p)?;
            ok_json(result)
        }
        METHOD_CLAUDE_CONVERSATIONS => {
            let params: ClaudeConversationsParams = parse_params(req.params)?;
            let account_id = params
                .account_id
                .as_deref()
                .map(str::trim)
                .filter(|id| !id.is_empty());
            let convs = if let Some(account_id) = account_id {
                let account = mgr
                    .store()
                    .get_account(account_id)
                    .map_err(store_error_to_rpc)?;
                claude::list_conversations_in(&account.config_dir, &params.cwd)
            } else {
                claude::list_conversations(&params.cwd)
            };
            ok_json(convs)
        }
        METHOD_PROJECT_ADD => {
            let params: ProjectAddParams = parse_params(req.params)?;
            let project = mgr
                .store()
                .add_project(&params.path, params.name.as_deref())
                .map_err(store_error_to_rpc)?;
            ok_json(project)
        }
        METHOD_PROJECT_CLONE => {
            let params: ProjectCloneParams = parse_params(req.params)?;
            let store = mgr.store_arc();
            let project = tokio::task::spawn_blocking(move || {
                project_ops::clone_project(&store, params)
            })
            .await
            .map_err(|error| RpcError {
                code: -32603,
                message: format!(
                    "No se pudo clonar el proyecto en segundo plano: {error}. Volvé a intentar."
                ),
            })?
            .map_err(project_ops_error_to_rpc)?;
            ok_json(project)
        }
        METHOD_PROJECT_CREATE => {
            let params: ProjectCreateParams = parse_params(req.params)?;
            let store = mgr.store_arc();
            let project = tokio::task::spawn_blocking(move || {
                project_ops::create_project(&store, params)
            })
            .await
            .map_err(|error| RpcError {
                code: -32603,
                message: format!(
                    "No se pudo crear el proyecto en segundo plano: {error}. Volvé a intentar."
                ),
            })?
            .map_err(project_ops_error_to_rpc)?;
            ok_json(project)
        }
        METHOD_GITHUB_LIST => {
            let params: GithubListParams = parse_params(req.params)?;
            let store = mgr.store_arc();
            let items = tokio::task::spawn_blocking(move || {
                project_ops::github_list(
                    &store,
                    &params.project_id,
                    &params.kind,
                    params.query.as_deref(),
                )
            })
            .await
            .map_err(|error| RpcError {
                code: -32603,
                message: format!(
                    "No se pudo consultar GitHub en segundo plano: {error}. Volvé a intentar."
                ),
            })?
            .map_err(project_ops_error_to_rpc)?;
            ok_json(items)
        }
        METHOD_PROJECT_LIST => {
            let projects = mgr.store().list_projects().map_err(store_error_to_rpc)?;
            ok_json(projects)
        }
        METHOD_PROJECT_REMOVE => {
            let params: IdParams = parse_params(req.params)?;
            mgr.close_quick_for_project(&params.id).await;
            mgr.store()
                .remove_project(&params.id)
                .map_err(store_error_to_rpc)?;
            Ok(json!({}))
        }
        METHOD_PROJECT_RENAME => {
            let params: ProjectRenameParams = parse_params(req.params)?;
            let project = mgr
                .store()
                .rename_project(&params.id, &params.name)
                .map_err(store_error_to_rpc)?;
            ok_json(project)
        }
        METHOD_PROJECT_MOVE => {
            let params: ProjectMoveParams = parse_params(req.params)?;
            let project = mgr
                .store()
                .move_project(&params.id, &params.group_id)
                .map_err(store_error_to_rpc)?;
            ok_json(project)
        }
        METHOD_PROJECT_UNPIN => {
            let params: IdParams = parse_params(req.params)?;
            let project = mgr
                .store()
                .unpin_project(&params.id)
                .map_err(store_error_to_rpc)?;
            ok_json(project)
        }
        METHOD_REPO_GH_ACCOUNTS => {
            let cwd = mgr
                .open_env()
                .home_dir
                .clone()
                .unwrap_or_else(|| std::path::PathBuf::from("."));
            let accounts = tokio::task::spawn_blocking(move || {
                crate::repo_associate::list_gh_accounts(&crate::pr::gh::SystemGh, &cwd)
            })
            .await
            .map_err(|_| RpcError {
                code: -32603,
                message: "No pude consultar las cuentas de GitHub. Volvé a intentar.".into(),
            })?
            .map_err(crate::repo_associate::RepoAssociateError::into_rpc_error)?;
            ok_json(accounts)
        }
        METHOD_REPO_GH_REPOS => {
            let params: RepoGhReposParams = parse_params(req.params)?;
            let cwd = mgr
                .open_env()
                .home_dir
                .clone()
                .unwrap_or_else(|| std::path::PathBuf::from("."));
            let repos = tokio::task::spawn_blocking(move || {
                crate::repo_associate::list_gh_repos(
                    &crate::pr::gh::SystemGh,
                    &cwd,
                    &params.account,
                )
            })
            .await
            .map_err(|_| RpcError {
                code: -32603,
                message: "No pude listar los repositorios de GitHub. Volvé a intentar.".into(),
            })?
            .map_err(crate::repo_associate::RepoAssociateError::into_rpc_error)?;
            ok_json(repos)
        }
        METHOD_REPO_INSPECT => {
            let params: IdParams = parse_params(req.params)?;
            let project = mgr
                .store()
                .get_project(&params.id)
                .map_err(store_error_to_rpc)?;
            let result = tokio::task::spawn_blocking(move || {
                crate::repo_associate::inspect_project_path(&project)
            })
            .await
            .map_err(|_| RpcError {
                code: -32603,
                message: "No pude inspeccionar la carpeta del proyecto. Volvé a intentar.".into(),
            })?
            .map_err(crate::repo_associate::RepoAssociateError::into_rpc_error)?;
            ok_json(result)
        }
        METHOD_REPO_ASSOCIATE => {
            let params: RepoAssociateParams = parse_params(req.params)?;
            crate::repo_associate::validate_name_with_owner(&params.repo)
                .map_err(crate::repo_associate::RepoAssociateError::into_rpc_error)?;
            let project = mgr
                .store()
                .get_project(&params.project_id)
                .map_err(store_error_to_rpc)?;
            let project_id = project.id.clone();
            let (mode, origin_url) = tokio::task::spawn_blocking(move || {
                crate::repo_associate::associate_project_path(
                    &project,
                    &crate::pr::gh::SystemGh,
                    &params.repo,
                    params.replace_origin,
                )
            })
            .await
            .map_err(|_| RpcError {
                code: -32603,
                message: "No pude asociar el repositorio. Volvé a intentar.".into(),
            })?
            .map_err(crate::repo_associate::RepoAssociateError::into_rpc_error)?;
            let updated = mgr
                .store()
                .sync_project_remote_group(&project_id)
                .map_err(store_error_to_rpc)?;
            ok_json(pas_core::protocol::RepoAssociateResult {
                project: updated,
                mode,
                origin_url,
            })
        }
        METHOD_GROUP_LIST => {
            let groups = mgr.store().list_groups().map_err(store_error_to_rpc)?;
            ok_json(groups)
        }
        METHOD_GROUP_CREATE => {
            let params: GroupCreateParams = parse_params(req.params)?;
            let group = mgr
                .store()
                .create_group(&params.name)
                .map_err(store_error_to_rpc)?;
            ok_json(group)
        }
        METHOD_GROUP_RENAME => {
            let params: GroupRenameParams = parse_params(req.params)?;
            let group = mgr
                .store()
                .rename_group(&params.id, &params.name)
                .map_err(store_error_to_rpc)?;
            ok_json(group)
        }
        METHOD_ACCOUNT_LIST => {
            let accounts = accounts::list_accounts(mgr.store()).map_err(store_error_to_rpc)?;
            ok_json(accounts)
        }
        METHOD_ACCOUNT_ADD => {
            let params: AccountAddParams = parse_params(req.params)?;
            let account = accounts::add_account(mgr.store(), mgr.accounts_dir(), params)
                .map_err(store_error_to_rpc)?;
            ok_json(account)
        }
        METHOD_ACCOUNT_RENAME => {
            let params: AccountRenameParams = parse_params(req.params)?;
            let account = accounts::rename_account(mgr.store(), &params.id, &params.name)
                .map_err(store_error_to_rpc)?;
            ok_json(account)
        }
        METHOD_ACCOUNT_UPDATE => {
            let email_present = req.params.get("email").is_some();
            let params: AccountUpdateParams = parse_params(req.params)?;
            let email = if !email_present {
                None
            } else if params.email.is_null() {
                Some(None)
            } else {
                Some(Some(params.email.as_str().ok_or_else(|| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "El correo debe ser texto o null para borrarlo. Indicá un correo válido y volvé a intentar.".into(),
                })?))
            };
            let account =
                accounts::update_account(mgr.store(), &params.id, params.color.as_deref(), email)
                    .map_err(store_error_to_rpc)?;
            ok_json(account)
        }
        METHOD_ACCOUNT_REMOVE => {
            let params: AccountRemoveParams = parse_params(req.params)?;
            accounts::remove_account(mgr.store(), &params.id, params.delete_dir)
                .map_err(store_error_to_rpc)?;
            mgr.remove_account_quota(&params.id);
            Ok(json!({}))
        }
        METHOD_ACCOUNT_INSTALL_HOOKS => {
            let params: IdParams = parse_params(req.params)?;
            let account = accounts::install_account_hooks(mgr.store(), &params.id)
                .map_err(account_hooks_error_to_rpc)?;
            ok_json(account)
        }
        METHOD_ACCOUNT_UNINSTALL_HOOKS => {
            let params: IdParams = parse_params(req.params)?;
            let account = accounts::uninstall_account_hooks(mgr.store(), &params.id)
                .map_err(account_hooks_error_to_rpc)?;
            ok_json(account)
        }
        METHOD_QUOTA_REPORT => {
            let params: QuotaReportParams = parse_params(req.params)?;
            mgr.report_quota(params);
            Ok(json!({}))
        }
        METHOD_QUOTA_LIST => {
            let list = mgr.list_quotas().map_err(store_error_to_rpc)?;
            ok_json(list)
        }
        METHOD_QUOTA_REFRESH => {
            let refreshed = mgr.refresh_quotas().await;
            ok_json(json!({ "refreshed": refreshed }))
        }
        METHOD_QUOTA_REFRESH_NOW => {
            let result = mgr.refresh_quotas_now().await;
            ok_json(result)
        }
        METHOD_QUOTA_REFRESH_STATE => {
            let params: QuotaRefreshStateParams = parse_params(req.params)?;
            let state = mgr
                .quota_refresh_state(params.account_id.as_deref())
                .map_err(store_error_to_rpc)?;
            ok_json(state)
        }
        METHOD_GUI_FOCUS => {
            let params: GuiFocusParams = parse_params(req.params)?;
            mgr.set_gui_focus(params);
            ok_json(json!({}))
        }
        METHOD_NOTIFY_STATUS => ok_json(mgr.notify_status()),
        METHOD_CHECKPOINT_LIST => {
            let params: CheckpointListParams = parse_params(req.params)?;
            ok_json(mgr.checkpoint_list(&params.session_id)?)
        }
        METHOD_CHECKPOINT_PLAN => {
            let params: CheckpointSeqParams = parse_params(req.params)?;
            ok_json(mgr.checkpoint_plan(&params.session_id, params.seq)?)
        }
        METHOD_CHECKPOINT_RESTORE => {
            let params: CheckpointSeqParams = parse_params(req.params)?;
            ok_json(mgr.checkpoint_restore(&params.session_id, params.seq)?)
        }
        METHOD_CHECKPOINT_NOTE => {
            let params: CheckpointSeqParams = parse_params(req.params)?;
            ok_json(mgr.checkpoint_note(&params.session_id, params.seq)?)
        }
        METHOD_DIFF_GET => {
            let params: DiffGetParams = parse_params(req.params)?;
            ok_json(mgr.diff_get(&params.session_id, params.scope)?)
        }
        METHOD_NOTES_LIST => {
            let params: NotesListParams = parse_params(req.params)?;
            ok_json(mgr.notes_list(&params.session_id)?)
        }
        METHOD_NOTES_CREATE => {
            let params: NotesCreateParams = parse_params(req.params)?;
            ok_json(mgr.notes_create(params)?)
        }
        METHOD_NOTES_UPDATE => {
            let params: NotesUpdateParams = parse_params(req.params)?;
            ok_json(mgr.notes_update(params)?)
        }
        METHOD_NOTES_DELETE => {
            let params: NotesIdParams = parse_params(req.params)?;
            mgr.notes_delete(params.id)?;
            ok_json(json!({}))
        }
        METHOD_NOTES_DELETE_SENT => {
            let params: NotesDeleteSentParams = parse_params(req.params)?;
            mgr.notes_delete_sent(&params.session_id)?;
            ok_json(json!({}))
        }
        METHOD_NOTES_MARK_SENT => {
            let params: NotesMarkSentParams = parse_params(req.params)?;
            mgr.notes_mark_sent(&params.ids)?;
            ok_json(json!({}))
        }
        METHOD_CHAT_PROMPT => {
            let params: ChatPromptParams = parse_params(req.params)?;
            let session = mgr.get(&params.id)?;
            let is_first_prompt = session
                .chat_history()
                .map(|h| h.is_empty())
                .unwrap_or(false);
            let prompt_text = params.text.clone();
            mgr.capture_before_for_prompt(&params.id, Some(&prompt_text))
                .await;
            session
                .chat_prompt(params.text)
                .map_err(session_error_to_rpc)?;
            if is_first_prompt {
                let candidate = crate::naming::clean_first_prompt(&prompt_text);
                if !candidate.is_empty() {
                    let _ = session.set_auto_title(candidate);
                }
            }
            Ok(json!({}))
        }
        METHOD_CHAT_PERMISSION => {
            let params: ChatPermissionParams = parse_params(req.params)?;
            let session = mgr.get(&params.id)?;
            session
                .chat_permission(&params.request_id, params.choice)
                .map_err(session_error_to_rpc)?;
            Ok(json!({}))
        }
        METHOD_CHAT_CANCEL => {
            let params: IdParams = parse_params(req.params)?;
            let session = mgr.get(&params.id)?;
            session.chat_cancel().map_err(session_error_to_rpc)?;
            Ok(json!({}))
        }
        METHOD_CHAT_HISTORY => {
            let params: IdParams = parse_params(req.params)?;
            let session = mgr.get(&params.id)?;
            let events = session.chat_history().map_err(session_error_to_rpc)?;
            ok_json(events)
        }
        "chat.search" => {
            #[derive(serde::Deserialize)]
            struct Params {
                id: String,
                q: String,
                #[serde(default)]
                who: Option<String>,
            }
            let params: Params = parse_params(req.params)?;
            let session = mgr.get(&params.id)?;
            let who = match params.who.as_deref() {
                Some("user") => crate::search::Who::User,
                Some("agent") => crate::search::Who::Agent,
                Some("tool") => crate::search::Who::Tool,
                _ => crate::search::Who::Any,
            };
            ok_json(crate::search::search_session(
                &session.chat_history().map_err(session_error_to_rpc)?,
                &params.q,
                who,
            ))
        }
        "search.global" => {
            #[derive(serde::Deserialize)]
            struct Params {
                q: String,
                #[serde(default = "default_search_limit")]
                limit: usize,
            }
            fn default_search_limit() -> usize {
                50
            }
            let params: Params = parse_params(req.params)?;
            let Some(index) = mgr.search_index().map_err(|e| RpcError {
                code: ERR_INVALID_PARAMS,
                message: format!("No pude abrir el índice de búsqueda: {e}"),
            })?
            else {
                return Ok(json!([]));
            };
            mgr.trigger_search_rebuild_if_needed(&index);
            ok_json(index.query(&params.q, params.limit).map_err(|e| RpcError {
                code: ERR_INVALID_PARAMS,
                message: format!("No pude buscar conversaciones: {e}"),
            })?)
        }
        "search.reset_index" => {
            mgr.reset_search_index();
            Ok(json!({}))
        }
        METHOD_CHAT_TERMINAL_COMMAND => {
            let params: IdParams = parse_params(req.params)?;
            let session = mgr.get(&params.id)?;
            let command = session
                .chat_terminal_command()
                .map_err(session_error_to_rpc)?;
            ok_json(command)
        }
        METHOD_CHAT_SET_MODE => {
            let params: ChatSetModeParams = parse_params(req.params)?;
            let session = mgr.get(&params.id)?;
            let opts = session.chat_set_mode(params.mode_id.clone()).await?;
            mgr.store()
                .chat_prefs_set_mode(&session.info().id, &params.mode_id)
                .map_err(store_error_to_rpc)?;
            ok_json(opts)
        }
        METHOD_CHAT_SET_MODEL => {
            let params: ChatSetModelParams = parse_params(req.params)?;
            let session = mgr.get(&params.id)?;
            let (config_id, opts) = session
                .chat_set_model(params.config_id.clone(), params.value.clone())
                .await?;
            if let Some(effort) = opts.effort.as_ref().filter(|e| e.config_id == config_id) {
                mgr.store()
                    .chat_prefs_set_effort(&session.info().id, &effort.current)
                    .map_err(store_error_to_rpc)?;
            } else {
                let current_val = opts
                    .model
                    .as_ref()
                    .map(|m| m.current.as_str())
                    .unwrap_or(params.value.as_str());
                mgr.store()
                    .chat_prefs_set_model(&session.info().id, &config_id, current_val)
                    .map_err(store_error_to_rpc)?;
            }
            ok_json(opts)
        }
        METHOD_ACP_STATUS => ok_json(mgr.acp_status()),
        METHOD_ACP_INSTALL => {
            let params: AcpInstallParams = parse_params(req.params)?;
            let status = mgr.acp_install(params.agent).await?;
            ok_json(status)
        }
        METHOD_WORKTREE_SUGGEST_BRANCH => {
            let params: WorktreeSuggestBranchParams = parse_params(req.params)?;
            let wt_dir = mgr.worktrees_dir();
            let res = worktree::suggest_branch(mgr.store(), wt_dir.as_deref(), params)
                .map_err(worktree::worktree_error_to_rpc)?;
            ok_json(res)
        }
        METHOD_WORKTREE_BRANCHES => {
            let params: WorktreeBranchesParams = parse_params(req.params)?;
            let res = worktree::list_branches(
                mgr.store(),
                &params.project_id,
                mgr.worktrees_dir().as_deref(),
            )
            .map_err(worktree::worktree_error_to_rpc)?;
            ok_json(res)
        }
        METHOD_WORKTREE_FETCH => {
            let params: WorktreeFetchParams = parse_params(req.params)?;
            let ok =
                worktree::fetch_project_remote(mgr.store(), &params.project_id, &params.remote)
                    .map_err(worktree::worktree_error_to_rpc)?;
            ok_json(json!({ "ok": ok }))
        }
        METHOD_WORKTREE_START => {
            let params: pas_core::protocol::WorktreeStartParams = parse_params(req.params)?;
            let res = mgr.start_worktree_job(params)?;
            ok_json(res)
        }
        METHOD_WORKTREE_JOB => {
            let params: pas_core::protocol::WorktreeJobParams = parse_params(req.params)?;
            let job = mgr.get_worktree_job(&params.job_id)?;
            ok_json(job)
        }
        METHOD_WORKTREE_CANCEL => {
            let params: pas_core::protocol::WorktreeJobParams = parse_params(req.params)?;
            mgr.cancel_worktree_job(&params.job_id);
            ok_json(json!({}))
        }
        METHOD_WORKTREE_CREATE => {
            let params: WorktreeCreateParams = parse_params(req.params)?;
            let wt_dir = mgr.worktrees_dir();
            let wt = worktree::create(mgr.store(), wt_dir.as_deref(), params)
                .map_err(worktree::worktree_error_to_rpc)?;
            ok_json(wt)
        }
        METHOD_WORKTREE_FROM_PR => {
            let params: WorktreeFromParams = parse_params(req.params)?;
            let store = mgr.store_arc();
            let worktrees_dir = mgr.worktrees_dir();
            let wt = tokio::task::spawn_blocking(move || project_ops::worktree_from_pr(
                &store,
                worktrees_dir.as_deref(),
                &params.project_id,
                params.number,
            ))
            .await
            .map_err(|error| RpcError { code: -32603, message: format!("No se pudo crear el worktree del PR en segundo plano: {error}. Volvé a intentar.") })?
            .map_err(project_ops_error_to_rpc)?;
            ok_json(wt)
        }
        METHOD_WORKTREE_FROM_ISSUE => {
            let params: WorktreeFromParams = parse_params(req.params)?;
            let store = mgr.store_arc();
            let worktrees_dir = mgr.worktrees_dir();
            let result = tokio::task::spawn_blocking(move || project_ops::worktree_from_issue(
                &store,
                worktrees_dir.as_deref(),
                &params.project_id,
                params.number,
            ))
            .await
            .map_err(|error| RpcError { code: -32603, message: format!("No se pudo crear el worktree del issue en segundo plano: {error}. Volvé a intentar.") })?
            .map_err(project_ops_error_to_rpc)?;
            ok_json(result)
        }
        METHOD_WORKTREE_LIST => {
            let params: WorktreeListParams = parse_params(req.params)?;
            let list = worktree::list(mgr.store(), &params.project_id)
                .map_err(worktree::worktree_error_to_rpc)?;
            ok_json(list)
        }
        METHOD_WORKTREE_MERGE => {
            let params: IdParams = parse_params(req.params)?;
            let wt = worktree::merge(mgr.store(), &params.id)
                .map_err(worktree::worktree_error_to_rpc)?;
            ok_json(wt)
        }
        METHOD_WORKTREE_REMOVE => {
            let params: WorktreeRemoveParams = parse_params(req.params)?;
            let wt = mgr
                .store()
                .get_worktree(&params.id)
                .map_err(store_error_to_rpc)?;
            if let Some(sess) = mgr.live_session_in_worktree(&wt) {
                return Err(RpcError {
                    code: pas_core::protocol::ERR_SESSION_RUNNING,
                    message: format!(
                        "No se puede borrar el worktree {}: la sesión {} sigue abierta ahí. Cerrala y volvé a intentar.",
                        wt.branch, sess.title
                    ),
                });
            }
            let (wt, project, status) =
                worktree::check_remove_allowed(mgr.store(), &params.id, params.confirm_loss)
                    .map_err(worktree::worktree_error_to_rpc)?;
            mgr.close_quick_for_place(&wt.project_id, Some(&wt.id))
                .await;
            worktree::run_teardown_if_needed(
                mgr.store(),
                &wt,
                &project,
                status.missing,
                params.confirm_loss,
            )
            .await
            .map_err(worktree::worktree_error_to_rpc)?;
            // Volver a revisar sesión viva y pérdida después del teardown.
            if let Some(sess) = mgr.live_session_in_worktree(&wt) {
                return Err(RpcError {
                    code: pas_core::protocol::ERR_SESSION_RUNNING,
                    message: format!(
                        "No se puede borrar el worktree {}: la sesión {} sigue abierta ahí. Cerrala y volvé a intentar.",
                        wt.branch, sess.title
                    ),
                });
            }
            let (wt, project, status) =
                worktree::check_remove_allowed(mgr.store(), &params.id, params.confirm_loss)
                    .map_err(worktree::worktree_error_to_rpc)?;
            if let Some(home) = std::env::var_os("HOME").map(std::path::PathBuf::from) {
                for (agent, account_dir) in [
                    (pas_core::protocol::AgentKind::Claude, home.clone()),
                    (pas_core::protocol::AgentKind::Codex, home.join(".codex")),
                    (pas_core::protocol::AgentKind::Agy, home.join(".gemini")),
                ] {
                    if let Err(error) =
                        crate::agent_trust::unmark_if_ours(agent, &account_dir, &wt.path)
                    {
                        tracing::warn!(%error, "no se pudo quitar la confianza del worktree");
                    }
                }
            }
            worktree::perform_remove(mgr.store(), &wt, &project, &status, params.confirm_loss)
                .map_err(worktree::worktree_error_to_rpc)?;
            Ok(json!({}))
        }
        METHOD_OPEN_PATH => {
            let params: OpenPathParams = parse_params(req.params)?;
            let allowed = mgr.allowed_open_roots();
            open::open_path(
                params,
                mgr.config().editor.as_deref(),
                &allowed,
                mgr.open_env(),
                mgr.launcher(),
            )
            .map_err(open::open_error_to_rpc)?;
            Ok(json!({}))
        }
        METHOD_OPEN_EXISTS => {
            let params: OpenExistsParams = parse_params(req.params)?;
            let open_env = mgr.open_env().clone();
            let res = tokio::task::spawn_blocking(move || open::open_exists(params, &open_env))
                .await
                .map_err(|err| RpcError {
                    code: -32603,
                    message: format!("No se pudo verificar la ruta: {err}"),
                })?;
            ok_json(res)
        }
        METHOD_PROJECT_DISCOVER => {
            let added: std::collections::HashSet<std::path::PathBuf> = mgr
                .store()
                .list_projects()
                .map_err(store_error_to_rpc)?
                .into_iter()
                .map(|p| std::fs::canonicalize(&p.path).unwrap_or(p.path))
                .collect();
            let discover_dirs = mgr.config().discover_dirs.clone();
            let home_dir = mgr.open_env().home_dir.clone();
            let handle = tokio::task::spawn_blocking(move || {
                discover::discover_projects_fs(
                    added,
                    discover_dirs,
                    home_dir,
                    discover::DEFAULT_MAX_RESULTS,
                    discover::DEFAULT_TIMEOUT,
                )
            });
            let list = match tokio::time::timeout(
                discover::DEFAULT_TIMEOUT + Duration::from_millis(500),
                handle,
            )
            .await
            {
                Ok(Ok(items)) => items,
                Ok(Err(_)) | Err(_) => Vec::new(),
            };
            ok_json(list)
        }
        METHOD_ACCOUNT_DISCOVER => {
            let existing: std::collections::HashMap<std::path::PathBuf, String> = mgr
                .store()
                .list_accounts()
                .map_err(store_error_to_rpc)?
                .into_iter()
                .map(|acc| {
                    let canon = std::fs::canonicalize(&acc.config_dir).unwrap_or(acc.config_dir);
                    (canon, acc.name)
                })
                .collect();
            let home_dir = mgr.open_env().home_dir.clone();
            let handle = tokio::task::spawn_blocking(move || {
                discover::discover_accounts_fs(existing, home_dir)
            });
            let list = match tokio::time::timeout(
                discover::DEFAULT_TIMEOUT + Duration::from_millis(500),
                handle,
            )
            .await
            {
                Ok(Ok(items)) => items,
                Ok(Err(_)) | Err(_) => Vec::new(),
            };
            ok_json(list)
        }
        METHOD_SETUP_GET => {
            let params: SetupGetParams = parse_params(req.params)?;
            ok_json(mgr.setup_get(params)?)
        }
        METHOD_SETUP_SAVE => {
            let params: SetupSaveParams = parse_params(req.params)?;
            mgr.setup_save(params)?;
            Ok(json!({}))
        }
        METHOD_SETUP_TRUST => {
            let params: SetupTrustParams = parse_params(req.params)?;
            mgr.setup_trust(params)?;
            Ok(json!({}))
        }
        METHOD_SETUP_CONVERT_ORCA_YAML => {
            let params: SetupGetParams = parse_params(req.params)?;
            ok_json(mgr.setup_convert_orca_yaml(params)?)
        }
        METHOD_SETUP_RETRY => {
            let params: SetupRetryParams = parse_params(req.params)?;
            mgr.setup_retry(params)?;
            Ok(json!({}))
        }
        METHOD_SETUP_SKIP_AND_START => {
            let params: SetupSessionParams = parse_params(req.params)?;
            mgr.setup_skip_and_start(params)?;
            Ok(json!({}))
        }
        METHOD_SETUP_CANCEL => {
            let params: SetupSessionParams = parse_params(req.params)?;
            mgr.setup_cancel(params)?;
            Ok(json!({}))
        }
        METHOD_SETUP_TEST => {
            let params: SetupGetParams = parse_params(req.params)?;
            ok_json(mgr.setup_test(params).await?)
        }
        METHOD_USAGE_QUERY => {
            let params: UsageQueryParams = parse_params(req.params)?;
            ok_json(mgr.usage_query(params).await?)
        }
        METHOD_USAGE_RESCAN => {
            let params: UsageRescanParams = if req.params.is_null() {
                UsageRescanParams::default()
            } else {
                parse_params(req.params)?
            };
            ok_json(mgr.usage_rescan(params.full).await?)
        }
        METHOD_RECURRING_LIST => ok_json(mgr.recurring_list()?),
        METHOD_RECURRING_CREATE => {
            let params: crate::recurring::RecurringCreateParams = parse_params(req.params)?;
            ok_json(mgr.recurring_create(params)?)
        }
        METHOD_RECURRING_UPDATE => {
            let params: crate::recurring::RecurringUpdateParams = parse_params(req.params)?;
            ok_json(mgr.recurring_update(params)?)
        }
        METHOD_RECURRING_DELETE => {
            let params: IdParams = parse_params(req.params)?;
            mgr.recurring_delete(&params.id)?;
            Ok(json!({}))
        }
        METHOD_RECURRING_SET_ENABLED => {
            let params: crate::recurring::RecurringSetEnabledParams = parse_params(req.params)?;
            ok_json(mgr.recurring_set_enabled(&params.id, params.enabled)?)
        }
        METHOD_RECURRING_SKIP_NEXT => {
            let params: IdParams = parse_params(req.params)?;
            ok_json(mgr.recurring_skip_next(&params.id)?)
        }
        METHOD_RECURRING_RUN_NOW => {
            let params: IdParams = parse_params(req.params)?;
            ok_json(mgr.recurring_run_now(&params.id).await?)
        }
        METHOD_RECURRING_TRY => {
            let params: crate::recurring::RecurringTryParams = parse_params(req.params)?;
            mgr.recurring_try(params).await
        }
        METHOD_RECURRING_PREVIEW => {
            let params: crate::recurring::RecurringPreviewParams = parse_params(req.params)?;
            ok_json(mgr.recurring_preview(params)?)
        }
        METHOD_RECURRING_WEEK => {
            let params: crate::recurring::RecurringWeekParams = if req.params.is_null() {
                Default::default()
            } else {
                parse_params(req.params)?
            };
            ok_json(mgr.recurring_week(params.from)?)
        }
        METHOD_SSH_HOSTS => ok_json(mgr.ssh().list_views().map_err(ssh_error_to_rpc)?),
        METHOD_SSH_HOST_ADD => {
            let params: SshHostAddParams = parse_params(req.params)?;
            ok_json(mgr.ssh().host_add(params).map_err(ssh_error_to_rpc)?)
        }
        METHOD_SSH_HOST_UPDATE => {
            let params: SshHostUpdateParams = parse_params(req.params)?;
            ok_json(mgr.ssh().host_update(params).map_err(ssh_error_to_rpc)?)
        }
        METHOD_SSH_HOST_REMOVE => {
            let params: IdParams = parse_params(req.params)?;
            mgr.ssh()
                .host_remove(&params.id)
                .await
                .map_err(ssh_error_to_rpc)?;
            Ok(json!({}))
        }
        METHOD_SSH_REFRESH => ok_json(mgr.ssh().refresh(None).map_err(ssh_error_to_rpc)?),
        METHOD_SSH_CONNECT => {
            let params: IdParams = parse_params(req.params)?;
            ok_json(
                mgr.ssh()
                    .connect(&params.id, mgr.ssh_has_gui())
                    .map_err(ssh_error_to_rpc)?,
            )
        }
        "fs.list_dirs" => {
            #[derive(serde::Deserialize)]
            struct Params {
                #[serde(default)]
                path: Option<String>,
            }
            let params: Params = parse_params(req.params)?;
            let home_dir = mgr.open_env().home_dir.clone();
            let res = tokio::task::spawn_blocking(move || {
                crate::remote_fs::list_home_dirs(home_dir.as_deref(), params.path.as_deref())
            })
            .await
            .map_err(|err| RpcError {
                code: -32603,
                message: format!("No pude listar las carpetas del servidor: {err}"),
            })??;
            ok_json(res)
        }
        "ssh.remote_probe" => {
            let params: IdParams = parse_params(req.params)?;
            ok_json(
                mgr.ssh()
                    .remote_probe(&params.id)
                    .await
                    .map_err(ssh_error_to_rpc)?,
            )
        }
        "ssh.remote_install" => {
            let params: IdParams = parse_params(req.params)?;
            mgr.ssh()
                .remote_install(&params.id)
                .await
                .map_err(ssh_error_to_rpc)?;
            Ok(json!({ "version": env!("CARGO_PKG_VERSION") }))
        }
        "ssh.remote_connect" => {
            let params: IdParams = parse_params(req.params)?;
            let socket = mgr
                .ssh()
                .remote_connect(&params.id)
                .await
                .map_err(ssh_error_to_rpc)?;
            Ok(json!({
                "socket_path": socket,
                "version": env!("CARGO_PKG_VERSION")
            }))
        }
        "agents.remote" => {
            let output = tokio::process::Command::new("sh")
                .args(["-c", crate::ssh::remote_agents::build_agent_probe_command()])
                .output()
                .await
                .map_err(|error| RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: format!(
                        "No pude revisar los agentes del servidor: {error}. Revisá el PATH remoto."
                    ),
                })?;
            if !output.status.success() {
                return Err(RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: "No pude revisar los agentes del servidor. Revisá el PATH remoto y volvé a intentar.".into(),
                });
            }
            let availability = crate::ssh::remote_agents::parse_agent_probe_output(
                &String::from_utf8_lossy(&output.stdout),
            );
            Ok(json!({
                "claude": availability.claude,
                "codex": availability.codex,
                "agy": availability.agy
            }))
        }
        METHOD_SSH_DISCONNECT => {
            let params: IdParams = parse_params(req.params)?;
            ok_json(
                mgr.ssh()
                    .disconnect(&params.id)
                    .await
                    .map_err(ssh_error_to_rpc)?,
            )
        }
        METHOD_SSH_ANSWER => {
            let params: SshAnswerParams = parse_params(req.params)?;
            mgr.ssh()
                .answer_prompt(&params.request_id, params.text, params.cancel)
                .map_err(ssh_error_to_rpc)?;
            Ok(json!({}))
        }
        METHOD_SSH_ASKPASS => {
            let params: SshAskpassParams = parse_params(req.params)?;
            let answer = mgr
                .ssh()
                .handle_askpass(&params.token, &params.prompt, mgr.ssh_has_gui())
                .await
                .map_err(ssh_error_to_rpc)?;
            ok_json(SshAskpassResult { answer })
        }
        METHOD_SSH_TERMINAL_OPEN => {
            let params: SshTerminalOpenParams = parse_params(req.params)?;
            ok_json(mgr.ssh_terminal_open(params)?)
        }
        METHOD_SSH_TUNNEL_ADD => {
            let params: SshTunnelAddParams = parse_params(req.params)?;
            ok_json(mgr.ssh().tunnel_add(params).map_err(ssh_error_to_rpc)?)
        }
        METHOD_SSH_TUNNEL_REMOVE => {
            let params: SshTunnelIdParams = parse_params(req.params)?;
            mgr.ssh()
                .tunnel_remove(&params.host_id, &params.tunnel_id)
                .map_err(ssh_error_to_rpc)?;
            Ok(json!({}))
        }
        METHOD_SSH_TUNNEL_START => {
            let params: SshTunnelIdParams = parse_params(req.params)?;
            ok_json(
                mgr.ssh()
                    .tunnel_start(&params.host_id, &params.tunnel_id)
                    .map_err(ssh_error_to_rpc)?,
            )
        }
        METHOD_SSH_TUNNEL_STOP => {
            let params: SshTunnelIdParams = parse_params(req.params)?;
            ok_json(
                mgr.ssh()
                    .tunnel_stop(&params.host_id, &params.tunnel_id)
                    .map_err(ssh_error_to_rpc)?,
            )
        }
        METHOD_SSH_TUNNEL_OPEN => {
            let params: SshTunnelIdParams = parse_params(req.params)?;
            let url = mgr.ssh_tunnel_open(&params.host_id, &params.tunnel_id)?;
            Ok(json!({ "url": url }))
        }
        METHOD_SSH_UPLOAD => {
            let params: SshUploadParams = parse_params(req.params)?;
            ok_json(
                mgr.ssh()
                    .upload(&params.host, &params.local, &params.remote_dir)
                    .await
                    .map_err(ssh_error_to_rpc)?,
            )
        }
        METHOD_SSH_OPEN_VSCODE => {
            let params: SshOpenVscodeParams = parse_params(req.params)?;
            let command = mgr.ssh_open_vscode(&params.host, &params.path)?;
            Ok(json!({ "command": command }))
        }
        other => Err(RpcError {
            code: ERR_METHOD_NOT_FOUND,
            message: format!("Método desconocido: {other}."),
        }),
    }
}

fn config_error_to_rpc(error: config::ConfigError) -> RpcError {
    RpcError {
        code: ERR_INVALID_PARAMS,
        message: error.to_string(),
    }
}

fn project_ops_error_to_rpc(error: project_ops::ProjectOpsError) -> RpcError {
    RpcError {
        code: ERR_INVALID_PARAMS,
        message: error.to_string(),
    }
}

pub(crate) fn store_error_to_rpc(err: StoreError) -> RpcError {
    let code = match err {
        StoreError::NotAGitRepo { .. } => ERR_NOT_A_GIT_REPO,
        StoreError::ProjectAlreadyExists { .. } => ERR_PROJECT_ALREADY_EXISTS,
        StoreError::ProjectNotFound { .. } => ERR_PROJECT_NOT_FOUND,
        StoreError::GroupNotFound { .. } => ERR_GROUP_NOT_FOUND,
        StoreError::GroupAlreadyExists { .. } => ERR_GROUP_ALREADY_EXISTS,
        StoreError::AccountNotFound => ERR_ACCOUNT_NOT_FOUND,
        StoreError::WorktreeNotFound => ERR_WORKTREE_NOT_FOUND,
        StoreError::AccountAlreadyExists { .. } => ERR_ACCOUNT_ALREADY_EXISTS,
        StoreError::AccountDirInvalid { .. } => ERR_ACCOUNT_DIR_INVALID,
        StoreError::NoAccountsDir
        | StoreError::EmptyName { .. }
        | StoreError::InvalidAccountColor
        | StoreError::InvalidAccountEmail
        | StoreError::RecurringTaskNotFound
        | StoreError::RecurringCapReached
        | StoreError::SshHostNotFound
        | StoreError::InvalidSshHost(_) => ERR_INVALID_PARAMS,
        StoreError::Sqlite(_) | StoreError::Io(_) => -32603,
    };
    RpcError {
        code,
        message: err.to_string(),
    }
}

fn account_hooks_error_to_rpc(err: AccountHooksError) -> RpcError {
    match err {
        AccountHooksError::Store(e) => store_error_to_rpc(e),
        AccountHooksError::Hooks(e) => {
            let code = match e {
                HooksInstallError::InvalidJson { .. } => ERR_HOOKS_CONFIG_INVALID,
                HooksInstallError::PasBinNotFound | HooksInstallError::Io(_) => -32603,
            };
            RpcError {
                code,
                message: e.to_string(),
            }
        }
    }
}

fn parse_params<T: DeserializeOwned>(value: Value) -> Result<T, RpcError> {
    serde_json::from_value(value).map_err(|e| RpcError {
        code: ERR_INVALID_PARAMS,
        message: format!("Parámetros inválidos: {e}. Revisá el formato del pedido."),
    })
}

fn ok_json<T: serde::Serialize>(val: T) -> Result<Value, RpcError> {
    serde_json::to_value(val).map_err(|e| RpcError {
        code: -32603,
        message: e.to_string(),
    })
}
