use serde_json::Value;
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use pas_core::protocol::{
    AccountInfo, AgentKind, ConversationKey, CreateParams, ERR_ACCOUNT_NOT_FOUND,
    ERR_INVALID_PARAMS, ExternalResumeParams, ExternalResumeResult, Mode, ProjectInfo, RpcError,
    SessionState,
};

use crate::accounts;
use crate::external;
use crate::manager::Manager;
use crate::rpc::store_error_to_rpc;
use crate::session::Session;
use crate::store::AdoptionRecord;

const MAX_VERIFY_LINE_BYTES: usize = 10 * 1024 * 1024;
const MAX_VERIFY_LINES: usize = 4096;

#[derive(Debug, Clone)]
pub struct ValidatedTranscript {
    pub account: AccountInfo,
    pub transcript_path: PathBuf,
    pub cwd: PathBuf,
    pub title: String,
    pub modified_at: i64,
}

pub fn validate_conversation_id(raw: &str) -> Result<String, RpcError> {
    let id = raw.trim();
    if id.is_empty()
        || id == "."
        || id == ".."
        || id.contains('/')
        || id.contains('\\')
        || id.contains('\0')
        || id.contains("..")
    {
        return Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: "El identificador de conversación no es válido. Elegí una conversación válida desde la lista.".into(),
        });
    }
    let mut components = Path::new(id).components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(_)), None) => Ok(id.to_string()),
        _ => Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: "El identificador de conversación no es válido. Elegí una conversación válida desde la lista.".into(),
        }),
    }
}

pub fn validate_requested_transcript_path(raw: &Path) -> Result<&Path, RpcError> {
    if !raw.is_absolute() || raw.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: "La ruta del transcript no es válida porque es relativa o contiene '..'. Abrí la conversación desde su cuenta original.".into(),
        });
    }
    Ok(raw)
}

pub fn session_effective_agent(session: &Session) -> Option<AgentKind> {
    session.agent().or_else(|| {
        let info = session.info();
        info.command
            .first()
            .and_then(|c| Path::new(c).file_name())
            .and_then(|n| n.to_str())
            .and_then(AgentKind::parse)
    })
}

pub fn session_owns_conversation(session: &Session, key: &ConversationKey) -> bool {
    let info = session.info();
    if matches!(info.state, SessionState::Exited { .. }) {
        return false;
    }
    if session_effective_agent(session) != Some(key.agent) {
        return false;
    }
    let Some(conv_id) = info
        .conversation_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return false;
    };
    if conv_id != key.conversation_id {
        return false;
    }
    match (&info.account_id, &key.account_id) {
        (Some(a), Some(b)) => a == b,
        (None, _) | (Some(_), None) => true,
    }
}

pub fn extract_resume_conversation_id(
    command: &[String],
    agent_kind: Option<AgentKind>,
) -> Option<String> {
    let agent = agent_kind.or_else(|| {
        command
            .first()
            .and_then(|c| Path::new(c).file_name())
            .and_then(|n| n.to_str())
            .and_then(AgentKind::parse)
    })?;
    let flag_value = |flag: &str| -> Option<String> {
        command
            .windows(2)
            .find(|w| w[0] == flag && !w[1].starts_with('-') && !w[1].trim().is_empty())
            .map(|w| w[1].trim().to_string())
    };
    match agent {
        AgentKind::Claude => flag_value("--resume"),
        AgentKind::Codex => {
            if command.get(1).map(String::as_str) == Some("resume") {
                command
                    .get(2)
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty() && !s.starts_with('-'))
                    .map(str::to_string)
            } else {
                None
            }
        }
        AgentKind::Agy => flag_value("--conversation"),
    }
}

pub fn adopt_external(
    mgr: &Manager,
    params: ExternalResumeParams,
) -> Result<ExternalResumeResult, RpcError> {
    let conv_id = validate_conversation_id(&params.id)?;
    if let Some(ref requested) = params.transcript_path {
        validate_requested_transcript_path(requested)?;
    }

    let req_account_id = params
        .account_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let op_id = params
        .operation_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let caller_key = params
        .caller_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("default")
        .to_string();

    let _guard = mgr.lock_adoption();

    if let Some(ref operation_id) = op_id
        && let Some(record) = mgr
            .store()
            .adoption_ledger_get(&caller_key, operation_id)
            .map_err(store_error_to_rpc)?
    {
        if record.agent != params.agent
            || record.conversation_id != conv_id
            || (req_account_id.is_some() && record.account_id != req_account_id)
        {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: "Ese operation_id ya se usó para otra conversación. Generá un identificador nuevo para este reintento.".into(),
            });
        }
        if mgr.get(&record.session_id).is_ok() {
            mgr.emit_focus_request(&record.session_id);
        }
        return Ok(ExternalResumeResult {
            id: record.session_id,
            existing: record.existing,
        });
    }

    let accounts = accounts::list_accounts(mgr.store()).map_err(store_error_to_rpc)?;
    let validated = resolve_and_validate_transcript(
        &accounts,
        params.agent,
        &conv_id,
        req_account_id.as_deref(),
        params.transcript_path.as_deref(),
    )?;

    let key = ConversationKey {
        agent: params.agent,
        account_id: Some(validated.account.id.clone()),
        conversation_id: conv_id.clone(),
    };

    if let Some(owner) = mgr.find_conversation_owner(&key) {
        let owner_id = owner.info().id;
        if let Some(ref operation_id) = op_id {
            let _ = mgr.store().adoption_ledger_put(&AdoptionRecord {
                caller_key,
                operation_id: operation_id.clone(),
                agent: params.agent,
                account_id: Some(validated.account.id.clone()),
                conversation_id: conv_id,
                session_id: owner_id.clone(),
                existing: true,
                created_at: external::now_unix(),
            });
        }
        mgr.emit_focus_request(&owner_id);
        return Ok(ExternalResumeResult {
            id: owner_id,
            existing: true,
        });
    }

    if validated.cwd.as_os_str().is_empty() {
        return Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: "No encontré la carpeta de trabajo de esa conversación en su transcript. Abrí una sesión nueva en el proyecto que quieras.".into(),
        });
    }
    if !validated.cwd.is_dir() {
        return Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: format!(
                "La carpeta {} ya no existe; no puedo retomarla ahí.",
                validated.cwd.display()
            ),
        });
    }
    if !params.force && external::is_recent(validated.modified_at) {
        return Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: "Parece que esta conversación sigue abierta en otra terminal. Cerrala ahí antes de seguirla en pas.".into(),
        });
    }

    let mode = params.mode.unwrap_or(Mode::Terminal);
    if mode == Mode::Chat && params.agent == AgentKind::Agy {
        return Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: "agy no tiene modo chat en pas; seguí en la terminal.".into(),
        });
    }

    let projects = mgr.store().list_projects().map_err(store_error_to_rpc)?;
    let project_id = match_project_id(&projects, &validated.cwd);
    let mut env = std::collections::BTreeMap::new();
    let command = match mode {
        Mode::Terminal => match params.agent {
            AgentKind::Claude => vec!["claude".into(), "--resume".into(), conv_id.clone()],
            AgentKind::Codex => vec!["codex".into(), "resume".into(), conv_id.clone()],
            AgentKind::Agy => vec!["agy".into(), "--conversation".into(), conv_id.clone()],
        },
        Mode::Chat => {
            env.insert("PAS_LOAD_CONVERSATION_ID".into(), conv_id.clone());
            vec![params.agent.as_str().into()]
        }
    };

    let title = if validated.title.is_empty() {
        None
    } else {
        Some(validated.title)
    };
    let session = mgr.create(CreateParams {
        command,
        cwd: validated.cwd,
        title,
        env,
        cols: 120,
        rows: 40,
        project_id,
        account_id: Some(validated.account.id.clone()),
        mode,
        worktree: None,
        worktree_id: None,
        parent_id: None,
        auto_close: false,
    })?;
    session.set_agent(params.agent);
    session.set_conversation_id(conv_id.clone());
    mgr.persist_session_now(&session);

    let session_id = session.info().id;
    if let Some(ref operation_id) = op_id {
        mgr.store()
            .adoption_ledger_put(&AdoptionRecord {
                caller_key,
                operation_id: operation_id.clone(),
                agent: params.agent,
                account_id: Some(validated.account.id),
                conversation_id: conv_id,
                session_id: session_id.clone(),
                existing: false,
                created_at: external::now_unix(),
            })
            .map_err(store_error_to_rpc)?;
    }

    Ok(ExternalResumeResult {
        id: session_id,
        existing: false,
    })
}

fn match_project_id(projects: &[ProjectInfo], cwd: &Path) -> Option<String> {
    let canon_cwd = fs::canonicalize(cwd).ok();
    projects
        .iter()
        .find(|p| {
            p.path == cwd
                || canon_cwd
                    .as_ref()
                    .is_some_and(|c| fs::canonicalize(&p.path).ok().as_ref() == Some(c))
        })
        .map(|p| p.id.clone())
}

pub fn resolve_and_validate_transcript(
    accounts: &[AccountInfo],
    agent: AgentKind,
    conv_id: &str,
    requested_account_id: Option<&str>,
    requested_transcript_path: Option<&Path>,
) -> Result<ValidatedTranscript, RpcError> {
    let candidates: Vec<&AccountInfo> = if let Some(acc_id) = requested_account_id {
        let Some(acc) = accounts.iter().find(|a| a.id == acc_id) else {
            return Err(RpcError {
                code: ERR_ACCOUNT_NOT_FOUND,
                message: "No se encontró esa cuenta. Revisá la lista de cuentas disponibles."
                    .into(),
            });
        };
        if acc.agent != agent {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: format!(
                    "La cuenta {} es de {}, no de {}. Elegí una cuenta de {}.",
                    acc.name,
                    acc.agent.as_str(),
                    agent.as_str(),
                    agent.as_str()
                ),
            });
        }
        vec![acc]
    } else {
        let mut list: Vec<&AccountInfo> = accounts.iter().filter(|a| a.agent == agent).collect();
        if list.is_empty() {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: format!(
                    "No tenés ninguna cuenta configurada para {}. Agregala en Cuentas antes de seguir la conversación.",
                    agent.as_str()
                ),
            });
        }
        list.sort_by(|a, b| {
            b.owned
                .cmp(&a.owned)
                .then_with(|| a.created_at.cmp(&b.created_at))
        });
        list
    };

    let canon_requested = if let Some(req_path) = requested_transcript_path {
        validate_requested_transcript_path(req_path)?;
        Some(resolve_existing_canonical(
            req_path,
            "transcript solicitado",
        )?)
    } else {
        None
    };

    for account in candidates {
        match resolve_in_account(account, conv_id, canon_requested.as_deref()) {
            Ok(Some(found)) => return Ok(found),
            Ok(None) => continue,
            Err(err) => {
                // Los errores de seguridad / ruta inválida / ilegibilidad frenan de inmediato.
                return Err(err);
            }
        }
    }

    if requested_account_id.is_some() {
        Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: "No encontré esa conversación ni su transcript dentro de la carpeta reconocida de esa cuenta. Elegí la cuenta correcta o verificá que el archivo exista.".into(),
        })
    } else {
        Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: "No encontré el transcript de esa conversación en ninguna cuenta reconocida. Verificá que la cuenta esté agregada y el archivo exista.".into(),
        })
    }
}

fn resolve_existing_canonical(path: &Path, context: &str) -> Result<PathBuf, RpcError> {
    match fs::symlink_metadata(path) {
        Ok(_) => fs::canonicalize(path).map_err(|err| RpcError {
            code: ERR_INVALID_PARAMS,
            message: format!(
                "No pude resolver la ruta del {context} ({err}). Verificá que el archivo exista y no sea un enlace roto."
            ),
        }),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: format!(
                "No encontré el archivo del {context}. Verificá que la conversación exista en la carpeta de la cuenta."
            ),
        }),
        Err(err) => Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: format!(
                "No pude leer el {context} ({err}). Revisá los permisos del archivo y probá de nuevo."
            ),
        }),
    }
}

fn ensure_inside_store(
    candidate: &Path,
    canon_store: &Path,
    canon_home: &Path,
    agent_label: &str,
) -> Result<PathBuf, RpcError> {
    let meta = match fs::symlink_metadata(candidate) {
        Ok(m) => m,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: format!(
                    "No encontré el transcript de esa conversación ({agent_label}). Verificá que exista en la carpeta de la cuenta."
                ),
            });
        }
        Err(err) => {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: format!(
                    "No pude leer el transcript de esa conversación ({err}). Revisá los permisos del archivo y probá de nuevo."
                ),
            });
        }
    };

    let canon = fs::canonicalize(candidate).map_err(|err| {
        if meta.file_type().is_symlink() {
            RpcError {
                code: ERR_INVALID_PARAMS,
                message: format!(
                    "El enlace del transcript de {agent_label} está roto o apunta a un destino inaccesible ({err}). Verificá la carpeta de la cuenta."
                ),
            }
        } else {
            RpcError {
                code: ERR_INVALID_PARAMS,
                message: format!(
                    "No pude resolver el transcript de {agent_label} ({err}). Revisá los permisos y probá de nuevo."
                ),
            }
        }
    })?;

    if !canon.starts_with(canon_home) || !canon.starts_with(canon_store) || canon == canon_store {
        return Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: format!(
                "La ruta del transcript de {agent_label} sale de la carpeta reconocida de la cuenta. Por seguridad, abrila desde su cuenta original."
            ),
        });
    }

    Ok(canon)
}

fn verify_readable_transcript(canon_path: &Path) -> Result<(), RpcError> {
    let meta = fs::metadata(canon_path).map_err(|err| RpcError {
        code: ERR_INVALID_PARAMS,
        message: format!(
            "No pude acceder al transcript de la conversación ({err}). Revisá los permisos y probá de nuevo."
        ),
    })?;
    if !meta.is_file() {
        return Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: "El transcript encontrado no es un archivo regular. Verificá la carpeta de conversaciones de la cuenta.".into(),
        });
    }
    let file = File::open(canon_path).map_err(|err| RpcError {
        code: ERR_INVALID_PARAMS,
        message: format!(
            "No pude leer el transcript de esa conversación ({err}). Revisá los permisos del archivo y probá de nuevo."
        ),
    })?;

    let mut reader = BufReader::new(file);
    let mut buf = Vec::new();
    let mut valid_json_lines = 0usize;
    let mut line_count = 0usize;
    loop {
        buf.clear();
        let n = reader.read_until(b'\n', &mut buf).map_err(|err| RpcError {
            code: ERR_INVALID_PARAMS,
            message: format!(
                "Falló la lectura del transcript ({err}). Revisá los permisos del archivo e intentá de nuevo."
            ),
        })?;
        if n == 0 {
            break;
        }
        if buf.contains(&0) {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: "El transcript de esa conversación está dañado o contiene datos binarios. Verificá el archivo en la carpeta de la cuenta.".into(),
            });
        }
        let text = std::str::from_utf8(&buf).map_err(|_| RpcError {
            code: ERR_INVALID_PARAMS,
            message: "El transcript de esa conversación no es texto UTF-8 válido y no se puede leer. Verificá el archivo en la carpeta de la cuenta.".into(),
        })?;
        if buf.len() <= MAX_VERIFY_LINE_BYTES {
            let trimmed = text.trim();
            if !trimmed.is_empty() && serde_json::from_str::<Value>(trimmed).is_ok() {
                valid_json_lines += 1;
            }
        }
        line_count += 1;
        if line_count >= MAX_VERIFY_LINES && valid_json_lines > 0 {
            break;
        }
    }
    if valid_json_lines == 0 {
        return Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: "El transcript de esa conversación está vacío o no tiene JSON válido. Verificá el archivo antes de seguirlo en pas.".into(),
        });
    }
    Ok(())
}

fn resolve_in_account(
    account: &AccountInfo,
    conv_id: &str,
    canon_requested: Option<&Path>,
) -> Result<Option<ValidatedTranscript>, RpcError> {
    let Ok(canon_home) = fs::canonicalize(&account.config_dir) else {
        return Ok(None);
    };
    if !canon_home.is_dir() {
        return Ok(None);
    }

    match account.agent {
        AgentKind::Claude => {
            resolve_claude_in_account(account, &canon_home, conv_id, canon_requested)
        }
        AgentKind::Codex => {
            resolve_codex_in_account(account, &canon_home, conv_id, canon_requested)
        }
        AgentKind::Agy => resolve_agy_in_account(account, &canon_home, conv_id, canon_requested),
    }
}

fn check_store_dir(
    store_dir: &Path,
    canon_home: &Path,
    agent_label: &str,
) -> Result<Option<PathBuf>, RpcError> {
    match fs::symlink_metadata(store_dir) {
        Ok(_) => {
            let canon_store = fs::canonicalize(store_dir).map_err(|err| RpcError {
                code: ERR_INVALID_PARAMS,
                message: format!(
                    "No pude abrir la carpeta de conversaciones de {agent_label} ({err}). Revisá los permisos de la cuenta."
                ),
            })?;
            if !canon_store.starts_with(canon_home) {
                return Err(RpcError {
                    code: ERR_INVALID_PARAMS,
                    message: format!(
                        "La carpeta de conversaciones de {agent_label} sale del directorio reconocido de la cuenta. Verificá los enlaces simbólicos."
                    ),
                });
            }
            if !canon_store.is_dir() {
                return Ok(None);
            }
            Ok(Some(canon_store))
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: format!(
                "No pude leer la carpeta de conversaciones de {agent_label} ({err}). Revisá los permisos."
            ),
        }),
    }
}

fn resolve_claude_in_account(
    account: &AccountInfo,
    canon_home: &Path,
    conv_id: &str,
    canon_requested: Option<&Path>,
) -> Result<Option<ValidatedTranscript>, RpcError> {
    let Some(canon_store) =
        check_store_dir(&account.config_dir.join("projects"), canon_home, "Claude")?
    else {
        return Ok(None);
    };
    let entries = fs::read_dir(&canon_store).map_err(|err| RpcError {
        code: ERR_INVALID_PARAMS,
        message: format!(
            "No pude leer las conversaciones de Claude ({err}). Revisá los permisos de la cuenta."
        ),
    })?;
    let target_name = format!("{conv_id}.jsonl");
    for entry in entries.flatten() {
        let dir_path = entry.path();
        let Ok(canon_dir) = fs::canonicalize(&dir_path) else {
            continue;
        };
        if !canon_dir.is_dir() {
            continue;
        }
        let candidate = dir_path.join(&target_name);
        if fs::symlink_metadata(&candidate).is_err() {
            if !canon_dir.starts_with(&canon_store) {
                continue;
            }
            continue;
        }
        if !canon_dir.starts_with(&canon_store) || !canon_dir.starts_with(canon_home) {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: "La carpeta del transcript de Claude sale de la carpeta reconocida de la cuenta. Verificá los enlaces simbólicos.".into(),
            });
        }
        let canon_file = ensure_inside_store(&candidate, &canon_store, canon_home, "Claude")?;
        if let Some(req) = canon_requested
            && req != canon_file
        {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: "La ruta del transcript no coincide con la cuenta elegida. Verificá que estés usando la cuenta correcta.".into(),
            });
        }
        verify_readable_transcript(&canon_file)?;
        let (title, cwd, modified_at) = read_claude_meta(&canon_file);
        return Ok(Some(ValidatedTranscript {
            account: account.clone(),
            transcript_path: canon_file,
            cwd,
            title,
            modified_at,
        }));
    }
    if let Some(req) = canon_requested
        && !req.starts_with(&canon_store)
    {
        return Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: "La ruta del transcript queda fuera de la carpeta reconocida de esa cuenta. Elegí la cuenta correcta.".into(),
        });
    }
    Ok(None)
}

fn resolve_codex_in_account(
    account: &AccountInfo,
    canon_home: &Path,
    conv_id: &str,
    canon_requested: Option<&Path>,
) -> Result<Option<ValidatedTranscript>, RpcError> {
    let index_path = account.config_dir.join("session_index.jsonl");
    let mut index_meta: Option<(String, PathBuf, i64)> = None;
    if fs::symlink_metadata(&index_path).is_ok() {
        let canon_idx =
            ensure_inside_store(&index_path, canon_home, canon_home, "índice de Codex")?;
        index_meta = find_codex_index_entry(&canon_idx, conv_id);
    }

    let Some(canon_store) =
        check_store_dir(&account.config_dir.join("sessions"), canon_home, "Codex")?
    else {
        return Ok(None);
    };

    let mut visited = HashSet::new();
    let matched = find_codex_rollout(
        &canon_store,
        &canon_store,
        canon_home,
        conv_id,
        6,
        &mut visited,
    )?;

    let Some((canon_file, rollout_cwd, rollout_title, rollout_mtime)) = matched else {
        if let Some(req) = canon_requested
            && !req.starts_with(&canon_store)
        {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: "La ruta del transcript queda fuera de la carpeta reconocida de esa cuenta de Codex. Elegí la cuenta correcta.".into(),
            });
        }
        return Ok(None);
    };

    if let Some(req) = canon_requested
        && req != canon_file
    {
        return Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message:
                "La ruta del transcript no coincide con la conversación de esa cuenta de Codex."
                    .into(),
        });
    }

    verify_readable_transcript(&canon_file)?;

    let (title, cwd, modified_at) = match index_meta {
        Some((idx_title, idx_cwd, idx_mtime)) => (
            if idx_title.is_empty() {
                rollout_title
            } else {
                idx_title
            },
            if idx_cwd.as_os_str().is_empty() {
                rollout_cwd
            } else {
                idx_cwd
            },
            if idx_mtime > 0 {
                idx_mtime
            } else {
                rollout_mtime
            },
        ),
        None => (rollout_title, rollout_cwd, rollout_mtime),
    };

    Ok(Some(ValidatedTranscript {
        account: account.clone(),
        transcript_path: canon_file,
        cwd,
        title,
        modified_at,
    }))
}

fn find_codex_rollout(
    dir: &Path,
    canon_store: &Path,
    canon_home: &Path,
    conv_id: &str,
    depth: usize,
    visited: &mut HashSet<PathBuf>,
) -> Result<Option<(PathBuf, PathBuf, String, i64)>, RpcError> {
    if depth == 0 {
        return Ok(None);
    }
    let Ok(canon_dir) = fs::canonicalize(dir) else {
        return Ok(None);
    };
    if !canon_dir.starts_with(canon_store) || !canon_dir.starts_with(canon_home) {
        return Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: "Una subcarpeta de sesiones de Codex sale de la carpeta reconocida de la cuenta. Verificá los enlaces simbólicos.".into(),
        });
    }
    if !visited.insert(canon_dir.clone()) {
        return Ok(None);
    }
    let entries = fs::read_dir(&canon_dir).map_err(|err| RpcError {
        code: ERR_INVALID_PARAMS,
        message: format!(
            "No pude leer las sesiones de Codex ({err}). Revisá los permisos de la cuenta."
        ),
    })?;
    let suffix = format!("-{conv_id}");
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        let is_dir = if meta.file_type().is_symlink() {
            fs::metadata(&path).map(|m| m.is_dir()).unwrap_or(false)
        } else {
            meta.is_dir()
        };
        if is_dir {
            if let Some(found) =
                find_codex_rollout(&path, canon_store, canon_home, conv_id, depth - 1, visited)?
            {
                return Ok(Some(found));
            }
            continue;
        }
        if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
            continue;
        }
        let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
        let name_matches = stem == conv_id || stem.ends_with(&suffix);
        if name_matches {
            let canon_file = ensure_inside_store(&path, canon_store, canon_home, "Codex")?;
            let (cwd, title, mtime) = read_codex_rollout_meta(&canon_file);
            return Ok(Some((canon_file, cwd, title, mtime)));
        }
        // Formato viejo sin id en nombre: inspeccionar solo si está dentro del home.
        let Ok(canon_file) = ensure_inside_store(&path, canon_store, canon_home, "Codex") else {
            continue;
        };
        if codex_rollout_has_id(&canon_file, conv_id) {
            let (cwd, title, mtime) = read_codex_rollout_meta(&canon_file);
            return Ok(Some((canon_file, cwd, title, mtime)));
        }
    }
    Ok(None)
}

fn resolve_agy_in_account(
    account: &AccountInfo,
    canon_home: &Path,
    conv_id: &str,
    canon_requested: Option<&Path>,
) -> Result<Option<ValidatedTranscript>, RpcError> {
    let Some(canon_store) = check_store_dir(
        &account.config_dir.join("antigravity-cli"),
        canon_home,
        "agy",
    )?
    else {
        return Ok(None);
    };
    let history_path = canon_store.join("history.jsonl");
    let mut history_meta: Option<(String, PathBuf, i64)> = None;
    if fs::symlink_metadata(&history_path).is_ok() {
        let canon_hist =
            ensure_inside_store(&history_path, &canon_store, canon_home, "agy history")?;
        history_meta = find_agy_history_entry(&canon_hist, conv_id);
    }

    let conv_dir = canon_store.join("brain").join(conv_id);
    if fs::symlink_metadata(&conv_dir).is_ok() {
        let canon_conv = fs::canonicalize(&conv_dir).map_err(|err| RpcError {
            code: ERR_INVALID_PARAMS,
            message: format!("No pude abrir la carpeta de conversación de agy ({err}). Verificá los enlaces y permisos."),
        })?;
        if !canon_conv.starts_with(&canon_store) || !canon_conv.starts_with(canon_home) {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: "La carpeta de la conversación de agy sale de la carpeta reconocida de la cuenta. Verificá los enlaces simbólicos.".into(),
            });
        }
    }

    let transcript = conv_dir.join(".system_generated/logs/transcript.jsonl");
    if fs::symlink_metadata(&transcript).is_err() {
        if let Some(req) = canon_requested
            && !req.starts_with(&canon_store)
        {
            return Err(RpcError {
                code: ERR_INVALID_PARAMS,
                message: "La ruta del transcript queda fuera de la carpeta reconocida de esa cuenta de agy.".into(),
            });
        }
        return Ok(None);
    }

    let canon_file = ensure_inside_store(&transcript, &canon_store, canon_home, "agy")?;
    if let Some(req) = canon_requested
        && req != canon_file
    {
        return Err(RpcError {
            code: ERR_INVALID_PARAMS,
            message: "La ruta del transcript no coincide con esa cuenta de agy.".into(),
        });
    }
    verify_readable_transcript(&canon_file)?;

    let (title, cwd, modified_at) =
        history_meta.unwrap_or_else(|| (String::new(), PathBuf::new(), file_mtime(&canon_file)));

    Ok(Some(ValidatedTranscript {
        account: account.clone(),
        transcript_path: canon_file,
        cwd,
        title,
        modified_at,
    }))
}

fn read_claude_meta(path: &Path) -> (String, PathBuf, i64) {
    let mut title = String::new();
    let mut cwd = PathBuf::new();
    if let Ok(file) = File::open(path) {
        let reader = BufReader::new(file);
        for line in reader.lines().map_while(Result::ok) {
            if line.len() > MAX_VERIFY_LINE_BYTES {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if let Some(t) = v
                .get("customTitle")
                .or_else(|| v.get("aiTitle"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                title = t.chars().take(80).collect();
            }
            if let Some(c) = v
                .get("cwd")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                cwd = PathBuf::from(c);
            }
        }
    }
    (title, cwd, file_mtime(path))
}

fn find_codex_index_entry(index_path: &Path, conv_id: &str) -> Option<(String, PathBuf, i64)> {
    let file = File::open(index_path).ok()?;
    let mut found = None;
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        if line.len() > MAX_VERIFY_LINE_BYTES {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let id = v.get("id").and_then(Value::as_str).map(str::trim);
        if id != Some(conv_id) {
            continue;
        }
        let title = v
            .get("thread_name")
            .or_else(|| v.get("title"))
            .and_then(Value::as_str)
            .map(|s| s.trim().chars().take(80).collect())
            .unwrap_or_default();
        let cwd = v
            .get("cwd")
            .or_else(|| v.get("workspace"))
            .and_then(Value::as_str)
            .map(|s| PathBuf::from(s.trim()))
            .unwrap_or_default();
        let updated = parse_ts(v.get("updated_at").or_else(|| v.get("updatedAt")))
            .unwrap_or_else(|| file_mtime(index_path));
        found = Some((title, cwd, updated));
    }
    found
}

fn codex_rollout_has_id(path: &Path, conv_id: &str) -> bool {
    let Ok(file) = File::open(path) else {
        return false;
    };
    for line in BufReader::new(file).lines().take(20).map_while(Result::ok) {
        if line.len() > MAX_VERIFY_LINE_BYTES {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let id = v
            .get("payload")
            .and_then(|p| p.get("id"))
            .or_else(|| v.get("id"))
            .and_then(Value::as_str)
            .map(str::trim);
        if id == Some(conv_id) {
            return true;
        }
    }
    false
}

fn read_codex_rollout_meta(path: &Path) -> (PathBuf, String, i64) {
    let mut cwd = PathBuf::new();
    let mut title = String::new();
    if let Ok(file) = File::open(path) {
        for line in BufReader::new(file).lines().map_while(Result::ok) {
            if line.len() > MAX_VERIFY_LINE_BYTES {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if cwd.as_os_str().is_empty()
                && let Some(c) = v
                    .get("payload")
                    .and_then(|p| p.get("cwd"))
                    .or_else(|| v.get("cwd"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            {
                cwd = PathBuf::from(c);
            }
            if title.is_empty()
                && v.get("type").and_then(Value::as_str) == Some("event_msg")
                && v.get("payload")
                    .and_then(|p| p.get("type"))
                    .and_then(Value::as_str)
                    == Some("user_message")
                && let Some(msg) = v
                    .get("payload")
                    .and_then(|p| p.get("message"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            {
                title = msg.chars().take(80).collect();
            }
        }
    }
    (cwd, title, file_mtime(path))
}

fn find_agy_history_entry(history_path: &Path, conv_id: &str) -> Option<(String, PathBuf, i64)> {
    let file = File::open(history_path).ok()?;
    let mut found = None;
    for line in BufReader::new(file).lines().map_while(Result::ok) {
        if line.len() > MAX_VERIFY_LINE_BYTES {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let id = v
            .get("conversationId")
            .or_else(|| v.get("id"))
            .and_then(Value::as_str)
            .map(str::trim);
        if id != Some(conv_id) {
            continue;
        }
        let title = v
            .get("title")
            .or_else(|| v.get("name"))
            .and_then(Value::as_str)
            .map(|s| s.trim().chars().take(80).collect())
            .unwrap_or_default();
        let cwd = v
            .get("workspace")
            .or_else(|| v.get("cwd"))
            .and_then(Value::as_str)
            .map(|s| PathBuf::from(s.trim()))
            .unwrap_or_default();
        let updated = parse_ts(v.get("updatedAt").or_else(|| v.get("updated_at")))
            .unwrap_or_else(|| file_mtime(history_path));
        found = Some((title, cwd, updated));
    }
    found
}

fn parse_ts(v: Option<&Value>) -> Option<i64> {
    if let Some(n) = v.and_then(Value::as_i64) {
        return Some(n);
    }
    v.and_then(Value::as_str)
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|t| t.timestamp())
}

fn file_mtime(path: &Path) -> i64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}
