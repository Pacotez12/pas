use std::collections::{HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use agent_client_protocol::schema::ProtocolVersion;
use agent_client_protocol::v1::ConnectionTo;
use agent_client_protocol::v1::schema::{
    CancelNotification, ContentBlock, InitializeRequest, NewSessionRequest, PermissionOption,
    PermissionOptionKind, PlanEntryStatus, PromptRequest, RequestPermissionOutcome,
    RequestPermissionRequest, RequestPermissionResponse, SelectedPermissionOutcome,
    SessionConfigKind, SessionConfigOption, SessionConfigOptionCategory, SessionConfigOptionValue,
    SessionConfigSelectOptions, SessionConfigValueId, SessionModeState, SessionNotification,
    SessionUpdate, SetSessionConfigOptionRequest, SetSessionModeRequest, TextContent,
    ToolCallContent, ToolCallStatus,
};
use agent_client_protocol::{
    Agent, ByteStreams, Client, is_connection_terminated, is_incoming_transport_closed,
};
use pas_core::protocol::{
    AgentKind, ChatEvent, ChatEventNotification, ChatModeOption, ChatModelInfo, ChatModelOption,
    ChatModesInfo, ChatOptions, CreateParams, ERR_INVALID_PARAMS, ERR_SESSION_EXITED,
    EVENT_CHAT_EVENT, EVENT_SESSION_STATE, Notification, PermissionChoice, PlanEntry, PlanStatus,
    RpcError, SessionState, SessionStateEvent,
};
use serde_json::{Value, json};
use similar::TextDiff;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::{broadcast, mpsc, oneshot};
use tokio_util::compat::{TokioAsyncReadCompatExt, TokioAsyncWriteCompatExt};

use crate::session::{SessionError, StateChannel};
use crate::store::ChatSessionPrefs;

const STDERR_LIMIT_BYTES: usize = 8 * 1024;
const STDERR_SUMMARY_CHARS: usize = 400;

pub fn resolve_adapter_command(command: &[String], agent_kind: Option<AgentKind>) -> Vec<String> {
    if command.is_empty() {
        return match agent_kind {
            Some(AgentKind::Claude) => vec!["claude-agent-acp".into()],
            Some(AgentKind::Codex) => vec!["codex-acp".into()],
            Some(AgentKind::Agy) => vec!["agy".into(), "acp".into()],
            None => Vec::new(),
        };
    }

    if command.len() == 1 {
        let base = Path::new(&command[0])
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(command[0].as_str());
        match base {
            "claude" => return vec!["claude-agent-acp".into()],
            "codex" => return vec!["codex-acp".into()],
            "agy" => return vec!["agy".into(), "acp".into()],
            _ => {}
        }
    }

    command.to_vec()
}

enum ChatCommand {
    Prompt {
        text: String,
    },
    SetMode {
        mode_id: String,
        reply: oneshot::Sender<Result<ChatOptions, RpcError>>,
    },
    SetModel {
        config_id: Option<String>,
        value: String,
        reply: oneshot::Sender<Result<(String, ChatOptions), RpcError>>,
    },
    Cancel,
    Kill,
}

struct PendingPermission {
    title: String,
    tx: oneshot::Sender<PermissionChoice>,
}

#[derive(Clone)]
struct EventSink {
    session_id: String,
    history: Arc<Mutex<Vec<ChatEvent>>>,
    history_file: Option<PathBuf>,
    search_index: Option<Arc<crate::search::index::SearchIndex>>,
    events_tx: broadcast::Sender<Notification>,
    cwd: PathBuf,
}

impl EventSink {
    fn emit_diff(&self, path: &Path, old_text: Option<&str>, new_text: &str) {
        let shown = display_path(&self.cwd, path);
        self.emit(ChatEvent::Diff {
            unified: format_unified_diff(Path::new(&shown), old_text, new_text),
            path: shown,
        });
    }

    fn emit(&self, event: ChatEvent) {
        let item_id = if let Ok(mut guard) = self.history.lock() {
            let idx = guard.len();
            guard.push(event.clone());
            Some(idx)
        } else {
            None
        };
        if let Some(ref path) = self.history_file
            && let Ok(line) = serde_json::to_string(&event)
            && let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path)
            && writeln!(file, "{line}").is_ok()
            && let (Some(index), Some(item_id)) = (&self.search_index, item_id)
        {
            let _ = index.index_event(&self.session_id, item_id, &event);
        }
        let _ = self.events_tx.send(Notification::new(
            EVENT_CHAT_EVENT,
            json!(ChatEventNotification {
                id: self.session_id.clone(),
                event,
            }),
        ));
    }
}

pub struct ChatSession {
    title: String,
    agent: Option<AgentKind>,
    acp_session_id: Arc<Mutex<Option<String>>>,
    chat_options: Arc<Mutex<Option<ChatOptions>>>,
    state_tx: StateChannel,
    cmd_tx: mpsc::UnboundedSender<ChatCommand>,
    history: Arc<Mutex<Vec<ChatEvent>>>,
    pending_permissions: Arc<Mutex<HashMap<String, PendingPermission>>>,
    in_flight: Arc<AtomicBool>,
    killed_by_user: Arc<AtomicBool>,
}

impl ChatSession {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn spawn(
        id: String,
        title: String,
        agent: Option<AgentKind>,
        p: &CreateParams,
        chats_dir: Option<&Path>,
        search_index: Option<Arc<crate::search::index::SearchIndex>>,
        state_tx: StateChannel,
        events_tx: broadcast::Sender<Notification>,
        conversation_id: Arc<RwLock<Option<String>>>,
        initial_history: Vec<ChatEvent>,
        initial_prefs: Option<ChatSessionPrefs>,
    ) -> Result<Self, SessionError> {
        let Some(program) = p.command.first().cloned() else {
            return Err(SessionError::Spawn {
                command: String::new(),
                cause: "comando vacío".into(),
            });
        };

        let (history_file, chat_dir) = if let Some(base) = chats_dir {
            fs::create_dir_all(base)?;
            let dir = base.join(&id);
            fs::create_dir_all(&dir)?;
            (Some(base.join(format!("{id}.jsonl"))), Some(dir))
        } else {
            (None, None)
        };

        let mut cmd = Command::new(&program);
        cmd.args(&p.command[1..]);
        cmd.current_dir(&p.cwd);
        for (key, _) in std::env::vars_os() {
            if let Some(name) = key.to_str()
                && (name == "CLAUDECODE"
                    || name.starts_with("CLAUDE_CODE_")
                    || name.starts_with("ORCA_"))
            {
                cmd.env_remove(&key);
            }
        }
        for (k, v) in &p.env {
            cmd.env(k, v);
        }
        cmd.env("PAS_SESSION_ID", &id);
        if let Some(ref dir) = chat_dir
            && !p.env.contains_key("PAS_CHAT_DIR")
        {
            cmd.env("PAS_CHAT_DIR", dir);
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        let mut child = cmd.spawn().map_err(|e| SessionError::Spawn {
            command: program.clone(),
            cause: e.to_string(),
        })?;

        let stdin = child.stdin.take().ok_or_else(|| SessionError::Spawn {
            command: program.clone(),
            cause: "no se pudo abrir stdin del adaptador".into(),
        })?;
        let stdout = child.stdout.take().ok_or_else(|| SessionError::Spawn {
            command: program.clone(),
            cause: "no se pudo abrir stdout del adaptador".into(),
        })?;
        let mut stderr = child.stderr.take().ok_or_else(|| SessionError::Spawn {
            command: program.clone(),
            cause: "no se pudo abrir stderr del adaptador".into(),
        })?;

        let stderr_buf = Arc::new(Mutex::new(Vec::<u8>::new()));
        let stderr_buf_task = Arc::clone(&stderr_buf);
        let stderr_task = tokio::spawn(async move {
            let mut chunk = [0u8; 2048];
            loop {
                match stderr.read(&mut chunk).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if let Ok(mut buf) = stderr_buf_task.lock() {
                            buf.extend_from_slice(&chunk[..n]);
                            if buf.len() > STDERR_LIMIT_BYTES {
                                let excess = buf.len() - STDERR_LIMIT_BYTES;
                                buf.drain(..excess);
                            }
                        }
                    }
                }
            }
        });

        let has_initial_history = !initial_history.is_empty();
        if has_initial_history
            && let Some(ref path) = history_file
            && let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path)
        {
            for (item_id, event) in initial_history.iter().enumerate() {
                if let Ok(line) = serde_json::to_string(event)
                    && writeln!(file, "{line}").is_ok()
                    && let Some(ref index) = search_index
                {
                    let _ = index.index_event(&id, item_id, event);
                }
            }
        }
        let history = Arc::new(Mutex::new(initial_history));
        let sink = EventSink {
            session_id: id,
            history: Arc::clone(&history),
            history_file,
            search_index,
            events_tx,
            cwd: p.cwd.clone(),
        };
        let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel::<ChatCommand>();
        let pending_permissions: Arc<Mutex<HashMap<String, PendingPermission>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let allowed_tools: Arc<Mutex<HashSet<String>>> = Arc::new(Mutex::new(HashSet::new()));
        let in_flight = Arc::new(AtomicBool::new(false));
        let killed_by_user = Arc::new(AtomicBool::new(false));
        let suppress_replay = Arc::new(AtomicBool::new(false));
        let acp_session_id_slot: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let chat_options_slot: Arc<Mutex<Option<ChatOptions>>> = Arc::new(Mutex::new(None));

        let driver_state_tx = state_tx.clone();
        let driver_pending = Arc::clone(&pending_permissions);
        let driver_allowed = Arc::clone(&allowed_tools);
        let driver_in_flight = Arc::clone(&in_flight);
        let driver_killed = Arc::clone(&killed_by_user);
        let driver_suppress_replay = Arc::clone(&suppress_replay);
        let driver_acp_session_id = Arc::clone(&acp_session_id_slot);
        let driver_chat_options = Arc::clone(&chat_options_slot);
        let driver_conversation_id = conversation_id;
        let cwd = p.cwd.clone();
        let load_conversation_id = p.env.get("PAS_LOAD_CONVERSATION_ID").cloned();

        tokio::spawn(async move {
            let tool_titles: Arc<Mutex<HashMap<String, String>>> =
                Arc::new(Mutex::new(HashMap::new()));
            let auto_reviewed_tools: Arc<Mutex<HashSet<String>>> =
                Arc::new(Mutex::new(HashSet::new()));
            let seen_visuals: Arc<Mutex<HashSet<String>>> = Arc::new(Mutex::new(HashSet::new()));
            let next_perm_seq = Arc::new(AtomicU64::new(1));

            let notif_sink = sink.clone();
            let notif_titles = Arc::clone(&tool_titles);
            let notif_auto_reviewed = Arc::clone(&auto_reviewed_tools);
            let notif_visuals = Arc::clone(&seen_visuals);
            let notif_chat_dir = chat_dir.clone();
            let notif_suppress = Arc::clone(&driver_suppress_replay);
            let notif_chat_options = Arc::clone(&driver_chat_options);
            let notif_state_tx = driver_state_tx.clone();

            let perm_sink = sink.clone();
            let perm_titles = Arc::clone(&tool_titles);
            let perm_state_tx = driver_state_tx.clone();
            let perm_pending = Arc::clone(&driver_pending);
            let perm_allowed = Arc::clone(&driver_allowed);
            let perm_seq = Arc::clone(&next_perm_seq);

            let fg_sink = sink.clone();
            let fg_state_tx = driver_state_tx.clone();
            let fg_pending = Arc::clone(&driver_pending);
            let fg_in_flight = Arc::clone(&driver_in_flight);
            let fg_killed = Arc::clone(&driver_killed);
            let fg_visuals = Arc::clone(&seen_visuals);
            let fg_chat_dir = chat_dir.clone();
            let fg_chat_options = Arc::clone(&driver_chat_options);

            let transport = ByteStreams::new(stdin.compat_write(), stdout.compat());

            let conn_res = Client
                .v1()
                .name("pasd")
                .on_receive_notification(
                    async move |notif: SessionNotification, _cx| {
                        if notif_suppress.load(Ordering::Acquire) {
                            return Ok(());
                        }
                        handle_session_update(
                            notif.update,
                            &notif_sink,
                            &notif_titles,
                            Some(&notif_auto_reviewed),
                            notif_chat_dir.as_deref(),
                            &notif_visuals,
                            Some(&notif_chat_options),
                            Some(&notif_state_tx),
                        );
                        Ok(())
                    },
                    agent_client_protocol::on_receive_notification!(),
                )
                .on_receive_request(
                    async move |req: RequestPermissionRequest, responder, cx| {
                        let raw_id = req.tool_call.tool_call_id.0.to_string();
                        let title = req
                            .tool_call
                            .fields
                            .title
                            .clone()
                            .filter(|t| !t.trim().is_empty())
                            .unwrap_or_else(|| "Permiso requerido".to_string());
                        if !raw_id.is_empty()
                            && let Ok(mut titles) = perm_titles.lock()
                        {
                            titles.entry(raw_id.clone()).or_insert_with(|| title.clone());
                        }

                        let (tool_key, already_allowed) = {
                            let set = perm_allowed.lock().ok();
                            match set.as_deref() {
                                Some(allowed) => permission_decision_key(&req, allowed, &raw_id),
                                None => permission_decision_key(&req, &HashSet::new(), &raw_id),
                            }
                        };
                        if already_allowed {
                            let outcome = pick_permission_outcome(
                                &req.options,
                                PermissionChoice::AllowSession,
                            );
                            return responder.respond(RequestPermissionResponse::new(outcome));
                        }

                        let (title, detail) =
                            permission_text(title, req.tool_call.fields.raw_input.as_ref());

                        let (tx, rx) = oneshot::channel::<PermissionChoice>();
                        let request_id = {
                            let mut map = perm_pending.lock().expect("pending permissions lock");
                            let candidate = if !raw_id.is_empty() && !map.contains_key(&raw_id) {
                                raw_id
                            } else {
                                let seq = perm_seq.fetch_add(1, Ordering::Relaxed);
                                format!("perm-{seq}")
                            };
                            map.insert(
                                candidate.clone(),
                                PendingPermission {
                                    title: title.clone(),
                                    tx,
                                },
                            );
                            candidate
                        };

                        perm_sink.emit(ChatEvent::PermissionRequest {
                            request_id: request_id.clone(),
                            title,
                            detail,
                        });
                        set_state_if_alive(&perm_state_tx, SessionState::Waiting);

                        let options = req.options;
                        let sink_cb = perm_sink.clone();
                        let state_cb = perm_state_tx.clone();
                        let pending_cb = Arc::clone(&perm_pending);
                        let allowed_cb = Arc::clone(&perm_allowed);

                        cx.spawn(async move {
                            match rx.await {
                                Ok(choice) => {
                                    if choice == PermissionChoice::AllowSession
                                        && let Ok(mut set) = allowed_cb.lock()
                                    {
                                        set.insert(tool_key);
                                    }
                                    sink_cb.emit(ChatEvent::PermissionResolved {
                                        request_id,
                                        choice,
                                    });
                                    let still_waiting = pending_cb
                                        .lock()
                                        .map(|m| !m.is_empty())
                                        .unwrap_or(false);
                                    if !still_waiting {
                                        set_state_if_alive(&state_cb, SessionState::Running);
                                    }
                                    let outcome = pick_permission_outcome(&options, choice);
                                    responder.respond(RequestPermissionResponse::new(outcome))
                                }
                                Err(_) => responder.respond(RequestPermissionResponse::new(
                                    RequestPermissionOutcome::Cancelled,
                                )),
                            }
                        })
                    },
                    agent_client_protocol::on_receive_request!(),
                )
                .connect_with(transport, async move |cx: ConnectionTo<Agent>| {
                    let initialize = cx.send_request(InitializeRequest::new(ProtocolVersion::V1))
                        .block_task()
                        .await?;

                    let acp_session_id = if let Some(load_id) = load_conversation_id {
                        if !initialize.agent_capabilities.load_session {
                            return Err(agent_client_protocol::Error::method_not_found());
                        }
                        if has_initial_history {
                            driver_suppress_replay.store(true, Ordering::Release);
                        }
                        let load_res = cx
                            .load_session(load_id.clone(), &cwd)
                            .block_task()
                            .start_session()
                            .await;
                        driver_suppress_replay.store(false, Ordering::Release);
                        let setup = load_res?;
                        let sid = agent_client_protocol::v1::schema::SessionId::new(load_id);
                        let mut initial_opts = build_chat_options(
                            setup.response.modes,
                            setup.response.config_options.as_deref(),
                        );
                        if let Some(prefs) = initial_prefs {
                            if let Some(ref mode_id) = prefs.mode_id
                                && initial_opts
                                    .as_ref()
                                    .and_then(|o| o.modes.as_ref())
                                    .is_some_and(|m| m.available.iter().any(|a| &a.id == mode_id))
                            {
                                match cx
                                    .send_request(SetSessionModeRequest::new(
                                        sid.clone(),
                                        mode_id.clone(),
                                    ))
                                    .block_task()
                                    .await
                                {
                                    Ok(_) => {
                                        if let Some(ref mut opts) = initial_opts
                                            && let Some(ref mut modes) = opts.modes
                                        {
                                            modes.current = mode_id.clone();
                                        }
                                    }
                                    Err(err) => {
                                        tracing::warn!(%err, "no se pudo reaplicar el modo guardado al retomar");
                                    }
                                }
                            }
                            if let Some(ref model_val) = prefs.model_value
                                && let Some(config_id) = initial_opts
                                    .as_ref()
                                    .and_then(|o| o.model.as_ref())
                                    .filter(|m| m.options.iter().any(|opt| &opt.value == model_val))
                                    .map(|m| m.config_id.clone())
                            {
                                match cx
                                    .send_request(SetSessionConfigOptionRequest::new(
                                        sid.clone(),
                                        config_id,
                                        SessionConfigOptionValue::from(SessionConfigValueId::new(
                                            model_val.clone(),
                                        )),
                                    ))
                                    .block_task()
                                    .await
                                {
                                    Ok(resp) => {
                                        if let Some(updated_model) =
                                            extract_model(Some(&resp.config_options))
                                            && let Some(ref mut opts) = initial_opts
                                        {
                                            opts.model = Some(updated_model);
                                        } else if let Some(ref mut opts) = initial_opts
                                            && let Some(ref mut model) = opts.model
                                        {
                                            model.current = model_val.clone();
                                        }
                                    }
                                    Err(err) => {
                                        tracing::warn!(%err, "no se pudo reaplicar el modelo guardado al retomar");
                                    }
                                }
                            }
                            if let Some(ref effort_val) = prefs.effort_value
                                && let Some(config_id) = initial_opts
                                    .as_ref()
                                    .and_then(|o| o.effort.as_ref())
                                    .filter(|e| e.options.iter().any(|opt| &opt.value == effort_val))
                                    .map(|e| e.config_id.clone())
                            {
                                match cx
                                    .send_request(SetSessionConfigOptionRequest::new(
                                        sid.clone(),
                                        config_id,
                                        SessionConfigOptionValue::from(SessionConfigValueId::new(
                                            effort_val.clone(),
                                        )),
                                    ))
                                    .block_task()
                                    .await
                                {
                                    Ok(_) => {
                                        if let Some(ref mut opts) = initial_opts
                                            && let Some(ref mut effort) = opts.effort
                                        {
                                            effort.current = effort_val.clone();
                                        }
                                    }
                                    Err(err) => {
                                        tracing::warn!(%err, "no se pudo reaplicar la intensidad guardada al retomar");
                                    }
                                }
                            }
                        }
                        if let Ok(mut guard) = driver_chat_options.lock() {
                            *guard = initial_opts;
                        }
                        sid
                    } else {
                        let new_resp = cx.send_request(NewSessionRequest::new(cwd)).block_task().await?;
                        let initial_opts = build_chat_options(
                            new_resp.modes,
                            new_resp.config_options.as_deref(),
                        );
                        if let Ok(mut guard) = driver_chat_options.lock() {
                            *guard = initial_opts;
                        }
                        new_resp.session_id
                    };
                    if let Ok(mut slot) = driver_acp_session_id.lock() {
                        *slot = Some(acp_session_id.0.to_string());
                    }
                    if let Ok(mut slot) = driver_conversation_id.write() {
                        *slot = Some(acp_session_id.0.to_string());
                    }

                    set_state_if_alive(&fg_state_tx, SessionState::Idle);

                    loop {
                        tokio::select! {
                            biased;
                            () = cx.incoming_closed() => {
                                break;
                            }
                            cmd = cmd_rx.recv() => {
                                let Some(cmd) = cmd else {
                                    break;
                                };
                                match cmd {
                                    ChatCommand::Prompt { text } => {
                                        fg_sink.emit(ChatEvent::UserMessage { text: text.clone() });
                                        set_state_if_alive(&fg_state_tx, SessionState::Running);

                                        let prompt_cx = cx.clone();
                                        let prompt_sid = acp_session_id.clone();
                                        let prompt_sink = fg_sink.clone();
                                        let prompt_state_tx = fg_state_tx.clone();
                                        let prompt_pending = Arc::clone(&fg_pending);
                                        let prompt_in_flight = Arc::clone(&fg_in_flight);
                                        let prompt_killed = Arc::clone(&fg_killed);
                                        let prompt_visuals = Arc::clone(&fg_visuals);
                                        let prompt_chat_dir = fg_chat_dir.clone();

                                        let _ = cx.spawn(async move {
                                            let res = prompt_cx
                                                .send_request(PromptRequest::new(
                                                    prompt_sid,
                                                    vec![ContentBlock::Text(TextContent::new(text))],
                                                ))
                                                .block_task()
                                                .await;

                                            if let Some(ref dir) = prompt_chat_dir {
                                                scan_new_visuals(dir, &prompt_visuals, &prompt_sink);
                                            }
                                            if let Ok(mut map) = prompt_pending.lock() {
                                                map.clear();
                                            }
                                            prompt_in_flight.store(false, Ordering::Release);

                                            match res {
                                                Ok(_resp) => {
                                                    prompt_sink.emit(ChatEvent::AgentMessageEnd);
                                                    set_state_if_alive(
                                                        &prompt_state_tx,
                                                        SessionState::Idle,
                                                    );
                                                }
                                                Err(err) => {
                                                    let transport_closed =
                                                        is_connection_terminated(&err)
                                                            || is_incoming_transport_closed(&err);
                                                    if !transport_closed
                                                        && !prompt_killed.load(Ordering::Acquire)
                                                    {
                                                        prompt_sink.emit(ChatEvent::Error {
                                                            message: format!(
                                                                "Error del adaptador: {err}"
                                                            ),
                                                        });
                                                        set_state_if_alive(
                                                            &prompt_state_tx,
                                                            SessionState::Idle,
                                                        );
                                                    }
                                                }
                                            }
                                            Ok(())
                                        });
                                    }
                                    ChatCommand::SetMode { mode_id, reply } => {
                                        let validation = {
                                            let guard = fg_chat_options
                                                .lock()
                                                .expect("chat_options lock poisoned");
                                            validate_mode_change(guard.as_ref(), &mode_id)
                                        };
                                        if let Err(rpc_err) = validation {
                                            let _ = reply.send(Err(rpc_err));
                                            continue;
                                        }
                                        let set_cx = cx.clone();
                                        let set_sid = acp_session_id.clone();
                                        let set_opts = Arc::clone(&fg_chat_options);
                                        let set_state_tx = fg_state_tx.clone();
                                        let set_sink = fg_sink.clone();
                                        let _ = cx.spawn(async move {
                                            let res = set_cx
                                                .send_request(SetSessionModeRequest::new(
                                                    set_sid,
                                                    mode_id.clone(),
                                                ))
                                                .block_task()
                                                .await;
                                            match res {
                                                Ok(_) => {
                                                    let updated = {
                                                        let mut guard = set_opts
                                                            .lock()
                                                            .expect("chat_options lock poisoned");
                                                        if let Some(ref mut opts) = *guard
                                                            && let Some(ref mut modes) = opts.modes
                                                        {
                                                            modes.current = mode_id;
                                                        }
                                                        guard.clone().unwrap_or_default()
                                                    };
                                                    emit_chat_options_refresh(
                                                        &set_sink.session_id,
                                                        &set_state_tx,
                                                        &set_sink.events_tx,
                                                    );
                                                    let _ = reply.send(Ok(updated));
                                                }
                                                Err(err) => {
                                                    let _ = reply.send(Err(RpcError {
                                                        code: ERR_INVALID_PARAMS,
                                                        message: format!(
                                                            "No pude cambiar el modo a \"{mode_id}\": {err}. Elegí otro modo o probá de nuevo."
                                                        ),
                                                    }));
                                                }
                                            }
                                            Ok(())
                                        });
                                    }
                                    ChatCommand::SetModel { config_id: wanted_id, value, reply } => {
                                        let config_id = {
                                            let guard = fg_chat_options
                                                .lock()
                                                .expect("chat_options lock poisoned");
                                            validate_model_change(guard.as_ref(), wanted_id.as_deref(), &value)
                                        };
                                        let config_id = match config_id {
                                            Ok(cid) => cid,
                                            Err(rpc_err) => {
                                                let _ = reply.send(Err(rpc_err));
                                                continue;
                                            }
                                        };
                                        let set_cx = cx.clone();
                                        let set_sid = acp_session_id.clone();
                                        let set_opts = Arc::clone(&fg_chat_options);
                                        let set_state_tx = fg_state_tx.clone();
                                        let set_sink = fg_sink.clone();
                                        let _ = cx.spawn(async move {
                                            let res = set_cx
                                                .send_request(SetSessionConfigOptionRequest::new(
                                                    set_sid,
                                                    config_id.clone(),
                                                    SessionConfigOptionValue::from(
                                                        SessionConfigValueId::new(value.clone()),
                                                    ),
                                                ))
                                                .block_task()
                                                .await;
                                            match res {
                                                Ok(resp) => {
                                                    let updated = {
                                                        let mut guard = set_opts
                                                            .lock()
                                                            .expect("chat_options lock poisoned");
                                                        if let Some(ref mut opts) = *guard {
                                                            let fresh_model =
                                                                extract_model(Some(&resp.config_options));
                                                            let fresh_effort =
                                                                extract_effort(Some(&resp.config_options));
                                                            let target = if opts.effort.as_ref().is_some_and(|e| e.config_id == config_id) {
                                                                &mut opts.effort
                                                            } else {
                                                                &mut opts.model
                                                            };
                                                            if let Some(t) = target.as_mut() {
                                                                t.current = value;
                                                            }
                                                            // la respuesta trae la lista completa: otro modelo puede no tener intensidad
                                                            if !resp.config_options.is_empty() {
                                                                opts.model = fresh_model;
                                                                opts.effort = fresh_effort;
                                                            }
                                                        }
                                                        guard.clone().unwrap_or_default()
                                                    };
                                                    emit_chat_options_refresh(
                                                        &set_sink.session_id,
                                                        &set_state_tx,
                                                        &set_sink.events_tx,
                                                    );
                                                    let _ = reply.send(Ok((config_id, updated)));
                                                }
                                                Err(err) => {
                                                    let _ = reply.send(Err(RpcError {
                                                        code: ERR_INVALID_PARAMS,
                                                        message: format!(
                                                            "No pude cambiar \"{config_id}\" a \"{value}\": {err}. Elegí otra opción o probá de nuevo."
                                                        ),
                                                    }));
                                                }
                                            }
                                            Ok(())
                                        });
                                    }
                                    ChatCommand::Cancel => {
                                        if let Ok(mut map) = fg_pending.lock() {
                                            map.clear();
                                        }
                                        let _ = cx.send_notification(CancelNotification::new(
                                            acp_session_id.clone(),
                                        ));
                                    }
                                    ChatCommand::Kill => {
                                        break;
                                    }
                                }
                            }
                        }
                    }

                    Ok(())
                })
                .await;

            if driver_killed.load(Ordering::Acquire) {
                if let Some(pid) = child.id() {
                    if crate::proctree::kill_tree(pid, crate::proctree::DEFAULT_GRACE).await
                        == crate::proctree::KillOutcome::Unverifiable
                    {
                        let _ = child.kill().await;
                    }
                } else {
                    let _ = child.kill().await;
                }
            }
            let code = child.wait().await.ok().and_then(|st| st.code());
            let _ = tokio::time::timeout(Duration::from_millis(200), stderr_task).await;

            if let Ok(mut map) = driver_pending.lock() {
                map.clear();
            }
            driver_in_flight.store(false, Ordering::Release);

            let stderr_text = stderr_buf
                .lock()
                .map(|b| String::from_utf8_lossy(&b).trim().to_string())
                .unwrap_or_default();

            let killed = driver_killed.load(Ordering::Acquire);
            if !killed && (code != Some(0) || conn_res.is_err()) {
                let code_suffix = match code {
                    Some(c) => format!(" (código {c})"),
                    None => String::new(),
                };
                let message = if !stderr_text.is_empty() {
                    let summary = summarize_stderr(&stderr_text);
                    format!("El adaptador terminó con error{code_suffix}: {summary}")
                } else if let Err(err) = conn_res {
                    format!("El adaptador terminó con error{code_suffix}: {err}")
                } else {
                    format!("El adaptador terminó con error{code_suffix}.")
                };
                sink.emit(ChatEvent::Error { message });
            }

            driver_state_tx.send_exited(code);
        });

        Ok(Self {
            title,
            agent,
            acp_session_id: acp_session_id_slot,
            chat_options: chat_options_slot,
            state_tx,
            cmd_tx,
            history,
            pending_permissions,
            in_flight,
            killed_by_user,
        })
    }

    pub fn chat_options(&self) -> Option<ChatOptions> {
        self.chat_options.lock().ok().and_then(|g| g.clone())
    }

    pub async fn set_mode(&self, mode_id: String) -> Result<ChatOptions, RpcError> {
        if matches!(*self.state_tx.borrow(), SessionState::Exited { .. }) {
            return Err(RpcError {
                code: ERR_SESSION_EXITED,
                message: format!(
                    "La sesión {} ya terminó. Abrí una nueva para cambiar el modo.",
                    self.title
                ),
            });
        }
        let (tx, rx) = oneshot::channel();
        if self
            .cmd_tx
            .send(ChatCommand::SetMode { mode_id, reply: tx })
            .is_err()
        {
            return Err(RpcError {
                code: ERR_SESSION_EXITED,
                message: format!(
                    "La sesión {} ya terminó. Abrí una nueva para cambiar el modo.",
                    self.title
                ),
            });
        }
        rx.await.map_err(|_| RpcError {
            code: ERR_SESSION_EXITED,
            message: format!(
                "La sesión {} terminó antes de aplicar el cambio de modo. Abrí una nueva y probá de nuevo.",
                self.title
            ),
        })?
    }

    pub async fn set_model(
        &self,
        config_id: Option<String>,
        value: String,
    ) -> Result<(String, ChatOptions), RpcError> {
        if matches!(*self.state_tx.borrow(), SessionState::Exited { .. }) {
            return Err(RpcError {
                code: ERR_SESSION_EXITED,
                message: format!(
                    "La sesión {} ya terminó. Abrí una nueva para cambiar el modelo.",
                    self.title
                ),
            });
        }
        let (tx, rx) = oneshot::channel();
        if self
            .cmd_tx
            .send(ChatCommand::SetModel {
                config_id,
                value,
                reply: tx,
            })
            .is_err()
        {
            return Err(RpcError {
                code: ERR_SESSION_EXITED,
                message: format!(
                    "La sesión {} ya terminó. Abrí una nueva para cambiar el modelo.",
                    self.title
                ),
            });
        }
        rx.await.map_err(|_| RpcError {
            code: ERR_SESSION_EXITED,
            message: format!(
                "La sesión {} terminó antes de aplicar el cambio de modelo. Abrí una nueva y probá de nuevo.",
                self.title
            ),
        })?
    }

    pub fn prompt(&self, text: String) -> Result<(), SessionError> {
        if matches!(*self.state_tx.borrow(), SessionState::Exited { .. }) {
            return Err(SessionError::Exited {
                title: self.title.clone(),
            });
        }
        if self.in_flight.swap(true, Ordering::AcqRel) {
            return Err(SessionError::ChatBusy {
                title: self.title.clone(),
            });
        }
        if self.cmd_tx.send(ChatCommand::Prompt { text }).is_err() {
            self.in_flight.store(false, Ordering::Release);
            return Err(SessionError::Exited {
                title: self.title.clone(),
            });
        }
        Ok(())
    }

    pub fn resolve_permission(
        &self,
        request_id: &str,
        choice: PermissionChoice,
    ) -> Result<(), SessionError> {
        if matches!(*self.state_tx.borrow(), SessionState::Exited { .. }) {
            return Err(SessionError::Exited {
                title: self.title.clone(),
            });
        }
        let pending = self
            .pending_permissions
            .lock()
            .expect("pending permissions lock")
            .remove(request_id);
        let Some(pending) = pending else {
            return Err(SessionError::PermissionNotFound {
                request_id: request_id.to_string(),
            });
        };
        pending
            .tx
            .send(choice)
            .map_err(|_| SessionError::PermissionNotFound {
                request_id: request_id.to_string(),
            })
    }

    pub fn cancel(&self) -> Result<(), SessionError> {
        if matches!(*self.state_tx.borrow(), SessionState::Exited { .. }) {
            return Err(SessionError::Exited {
                title: self.title.clone(),
            });
        }
        let _ = self.cmd_tx.send(ChatCommand::Cancel);
        Ok(())
    }

    pub fn history(&self) -> Vec<ChatEvent> {
        self.history.lock().map(|h| h.clone()).unwrap_or_default()
    }

    pub fn terminal_command(&self) -> Option<Vec<String>> {
        match self.agent {
            Some(AgentKind::Claude) => {
                let sid = self.acp_session_id.lock().ok()?.clone()?;
                if sid.is_empty() {
                    return None;
                }
                Some(vec!["claude".into(), "--resume".into(), sid])
            }
            Some(AgentKind::Codex) | Some(AgentKind::Agy) | None => None,
        }
    }

    pub fn last_visible_line(&self) -> Option<String> {
        self.pending_permissions
            .lock()
            .ok()?
            .values()
            .next()
            .map(|p| p.title.clone())
    }

    pub fn kill(&self) {
        self.killed_by_user.store(true, Ordering::Release);
        if let Ok(mut map) = self.pending_permissions.lock() {
            map.clear();
        }
        let _ = self.cmd_tx.send(ChatCommand::Kill);
    }
}

fn set_state_if_alive(state_tx: &StateChannel, next: SessionState) {
    state_tx.send_if_modified(|s| {
        if matches!(s, SessionState::Exited { .. }) || *s == next {
            false
        } else {
            *s = next.clone();
            true
        }
    });
}

fn permission_decision_key(
    req: &RequestPermissionRequest,
    allowed_tools: &HashSet<String>,
    raw_id: &str,
) -> (String, bool) {
    let tool_key = req
        .tool_call
        .fields
        .name
        .clone()
        .or_else(|| req.tool_call.fields.title.clone())
        .unwrap_or_else(|| raw_id.to_string());
    let already_allowed = allowed_tools.contains(&tool_key);
    (tool_key, already_allowed)
}

/// Título y detalle legibles de un permiso. El comando y todo parámetro que no sea ruido conocido quedan a la
/// vista: es lo que el usuario aprueba.
fn permission_text(title: String, raw_input: Option<&Value>) -> (String, Option<String>) {
    const COMMAND: [&str; 2] = ["CommandLine", "command"];
    const SUMMARY: [&str; 2] = ["toolSummary", "description"];
    const NOISE: [&str; 4] = [
        "toolAction",
        "WaitMsBeforeAsync",
        "NotificationTimeoutSeconds",
        "timeout",
    ];
    let map = match raw_input {
        None | Some(Value::Null) => return (title, None),
        Some(Value::Object(map)) => map,
        Some(Value::String(s)) => return (title, Some(s.clone())),
        Some(other) => return (title, Some(other.to_string())),
    };
    let text = |keys: &[&str]| {
        keys.iter()
            .find_map(|k| map.get(*k).and_then(Value::as_str))
            .filter(|s| !s.trim().is_empty())
    };
    let command = text(&COMMAND);
    // El resumen reemplaza al título solo si el comando queda visible en el detalle.
    let summary = command.and_then(|_| text(&SUMMARY));
    let mut lines: Vec<String> = command.map(str::to_string).into_iter().collect();
    for (key, value) in map {
        let shown = (command.is_some() && COMMAND.contains(&key.as_str()))
            || (summary.is_some() && SUMMARY.contains(&key.as_str()))
            || NOISE.contains(&key.as_str());
        if !shown {
            let value = value
                .as_str()
                .map(str::to_string)
                .unwrap_or_else(|| value.to_string());
            lines.push(format!("{key}: {value}"));
        }
    }
    let title = summary.map(str::to_string).unwrap_or(title);
    let detail = lines.join("\n");
    let detail = (!detail.is_empty() && detail != title).then_some(detail);
    (title, detail)
}

fn is_auto_reviewed_approved(meta: Option<&agent_client_protocol::v1::schema::Meta>) -> bool {
    meta.and_then(|m| m.get("antigravity"))
        .and_then(|v| v.get("autoReview"))
        .and_then(|v| v.get("decision"))
        .and_then(Value::as_str)
        == Some("approved")
}

#[allow(clippy::too_many_arguments)]
fn handle_session_update(
    update: SessionUpdate,
    sink: &EventSink,
    tool_titles: &Mutex<HashMap<String, String>>,
    auto_reviewed_tools: Option<&Mutex<HashSet<String>>>,
    chat_dir: Option<&Path>,
    seen_visuals: &Mutex<HashSet<String>>,
    chat_options: Option<&Mutex<Option<ChatOptions>>>,
    state_tx: Option<&StateChannel>,
) {
    match update {
        SessionUpdate::AgentMessageChunk(chunk) => {
            if let ContentBlock::Text(text) = chunk.content {
                let chunk_text = text.text;
                sink.emit(ChatEvent::AgentChunk {
                    text: chunk_text.clone(),
                });
                if let Some(dir) = chat_dir {
                    scan_named_visuals(dir, &chunk_text, seen_visuals, sink);
                }
            }
        }
        SessionUpdate::AgentThoughtChunk(chunk) => {
            if let ContentBlock::Text(text) = chunk.content
                && !text.text.is_empty()
            {
                sink.emit(ChatEvent::ThoughtChunk { text: text.text });
            }
        }
        SessionUpdate::ToolCall(tc) => {
            let id = tc.tool_call_id.0.to_string();
            let title = tc.title.clone();
            let auto_reviewed = is_auto_reviewed_approved(tc.meta.as_ref());
            if auto_reviewed
                && let Some(reviewed) = auto_reviewed_tools
                && let Ok(mut set) = reviewed.lock()
            {
                set.insert(id.clone());
            }
            if !title.is_empty()
                && let Ok(mut titles) = tool_titles.lock()
            {
                titles.insert(id.clone(), title.clone());
            }
            sink.emit(ChatEvent::ToolCall {
                id,
                title,
                status: format_tool_status(tc.status).to_string(),
                auto_reviewed,
            });
            for content in tc.content {
                if let ToolCallContent::Diff(diff) = content {
                    sink.emit_diff(&diff.path, diff.old_text.as_deref(), &diff.new_text);
                }
            }
        }
        SessionUpdate::ToolCallUpdate(upd) => {
            let id = upd.tool_call_id.0.to_string();
            let upd_auto_reviewed = is_auto_reviewed_approved(upd.meta.as_ref());
            if upd_auto_reviewed
                && let Some(reviewed) = auto_reviewed_tools
                && let Ok(mut set) = reviewed.lock()
            {
                set.insert(id.clone());
            }
            if let Some(ref title) = upd.fields.title
                && !title.is_empty()
                && let Ok(mut titles) = tool_titles.lock()
            {
                titles.insert(id.clone(), title.clone());
            }
            if upd.fields.status.is_some() || upd.fields.title.is_some() || upd_auto_reviewed {
                let title = upd
                    .fields
                    .title
                    .clone()
                    .filter(|t| !t.is_empty())
                    .or_else(|| {
                        tool_titles
                            .lock()
                            .ok()
                            .and_then(|t| t.get(&id).cloned())
                            .filter(|t| !t.is_empty())
                    });
                if let Some(title) = title {
                    let status = upd
                        .fields
                        .status
                        .map(format_tool_status)
                        .unwrap_or("in_progress")
                        .to_string();
                    let auto_reviewed = upd_auto_reviewed
                        || auto_reviewed_tools
                            .and_then(|reviewed| reviewed.lock().ok())
                            .is_some_and(|set| set.contains(&id));
                    sink.emit(ChatEvent::ToolCall {
                        id,
                        title,
                        status,
                        auto_reviewed,
                    });
                }
            }
            if let Some(contents) = upd.fields.content {
                for content in contents {
                    if let ToolCallContent::Diff(diff) = content {
                        sink.emit_diff(&diff.path, diff.old_text.as_deref(), &diff.new_text);
                    }
                }
            }
        }
        SessionUpdate::Plan(plan) => {
            let entries = plan
                .entries
                .into_iter()
                .map(|entry| PlanEntry {
                    content: entry.content,
                    status: map_plan_status(entry.status),
                })
                .collect();
            sink.emit(ChatEvent::Plan { entries });
        }
        SessionUpdate::CurrentModeUpdate(upd) => {
            if let Some(opts_lock) = chat_options {
                let mut changed = false;
                if let Ok(mut guard) = opts_lock.lock()
                    && let Some(ref mut opts) = *guard
                    && let Some(ref mut modes) = opts.modes
                {
                    let next = upd.current_mode_id.0.to_string();
                    if modes.current != next {
                        modes.current = next;
                        changed = true;
                    }
                }
                if changed && let Some(stx) = state_tx {
                    emit_chat_options_refresh(&sink.session_id, stx, &sink.events_tx);
                }
            }
        }
        SessionUpdate::ConfigOptionUpdate(upd) => {
            if let Some(opts_lock) = chat_options {
                let next_model = extract_model(Some(&upd.config_options));
                let next_effort = extract_effort(Some(&upd.config_options));
                let next_mode_current = extract_mode_current(&upd.config_options);
                let mut changed = false;
                if let Ok(mut guard) = opts_lock.lock() {
                    match *guard {
                        Some(ref mut opts) => {
                            if let Some(m) = next_model
                                && opts.model.as_ref() != Some(&m)
                            {
                                opts.model = Some(m);
                                changed = true;
                            }
                            if !upd.config_options.is_empty() && opts.effort != next_effort {
                                opts.effort = next_effort.clone();
                                changed = true;
                            }
                            if let Some(ref mode_id) = next_mode_current
                                && let Some(ref mut modes) = opts.modes
                                && &modes.current != mode_id
                            {
                                modes.current = mode_id.clone();
                                changed = true;
                            }
                        }
                        None => {
                            if next_model.is_some() || next_effort.is_some() {
                                *guard = Some(ChatOptions {
                                    modes: None,
                                    model: next_model,
                                    effort: next_effort,
                                });
                                changed = true;
                            }
                        }
                    }
                }
                if changed && let Some(stx) = state_tx {
                    emit_chat_options_refresh(&sink.session_id, stx, &sink.events_tx);
                }
            }
        }
        _ => {}
    }
}

fn emit_chat_options_refresh(
    session_id: &str,
    state_tx: &StateChannel,
    events_tx: &broadcast::Sender<Notification>,
) {
    let state = state_tx.borrow().clone();
    let _ = events_tx.send(Notification::new(
        EVENT_SESSION_STATE,
        json!(SessionStateEvent {
            id: session_id.to_string(),
            state,
            last_line: None,
            waiting_summary: None,
            auto_close: None,
            setup: None,
        }),
    ));
}

fn extract_modes(modes: Option<SessionModeState>) -> Option<ChatModesInfo> {
    let modes = modes?;
    if modes.available_modes.is_empty() {
        return None;
    }
    Some(ChatModesInfo {
        current: modes.current_mode_id.0.to_string(),
        available: modes
            .available_modes
            .into_iter()
            .map(|m| ChatModeOption {
                id: m.id.0.to_string(),
                name: m.name,
                description: m.description,
            })
            .collect(),
    })
}

fn extract_model(config_options: Option<&[SessionConfigOption]>) -> Option<ChatModelInfo> {
    extract_select(config_options, SessionConfigOptionCategory::Model, "model")
}

fn extract_effort(config_options: Option<&[SessionConfigOption]>) -> Option<ChatModelInfo> {
    extract_select(
        config_options,
        SessionConfigOptionCategory::ThoughtLevel,
        "thought_level",
    )
}

fn extract_select(
    config_options: Option<&[SessionConfigOption]>,
    category: SessionConfigOptionCategory,
    fallback_id: &str,
) -> Option<ChatModelInfo> {
    let list = config_options?;
    let opt = list
        .iter()
        .find(|o| o.category.as_ref() == Some(&category))
        .or_else(|| list.iter().find(|o| o.id.0.as_ref() == fallback_id))?;
    let SessionConfigKind::Select(sel) = &opt.kind else {
        return None;
    };
    let options: Vec<ChatModelOption> = match &sel.options {
        SessionConfigSelectOptions::Ungrouped(items) => items
            .iter()
            .map(|item| ChatModelOption {
                value: item.value.0.to_string(),
                name: item.name.clone(),
                description: item.description.clone(),
            })
            .collect(),
        SessionConfigSelectOptions::Grouped(groups) => groups
            .iter()
            .flat_map(|g| g.options.iter())
            .map(|item| ChatModelOption {
                value: item.value.0.to_string(),
                name: item.name.clone(),
                description: item.description.clone(),
            })
            .collect(),
        _ => Vec::new(),
    };
    if options.is_empty() {
        return None;
    }
    Some(ChatModelInfo {
        config_id: opt.id.0.to_string(),
        current: sel.current_value.0.to_string(),
        options,
    })
}

fn extract_mode_current(config_options: &[SessionConfigOption]) -> Option<String> {
    let opt = config_options
        .iter()
        .find(|o| matches!(o.category, Some(SessionConfigOptionCategory::Mode)))?;
    let SessionConfigKind::Select(sel) = &opt.kind else {
        return None;
    };
    Some(sel.current_value.0.to_string())
}

fn build_chat_options(
    modes: Option<SessionModeState>,
    config_options: Option<&[SessionConfigOption]>,
) -> Option<ChatOptions> {
    let modes = extract_modes(modes);
    let model = extract_model(config_options);
    let effort = extract_effort(config_options);
    if modes.is_none() && model.is_none() && effort.is_none() {
        None
    } else {
        Some(ChatOptions {
            modes,
            model,
            effort,
        })
    }
}

fn validate_mode_change(opts: Option<&ChatOptions>, mode_id: &str) -> Result<(), RpcError> {
    let Some(modes) = opts.and_then(|o| o.modes.as_ref()) else {
        return Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: "Este agente no permite cambiar el modo de permisos desde pas. Usá las opciones propias del agente.".into(),
        });
    };
    if modes.available.iter().any(|m| m.id == mode_id) {
        return Ok(());
    }
    let offered = modes
        .available
        .iter()
        .map(|m| m.id.as_str())
        .collect::<Vec<_>>()
        .join(", ");
    Err(RpcError {
        code: ERR_INVALID_PARAMS,
        message: format!(
            "El agente no ofrece el modo \"{mode_id}\". Elegí uno disponible ({offered}) y probá de nuevo."
        ),
    })
}

fn validate_model_change(
    opts: Option<&ChatOptions>,
    config_id: Option<&str>,
    value: &str,
) -> Result<String, RpcError> {
    let target = match config_id {
        Some(id) => opts.and_then(|o| {
            [o.model.as_ref(), o.effort.as_ref()]
                .into_iter()
                .flatten()
                .find(|m| m.config_id == id)
        }),
        None => opts.and_then(|o| o.model.as_ref()),
    };
    let Some(model) = target else {
        return Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: "Este agente no permite cambiar esa opción desde pas. Usá la configuración propia del agente.".into(),
        });
    };
    if model.options.iter().any(|o| o.value == value) {
        return Ok(model.config_id.clone());
    }
    let offered = model
        .options
        .iter()
        .map(|o| o.value.as_str())
        .collect::<Vec<_>>()
        .join(", ");
    Err(RpcError {
        code: ERR_INVALID_PARAMS,
        message: format!(
            "El agente no ofrece \"{value}\". Elegí una opción disponible ({offered}) y probá de nuevo."
        ),
    })
}

fn map_plan_status(status: PlanEntryStatus) -> PlanStatus {
    match status {
        PlanEntryStatus::InProgress => PlanStatus::InProgress,
        PlanEntryStatus::Completed => PlanStatus::Completed,
        _ => PlanStatus::Pending,
    }
}

fn scan_named_visuals(dir: &Path, text: &str, seen: &Mutex<HashSet<String>>, sink: &EventSink) {
    if !text.contains(".html") && !text.contains(".htm") {
        return;
    }
    let mut found = Vec::new();
    collect_html_files(dir, dir, &mut found);
    found.sort();

    let mut new_files = Vec::new();
    if let Ok(mut guard) = seen.lock() {
        for rel in found {
            let file_name = Path::new(&rel)
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(rel.as_str());
            if (text.contains(&rel) || text.contains(file_name)) && guard.insert(rel.clone()) {
                new_files.push(rel);
            }
        }
    }
    for file in new_files {
        sink.emit(ChatEvent::Visual { file });
    }
}

fn scan_new_visuals(dir: &Path, seen: &Mutex<HashSet<String>>, sink: &EventSink) {
    let mut found = Vec::new();
    collect_html_files(dir, dir, &mut found);
    found.sort();

    let mut new_files = Vec::new();
    if let Ok(mut guard) = seen.lock() {
        for rel in found {
            if guard.insert(rel.clone()) {
                new_files.push(rel);
            }
        }
    }
    for file in new_files {
        sink.emit(ChatEvent::Visual { file });
    }
}

fn collect_html_files(root: &Path, cur: &Path, out: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(cur) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_html_files(root, &path, out);
        } else if path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("html") || ext.eq_ignore_ascii_case("htm"))
            && let Ok(rel) = path.strip_prefix(root)
        {
            out.push(rel.to_string_lossy().into_owned());
        }
    }
}

fn format_tool_status(status: ToolCallStatus) -> &'static str {
    match status {
        ToolCallStatus::Pending => "pending",
        ToolCallStatus::InProgress => "in_progress",
        ToolCallStatus::Completed => "completed",
        ToolCallStatus::Failed => "failed",
        _ => "unknown",
    }
}

/// Path relative to the session cwd when it lives inside it (agents send absolute paths).
fn display_path(cwd: &Path, path: &Path) -> String {
    path.strip_prefix(cwd)
        .unwrap_or(path)
        .to_string_lossy()
        .into_owned()
}

fn format_unified_diff(path: &Path, old_text: Option<&str>, new_text: &str) -> String {
    let path_str = path.to_string_lossy();
    let old_text = old_text.unwrap_or("");
    TextDiff::from_lines(old_text, new_text)
        .unified_diff()
        .context_radius(3)
        .header(&format!("a/{path_str}"), &format!("b/{path_str}"))
        .to_string()
}

fn pick_permission_outcome(
    options: &[PermissionOption],
    choice: PermissionChoice,
) -> RequestPermissionOutcome {
    // Only one-shot options: "allow_session" is remembered by pas itself, so the
    // agent never writes persistent allow/deny rules into the user's config.
    let preferred: &[PermissionOptionKind] = match choice {
        PermissionChoice::Allow | PermissionChoice::AllowSession => {
            &[PermissionOptionKind::AllowOnce]
        }
        PermissionChoice::Deny => &[PermissionOptionKind::RejectOnce],
    };

    for kind in preferred {
        if let Some(opt) = options.iter().find(|o| &o.kind == kind) {
            return RequestPermissionOutcome::Selected(SelectedPermissionOutcome::new(
                opt.option_id.clone(),
            ));
        }
    }

    RequestPermissionOutcome::Cancelled
}

pub(crate) fn summarize_stderr(raw: &str) -> String {
    let lines: Vec<&str> = raw
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let joined = lines.join(" | ");
    if joined.chars().count() <= STDERR_SUMMARY_CHARS {
        joined
    } else {
        let mut out: String = joined.chars().take(STDERR_SUMMARY_CHARS - 1).collect();
        out.push('…');
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn selected(outcome: RequestPermissionOutcome) -> Option<String> {
        match outcome {
            RequestPermissionOutcome::Selected(s) => Some(s.option_id.0.to_string()),
            _ => None,
        }
    }

    #[test]
    fn diff_paths_are_shown_relative_to_cwd() {
        let cwd = Path::new("/home/u/repo");
        assert_eq!(
            display_path(cwd, Path::new("/home/u/repo/src/a.rs")),
            "src/a.rs"
        );
        assert_eq!(display_path(cwd, Path::new("/etc/hosts")), "/etc/hosts");
        assert_eq!(display_path(cwd, Path::new("src/b.rs")), "src/b.rs");
    }

    #[test]
    fn format_unified_diff_reports_real_line_changes_and_context() {
        let diff = format_unified_diff(Path::new("src/example.txt"), Some("a\nb\n"), "a\nc\nd\n");

        assert_eq!(
            diff.lines()
                .filter(|line| line.starts_with('+') && !line.starts_with("+++"))
                .count(),
            2
        );
        assert_eq!(
            diff.lines()
                .filter(|line| line.starts_with('-') && !line.starts_with("---"))
                .count(),
            1
        );
        assert!(diff.lines().any(|line| line == " a"));
        assert!(
            diff.lines()
                .any(|line| line.starts_with("@@ -") && line.contains(" +"))
        );
    }

    #[test]
    fn format_unified_diff_handles_new_unchanged_and_distant_changes() {
        let new_file = format_unified_diff(Path::new("new.txt"), None, "a\nb\n");
        assert_eq!(
            new_file
                .lines()
                .filter(|line| line.starts_with('+') && !line.starts_with("+++"))
                .count(),
            2
        );
        assert_eq!(
            new_file
                .lines()
                .filter(|line| line.starts_with('-') && !line.starts_with("---"))
                .count(),
            0
        );

        let unchanged = format_unified_diff(Path::new("same.txt"), Some("a\nb\n"), "a\nb\n");
        assert_eq!(
            unchanged
                .lines()
                .filter(|line| line.starts_with('+') && !line.starts_with("+++"))
                .count(),
            0
        );
        assert_eq!(
            unchanged
                .lines()
                .filter(|line| line.starts_with('-') && !line.starts_with("---"))
                .count(),
            0
        );

        let old = (1..=200)
            .map(|line| format!("line-{line}"))
            .collect::<Vec<_>>()
            .join("\n")
            + "\n";
        let new = old.replace("line-100", "line-changed");
        let diff = format_unified_diff(Path::new("large.txt"), Some(&old), &new);
        assert_eq!(
            diff.lines()
                .filter(|line| line.starts_with('+') && !line.starts_with("+++"))
                .count(),
            1
        );
        assert_eq!(
            diff.lines()
                .filter(|line| line.starts_with('-') && !line.starts_with("---"))
                .count(),
            1
        );
        assert_eq!(diff.lines().filter(|line| line.starts_with(" ")).count(), 6);
    }

    #[test]
    fn permission_choices_never_pick_persistent_options() {
        let options = vec![
            PermissionOption::new("always", "siempre", PermissionOptionKind::AllowAlways),
            PermissionOption::new("once", "una vez", PermissionOptionKind::AllowOnce),
            PermissionOption::new("never", "nunca", PermissionOptionKind::RejectAlways),
            PermissionOption::new("no", "no", PermissionOptionKind::RejectOnce),
        ];
        let pick = |c| selected(pick_permission_outcome(&options, c));
        assert_eq!(pick(PermissionChoice::Allow).as_deref(), Some("once"));
        assert_eq!(
            pick(PermissionChoice::AllowSession).as_deref(),
            Some("once")
        );
        assert_eq!(pick(PermissionChoice::Deny).as_deref(), Some("no"));

        let only_always = vec![PermissionOption::new(
            "always",
            "siempre",
            PermissionOptionKind::AllowAlways,
        )];
        assert!(
            selected(pick_permission_outcome(
                &only_always,
                PermissionChoice::Allow
            ))
            .is_none()
        );
    }

    #[test]
    fn permission_text_is_readable_and_hides_nothing_relevant() {
        let cmd = |v: Value| permission_text("ls".into(), Some(&v));
        assert_eq!(
            cmd(json!({"CommandLine": "ls", "WaitMsBeforeAsync": 5, "toolSummary": "Listar"})),
            ("Listar".into(), Some("ls".into()))
        );
        // Sin resumen el comando no se repite; lo que cambia el alcance siempre se ve.
        assert_eq!(cmd(json!({"command": "ls"})), ("ls".into(), None));
        assert_eq!(
            cmd(json!({"command": "ls", "Cwd": "/etc", "sudo": true})),
            ("ls".into(), Some("ls\nCwd: /etc\nsudo: true".into()))
        );
        assert_eq!(
            permission_text("Editar".into(), Some(&json!({"path": "a.txt"}))),
            ("Editar".into(), Some("path: a.txt".into()))
        );
        assert_eq!(
            cmd(json!("npm test")),
            ("ls".into(), Some("npm test".into()))
        );
        assert_eq!(cmd(json!({})), ("ls".into(), None));
    }

    #[test]
    fn unknown_tool_update_without_title_is_ignored() {
        use agent_client_protocol::v1::schema::{ToolCallUpdate, ToolCallUpdateFields};

        let history = Arc::new(Mutex::new(Vec::new()));
        let (events_tx, _rx) = broadcast::channel(16);
        let sink = EventSink {
            session_id: "s1".into(),
            history: Arc::clone(&history),
            history_file: None,
            search_index: None,
            events_tx,
            cwd: PathBuf::from("/"),
        };
        let tool_titles = Mutex::new(HashMap::new());
        let seen_visuals = Mutex::new(HashSet::new());

        handle_session_update(
            SessionUpdate::ToolCallUpdate(ToolCallUpdate::new(
                "tc-desconocida",
                ToolCallUpdateFields::new().status(ToolCallStatus::Completed),
            )),
            &sink,
            &tool_titles,
            None,
            None,
            &seen_visuals,
            None,
            None,
        );

        assert!(
            history.lock().unwrap().is_empty(),
            "no debe emitirse tool_call sin título para un id desconocido"
        );
    }

    #[test]
    fn current_mode_and_config_option_updates_mutate_chat_options() {
        use agent_client_protocol::v1::schema::{
            ConfigOptionUpdate, CurrentModeUpdate, SessionConfigSelectOption, SessionMode,
        };

        let modes = SessionModeState::new(
            "default",
            vec![
                SessionMode::new("default", "Manual"),
                SessionMode::new("plan", "Plan"),
            ],
        );
        let config = vec![
            SessionConfigOption::select(
                "model",
                "Model",
                "opus",
                vec![
                    SessionConfigSelectOption::new("opus", "Opus 5.5"),
                    SessionConfigSelectOption::new("sonnet", "Sonnet 5.5"),
                ],
            )
            .category(SessionConfigOptionCategory::Model),
        ];
        let opts = Mutex::new(build_chat_options(Some(modes), Some(&config)));
        let (state_tx, _) = StateChannel::new(SessionState::Idle, 0);
        let (events_tx, mut rx) = broadcast::channel(16);
        let sink = EventSink {
            session_id: "s1".into(),
            history: Arc::new(Mutex::new(Vec::new())),
            history_file: None,
            search_index: None,
            events_tx,
            cwd: PathBuf::from("/"),
        };
        let titles = Mutex::new(HashMap::new());
        let visuals = Mutex::new(HashSet::new());

        handle_session_update(
            SessionUpdate::CurrentModeUpdate(CurrentModeUpdate::new("plan")),
            &sink,
            &titles,
            None,
            None,
            &visuals,
            Some(&opts),
            Some(&state_tx),
        );
        assert_eq!(
            opts.lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .modes
                .as_ref()
                .unwrap()
                .current,
            "plan"
        );
        assert_eq!(rx.try_recv().unwrap().method, EVENT_SESSION_STATE);

        let updated_cfg = vec![
            SessionConfigOption::select(
                "model",
                "Model",
                "sonnet",
                vec![
                    SessionConfigSelectOption::new("opus", "Opus 5.5"),
                    SessionConfigSelectOption::new("sonnet", "Sonnet 5.5"),
                ],
            )
            .category(SessionConfigOptionCategory::Model),
        ];
        handle_session_update(
            SessionUpdate::ConfigOptionUpdate(ConfigOptionUpdate::new(updated_cfg)),
            &sink,
            &titles,
            None,
            None,
            &visuals,
            Some(&opts),
            Some(&state_tx),
        );
        assert_eq!(
            opts.lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .model
                .as_ref()
                .unwrap()
                .current,
            "sonnet"
        );
        assert_eq!(rx.try_recv().unwrap().method, EVENT_SESSION_STATE);
    }

    #[test]
    fn tool_call_with_approved_autoreview_emits_auto_reviewed_without_permission() {
        use agent_client_protocol::v1::schema::{ToolCall, ToolCallUpdate, ToolCallUpdateFields};

        let history = Arc::new(Mutex::new(Vec::new()));
        let (events_tx, _rx) = broadcast::channel(16);
        let sink = EventSink {
            session_id: "s1".into(),
            history: Arc::clone(&history),
            history_file: None,
            search_index: None,
            events_tx,
            cwd: PathBuf::from("/tmp/ejemplo"),
        };
        let tool_titles = Mutex::new(HashMap::new());
        let auto_reviewed_tools = Mutex::new(HashSet::new());
        let seen_visuals = Mutex::new(HashSet::new());

        let tc: ToolCall = serde_json::from_value(json!({
            "toolCallId": "call_1",
            "title": "Run ls",
            "status": "in_progress",
            "kind": "execute",
            "rawInput": { "CommandLine": "ls" },
            "_meta": {
                "antigravity": {
                    "autoReview": {
                        "decision": "approved",
                        "mode": "auto"
                    }
                }
            }
        }))
        .unwrap();

        handle_session_update(
            SessionUpdate::ToolCall(tc),
            &sink,
            &tool_titles,
            Some(&auto_reviewed_tools),
            None,
            &seen_visuals,
            None,
            None,
        );

        let upd: ToolCallUpdate = serde_json::from_value(json!({
            "toolCallId": "call_1",
            "status": "completed",
            "title": "Run ls"
        }))
        .unwrap();
        handle_session_update(
            SessionUpdate::ToolCallUpdate(upd),
            &sink,
            &tool_titles,
            Some(&auto_reviewed_tools),
            None,
            &seen_visuals,
            None,
            None,
        );

        let events = history.lock().unwrap();
        assert_eq!(events.len(), 2);
        let first = serde_json::to_value(&events[0]).unwrap();
        assert_eq!(first["type"], "tool_call");
        assert_eq!(first["auto_reviewed"], json!(true));
        let second = serde_json::to_value(&events[1]).unwrap();
        assert_eq!(second["type"], "tool_call");
        assert_eq!(second["auto_reviewed"], json!(true));
        assert!(
            !events
                .iter()
                .any(|e| matches!(e, ChatEvent::PermissionRequest { .. }))
        );
        let _ = ToolCallUpdateFields::new();
    }

    #[test]
    fn tool_call_with_escalated_autoreview_and_without_meta_are_not_auto_reviewed() {
        use agent_client_protocol::v1::schema::ToolCall;

        let history = Arc::new(Mutex::new(Vec::new()));
        let (events_tx, _rx) = broadcast::channel(16);
        let sink = EventSink {
            session_id: "s1".into(),
            history: Arc::clone(&history),
            history_file: None,
            search_index: None,
            events_tx,
            cwd: PathBuf::from("/tmp/ejemplo"),
        };
        let tool_titles = Mutex::new(HashMap::new());
        let auto_reviewed_tools = Mutex::new(HashSet::new());
        let seen_visuals = Mutex::new(HashSet::new());

        let escalated: ToolCall = serde_json::from_value(json!({
            "toolCallId": "call_esc",
            "title": "Run rm -rf",
            "status": "pending",
            "kind": "execute",
            "_meta": {
                "antigravity": {
                    "autoReview": {
                        "decision": "escalated",
                        "mode": "auto",
                        "trigger": { "type": "default_fallback" }
                    }
                }
            }
        }))
        .unwrap();
        let plain: ToolCall = serde_json::from_value(json!({
            "toolCallId": "call_plain",
            "title": "File hola.txt",
            "status": "in_progress",
            "kind": "edit",
            "locations": [{ "path": "/tmp/ejemplo/hola.txt" }],
            "rawInput": { "Content": "hola", "Overwrite": true, "Path": "/tmp/ejemplo/hola.txt" }
        }))
        .unwrap();

        handle_session_update(
            SessionUpdate::ToolCall(escalated),
            &sink,
            &tool_titles,
            Some(&auto_reviewed_tools),
            None,
            &seen_visuals,
            None,
            None,
        );
        handle_session_update(
            SessionUpdate::ToolCall(plain),
            &sink,
            &tool_titles,
            Some(&auto_reviewed_tools),
            None,
            &seen_visuals,
            None,
            None,
        );

        let events = history.lock().unwrap();
        assert_eq!(events.len(), 2);
        let first = serde_json::to_value(&events[0]).unwrap();
        assert!(first.get("auto_reviewed").is_none() || first["auto_reviewed"] == json!(false));
        let second = serde_json::to_value(&events[1]).unwrap();
        assert!(second.get("auto_reviewed").is_none() || second["auto_reviewed"] == json!(false));
    }

    #[test]
    fn request_permission_with_autoreview_is_not_skipped_automatically() {
        let req: RequestPermissionRequest = serde_json::from_value(json!({
            "sessionId": "ses-1",
            "toolCall": {
                "toolCallId": "call_perm",
                "title": "Run command",
                "name": "run_command"
            },
            "options": [
                { "optionId": "once", "name": "Allow once", "kind": "allow_once" },
                { "optionId": "reject", "name": "Deny", "kind": "reject_once" }
            ],
            "_meta": {
                "antigravity": {
                    "autoReview": {
                        "decision": "approved",
                        "mode": "auto"
                    }
                }
            }
        }))
        .unwrap();

        let (_key, already_allowed) = permission_decision_key(&req, &HashSet::new(), "call_perm");
        assert!(
            !already_allowed,
            "si agy envía session/request_permission, la decisión sigue siendo del usuario"
        );
    }
}
