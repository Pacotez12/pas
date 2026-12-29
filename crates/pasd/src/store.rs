use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use pas_core::protocol::{
    AccountInfo, AgentKind, CheckpointInfo, CheckpointStateDto, GroupInfo, ProjectInfo,
    WorktreeInfo, WorktreeState,
};
use rusqlite::{Connection, OptionalExtension, Transaction, params};

use crate::checkpoint::CheckpointRef;

use crate::hooks_install::FileSnapshot;
use crate::remote::{
    github_owner_from_remote_key, has_origin_remote, is_nested_in_parent_repo,
    read_origin_github_owner, read_origin_remote_key, repo_name_from_remote_key,
};

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("{} no es un repositorio git. Elegí la carpeta raíz del repo.", path.display())]
    NotAGitRepo { path: PathBuf },

    #[error(
        "El proyecto en {} ya está agregado. Usá otro directorio o quitá el existente primero.",
        path.display()
    )]
    ProjectAlreadyExists { path: PathBuf },

    #[error("No hay ningún proyecto con id {id}. Revisá la lista de proyectos.")]
    ProjectNotFound { id: String },

    #[error("No hay ningún grupo con id {id}. Revisá la lista de grupos.")]
    GroupNotFound { id: String },

    #[error("Ya existe un grupo llamado {name}. Elegí otro nombre.")]
    GroupAlreadyExists { name: String },

    #[error("No se encontró esa cuenta. Revisá la lista de cuentas disponibles.")]
    AccountNotFound,

    #[error("El color de la cuenta no es válido. Elegí un color hexadecimal como #c9a3ff.")]
    InvalidAccountColor,

    #[error("El correo de la cuenta no es válido. Escribí una dirección sin espacios y con @.")]
    InvalidAccountEmail,

    #[error("No se encontró ese worktree. Revisá la lista de worktrees del proyecto.")]
    WorktreeNotFound,

    #[error(
        "Ya existe una cuenta que apunta a {}. Dos cuentas de pas no pueden compartir directorio; elegí otra carpeta.",
        config_dir.display()
    )]
    AccountAlreadyExists { config_dir: PathBuf },

    #[error(
        "La carpeta {} no existe o no es un directorio. Creala o elegí una carpeta existente.",
        path.display()
    )]
    AccountDirInvalid { path: PathBuf },

    #[error(
        "No hay una carpeta de datos configurada para crear cuentas nuevas. Indicá una carpeta existente o configurá --data-dir."
    )]
    NoAccountsDir,

    #[error("El nombre del {kind} no puede estar vacío. Escribí un nombre válido.")]
    EmptyName { kind: &'static str },

    #[error("No encontré esa tarea recurrente.")]
    RecurringTaskNotFound,

    #[error("Llegaste a 20 tareas recurrentes. Borrá o pausá alguna para crear otra.")]
    RecurringCapReached,

    #[error("No encontré ese host SSH. Actualizá la lista y volvé a intentar.")]
    SshHostNotFound,

    #[error("Host SSH inválido: {0}")]
    InvalidSshHost(String),

    #[error("Error guardando datos en SQLite: {0}. Revisá los permisos de la carpeta de datos.")]
    Sqlite(#[from] rusqlite::Error),

    #[error("Error accediendo a archivos: {0}.")]
    Io(#[from] std::io::Error),
}

#[derive(Debug)]
pub struct Store {
    conn: Mutex<Connection>,
    accounts_dir: Option<PathBuf>,
}

impl Store {
    pub fn scheduled_get(&self, id: &str) -> Result<Option<ScheduledMessage>, StoreError> {
        Ok(self
            .scheduled_list(None)?
            .into_iter()
            .find(|row| row.id == id))
    }
    pub fn scheduled_mark_sent(&self, id: &str, now: i64) -> Result<bool, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        Ok(conn.execute("UPDATE scheduled_messages SET state='sent', sent_at=?, attempts=attempts+1 WHERE id=? AND state='pending'", params![now, id])? > 0)
    }
    pub fn scheduled_mark_missed(&self, id: &str, reason: &str) -> Result<bool, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        Ok(conn.execute("UPDATE scheduled_messages SET state='missed', reason=?, attempts=attempts+1 WHERE id=? AND state='pending'", params![reason, id])? > 0)
    }

    pub fn trust_get(&self, project_id: &str, agent: &str) -> Result<Option<bool>, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.query_row(
            "SELECT granted FROM trust_consent WHERE project_id = ?1 AND agent = ?2",
            params![project_id, agent],
            |r| r.get::<_, i64>(0),
        )
        .optional()
        .map(|v| v.map(|n| n != 0))
        .map_err(StoreError::from)
    }
    pub fn trust_set(
        &self,
        project_id: &str,
        agent: &str,
        granted: bool,
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.execute("INSERT INTO trust_consent(project_id, agent, granted) VALUES(?1, ?2, ?3) ON CONFLICT(project_id, agent) DO UPDATE SET granted=excluded.granted", params![project_id, agent, granted as i64])?;
        Ok(())
    }
    pub fn git_rules(&self, scope: &str) -> Result<Vec<crate::pr::rules::GitRule>, StoreError> {
        use crate::pr::rules::{GitRule, RuleKind};
        let conn = self.conn.lock().expect("store lock poisoned");
        let mut statement = conn.prepare(
            "SELECT kind, pattern, is_regex FROM git_rules WHERE scope = ?1 ORDER BY rowid",
        )?;
        let rows = statement.query_map([scope], |row| {
            let kind: String = row.get(0)?;
            Ok(GitRule {
                kind: if kind == "message" {
                    RuleKind::Message
                } else {
                    RuleKind::Path
                },
                pattern: row.get(1)?,
                is_regex: row.get(2)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn set_git_rules(
        &self,
        scope: &str,
        rules: &[crate::pr::rules::GitRule],
    ) -> Result<(), StoreError> {
        use crate::pr::rules::RuleKind;
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM git_rules WHERE scope = ?1", [scope])?;
        for rule in rules {
            let kind = match rule.kind {
                RuleKind::Message => "message",
                RuleKind::Path => "path",
            };
            tx.execute(
                "INSERT INTO git_rules (scope, kind, pattern, is_regex) VALUES (?1, ?2, ?3, ?4)",
                params![scope, kind, rule.pattern, rule.is_regex],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn open(path: &Path) -> Result<Self, StoreError> {
        let accounts_dir = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(|p| p.join("accounts"));
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        init_connection(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            accounts_dir,
        })
    }

    pub fn open_in_memory() -> Result<Self, StoreError> {
        let conn = Connection::open_in_memory()?;
        init_connection(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            accounts_dir: None,
        })
    }

    pub fn default_accounts_dir(&self) -> Option<&Path> {
        self.accounts_dir.as_deref()
    }

    pub fn add_project(&self, path: &Path, name: Option<&str>) -> Result<ProjectInfo, StoreError> {
        if !path.join(".git").exists() {
            return Err(StoreError::NotAGitRepo {
                path: path.to_path_buf(),
            });
        }

        let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let project_name = name
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| {
                canonical
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "proyecto".into())
            });

        let has_origin = has_origin_remote(&canonical);
        let nested_in_repo = is_nested_in_parent_repo(&canonical);
        let remote_key = read_origin_remote_key(&canonical);
        let remote_owner = remote_key.as_deref().and_then(github_owner_from_remote_key);
        let path_str = canonical.to_string_lossy().into_owned();
        let created_at = now_unix_secs();

        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;

        let exists: Option<String> = tx
            .query_row(
                "SELECT id FROM projects WHERE path = ?1",
                params![&path_str],
                |row| row.get(0),
            )
            .optional()?;
        if exists.is_some() {
            return Err(StoreError::ProjectAlreadyExists { path: canonical });
        }

        let group_id = match remote_key {
            Some(rk) => find_or_create_remote_group(&tx, &rk, &project_name)?,
            None => create_unique_group(&tx, &project_name, None)?,
        };

        let id = unique_id(&tx, "projects")?;
        tx.execute(
            "INSERT INTO projects (id, name, path, group_id, group_pinned, created_at)
             VALUES (?1, ?2, ?3, ?4, 0, ?5)",
            params![&id, &project_name, &path_str, &group_id, created_at],
        )?;
        tx.commit()?;

        Ok(ProjectInfo {
            id,
            name: project_name,
            path: canonical,
            group_id,
            group_pinned: false,
            remote_owner,
            has_origin,
            nested_in_repo,
        })
    }

    pub fn list_projects(&self) -> Result<Vec<ProjectInfo>, StoreError> {
        let mut projects = {
            let conn = self.conn.lock().expect("store lock poisoned");
            let mut stmt = conn.prepare(
                "SELECT id, name, path, group_id, group_pinned
                 FROM projects
                 ORDER BY created_at ASC, id ASC",
            )?;
            let rows = stmt.query_map([], map_project_row)?;
            let mut list = Vec::new();
            for row in rows {
                list.push(row?);
            }
            list
        };
        for project in &mut projects {
            hydrate_project_git(project);
        }
        Ok(projects)
    }

    pub fn get_project(&self, id: &str) -> Result<ProjectInfo, StoreError> {
        let mut project = {
            let conn = self.conn.lock().expect("store lock poisoned");
            conn.query_row(
                "SELECT id, name, path, group_id, group_pinned FROM projects WHERE id = ?1",
                params![id],
                map_project_row,
            )
            .optional()?
            .ok_or_else(|| StoreError::ProjectNotFound { id: id.to_string() })?
        };
        hydrate_project_git(&mut project);
        Ok(project)
    }

    pub fn find_project_for_cwd(&self, cwd: &Path) -> Result<Option<ProjectInfo>, StoreError> {
        let canonical_cwd = std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
        let projects = self.list_projects()?;
        Ok(projects
            .into_iter()
            .filter_map(|project| {
                let canonical_project =
                    std::fs::canonicalize(&project.path).unwrap_or_else(|_| project.path.clone());
                if canonical_cwd.starts_with(&canonical_project) {
                    let depth = canonical_project.components().count();
                    let len = canonical_project.as_os_str().len();
                    Some(((depth, len), project))
                } else {
                    None
                }
            })
            .max_by_key(|(key, _)| *key)
            .map(|(_, project)| project))
    }

    pub fn remove_project(&self, id: &str) -> Result<(), StoreError> {
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;

        let group_id: Option<String> = tx
            .query_row(
                "SELECT group_id FROM projects WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(group_id) = group_id else {
            return Err(StoreError::ProjectNotFound { id: id.to_string() });
        };

        tx.execute("DELETE FROM projects WHERE id = ?1", params![id])?;
        delete_group_if_empty(&tx, &group_id)?;
        tx.commit()?;
        Ok(())
    }

    pub fn rename_project(&self, id: &str, name: &str) -> Result<ProjectInfo, StoreError> {
        let name = name.trim();
        if name.is_empty() {
            return Err(StoreError::EmptyName { kind: "proyecto" });
        }

        let mut project = {
            let mut conn = self.conn.lock().expect("store lock poisoned");
            let tx = conn.transaction()?;

            let updated = tx.execute(
                "UPDATE projects SET name = ?1 WHERE id = ?2",
                params![name, id],
            )?;
            if updated == 0 {
                return Err(StoreError::ProjectNotFound { id: id.to_string() });
            }

            let project = fetch_project(&tx, id)?;
            tx.commit()?;
            project
        };
        hydrate_project_git(&mut project);
        Ok(project)
    }

    pub fn move_project(&self, id: &str, group_id: &str) -> Result<ProjectInfo, StoreError> {
        let mut updated = {
            let mut conn = self.conn.lock().expect("store lock poisoned");
            let tx = conn.transaction()?;

            let current = fetch_project(&tx, id)?;
            let target_exists: Option<String> = tx
                .query_row(
                    "SELECT id FROM groups WHERE id = ?1",
                    params![group_id],
                    |row| row.get(0),
                )
                .optional()?;
            if target_exists.is_none() {
                return Err(StoreError::GroupNotFound {
                    id: group_id.to_string(),
                });
            }

            tx.execute(
                "UPDATE projects SET group_id = ?1, group_pinned = 1 WHERE id = ?2",
                params![group_id, id],
            )?;

            if current.group_id != group_id {
                delete_group_if_empty(&tx, &current.group_id)?;
            }

            let updated = fetch_project(&tx, id)?;
            tx.commit()?;
            updated
        };
        hydrate_project_git(&mut updated);
        Ok(updated)
    }

    pub fn unpin_project(&self, id: &str) -> Result<ProjectInfo, StoreError> {
        let project_path = {
            let conn = self.conn.lock().expect("store lock poisoned");
            let path: Option<String> = conn
                .query_row(
                    "SELECT path FROM projects WHERE id = ?1",
                    params![id],
                    |row| row.get(0),
                )
                .optional()?;
            match path {
                Some(p) => PathBuf::from(p),
                None => return Err(StoreError::ProjectNotFound { id: id.to_string() }),
            }
        };

        let has_origin = has_origin_remote(&project_path);
        let nested_in_repo = is_nested_in_parent_repo(&project_path);
        let remote_key = read_origin_remote_key(&project_path);
        let remote_owner = remote_key.as_deref().and_then(github_owner_from_remote_key);

        let mut updated = {
            let mut conn = self.conn.lock().expect("store lock poisoned");
            let tx = conn.transaction()?;

            let current = fetch_project(&tx, id)?;
            let target_group_id = match remote_key {
                Some(rk) => find_or_create_remote_group(&tx, &rk, &current.name)?,
                None => {
                    let current_is_sole_non_remote: bool = {
                        let rk: Option<String> = tx
                            .query_row(
                                "SELECT remote_key FROM groups WHERE id = ?1",
                                params![&current.group_id],
                                |row| row.get(0),
                            )
                            .optional()?
                            .flatten();
                        let count: i64 = tx.query_row(
                            "SELECT COUNT(*) FROM projects WHERE group_id = ?1",
                            params![&current.group_id],
                            |row| row.get(0),
                        )?;
                        rk.is_none() && count == 1
                    };
                    if current_is_sole_non_remote {
                        current.group_id.clone()
                    } else {
                        create_unique_group(&tx, &current.name, None)?
                    }
                }
            };

            tx.execute(
                "UPDATE projects SET group_id = ?1, group_pinned = 0 WHERE id = ?2",
                params![&target_group_id, id],
            )?;

            if current.group_id != target_group_id {
                delete_group_if_empty(&tx, &current.group_id)?;
            }

            let updated = fetch_project(&tx, id)?;
            tx.commit()?;
            updated
        };
        updated.remote_owner = remote_owner;
        updated.has_origin = has_origin;
        updated.nested_in_repo = nested_in_repo;
        Ok(updated)
    }

    /// Actualiza el grupo automático de un proyecto si no está fijado manualmente tras asociar un remoto.
    pub fn sync_project_remote_group(&self, id: &str) -> Result<ProjectInfo, StoreError> {
        let current = self.get_project(id)?;
        if current.group_pinned {
            return Ok(current);
        }
        self.unpin_project(id)
    }

    pub fn list_groups(&self) -> Result<Vec<GroupInfo>, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, name, remote_key
             FROM groups
             ORDER BY name ASC, id ASC",
        )?;
        let rows = stmt.query_map([], map_group_row)?;
        let mut groups = Vec::new();
        for row in rows {
            groups.push(row?);
        }
        Ok(groups)
    }

    pub fn create_group(&self, name: &str) -> Result<GroupInfo, StoreError> {
        let name = name.trim();
        if name.is_empty() {
            return Err(StoreError::EmptyName { kind: "grupo" });
        }

        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;

        let exists: Option<String> = tx
            .query_row(
                "SELECT id FROM groups WHERE name = ?1",
                params![name],
                |row| row.get(0),
            )
            .optional()?;
        if exists.is_some() {
            return Err(StoreError::GroupAlreadyExists {
                name: name.to_string(),
            });
        }

        let id = unique_id(&tx, "groups")?;
        tx.execute(
            "INSERT INTO groups (id, name, remote_key) VALUES (?1, ?2, NULL)",
            params![&id, name],
        )?;
        tx.commit()?;

        Ok(GroupInfo {
            id,
            name: name.to_string(),
            remote_key: None,
        })
    }

    pub fn rename_group(&self, id: &str, name: &str) -> Result<GroupInfo, StoreError> {
        let name = name.trim();
        if name.is_empty() {
            return Err(StoreError::EmptyName { kind: "grupo" });
        }

        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;

        let existing: Option<GroupInfo> = tx
            .query_row(
                "SELECT id, name, remote_key FROM groups WHERE id = ?1",
                params![id],
                map_group_row,
            )
            .optional()?;
        let Some(existing) = existing else {
            return Err(StoreError::GroupNotFound { id: id.to_string() });
        };

        let conflict: Option<String> = tx
            .query_row(
                "SELECT id FROM groups WHERE name = ?1 AND id != ?2",
                params![name, id],
                |row| row.get(0),
            )
            .optional()?;
        if conflict.is_some() {
            return Err(StoreError::GroupAlreadyExists {
                name: name.to_string(),
            });
        }

        tx.execute(
            "UPDATE groups SET name = ?1 WHERE id = ?2",
            params![name, id],
        )?;
        tx.commit()?;

        Ok(GroupInfo {
            id: existing.id,
            name: name.to_string(),
            remote_key: existing.remote_key,
        })
    }

    pub fn generate_account_id(&self) -> Result<String, StoreError> {
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        unique_id(&tx, "accounts")
    }

    pub fn insert_account(
        &self,
        id: &str,
        agent: AgentKind,
        name: &str,
        config_dir: &Path,
        owned: bool,
    ) -> Result<AccountInfo, StoreError> {
        let name = name.trim();
        if name.is_empty() {
            return Err(StoreError::EmptyName { kind: "cuenta" });
        }

        let dir_str = config_dir.to_string_lossy().into_owned();
        let created_at = now_unix_secs();

        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;

        let exists: Option<String> = tx
            .query_row(
                "SELECT id FROM accounts WHERE config_dir = ?1",
                params![&dir_str],
                |row| row.get(0),
            )
            .optional()?;
        if exists.is_some() {
            return Err(StoreError::AccountAlreadyExists {
                config_dir: config_dir.to_path_buf(),
            });
        }

        tx.execute(
            "INSERT INTO accounts (id, agent, name, config_dir, owned, created_at, color, manual_email)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', NULL)",
            params![
                id,
                agent.as_str(),
                name,
                &dir_str,
                if owned { 1i64 } else { 0i64 },
                created_at
            ],
        )?;
        tx.commit()?;

        Ok(AccountInfo {
            id: id.to_string(),
            agent,
            name: name.to_string(),
            config_dir: config_dir.to_path_buf(),
            owned,
            created_at: created_at.max(0) as u64,
            hooks_installed: false,
            identity: None,
            color: String::new(),
        })
    }

    pub fn list_accounts(&self) -> Result<Vec<AccountInfo>, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, agent, name, config_dir, owned, created_at, color, manual_email
             FROM accounts
             ORDER BY created_at ASC, id ASC",
        )?;
        let rows = stmt.query_map([], map_account_row)?;
        let mut accounts = Vec::new();
        for row in rows {
            accounts.push(row?);
        }
        Ok(accounts)
    }

    pub fn account_order(&self, agent: AgentKind) -> Result<Vec<String>, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let mut stmt = conn.prepare(
            "SELECT account_id FROM account_order WHERE agent = ?1 ORDER BY position ASC",
        )?;
        let rows = stmt.query_map(params![agent.as_str()], |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<Vec<String>>>()?)
    }

    pub fn set_account_order(
        &self,
        agent: AgentKind,
        account_ids: &[String],
    ) -> Result<Vec<String>, StoreError> {
        let accounts = self.list_accounts()?;
        let expected: Vec<String> = accounts
            .iter()
            .filter(|account| account.agent == agent)
            .map(|account| account.id.clone())
            .collect();
        let mut supplied = account_ids.to_vec();
        supplied.sort();
        let mut sorted_expected = expected.clone();
        sorted_expected.sort();
        if supplied != sorted_expected {
            return Err(StoreError::AccountNotFound);
        }
        let conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM account_order WHERE agent = ?1",
            params![agent.as_str()],
        )?;
        for (position, id) in account_ids.iter().enumerate() {
            tx.execute(
                "INSERT INTO account_order(agent, account_id, position) VALUES (?1, ?2, ?3)",
                params![agent.as_str(), id, position as i64],
            )?;
        }
        tx.commit()?;
        Ok(account_ids.to_vec())
    }

    pub fn assign_account_color(
        &self,
        id: &str,
        palette: &[&str],
    ) -> Result<AccountInfo, StoreError> {
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        let used: Vec<(String, i64)> = {
            let mut stmt = tx
                .prepare("SELECT color, COUNT(*) FROM accounts WHERE color <> '' GROUP BY color")?;
            let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        let color = palette
            .iter()
            .enumerate()
            .min_by_key(|(index, color)| {
                (
                    used.iter()
                        .find(|(used_color, _)| used_color == **color)
                        .map(|(_, count)| *count)
                        .unwrap_or(0),
                    *index,
                )
            })
            .map(|(_, color)| *color)
            .ok_or_else(|| {
                rusqlite::Error::InvalidParameterName("empty account color palette".into())
            })?;
        tx.execute(
            "UPDATE accounts SET color = ?1 WHERE id = ?2 AND color = ''",
            params![color, id],
        )?;
        let account = tx
            .query_row(
                "SELECT id, agent, name, config_dir, owned, created_at, color, manual_email
                 FROM accounts WHERE id = ?1",
                params![id],
                map_account_row,
            )
            .optional()?
            .ok_or(StoreError::AccountNotFound)?;
        tx.commit()?;
        Ok(account)
    }

    pub fn get_account(&self, id: &str) -> Result<AccountInfo, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.query_row(
            "SELECT id, agent, name, config_dir, owned, created_at, color, manual_email
             FROM accounts
             WHERE id = ?1",
            params![id],
            map_account_row,
        )
        .optional()?
        .ok_or(StoreError::AccountNotFound)
    }

    pub fn rename_account(&self, id: &str, name: &str) -> Result<AccountInfo, StoreError> {
        let name = name.trim();
        if name.is_empty() {
            return Err(StoreError::EmptyName { kind: "cuenta" });
        }

        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;

        let updated = tx.execute(
            "UPDATE accounts SET name = ?1 WHERE id = ?2",
            params![name, id],
        )?;
        if updated == 0 {
            return Err(StoreError::AccountNotFound);
        }

        let account = tx.query_row(
            "SELECT id, agent, name, config_dir, owned, created_at, color, manual_email
             FROM accounts
             WHERE id = ?1",
            params![id],
            map_account_row,
        )?;
        tx.commit()?;
        Ok(account)
    }

    pub fn update_account(
        &self,
        id: &str,
        color: Option<&str>,
        email: Option<Option<&str>>,
    ) -> Result<AccountInfo, StoreError> {
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        let changed = match (color, email) {
            (Some(color), Some(email)) => tx.execute(
                "UPDATE accounts SET color = ?1, manual_email = ?2 WHERE id = ?3",
                params![color, email, id],
            )?,
            (Some(color), None) => tx.execute(
                "UPDATE accounts SET color = ?1 WHERE id = ?2",
                params![color, id],
            )?,
            (None, Some(email)) => tx.execute(
                "UPDATE accounts SET manual_email = ?1 WHERE id = ?2",
                params![email, id],
            )?,
            (None, None) => 0,
        };
        if changed == 0 {
            let exists: Option<String> = tx
                .query_row(
                    "SELECT id FROM accounts WHERE id = ?1",
                    params![id],
                    |row| row.get(0),
                )
                .optional()?;
            if exists.is_none() {
                return Err(StoreError::AccountNotFound);
            }
        }
        let account = tx.query_row(
            "SELECT id, agent, name, config_dir, owned, created_at, color, manual_email
             FROM accounts WHERE id = ?1",
            params![id],
            map_account_row,
        )?;
        tx.commit()?;
        Ok(account)
    }

    pub fn delete_account(&self, id: &str) -> Result<AccountInfo, StoreError> {
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;

        let existing: Option<AccountInfo> = tx
            .query_row(
                "SELECT id, agent, name, config_dir, owned, created_at, color, manual_email
                 FROM accounts
                 WHERE id = ?1",
                params![id],
                map_account_row,
            )
            .optional()?;
        let Some(existing) = existing else {
            return Err(StoreError::AccountNotFound);
        };

        tx.execute("DELETE FROM accounts WHERE id = ?1", params![id])?;
        tx.commit()?;
        Ok(existing)
    }

    pub fn save_hook_snapshots(
        &self,
        account_id: &str,
        snapshots: &[FileSnapshot],
    ) -> Result<(), StoreError> {
        if snapshots.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        for snap in snapshots {
            let path_str = snap.path.to_string_lossy().into_owned();
            tx.execute(
                "INSERT INTO hook_snapshots (account_id, file_path, original_bytes, installed_bytes)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(account_id, file_path) DO UPDATE SET
                     original_bytes = excluded.original_bytes,
                     installed_bytes = excluded.installed_bytes",
                params![
                    account_id,
                    &path_str,
                    snap.original_bytes.as_deref(),
                    &snap.installed_bytes
                ],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn load_hook_snapshots(&self, account_id: &str) -> Result<Vec<FileSnapshot>, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let mut stmt = conn.prepare(
            "SELECT file_path, original_bytes, installed_bytes
             FROM hook_snapshots
             WHERE account_id = ?1",
        )?;
        let rows = stmt.query_map(params![account_id], |row| {
            let path: String = row.get(0)?;
            let original_bytes: Option<Vec<u8>> = row.get(1)?;
            let installed_bytes: Vec<u8> = row.get(2)?;
            Ok(FileSnapshot {
                path: PathBuf::from(path),
                original_bytes,
                installed_bytes,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn delete_hook_snapshots(&self, account_id: &str) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.execute(
            "DELETE FROM hook_snapshots WHERE account_id = ?1",
            params![account_id],
        )?;
        Ok(())
    }

    pub fn insert_worktree(
        &self,
        project_id: &str,
        branch: &str,
        base: &str,
        path: &Path,
        session_id: Option<&str>,
        branch_owned: bool,
    ) -> Result<WorktreeInfo, StoreError> {
        let path_str = path.to_string_lossy().into_owned();
        let created_at = now_unix_secs();

        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        let _ = fetch_project(&tx, project_id)?;
        let next_index: i64 = tx.query_row(
            "SELECT COALESCE(MAX(place_index), 0) + 1 FROM worktrees WHERE project_id = ?1",
            params![project_id],
            |row| row.get(0),
        )?;
        let id = unique_id(&tx, "worktrees")?;
        tx.execute(
            "INSERT INTO worktrees (id, project_id, branch, base, path, session_id, state, created_at, place_index, branch_owned)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'active', ?7, ?8, ?9)",
            params![
                &id,
                project_id,
                branch,
                base,
                &path_str,
                session_id,
                created_at,
                next_index,
                i64::from(branch_owned)
            ],
        )?;
        tx.commit()?;

        Ok(WorktreeInfo {
            id,
            project_id: project_id.to_string(),
            branch: branch.to_string(),
            base: base.to_string(),
            path: path.to_path_buf(),
            session_id: session_id.map(ToOwned::to_owned),
            state: WorktreeState::Active,
            created_at: created_at.max(0) as u64,
            place_index: next_index.max(1) as u32,
            branch_owned,
        })
    }

    pub fn get_worktree(&self, id: &str) -> Result<WorktreeInfo, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.query_row(
            "SELECT id, project_id, branch, base, path, session_id, state, created_at, place_index, branch_owned
             FROM worktrees
             WHERE id = ?1",
            params![id],
            map_worktree_row,
        )
        .optional()?
        .ok_or(StoreError::WorktreeNotFound)
    }

    pub fn list_worktrees(&self, project_id: &str) -> Result<Vec<WorktreeInfo>, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, project_id, branch, base, path, session_id, state, created_at, place_index, branch_owned
             FROM worktrees
             WHERE project_id = ?1 AND state != 'removed'
             ORDER BY created_at ASC, id ASC",
        )?;
        let rows = stmt.query_map(params![project_id], map_worktree_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn set_worktree_state(
        &self,
        id: &str,
        state: WorktreeState,
    ) -> Result<WorktreeInfo, StoreError> {
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        let updated = tx.execute(
            "UPDATE worktrees SET state = ?1 WHERE id = ?2",
            params![state.as_str(), id],
        )?;
        if updated == 0 {
            return Err(StoreError::WorktreeNotFound);
        }
        let info = tx.query_row(
            "SELECT id, project_id, branch, base, path, session_id, state, created_at, place_index, branch_owned
             FROM worktrees
             WHERE id = ?1",
            params![id],
            map_worktree_row,
        )?;
        tx.commit()?;
        Ok(info)
    }

    pub fn set_worktree_session(
        &self,
        id: &str,
        session_id: Option<&str>,
    ) -> Result<WorktreeInfo, StoreError> {
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        let updated = tx.execute(
            "UPDATE worktrees SET session_id = ?1 WHERE id = ?2",
            params![session_id, id],
        )?;
        if updated == 0 {
            return Err(StoreError::WorktreeNotFound);
        }
        let info = tx.query_row(
            "SELECT id, project_id, branch, base, path, session_id, state, created_at, place_index, branch_owned
             FROM worktrees
             WHERE id = ?1",
            params![id],
            map_worktree_row,
        )?;
        tx.commit()?;
        Ok(info)
    }

    pub fn get_port_cfg(&self, project_id: &str) -> Result<crate::ports::PortCfg, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let row: Option<(i64, i64)> = conn
            .query_row(
                "SELECT base, size FROM project_ports WHERE project_id = ?1",
                params![project_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        Ok(match row {
            Some((base, size)) => crate::ports::PortCfg {
                base: base as u16,
                size: size as u16,
            },
            None => crate::ports::PortCfg::default(),
        })
    }

    pub fn set_port_cfg(
        &self,
        project_id: &str,
        cfg: crate::ports::PortCfg,
    ) -> Result<(), StoreError> {
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        let _ = fetch_project(&tx, project_id)?;
        tx.execute(
            "INSERT INTO project_ports (project_id, base, size)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(project_id) DO UPDATE SET base = excluded.base, size = excluded.size",
            params![project_id, cfg.base as i64, cfg.size as i64],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn chat_prefs_get(&self, session_id: &str) -> Result<Option<ChatSessionPrefs>, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.query_row(
            "SELECT mode_id, model_config_id, model_value, effort_value FROM chat_session_prefs WHERE session_id = ?1",
            params![session_id],
            |row| {
                Ok(ChatSessionPrefs {
                    mode_id: row.get(0)?,
                    model_config_id: row.get(1)?,
                    model_value: row.get(2)?,
                    effort_value: row.get(3)?,
                })
            },
        )
        .optional()
        .map_err(StoreError::from)
    }

    pub fn chat_prefs_set_mode(&self, session_id: &str, mode_id: &str) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.execute(
            "INSERT INTO chat_session_prefs (session_id, mode_id, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(session_id) DO UPDATE SET mode_id = excluded.mode_id, updated_at = excluded.updated_at",
            params![session_id, mode_id, now_unix_secs()],
        )?;
        Ok(())
    }

    pub fn chat_prefs_set_model(
        &self,
        session_id: &str,
        config_id: &str,
        value: &str,
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.execute(
            "INSERT INTO chat_session_prefs (session_id, model_config_id, model_value, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(session_id) DO UPDATE SET
                 model_config_id = excluded.model_config_id,
                 model_value = excluded.model_value,
                 updated_at = excluded.updated_at",
            params![session_id, config_id, value, now_unix_secs()],
        )?;
        Ok(())
    }

    pub fn chat_prefs_set_effort(&self, session_id: &str, value: &str) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.execute(
            "INSERT INTO chat_session_prefs (session_id, effort_value, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(session_id) DO UPDATE SET effort_value = excluded.effort_value, updated_at = excluded.updated_at",
            params![session_id, value, now_unix_secs()],
        )?;
        Ok(())
    }

    pub fn chat_prefs_reassign(
        &self,
        old_session_id: &str,
        new_session_id: &str,
    ) -> Result<(), StoreError> {
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        #[allow(clippy::type_complexity)]
        let existing: Option<(Option<String>, Option<String>, Option<String>, Option<String>)> = tx
            .query_row(
                "SELECT mode_id, model_config_id, model_value, effort_value FROM chat_session_prefs WHERE session_id = ?1",
                params![old_session_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()?;
        if let Some((mode_id, model_config_id, model_value, effort_value)) = existing {
            tx.execute(
                "INSERT INTO chat_session_prefs (session_id, mode_id, model_config_id, model_value, effort_value, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(session_id) DO UPDATE SET
                     mode_id = COALESCE(excluded.mode_id, chat_session_prefs.mode_id),
                     model_config_id = COALESCE(excluded.model_config_id, chat_session_prefs.model_config_id),
                     model_value = COALESCE(excluded.model_value, chat_session_prefs.model_value),
                     effort_value = COALESCE(excluded.effort_value, chat_session_prefs.effort_value),
                     updated_at = excluded.updated_at",
                params![new_session_id, mode_id, model_config_id, model_value, effort_value, now_unix_secs()],
            )?;
            tx.execute(
                "DELETE FROM chat_session_prefs WHERE session_id = ?1",
                params![old_session_id],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn chat_prefs_delete(&self, session_id: &str) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.execute(
            "DELETE FROM chat_session_prefs WHERE session_id = ?1",
            params![session_id],
        )?;
        Ok(())
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ChatSessionPrefs {
    pub mode_id: Option<String>,
    pub model_config_id: Option<String>,
    pub model_value: Option<String>,
    pub effort_value: Option<String>,
}

fn init_connection(conn: &Connection) -> Result<(), StoreError> {
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    let version: i32 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version < 1 {
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS groups (
                 id TEXT PRIMARY KEY,
                 name TEXT NOT NULL UNIQUE,
                 remote_key TEXT UNIQUE
             );
             CREATE TABLE IF NOT EXISTS projects (
                 id TEXT PRIMARY KEY,
                 name TEXT NOT NULL,
                 path TEXT NOT NULL UNIQUE,
                 group_id TEXT NOT NULL REFERENCES groups(id),
                 group_pinned INTEGER NOT NULL DEFAULT 0,
                 created_at INTEGER NOT NULL
             );
             PRAGMA user_version = 1;
             COMMIT;",
        )?;
    }
    if version < 2 {
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS accounts (
                 id TEXT PRIMARY KEY,
                 agent TEXT NOT NULL CHECK(agent IN ('claude', 'codex', 'agy')),
                 name TEXT NOT NULL,
                 config_dir TEXT NOT NULL UNIQUE,
                 owned INTEGER NOT NULL DEFAULT 0,
                 created_at INTEGER NOT NULL
             );
             PRAGMA user_version = 2;
             COMMIT;",
        )?;
    }
    if version < 3 {
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS hook_snapshots (
                 account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                 file_path TEXT NOT NULL,
                 original_bytes BLOB,
                 installed_bytes BLOB NOT NULL,
                 PRIMARY KEY (account_id, file_path)
             );
             PRAGMA user_version = 3;
             COMMIT;",
        )?;
    }
    if version < 4 {
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS worktrees (
                 id TEXT PRIMARY KEY,
                 project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                 branch TEXT NOT NULL,
                 base TEXT NOT NULL,
                 path TEXT NOT NULL,
                 session_id TEXT,
                 state TEXT NOT NULL CHECK(state IN ('active', 'merged', 'removed')),
                 created_at INTEGER NOT NULL
             );
             PRAGMA user_version = 4;
             COMMIT;",
        )?;
    }
    if version < 5 {
        conn.execute_batch(
            "BEGIN;
             ALTER TABLE worktrees ADD COLUMN place_index INTEGER NOT NULL DEFAULT 0;
             PRAGMA user_version = 5;
             COMMIT;",
        )?;
        let mut stmt = conn.prepare(
            "SELECT id, project_id FROM worktrees ORDER BY project_id ASC, created_at ASC, rowid ASC",
        )?;
        let rows: Vec<(String, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        drop(stmt);
        let mut current_proj = String::new();
        let mut counter: i64 = 0;
        for (wt_id, proj_id) in rows {
            if proj_id != current_proj {
                current_proj = proj_id;
                counter = 0;
            }
            counter += 1;
            conn.execute(
                "UPDATE worktrees SET place_index = ?1 WHERE id = ?2",
                params![counter, wt_id],
            )?;
        }
    }
    if version < 6 {
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS checkpoints (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 session_id TEXT NOT NULL,
                 seq INTEGER NOT NULL,
                 label TEXT NOT NULL,
                 cwd TEXT NOT NULL,
                 ref_before TEXT,
                 commit_before TEXT,
                 tree_before TEXT,
                 ref_after TEXT,
                 commit_after TEXT,
                 tree_after TEXT,
                 state TEXT NOT NULL CHECK(state IN ('ready', 'unavailable', 'pruned')),
                 reason TEXT,
                 files INTEGER NOT NULL DEFAULT 0,
                 added INTEGER NOT NULL DEFAULT 0,
                 removed INTEGER NOT NULL DEFAULT 0,
                 is_redo INTEGER NOT NULL DEFAULT 0,
                 created_at INTEGER NOT NULL,
                 closed_at INTEGER,
                 UNIQUE(session_id, seq)
             );
             CREATE INDEX IF NOT EXISTS idx_checkpoints_session ON checkpoints(session_id, seq);
             PRAGMA user_version = 6;
             COMMIT;",
        )?;
    }
    if version < 7 {
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS setup_trust (
                 project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
                 hash TEXT NOT NULL,
                 approved_at INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS setup_local (
                 project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
                 config_json TEXT NOT NULL,
                 updated_at INTEGER NOT NULL
             );
             PRAGMA user_version = 7;
             COMMIT;",
        )?;
    }
    if version < 8 {
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS project_ports (
                 project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
                 base INTEGER NOT NULL,
                 size INTEGER NOT NULL
             );
             PRAGMA user_version = 8;
             COMMIT;",
        )?;
    }
    if version < 9 {
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS diff_notes (
                 id INTEGER PRIMARY KEY AUTOINCREMENT,
                 session_id TEXT NOT NULL,
                 repo_root TEXT NOT NULL,
                 path TEXT NOT NULL,
                 side TEXT NOT NULL CHECK(side IN ('new', 'old')),
                 start_line INTEGER NOT NULL,
                 end_line INTEGER NOT NULL,
                 quoted TEXT NOT NULL,
                 body TEXT NOT NULL,
                 created_at INTEGER NOT NULL,
                 updated_at INTEGER NOT NULL,
                 sent_at INTEGER,
                 closed_at INTEGER
             );
             CREATE INDEX IF NOT EXISTS idx_diff_notes_session ON diff_notes(session_id, path, start_line);
             PRAGMA user_version = 9;
             COMMIT;",
        )?;
    }
    if version < 10 {
        conn.execute_batch("BEGIN; CREATE TABLE IF NOT EXISTS git_rules (scope TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('message', 'path')), pattern TEXT NOT NULL, is_regex INTEGER NOT NULL CHECK (is_regex IN (0, 1))); PRAGMA user_version = 10; COMMIT;")?;
    }
    if version < 11 {
        conn.execute_batch("BEGIN; CREATE TABLE IF NOT EXISTS scheduled_messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, text TEXT NOT NULL, trigger_json TEXT NOT NULL, due_at INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, reason TEXT, created_at INTEGER NOT NULL, sent_at INTEGER); CREATE INDEX IF NOT EXISTS scheduled_due ON scheduled_messages(state, due_at); PRAGMA user_version = 11; COMMIT;")?;
    }
    if version < 12 {
        conn.execute_batch("BEGIN; CREATE TABLE IF NOT EXISTS trust_consent (project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, agent TEXT NOT NULL CHECK(agent IN ('claude','codex','agy')), granted INTEGER NOT NULL CHECK(granted IN (0,1)), PRIMARY KEY(project_id, agent)); CREATE TABLE IF NOT EXISTS trust_written (path TEXT NOT NULL, agent TEXT NOT NULL, file TEXT NOT NULL, PRIMARY KEY(path, agent, file)); PRAGMA user_version = 12; COMMIT;")?;
    }
    if version < 13 {
        conn.execute_batch("BEGIN; CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, agent TEXT NOT NULL CHECK(agent IN ('claude', 'codex', 'agy')), name TEXT NOT NULL, config_dir TEXT NOT NULL UNIQUE, owned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL); ALTER TABLE accounts ADD COLUMN color TEXT NOT NULL DEFAULT ''; ALTER TABLE accounts ADD COLUMN manual_email TEXT; PRAGMA user_version = 13; COMMIT;")?;
    }
    if version < 14 {
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS chat_session_prefs (
                 session_id TEXT PRIMARY KEY,
                 mode_id TEXT,
                 model_config_id TEXT,
                 model_value TEXT,
                 updated_at INTEGER NOT NULL
             );
             PRAGMA user_version = 14;
             COMMIT;",
        )?;
    }
    if version < 15 {
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS usage_files (
                 file_id INTEGER PRIMARY KEY AUTOINCREMENT,
                 path TEXT NOT NULL UNIQUE,
                 agent TEXT NOT NULL CHECK(agent IN ('claude', 'codex', 'agy')),
                 account_id TEXT,
                 inode INTEGER NOT NULL,
                 size INTEGER NOT NULL,
                 offset INTEGER NOT NULL,
                 last_ids TEXT NOT NULL DEFAULT '[]',
                 last_cwd TEXT,
                 unreadable INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE IF NOT EXISTS usage_hourly (
                 file_id INTEGER NOT NULL REFERENCES usage_files(file_id) ON DELETE CASCADE,
                 hour INTEGER NOT NULL,
                 project_id TEXT,
                 worktree_path TEXT,
                 agent TEXT NOT NULL CHECK(agent IN ('claude', 'codex', 'agy')),
                 account_id TEXT,
                 turns INTEGER NOT NULL DEFAULT 0,
                 input INTEGER NOT NULL DEFAULT 0,
                 cached_input INTEGER NOT NULL DEFAULT 0,
                 cache_write INTEGER NOT NULL DEFAULT 0,
                 output INTEGER NOT NULL DEFAULT 0
             );
             CREATE UNIQUE INDEX IF NOT EXISTS idx_usage_hourly_key
                 ON usage_hourly(file_id, hour, COALESCE(project_id, ''), COALESCE(worktree_path, ''), agent, COALESCE(account_id, ''));
             CREATE INDEX IF NOT EXISTS idx_usage_hourly_hour ON usage_hourly(hour);
             CREATE TABLE IF NOT EXISTS usage_meta (
                 id INTEGER PRIMARY KEY CHECK(id = 1),
                 scanned_at INTEGER NOT NULL
             );
             PRAGMA user_version = 15;
             COMMIT;",
        )?;
    }
    if version < 16 {
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS recurring_tasks (
                 id TEXT PRIMARY KEY,
                 name TEXT NOT NULL,
                 prompt TEXT NOT NULL,
                 schedule_json TEXT NOT NULL,
                 project_id TEXT NOT NULL,
                 worktree_path TEXT,
                 agent TEXT NOT NULL CHECK(agent IN ('claude', 'codex', 'agy')),
                 account_id TEXT,
                 mode TEXT NOT NULL CHECK(mode IN ('chat', 'terminal')),
                 fresh_session INTEGER NOT NULL DEFAULT 1,
                 session_id TEXT,
                 notify INTEGER NOT NULL DEFAULT 1,
                 enabled INTEGER NOT NULL DEFAULT 1,
                 skip_next_at INTEGER,
                 anchor_at INTEGER NOT NULL,
                 created_at INTEGER NOT NULL,
                 updated_at INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS recurring_runs (
                 id TEXT PRIMARY KEY,
                 task_id TEXT NOT NULL REFERENCES recurring_tasks(id) ON DELETE CASCADE,
                 due_at INTEGER NOT NULL,
                 state TEXT NOT NULL CHECK(state IN ('running', 'done', 'skipped', 'failed')),
                 reason TEXT,
                 session_id TEXT,
                 summary TEXT,
                 started_at INTEGER,
                 finished_at INTEGER,
                 is_manual INTEGER NOT NULL DEFAULT 0
             );
             CREATE UNIQUE INDEX IF NOT EXISTS idx_recurring_runs_task_due
                 ON recurring_runs(task_id, due_at);
             CREATE INDEX IF NOT EXISTS idx_recurring_runs_task_order
                 ON recurring_runs(task_id, due_at DESC);
             PRAGMA user_version = 16;
             COMMIT;",
        )?;
    }
    if version < 17 {
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS ssh_hosts (
                 id TEXT PRIMARY KEY,
                 name TEXT NOT NULL,
                 source TEXT NOT NULL CHECK(source IN ('config', 'manual')),
                 alias TEXT,
                 hostname TEXT NOT NULL,
                 user TEXT NOT NULL DEFAULT '',
                 port INTEGER NOT NULL DEFAULT 22,
                 pre_connect TEXT,
                 config_error TEXT,
                 tunnels_json TEXT NOT NULL DEFAULT '[]',
                 created_at INTEGER NOT NULL,
                 updated_at INTEGER NOT NULL
             );
             CREATE UNIQUE INDEX IF NOT EXISTS idx_ssh_hosts_config_alias
                 ON ssh_hosts(alias) WHERE source = 'config' AND alias IS NOT NULL;
             PRAGMA user_version = 17;
             COMMIT;",
        )?;
    }
    if version < 18 {
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS adoption_ledger (
                 caller_key TEXT NOT NULL,
                 operation_id TEXT NOT NULL,
                 agent TEXT NOT NULL CHECK(agent IN ('claude', 'codex', 'agy')),
                 account_id TEXT NOT NULL DEFAULT '',
                 conversation_id TEXT NOT NULL,
                 session_id TEXT NOT NULL,
                 existing INTEGER NOT NULL DEFAULT 0,
                 created_at INTEGER NOT NULL,
                 PRIMARY KEY(caller_key, operation_id)
             );
             CREATE INDEX IF NOT EXISTS idx_adoption_ledger_session
                 ON adoption_ledger(session_id);
             PRAGMA user_version = 18;
             COMMIT;",
        )?;
    }
    if version < 19 {
        let has_folder = table_has_column(conn, "usage_hourly", "folder_path")?;
        let has_parser_ver = table_has_column(conn, "usage_meta", "parser_version")?;
        let mut sql = String::from("BEGIN;\n");
        if !has_folder {
            sql.push_str("ALTER TABLE usage_hourly ADD COLUMN folder_path TEXT;\n");
        }
        sql.push_str(
            "DROP INDEX IF EXISTS idx_usage_hourly_key;
             CREATE UNIQUE INDEX idx_usage_hourly_key
                 ON usage_hourly(file_id, hour, COALESCE(project_id, ''), COALESCE(worktree_path, ''), COALESCE(folder_path, ''), agent, COALESCE(account_id, ''));\n",
        );
        if !has_parser_ver {
            sql.push_str(
                "ALTER TABLE usage_meta ADD COLUMN parser_version INTEGER NOT NULL DEFAULT 0;\n",
            );
        }
        sql.push_str("PRAGMA user_version = 19;\nCOMMIT;");
        conn.execute_batch(&sql)?;
        if version < 15 {
            conn.execute(
                "INSERT OR IGNORE INTO usage_meta (id, scanned_at, parser_version) VALUES (1, 0, ?1)",
                params![crate::usage::scan::USAGE_PARSER_VERSION],
            )?;
        }
    }
    if version < 20 {
        conn.execute_batch(
            "BEGIN;
             CREATE TABLE IF NOT EXISTS account_order (
                 agent TEXT NOT NULL CHECK(agent IN ('claude', 'codex', 'agy')),
                 account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                 position INTEGER NOT NULL,
                 PRIMARY KEY(agent, account_id)
             );
             PRAGMA user_version = 20;
             COMMIT;",
        )?;
    }
    if version < 21 {
        if !table_has_column(conn, "chat_session_prefs", "effort_value")? {
            conn.execute_batch("ALTER TABLE chat_session_prefs ADD COLUMN effort_value TEXT;")?;
        }
        conn.execute_batch("PRAGMA user_version = 21;")?;
    }
    if version < 22 {
        let has_worktrees: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='worktrees')",
                [],
                |row| row.get(0),
            )
            .unwrap_or(false);
        if has_worktrees && !table_has_column(conn, "worktrees", "branch_owned")? {
            conn.execute_batch(
                "ALTER TABLE worktrees ADD COLUMN branch_owned INTEGER NOT NULL DEFAULT 0;",
            )?;
        }
        conn.execute_batch("PRAGMA user_version = 22;")?;
    }
    Ok(())
}

fn table_has_column(conn: &Connection, table: &str, column: &str) -> Result<bool, StoreError> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let cols = stmt.query_map([], |r| r.get::<_, String>(1))?;
    for c in cols {
        if c? == column {
            return Ok(true);
        }
    }
    Ok(false)
}

fn map_worktree_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorktreeInfo> {
    let path: String = row.get(4)?;
    let state_str: String = row.get(6)?;
    let state = WorktreeState::parse(&state_str).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            6,
            rusqlite::types::Type::Text,
            format!("estado inválido en worktrees: {state_str}").into(),
        )
    })?;
    let created_at: i64 = row.get(7)?;
    let place_index: i64 = row.get(8)?;
    let branch_owned: i64 = row.get(9)?;
    Ok(WorktreeInfo {
        id: row.get(0)?,
        project_id: row.get(1)?,
        branch: row.get(2)?,
        base: row.get(3)?,
        path: PathBuf::from(path),
        session_id: row.get(5)?,
        state,
        created_at: created_at.max(0) as u64,
        place_index: place_index.max(0) as u32,
        branch_owned: branch_owned != 0,
    })
}

fn map_account_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AccountInfo> {
    let agent_str: String = row.get(1)?;
    let agent = AgentKind::parse(&agent_str).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            1,
            rusqlite::types::Type::Text,
            format!("agente inválido en accounts: {agent_str}").into(),
        )
    })?;
    let config_dir: String = row.get(3)?;
    let owned: i64 = row.get(4)?;
    let created_at: i64 = row.get(5)?;
    Ok(AccountInfo {
        id: row.get(0)?,
        agent,
        name: row.get(2)?,
        config_dir: PathBuf::from(config_dir),
        owned: owned != 0,
        created_at: created_at.max(0) as u64,
        hooks_installed: false,
        identity: row
            .get::<_, Option<String>>(7)?
            .map(|email| pas_core::protocol::AccountIdentity { email, plan: None }),
        color: row.get(6)?,
    })
}

fn map_project_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ProjectInfo> {
    let path: String = row.get(2)?;
    let pinned: i64 = row.get(4)?;
    Ok(ProjectInfo {
        id: row.get(0)?,
        name: row.get(1)?,
        path: PathBuf::from(path),
        group_id: row.get(3)?,
        group_pinned: pinned != 0,
        remote_owner: None,
        has_origin: false,
        nested_in_repo: false,
    })
}

fn hydrate_project_git(project: &mut ProjectInfo) {
    project.remote_owner = read_origin_github_owner(&project.path);
    project.has_origin = has_origin_remote(&project.path);
    project.nested_in_repo = is_nested_in_parent_repo(&project.path);
}

fn map_group_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<GroupInfo> {
    Ok(GroupInfo {
        id: row.get(0)?,
        name: row.get(1)?,
        remote_key: row.get(2)?,
    })
}

fn fetch_project(tx: &Transaction<'_>, id: &str) -> Result<ProjectInfo, StoreError> {
    tx.query_row(
        "SELECT id, name, path, group_id, group_pinned FROM projects WHERE id = ?1",
        params![id],
        map_project_row,
    )
    .optional()?
    .ok_or_else(|| StoreError::ProjectNotFound { id: id.to_string() })
}

fn find_or_create_remote_group(
    tx: &Transaction<'_>,
    remote_key: &str,
    fallback_name: &str,
) -> Result<String, StoreError> {
    if let Some(existing_id) = tx
        .query_row(
            "SELECT id FROM groups WHERE remote_key = ?1",
            params![remote_key],
            |row| row.get(0),
        )
        .optional()?
    {
        return Ok(existing_id);
    }

    let base_name = repo_name_from_remote_key(remote_key).unwrap_or(fallback_name);
    create_unique_group(tx, base_name, Some(remote_key))
}

fn create_unique_group(
    tx: &Transaction<'_>,
    base_name: &str,
    remote_key: Option<&str>,
) -> Result<String, StoreError> {
    let name = unique_group_name(tx, base_name)?;
    let id = unique_id(tx, "groups")?;
    tx.execute(
        "INSERT INTO groups (id, name, remote_key) VALUES (?1, ?2, ?3)",
        params![&id, &name, remote_key],
    )?;
    Ok(id)
}

fn unique_group_name(tx: &Transaction<'_>, base: &str) -> Result<String, StoreError> {
    let mut candidate = base.to_string();
    let mut suffix = 2u32;
    loop {
        let exists: Option<String> = tx
            .query_row(
                "SELECT id FROM groups WHERE name = ?1",
                params![&candidate],
                |row| row.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Ok(candidate);
        }
        candidate = format!("{base}-{suffix}");
        suffix += 1;
    }
}

fn delete_group_if_empty(tx: &Transaction<'_>, group_id: &str) -> Result<(), StoreError> {
    let count: i64 = tx.query_row(
        "SELECT COUNT(*) FROM projects WHERE group_id = ?1",
        params![group_id],
        |row| row.get(0),
    )?;
    if count == 0 {
        tx.execute("DELETE FROM groups WHERE id = ?1", params![group_id])?;
    }
    Ok(())
}

fn unique_id(tx: &Transaction<'_>, table: &str) -> Result<String, StoreError> {
    let sql = match table {
        "groups" => "SELECT 1 FROM groups WHERE id = ?1",
        "projects" => "SELECT 1 FROM projects WHERE id = ?1",
        "accounts" => "SELECT 1 FROM accounts WHERE id = ?1",
        "worktrees" => "SELECT 1 FROM worktrees WHERE id = ?1",
        "recurring_tasks" => "SELECT 1 FROM recurring_tasks WHERE id = ?1",
        "recurring_runs" => "SELECT 1 FROM recurring_runs WHERE id = ?1",
        "ssh_hosts" => "SELECT 1 FROM ssh_hosts WHERE id = ?1",
        _ => unreachable!("tabla desconocida: {table}"),
    };
    let mut bytes = [0u8; 4];
    loop {
        getrandom::fill(&mut bytes).expect("falló getrandom");
        let id = format!(
            "{:02x}{:02x}{:02x}{:02x}",
            bytes[0], bytes[1], bytes[2], bytes[3]
        );
        let exists: Option<i32> = tx
            .query_row(sql, params![&id], |row| row.get(0))
            .optional()?;
        if exists.is_none() {
            return Ok(id);
        }
    }
}

fn now_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone)]
pub struct StoredCheckpoint {
    pub session_id: String,
    pub seq: u32,
    pub label: String,
    pub cwd: String,
    pub before: Option<CheckpointRef>,
    pub after: Option<CheckpointRef>,
    pub state: CheckpointStateDto,
    pub reason: Option<String>,
    pub files: u32,
    pub added: u32,
    pub removed: u32,
    pub is_redo: bool,
    pub created_at: u64,
}

impl StoredCheckpoint {
    pub fn to_info(&self) -> CheckpointInfo {
        CheckpointInfo {
            seq: self.seq,
            label: self.label.clone(),
            created_at: self.created_at,
            state: self.state,
            reason: self.reason.clone(),
            files: self.files,
            added: self.added,
            removed: self.removed,
            is_redo: self.is_redo,
        }
    }
}

fn parse_checkpoint_state(s: &str) -> CheckpointStateDto {
    match s {
        "ready" => CheckpointStateDto::Ready,
        "pruned" => CheckpointStateDto::Pruned,
        _ => CheckpointStateDto::Unavailable,
    }
}

fn map_checkpoint_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StoredCheckpoint> {
    let ref_b: Option<String> = row.get(4)?;
    let com_b: Option<String> = row.get(5)?;
    let tree_b: Option<String> = row.get(6)?;
    let before = match (ref_b, com_b, tree_b) {
        (Some(ref_name), Some(commit_oid), Some(tree_oid)) => Some(CheckpointRef {
            ref_name,
            commit_oid,
            tree_oid,
        }),
        _ => None,
    };

    let ref_a: Option<String> = row.get(7)?;
    let com_a: Option<String> = row.get(8)?;
    let tree_a: Option<String> = row.get(9)?;
    let after = match (ref_a, com_a, tree_a) {
        (Some(ref_name), Some(commit_oid), Some(tree_oid)) => Some(CheckpointRef {
            ref_name,
            commit_oid,
            tree_oid,
        }),
        _ => None,
    };

    let state_str: String = row.get(10)?;
    Ok(StoredCheckpoint {
        session_id: row.get(0)?,
        seq: row.get::<_, i64>(1)? as u32,
        label: row.get(2)?,
        cwd: row.get(3)?,
        before,
        after,
        state: parse_checkpoint_state(&state_str),
        reason: row.get(11)?,
        files: row.get::<_, i64>(12)? as u32,
        added: row.get::<_, i64>(13)? as u32,
        removed: row.get::<_, i64>(14)? as u32,
        is_redo: row.get::<_, i64>(15)? != 0,
        created_at: row.get::<_, i64>(16)? as u64,
    })
}

impl Store {
    pub fn next_checkpoint_seq(&self, session_id: &str) -> Result<u32, StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let max_seq: Option<i64> = conn.query_row(
            "SELECT MAX(seq) FROM checkpoints WHERE session_id = ?1",
            params![session_id],
            |r| r.get(0),
        )?;
        Ok((max_seq.unwrap_or(0) + 1) as u32)
    }

    pub fn insert_checkpoint_before(
        &self,
        session_id: &str,
        seq: u32,
        label: &str,
        cwd: &str,
        before: Option<&CheckpointRef>,
        state: CheckpointStateDto,
        reason: Option<&str>,
        is_redo: bool,
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let state_str = match state {
            CheckpointStateDto::Ready => "ready",
            CheckpointStateDto::Unavailable => "unavailable",
            CheckpointStateDto::Pruned => "pruned",
        };
        conn.execute(
            "INSERT INTO checkpoints (
                session_id, seq, label, cwd,
                ref_before, commit_before, tree_before,
                state, reason, is_redo, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(session_id, seq) DO UPDATE SET
                label = excluded.label,
                ref_before = excluded.ref_before,
                commit_before = excluded.commit_before,
                tree_before = excluded.tree_before,
                state = excluded.state,
                reason = excluded.reason,
                is_redo = excluded.is_redo",
            params![
                session_id,
                i64::from(seq),
                label,
                cwd,
                before.map(|r| r.ref_name.as_str()),
                before.map(|r| r.commit_oid.as_str()),
                before.map(|r| r.tree_oid.as_str()),
                state_str,
                reason,
                if is_redo { 1_i64 } else { 0_i64 },
                now_unix_secs(),
            ],
        )?;
        Ok(())
    }

    pub fn update_checkpoint_after(
        &self,
        session_id: &str,
        seq: u32,
        after: &CheckpointRef,
        files: u32,
        added: u32,
        removed: u32,
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        conn.execute(
            "UPDATE checkpoints SET
                ref_after = ?3,
                commit_after = ?4,
                tree_after = ?5,
                files = ?6,
                added = ?7,
                removed = ?8,
                state = 'ready',
                reason = NULL
             WHERE session_id = ?1 AND seq = ?2",
            params![
                session_id,
                i64::from(seq),
                after.ref_name,
                after.commit_oid,
                after.tree_oid,
                i64::from(files),
                i64::from(added),
                i64::from(removed),
            ],
        )?;
        Ok(())
    }

    pub fn mark_checkpoint_unavailable(
        &self,
        session_id: &str,
        seq: u32,
        reason: &str,
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        conn.execute(
            "UPDATE checkpoints SET state = 'unavailable', reason = ?3 WHERE session_id = ?1 AND seq = ?2",
            params![session_id, i64::from(seq), reason],
        )?;
        Ok(())
    }

    pub fn list_checkpoints(&self, session_id: &str) -> Result<Vec<StoredCheckpoint>, StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT session_id, seq, label, cwd,
                    ref_before, commit_before, tree_before,
                    ref_after, commit_after, tree_after,
                    state, reason, files, added, removed, is_redo, created_at
             FROM checkpoints
             WHERE session_id = ?1
             ORDER BY seq DESC",
        )?;
        let rows = stmt
            .query_map(params![session_id], map_checkpoint_row)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn get_checkpoint(
        &self,
        session_id: &str,
        seq: u32,
    ) -> Result<Option<StoredCheckpoint>, StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let row = conn
            .query_row(
                "SELECT session_id, seq, label, cwd,
                        ref_before, commit_before, tree_before,
                        ref_after, commit_after, tree_after,
                        state, reason, files, added, removed, is_redo, created_at
                 FROM checkpoints
                 WHERE session_id = ?1 AND seq = ?2",
                params![session_id, i64::from(seq)],
                map_checkpoint_row,
            )
            .optional()?;
        Ok(row)
    }

    pub fn latest_after_checkpoint(
        &self,
        session_id: &str,
    ) -> Result<Option<StoredCheckpoint>, StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let row = conn
            .query_row(
                "SELECT session_id, seq, label, cwd,
                        ref_before, commit_before, tree_before,
                        ref_after, commit_after, tree_after,
                        state, reason, files, added, removed, is_redo, created_at
                 FROM checkpoints
                 WHERE session_id = ?1 AND state = 'ready' AND ref_after IS NOT NULL
                 ORDER BY seq DESC
                 LIMIT 1",
                params![session_id],
                map_checkpoint_row,
            )
            .optional()?;
        Ok(row)
    }

    pub fn mark_checkpoints_pruned_except_newest(
        &self,
        session_id: &str,
        keep: usize,
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        conn.execute(
            "UPDATE checkpoints
             SET state = 'pruned'
             WHERE session_id = ?1
               AND state = 'ready'
               AND seq NOT IN (
                 SELECT seq FROM checkpoints
                 WHERE session_id = ?1 AND state = 'ready'
                 ORDER BY seq DESC
                 LIMIT ?2
               )",
            params![session_id, keep as i64],
        )?;
        Ok(())
    }

    pub fn mark_session_checkpoints_closed(
        &self,
        session_id: &str,
        closed_at: u64,
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        conn.execute(
            "UPDATE checkpoints SET closed_at = ?2 WHERE session_id = ?1 AND closed_at IS NULL",
            params![session_id, closed_at as i64],
        )?;
        Ok(())
    }

    pub fn expired_closed_sessions(
        &self,
        cutoff_ts: u64,
    ) -> Result<Vec<(String, String)>, StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT DISTINCT session_id, cwd
             FROM checkpoints
             WHERE closed_at IS NOT NULL
               AND closed_at <= ?1
               AND state != 'pruned'",
        )?;
        let rows = stmt
            .query_map(params![cutoff_ts as i64], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn mark_session_checkpoints_pruned(&self, session_id: &str) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        conn.execute(
            "UPDATE checkpoints SET state = 'pruned' WHERE session_id = ?1",
            params![session_id],
        )?;
        Ok(())
    }

    pub fn get_setup_trust(&self, project_id: &str) -> Result<Option<String>, StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let mut stmt = conn.prepare("SELECT hash FROM setup_trust WHERE project_id = ?1")?;
        let mut rows = stmt.query(params![project_id])?;
        if let Some(row) = rows.next()? {
            Ok(Some(row.get(0)?))
        } else {
            Ok(None)
        }
    }

    pub fn set_setup_trust(&self, project_id: &str, hash: &str) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let now = now_unix_secs();
        conn.execute(
            "INSERT INTO setup_trust (project_id, hash, approved_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(project_id) DO UPDATE SET hash = excluded.hash, approved_at = excluded.approved_at",
            params![project_id, hash, now],
        )?;
        Ok(())
    }

    pub fn get_setup_local(
        &self,
        project_id: &str,
    ) -> Result<Option<pas_core::protocol::SetupConfig>, StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let mut stmt = conn.prepare("SELECT config_json FROM setup_local WHERE project_id = ?1")?;
        let mut rows = stmt.query(params![project_id])?;
        if let Some(row) = rows.next()? {
            let raw: String = row.get(0)?;
            Ok(serde_json::from_str(&raw).ok())
        } else {
            Ok(None)
        }
    }

    pub fn set_setup_local(
        &self,
        project_id: &str,
        config: &pas_core::protocol::SetupConfig,
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let json = serde_json::to_string(config).unwrap_or_else(|_| "{}".into());
        let now = now_unix_secs();
        conn.execute(
            "INSERT INTO setup_local (project_id, config_json, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(project_id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at",
            params![project_id, json, now],
        )?;
        Ok(())
    }

    pub fn list_notes(
        &self,
        session_id: &str,
    ) -> Result<Vec<pas_core::protocol::DiffNoteDto>, StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, session_id, repo_root, path, side, start_line, end_line,
                    quoted, body, created_at, updated_at, sent_at
             FROM diff_notes
             WHERE session_id = ?1
             ORDER BY path ASC, start_line ASC, id ASC",
        )?;
        let rows = stmt
            .query_map(params![session_id], map_note_row)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn create_note(
        &self,
        params_in: &pas_core::protocol::NotesCreateParams,
        repo_root: &str,
    ) -> Result<pas_core::protocol::DiffNoteDto, StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let now = now_unix_secs();
        let side_str = match params_in.side {
            pas_core::protocol::NoteSide::New => "new",
            pas_core::protocol::NoteSide::Old => "old",
        };
        conn.execute(
            "INSERT INTO diff_notes (
                session_id, repo_root, path, side, start_line, end_line,
                quoted, body, created_at, updated_at, sent_at, closed_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, NULL, NULL)",
            params![
                params_in.session_id,
                repo_root,
                params_in.path,
                side_str,
                i64::from(params_in.start_line),
                i64::from(params_in.end_line),
                params_in.quoted,
                params_in.body,
                now,
            ],
        )?;
        let id = conn.last_insert_rowid();
        Ok(pas_core::protocol::DiffNoteDto {
            id,
            session_id: params_in.session_id.clone(),
            repo_root: repo_root.to_string(),
            path: params_in.path.clone(),
            side: params_in.side,
            start_line: params_in.start_line,
            end_line: params_in.end_line,
            quoted: params_in.quoted.clone(),
            body: params_in.body.clone(),
            created_at: now as u64,
            updated_at: now as u64,
            sent_at: None,
        })
    }

    pub fn update_note(
        &self,
        params_in: &pas_core::protocol::NotesUpdateParams,
    ) -> Result<Option<pas_core::protocol::DiffNoteDto>, StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let now = now_unix_secs();
        let changed = conn.execute(
            "UPDATE diff_notes SET body = ?2, updated_at = ?3, sent_at = NULL WHERE id = ?1",
            params![params_in.id, params_in.body, now],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        let row = conn
            .query_row(
                "SELECT id, session_id, repo_root, path, side, start_line, end_line,
                        quoted, body, created_at, updated_at, sent_at
                 FROM diff_notes WHERE id = ?1",
                params![params_in.id],
                map_note_row,
            )
            .optional()?;
        Ok(row)
    }

    pub fn delete_note(&self, id: i64) -> Result<Option<String>, StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let sid: Option<String> = conn
            .query_row(
                "SELECT session_id FROM diff_notes WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        if sid.is_some() {
            conn.execute("DELETE FROM diff_notes WHERE id = ?1", params![id])?;
        }
        Ok(sid)
    }

    pub fn delete_sent_notes(&self, session_id: &str) -> Result<usize, StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let n = conn.execute(
            "DELETE FROM diff_notes WHERE session_id = ?1 AND sent_at IS NOT NULL",
            params![session_id],
        )?;
        Ok(n)
    }

    pub fn mark_notes_sent(&self, ids: &[i64]) -> Result<Vec<String>, StoreError> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.conn.lock().expect("store mutex poisoned");
        let now = now_unix_secs();
        let mut sessions = Vec::new();
        for &id in ids {
            let sid: Option<String> = conn
                .query_row(
                    "SELECT session_id FROM diff_notes WHERE id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(s) = sid {
                conn.execute(
                    "UPDATE diff_notes SET sent_at = ?2 WHERE id = ?1",
                    params![id, now],
                )?;
                if !sessions.contains(&s) {
                    sessions.push(s);
                }
            }
        }
        Ok(sessions)
    }

    pub fn mark_notes_closed_at(&self, session_id: &str, closed_at: u64) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        conn.execute(
            "UPDATE diff_notes SET closed_at = COALESCE(closed_at, ?2) WHERE session_id = ?1",
            params![session_id, closed_at as i64],
        )?;
        Ok(())
    }

    pub fn prune_expired_notes(&self, cutoff_epoch_secs: u64) -> Result<usize, StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let n = conn.execute(
            "DELETE FROM diff_notes WHERE closed_at IS NOT NULL AND closed_at <= ?1",
            params![cutoff_epoch_secs as i64],
        )?;
        Ok(n)
    }
}

fn map_note_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<pas_core::protocol::DiffNoteDto> {
    let side_raw: String = r.get(4)?;
    let side = if side_raw == "old" {
        pas_core::protocol::NoteSide::Old
    } else {
        pas_core::protocol::NoteSide::New
    };
    let created: i64 = r.get(9)?;
    let updated: i64 = r.get(10)?;
    let sent: Option<i64> = r.get(11)?;
    Ok(pas_core::protocol::DiffNoteDto {
        id: r.get(0)?,
        session_id: r.get(1)?,
        repo_root: r.get(2)?,
        path: r.get(3)?,
        side,
        start_line: r.get::<_, i64>(5)?.max(0) as u32,
        end_line: r.get::<_, i64>(6)?.max(0) as u32,
        quoted: r.get(7)?,
        body: r.get(8)?,
        created_at: created.max(0) as u64,
        updated_at: updated.max(0) as u64,
        sent_at: sent.map(|v| v.max(0) as u64),
    })
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ScheduledMessage {
    pub id: String,
    pub session_id: String,
    pub text: String,
    pub trigger_json: String,
    pub due_at: i64,
    pub state: String,
    pub attempts: i64,
    pub reason: Option<String>,
    pub created_at: i64,
    pub sent_at: Option<i64>,
}

impl Store {
    pub fn scheduled_miss_overdue_on_startup(&self, now: i64) -> Result<usize, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        Ok(conn.execute("UPDATE scheduled_messages SET state = 'missed', reason = 'pas estaba cerrado a las ' || COALESCE(strftime('%H:%M', due_at, 'unixepoch', 'localtime'), '--:--') WHERE state = 'pending' AND due_at <= ?1", params![now])?)
    }

    pub fn scheduled_update(
        &self,
        id: &str,
        text: Option<&str>,
        trigger: Option<(&str, i64)>,
    ) -> Result<bool, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let (trigger_json, due_at) =
            trigger.map_or((None, None), |(json, ts)| (Some(json), Some(ts)));
        Ok(conn.execute("UPDATE scheduled_messages SET text = COALESCE(?2, text), trigger_json = COALESCE(?3, trigger_json), due_at = COALESCE(?4, due_at) WHERE id = ?1 AND state = 'pending'", params![id, text, trigger_json, due_at])? > 0)
    }

    pub fn scheduled_cancel(&self, id: &str) -> Result<bool, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        Ok(conn.execute("UPDATE scheduled_messages SET state = 'cancelled' WHERE id = ?1 AND state IN ('pending', 'missed')", params![id])? > 0)
    }

    pub fn scheduled_create(
        &self,
        id: &str,
        session_id: &str,
        text: &str,
        due_at: i64,
        created_at: i64,
    ) -> Result<(), StoreError> {
        let trigger = serde_json::json!({"at": {"ts": due_at}}).to_string();
        self.scheduled_create_with_trigger(id, session_id, text, &trigger, due_at, created_at)
    }

    pub fn scheduled_create_with_trigger(
        &self,
        id: &str,
        session_id: &str,
        text: &str,
        trigger_json: &str,
        due_at: i64,
        created_at: i64,
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.execute("INSERT INTO scheduled_messages (id,session_id,text,trigger_json,due_at,created_at) VALUES (?1,?2,?3,?4,?5,?6)", params![id, session_id, text, trigger_json, due_at, created_at])?;
        Ok(())
    }

    pub fn scheduled_list(
        &self,
        session_id: Option<&str>,
    ) -> Result<Vec<ScheduledMessage>, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let mut stmt = conn.prepare("SELECT id,session_id,text,trigger_json,due_at,state,attempts,reason,created_at,sent_at FROM scheduled_messages WHERE (?1 IS NULL OR session_id = ?1) ORDER BY created_at, rowid")?;
        let rows = stmt.query_map(params![session_id], |r| {
            Ok(ScheduledMessage {
                id: r.get(0)?,
                session_id: r.get(1)?,
                text: r.get(2)?,
                trigger_json: r.get(3)?,
                due_at: r.get(4)?,
                state: r.get(5)?,
                attempts: r.get(6)?,
                reason: r.get(7)?,
                created_at: r.get(8)?,
                sent_at: r.get(9)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn scheduled_reassign_pending(&self, old_id: &str, new_id: &str) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.execute(
            "UPDATE scheduled_messages SET session_id = ?1 WHERE session_id = ?2 AND state = 'pending'",
            params![new_id, old_id],
        )?;
        Ok(())
    }
}

#[derive(Debug, Clone)]
pub struct UsageFileState {
    pub file_id: i64,
    pub path: PathBuf,
    pub agent: AgentKind,
    pub account_id: Option<String>,
    pub inode: i64,
    pub size: i64,
    pub offset: i64,
    pub last_ids: Vec<String>,
    pub last_cwd: Option<PathBuf>,
    pub unreadable: bool,
}

#[derive(Debug, Clone)]
pub struct UsageHourlyDelta {
    pub hour: i64,
    pub project_id: Option<String>,
    pub worktree_path: Option<String>,
    pub folder_path: Option<String>,
    pub agent: AgentKind,
    pub account_id: Option<String>,
    pub turns: u64,
    pub input: u64,
    pub cached_input: u64,
    pub cache_write: u64,
    pub output: u64,
}

#[derive(Debug, Clone)]
pub struct UsageHourlyRow {
    pub hour: i64,
    pub project_id: Option<String>,
    pub worktree_path: Option<String>,
    pub folder_path: Option<String>,
    pub agent: AgentKind,
    pub account_id: Option<String>,
    pub turns: u64,
    pub input: u64,
    pub cached_input: u64,
    pub cache_write: u64,
    pub output: u64,
}

impl Store {
    pub fn usage_clear_all(&self) -> Result<(), StoreError> {
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM usage_hourly", [])?;
        tx.execute("DELETE FROM usage_files", [])?;
        tx.commit()?;
        Ok(())
    }

    pub fn usage_get_file(&self, path: &Path) -> Result<Option<UsageFileState>, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let path_str = path.to_string_lossy();
        let row = conn
            .query_row(
                "SELECT file_id, path, agent, account_id, inode, size, offset, last_ids, last_cwd, unreadable
                 FROM usage_files WHERE path = ?1",
                params![path_str.as_ref()],
                |r| {
                    let agent_str: String = r.get(2)?;
                    let agent = AgentKind::parse(&agent_str).ok_or_else(|| {
                        rusqlite::Error::FromSqlConversionFailure(
                            2,
                            rusqlite::types::Type::Text,
                            format!("agente inválido en usage_files: {agent_str}").into(),
                        )
                    })?;
                    let ids_json: String = r.get(7)?;
                    let last_ids: Vec<String> = serde_json::from_str(&ids_json).unwrap_or_default();
                    let last_cwd: Option<String> = r.get(8)?;
                    Ok(UsageFileState {
                        file_id: r.get(0)?,
                        path: PathBuf::from(r.get::<_, String>(1)?),
                        agent,
                        account_id: r.get(3)?,
                        inode: r.get(4)?,
                        size: r.get(5)?,
                        offset: r.get(6)?,
                        last_ids,
                        last_cwd: last_cwd.map(PathBuf::from),
                        unreadable: r.get::<_, i64>(9)? != 0,
                    })
                },
            )
            .optional()?;
        Ok(row)
    }

    pub fn usage_reset_file(&self, file_id: i64) -> Result<(), StoreError> {
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM usage_hourly WHERE file_id = ?1",
            params![file_id],
        )?;
        tx.execute(
            "UPDATE usage_files SET offset = 0, last_ids = '[]', last_cwd = NULL, unreadable = 0 WHERE file_id = ?1",
            params![file_id],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn usage_commit_batch(
        &self,
        state: &mut UsageFileState,
        deltas: &[UsageHourlyDelta],
    ) -> Result<(), StoreError> {
        let path_str = state.path.to_string_lossy().into_owned();
        let last_ids_json = serde_json::to_string(&state.last_ids).unwrap_or_else(|_| "[]".into());
        let last_cwd_str = state
            .last_cwd
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned());
        let unreadable_int = i64::from(state.unreadable);

        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        if state.file_id == 0 {
            tx.execute(
                "INSERT INTO usage_files (path, agent, account_id, inode, size, offset, last_ids, last_cwd, unreadable)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    path_str,
                    state.agent.as_str(),
                    state.account_id,
                    state.inode,
                    state.size,
                    state.offset,
                    last_ids_json,
                    last_cwd_str,
                    unreadable_int
                ],
            )?;
            state.file_id = tx.last_insert_rowid();
        } else {
            tx.execute(
                "UPDATE usage_files
                 SET agent = ?2, account_id = ?3, inode = ?4, size = ?5, offset = ?6, last_ids = ?7, last_cwd = ?8, unreadable = ?9
                 WHERE file_id = ?1",
                params![
                    state.file_id,
                    state.agent.as_str(),
                    state.account_id,
                    state.inode,
                    state.size,
                    state.offset,
                    last_ids_json,
                    last_cwd_str,
                    unreadable_int
                ],
            )?;
        }

        if !deltas.is_empty() {
            let mut stmt = tx.prepare_cached(
                "INSERT INTO usage_hourly (file_id, hour, project_id, worktree_path, folder_path, agent, account_id, turns, input, cached_input, cache_write, output)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                 ON CONFLICT(file_id, hour, COALESCE(project_id, ''), COALESCE(worktree_path, ''), COALESCE(folder_path, ''), agent, COALESCE(account_id, ''))
                 DO UPDATE SET
                     turns = turns + excluded.turns,
                     input = input + excluded.input,
                     cached_input = cached_input + excluded.cached_input,
                     cache_write = cache_write + excluded.cache_write,
                     output = output + excluded.output",
            )?;
            for d in deltas {
                stmt.execute(params![
                    state.file_id,
                    d.hour,
                    d.project_id,
                    d.worktree_path,
                    d.folder_path,
                    d.agent.as_str(),
                    d.account_id,
                    d.turns as i64,
                    d.input as i64,
                    d.cached_input as i64,
                    d.cache_write as i64,
                    d.output as i64,
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn usage_clear_missing_unreadable(&self, seen_paths: &[PathBuf]) -> Result<(), StoreError> {
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        let mut stmt = tx.prepare("SELECT file_id, path FROM usage_files WHERE unreadable = 1")?;
        let existing: Vec<(i64, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        drop(stmt);
        let seen_set: std::collections::HashSet<String> = seen_paths
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        for (fid, path) in existing {
            if !seen_set.contains(&path) {
                tx.execute(
                    "UPDATE usage_files SET unreadable = 0 WHERE file_id = ?1",
                    params![fid],
                )?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn usage_parser_version(&self) -> Result<i64, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let ver: Option<i64> = conn
            .query_row(
                "SELECT parser_version FROM usage_meta WHERE id = 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        Ok(ver.unwrap_or(0))
    }

    pub fn usage_reset_for_parser_upgrade(
        &self,
        existing_paths: &[PathBuf],
    ) -> Result<(), StoreError> {
        let existing_set: std::collections::HashSet<String> = existing_paths
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        let mut stmt = tx.prepare(
            "SELECT DISTINCT uf.file_id, uf.path, uf.agent
             FROM usage_files uf
             LEFT JOIN usage_hourly uh ON uh.file_id = uf.file_id
             WHERE uf.agent = 'codex'
                OR (uh.project_id IS NULL AND uh.folder_path IS NULL AND uh.file_id IS NOT NULL)",
        )?;
        let candidates: Vec<(i64, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        drop(stmt);
        for (fid, path) in candidates {
            if existing_set.contains(&path) {
                tx.execute("DELETE FROM usage_hourly WHERE file_id = ?1", params![fid])?;
                tx.execute(
                    "UPDATE usage_files SET offset = 0, last_ids = '[]', last_cwd = NULL, unreadable = 0 WHERE file_id = ?1",
                    params![fid],
                )?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn usage_mark_scanned(&self, now_secs: i64) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.execute(
            "INSERT INTO usage_meta (id, scanned_at) VALUES (1, ?1)
             ON CONFLICT(id) DO UPDATE SET scanned_at = excluded.scanned_at",
            params![now_secs],
        )?;
        Ok(())
    }

    pub fn usage_mark_scanned_with_version(
        &self,
        now_secs: i64,
        parser_version: i64,
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.execute(
            "INSERT INTO usage_meta (id, scanned_at, parser_version) VALUES (1, ?1, ?2)
             ON CONFLICT(id) DO UPDATE SET scanned_at = excluded.scanned_at, parser_version = excluded.parser_version",
            params![now_secs, parser_version],
        )?;
        Ok(())
    }

    pub fn usage_scanned_at(&self) -> Result<i64, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let ts: Option<i64> = conn
            .query_row("SELECT scanned_at FROM usage_meta WHERE id = 1", [], |r| {
                r.get(0)
            })
            .optional()?;
        Ok(ts.unwrap_or(0))
    }

    pub fn usage_unreadable_counts(
        &self,
    ) -> Result<std::collections::BTreeMap<String, u32>, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let mut stmt = conn.prepare(
            "SELECT agent, COUNT(*) FROM usage_files WHERE unreadable = 1 GROUP BY agent",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?;
        let mut map = std::collections::BTreeMap::new();
        for row in rows {
            let (agent, count) = row?;
            if count > 0 {
                map.insert(agent, count as u32);
            }
        }
        Ok(map)
    }

    pub fn usage_prune_older_than(&self, cutoff_epoch: i64) -> Result<usize, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let n = conn.execute(
            "DELETE FROM usage_hourly WHERE hour < ?1",
            params![cutoff_epoch],
        )?;
        Ok(n)
    }

    pub fn usage_query_rows(
        &self,
        from: i64,
        to: i64,
        account_id: Option<&str>,
        agent: Option<AgentKind>,
    ) -> Result<Vec<UsageHourlyRow>, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let agent_str = agent.map(AgentKind::as_str);
        let mut stmt = conn.prepare_cached(
            "SELECT hour, project_id, worktree_path, folder_path, agent, account_id, turns, input, cached_input, cache_write, output
             FROM usage_hourly
             WHERE hour >= ?1 AND hour < ?2
               AND (?3 IS NULL OR account_id = ?3)
               AND (?4 IS NULL OR agent = ?4)",
        )?;
        let rows = stmt.query_map(params![from, to, account_id, agent_str], |r| {
            let ag_str: String = r.get(4)?;
            let ag = AgentKind::parse(&ag_str).ok_or_else(|| {
                rusqlite::Error::FromSqlConversionFailure(
                    4,
                    rusqlite::types::Type::Text,
                    format!("agente inválido en usage_hourly: {ag_str}").into(),
                )
            })?;
            Ok(UsageHourlyRow {
                hour: r.get(0)?,
                project_id: r.get(1)?,
                worktree_path: r.get(2)?,
                folder_path: r.get(3)?,
                agent: ag,
                account_id: r.get(5)?,
                turns: r.get::<_, i64>(6)?.max(0) as u64,
                input: r.get::<_, i64>(7)?.max(0) as u64,
                cached_input: r.get::<_, i64>(8)?.max(0) as u64,
                cache_write: r.get::<_, i64>(9)?.max(0) as u64,
                output: r.get::<_, i64>(10)?.max(0) as u64,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }
}

fn map_recurring_task_row(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<crate::recurring::RecurringTask> {
    let sched_json: String = row.get(3)?;
    let schedule = serde_json::from_str(&sched_json).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(
            3,
            rusqlite::types::Type::Text,
            format!("schedule inválido en recurring_tasks: {e}").into(),
        )
    })?;
    let agent_str: String = row.get(6)?;
    let agent = AgentKind::parse(&agent_str).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            6,
            rusqlite::types::Type::Text,
            format!("agente inválido en recurring_tasks: {agent_str}").into(),
        )
    })?;
    let mode_str: String = row.get(8)?;
    let mode = match mode_str.as_str() {
        "chat" => pas_core::protocol::Mode::Chat,
        "terminal" => pas_core::protocol::Mode::Terminal,
        _ => {
            return Err(rusqlite::Error::FromSqlConversionFailure(
                8,
                rusqlite::types::Type::Text,
                format!("modo inválido en recurring_tasks: {mode_str}").into(),
            ));
        }
    };
    Ok(crate::recurring::RecurringTask {
        id: row.get(0)?,
        name: row.get(1)?,
        prompt: row.get(2)?,
        schedule,
        project_id: row.get(4)?,
        worktree_path: row.get(5)?,
        agent,
        account_id: row.get(7)?,
        mode,
        fresh_session: row.get::<_, i64>(9)? != 0,
        session_id: row.get(10)?,
        notify: row.get::<_, i64>(11)? != 0,
        enabled: row.get::<_, i64>(12)? != 0,
        skip_next_at: row.get(13)?,
        anchor_at: row.get(14)?,
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
    })
}

fn map_recurring_run_row(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<crate::recurring::RecurringRun> {
    let state_str: String = row.get(3)?;
    let state = crate::recurring::RunState::parse(&state_str).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            3,
            rusqlite::types::Type::Text,
            format!("estado inválido en recurring_runs: {state_str}").into(),
        )
    })?;
    Ok(crate::recurring::RecurringRun {
        id: row.get(0)?,
        task_id: row.get(1)?,
        due_at: row.get(2)?,
        state,
        reason: row.get(4)?,
        session_id: row.get(5)?,
        summary: row.get(6)?,
        started_at: row.get(7)?,
        finished_at: row.get(8)?,
    })
}

fn mode_as_str(mode: pas_core::protocol::Mode) -> &'static str {
    match mode {
        pas_core::protocol::Mode::Chat => "chat",
        pas_core::protocol::Mode::Terminal => "terminal",
    }
}

impl Store {
    pub fn recurring_create(
        &self,
        params: &crate::recurring::RecurringCreateParams,
        now: i64,
    ) -> Result<crate::recurring::RecurringTask, StoreError> {
        let sched_json = serde_json::to_string(&params.schedule)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        if params.enabled {
            let active: i64 = tx.query_row(
                "SELECT COUNT(*) FROM recurring_tasks WHERE enabled = 1",
                [],
                |r| r.get(0),
            )?;
            if active as usize >= crate::recurring::MAX_RECURRING_TASKS {
                return Err(StoreError::RecurringCapReached);
            }
        }
        let id = unique_id(&tx, "recurring_tasks")?;
        tx.execute(
            "INSERT INTO recurring_tasks (id, name, prompt, schedule_json, project_id, worktree_path, agent, account_id, mode, fresh_session, session_id, notify, enabled, skip_next_at, anchor_at, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, NULL, ?14, ?14, ?14)",
            params![
                &id,
                params.name.trim(),
                params.prompt.trim(),
                sched_json,
                &params.project_id,
                &params.worktree_path,
                params.agent.as_str(),
                &params.account_id,
                mode_as_str(params.mode),
                i64::from(params.fresh_session),
                &params.session_id,
                i64::from(params.notify),
                i64::from(params.enabled),
                now,
            ],
        )?;
        let task = tx.query_row(
            "SELECT id, name, prompt, schedule_json, project_id, worktree_path, agent, account_id, mode, fresh_session, session_id, notify, enabled, skip_next_at, anchor_at, created_at, updated_at
             FROM recurring_tasks WHERE id = ?1",
            params![&id],
            map_recurring_task_row,
        )?;
        tx.commit()?;
        Ok(task)
    }

    pub fn recurring_get(&self, id: &str) -> Result<crate::recurring::RecurringTask, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.query_row(
            "SELECT id, name, prompt, schedule_json, project_id, worktree_path, agent, account_id, mode, fresh_session, session_id, notify, enabled, skip_next_at, anchor_at, created_at, updated_at
             FROM recurring_tasks WHERE id = ?1",
            params![id],
            map_recurring_task_row,
        )
        .optional()?
        .ok_or(StoreError::RecurringTaskNotFound)
    }

    pub fn recurring_list(&self) -> Result<Vec<crate::recurring::RecurringTask>, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, name, prompt, schedule_json, project_id, worktree_path, agent, account_id, mode, fresh_session, session_id, notify, enabled, skip_next_at, anchor_at, created_at, updated_at
             FROM recurring_tasks ORDER BY created_at ASC, rowid ASC",
        )?;
        let rows = stmt.query_map([], map_recurring_task_row)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn recurring_update(
        &self,
        params: &crate::recurring::RecurringUpdateParams,
        now: i64,
    ) -> Result<crate::recurring::RecurringTask, StoreError> {
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        let existing: crate::recurring::RecurringTask = tx
            .query_row(
                "SELECT id, name, prompt, schedule_json, project_id, worktree_path, agent, account_id, mode, fresh_session, session_id, notify, enabled, skip_next_at, anchor_at, created_at, updated_at
                 FROM recurring_tasks WHERE id = ?1",
                params![&params.id],
                map_recurring_task_row,
            )
            .optional()?
            .ok_or(StoreError::RecurringTaskNotFound)?;

        let name = params
            .name
            .as_deref()
            .map(str::trim)
            .unwrap_or(&existing.name)
            .to_string();
        let prompt = params
            .prompt
            .as_deref()
            .map(str::trim)
            .unwrap_or(&existing.prompt)
            .to_string();
        let schedule_changed = params
            .schedule
            .as_ref()
            .is_some_and(|s| s != &existing.schedule);
        let schedule = params
            .schedule
            .clone()
            .unwrap_or_else(|| existing.schedule.clone());
        let sched_json = serde_json::to_string(&schedule)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        let project_id = params
            .project_id
            .clone()
            .unwrap_or_else(|| existing.project_id.clone());
        let worktree_path = match &params.worktree_path {
            Some(v) => v.clone(),
            None => existing.worktree_path.clone(),
        };
        let agent = params.agent.unwrap_or(existing.agent);
        let account_id = match &params.account_id {
            Some(v) => v.clone(),
            None => existing.account_id.clone(),
        };
        let mode = params.mode.unwrap_or(existing.mode);
        let fresh_session = params.fresh_session.unwrap_or(existing.fresh_session);
        let session_id = match &params.session_id {
            Some(v) => v.clone(),
            None => existing.session_id.clone(),
        };
        let notify = params.notify.unwrap_or(existing.notify);
        let enabled = params.enabled.unwrap_or(existing.enabled);

        if enabled && !existing.enabled {
            let active: i64 = tx.query_row(
                "SELECT COUNT(*) FROM recurring_tasks WHERE enabled = 1",
                [],
                |r| r.get(0),
            )?;
            if active as usize >= crate::recurring::MAX_RECURRING_TASKS {
                return Err(StoreError::RecurringCapReached);
            }
        }

        let skip_next_at = if schedule_changed || !enabled {
            None
        } else {
            existing.skip_next_at
        };
        let anchor_at = if schedule_changed || (enabled && !existing.enabled) {
            now
        } else {
            existing.anchor_at
        };

        tx.execute(
            "UPDATE recurring_tasks
             SET name = ?2, prompt = ?3, schedule_json = ?4, project_id = ?5, worktree_path = ?6,
                 agent = ?7, account_id = ?8, mode = ?9, fresh_session = ?10, session_id = ?11,
                 notify = ?12, enabled = ?13, skip_next_at = ?14, anchor_at = ?15, updated_at = ?16
             WHERE id = ?1",
            params![
                &params.id,
                name,
                prompt,
                sched_json,
                project_id,
                worktree_path,
                agent.as_str(),
                account_id,
                mode_as_str(mode),
                i64::from(fresh_session),
                session_id,
                i64::from(notify),
                i64::from(enabled),
                skip_next_at,
                anchor_at,
                now,
            ],
        )?;
        let updated = tx.query_row(
            "SELECT id, name, prompt, schedule_json, project_id, worktree_path, agent, account_id, mode, fresh_session, session_id, notify, enabled, skip_next_at, anchor_at, created_at, updated_at
             FROM recurring_tasks WHERE id = ?1",
            params![&params.id],
            map_recurring_task_row,
        )?;
        tx.commit()?;
        Ok(updated)
    }

    pub fn recurring_set_enabled(
        &self,
        id: &str,
        enabled: bool,
        now: i64,
    ) -> Result<crate::recurring::RecurringTask, StoreError> {
        self.recurring_update(
            &crate::recurring::RecurringUpdateParams {
                id: id.to_string(),
                name: None,
                prompt: None,
                schedule: None,
                project_id: None,
                worktree_path: None,
                agent: None,
                account_id: None,
                mode: None,
                fresh_session: None,
                session_id: None,
                notify: None,
                enabled: Some(enabled),
            },
            now,
        )
    }

    pub fn recurring_set_skip_next(
        &self,
        id: &str,
        skip_next_at: Option<i64>,
        now: i64,
    ) -> Result<crate::recurring::RecurringTask, StoreError> {
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        let changed = tx.execute(
            "UPDATE recurring_tasks SET skip_next_at = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, skip_next_at, now],
        )?;
        if changed == 0 {
            return Err(StoreError::RecurringTaskNotFound);
        }
        let task = tx.query_row(
            "SELECT id, name, prompt, schedule_json, project_id, worktree_path, agent, account_id, mode, fresh_session, session_id, notify, enabled, skip_next_at, anchor_at, created_at, updated_at
             FROM recurring_tasks WHERE id = ?1",
            params![id],
            map_recurring_task_row,
        )?;
        tx.commit()?;
        Ok(task)
    }

    pub fn recurring_delete(&self, id: &str) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let deleted = conn.execute("DELETE FROM recurring_tasks WHERE id = ?1", params![id])?;
        if deleted == 0 {
            return Err(StoreError::RecurringTaskNotFound);
        }
        Ok(())
    }

    pub fn recurring_list_runs(
        &self,
        task_id: &str,
        limit: usize,
    ) -> Result<Vec<crate::recurring::RecurringRun>, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, task_id, due_at, state, reason, session_id, summary, started_at, finished_at
             FROM recurring_runs
             WHERE task_id = ?1
             ORDER BY due_at DESC, rowid DESC
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![task_id, limit as i64], map_recurring_run_row)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn recurring_list_runs_range(
        &self,
        from: i64,
        to: i64,
    ) -> Result<Vec<crate::recurring::RecurringRun>, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, task_id, due_at, state, reason, session_id, summary, started_at, finished_at
             FROM recurring_runs
             WHERE due_at >= ?1 AND due_at < ?2
             ORDER BY due_at ASC, rowid ASC",
        )?;
        let rows = stmt.query_map(params![from, to], map_recurring_run_row)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn recurring_latest_scheduled_due_at(
        &self,
        task_id: &str,
    ) -> Result<Option<i64>, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        Ok(conn.query_row(
            "SELECT MAX(due_at) FROM recurring_runs WHERE task_id = ?1 AND is_manual = 0",
            params![task_id],
            |r| r.get(0),
        )?)
    }

    pub fn recurring_has_running_run(&self, task_id: &str) -> Result<bool, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM recurring_runs WHERE task_id = ?1 AND state = 'running'",
            params![task_id],
            |r| r.get(0),
        )?;
        Ok(count > 0)
    }

    pub fn recurring_count_running_runs(&self) -> Result<usize, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM recurring_runs WHERE state = 'running'",
            [],
            |r| r.get(0),
        )?;
        Ok(count.max(0) as usize)
    }

    pub fn recurring_run_exists(&self, task_id: &str, due_at: i64) -> Result<bool, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let exists: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM recurring_runs WHERE task_id = ?1 AND due_at = ?2",
                params![task_id, due_at],
                |r| r.get(0),
            )
            .optional()?;
        Ok(exists.is_some())
    }

    pub fn recurring_next_run_id(&self) -> Result<String, StoreError> {
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        unique_id(&tx, "recurring_runs")
    }

    #[allow(clippy::too_many_arguments)]
    pub fn recurring_insert_run(
        &self,
        id: &str,
        task_id: &str,
        due_at: i64,
        state: crate::recurring::RunState,
        reason: Option<&str>,
        session_id: Option<&str>,
        summary: Option<&str>,
        started_at: Option<i64>,
        finished_at: Option<i64>,
        is_manual: bool,
    ) -> Result<bool, StoreError> {
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        let inserted = tx.execute(
            "INSERT OR IGNORE INTO recurring_runs (id, task_id, due_at, state, reason, session_id, summary, started_at, finished_at, is_manual)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                id,
                task_id,
                due_at,
                state.as_str(),
                reason,
                session_id,
                summary,
                started_at,
                finished_at,
                i64::from(is_manual),
            ],
        )?;
        if inserted > 0 {
            tx.execute(
                "DELETE FROM recurring_runs
                 WHERE task_id = ?1
                   AND id NOT IN (
                       SELECT id FROM recurring_runs
                       WHERE task_id = ?1
                       ORDER BY due_at DESC, rowid DESC
                       LIMIT ?2
                   )",
                params![task_id, crate::recurring::MAX_RUNS_PER_TASK as i64],
            )?;
        }
        tx.commit()?;
        Ok(inserted > 0)
    }

    pub fn recurring_update_run_session(
        &self,
        run_id: &str,
        session_id: &str,
    ) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.execute(
            "UPDATE recurring_runs SET session_id = ?2 WHERE id = ?1",
            params![run_id, session_id],
        )?;
        Ok(())
    }

    pub fn recurring_finish_run(
        &self,
        run_id: &str,
        state: crate::recurring::RunState,
        reason: Option<&str>,
        summary: Option<&str>,
        finished_at: i64,
    ) -> Result<bool, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let changed = conn.execute(
            "UPDATE recurring_runs
             SET state = ?2, reason = ?3, summary = ?4, finished_at = ?5
             WHERE id = ?1 AND state = 'running'",
            params![run_id, state.as_str(), reason, summary, finished_at],
        )?;
        Ok(changed > 0)
    }

    pub fn recurring_fail_stale_running(
        &self,
        finished_at: i64,
        reason: &str,
    ) -> Result<usize, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        Ok(conn.execute(
            "UPDATE recurring_runs
             SET state = 'failed', reason = ?1, finished_at = ?2
             WHERE state = 'running'",
            params![reason, finished_at],
        )?)
    }

    pub fn recurring_count_all_runs(&self) -> Result<usize, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM recurring_runs", [], |r| r.get(0))?;
        Ok(count.max(0) as usize)
    }

    pub fn ssh_hosts_list(&self) -> Result<Vec<StoredSshHost>, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, name, source, alias, hostname, user, port, pre_connect, config_error, tunnels_json, created_at, updated_at
             FROM ssh_hosts
             ORDER BY CASE source WHEN 'config' THEN 0 ELSE 1 END, created_at ASC, name ASC",
        )?;
        let rows = stmt.query_map([], map_ssh_host_row)?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    pub fn ssh_host_get(&self, id: &str) -> Result<StoredSshHost, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.query_row(
            "SELECT id, name, source, alias, hostname, user, port, pre_connect, config_error, tunnels_json, created_at, updated_at
             FROM ssh_hosts WHERE id = ?1",
            params![id],
            map_ssh_host_row,
        )
        .optional()?
        .ok_or(StoreError::SshHostNotFound)
    }

    pub fn ssh_host_find(&self, host_or_id: &str) -> Result<StoredSshHost, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.query_row(
            "SELECT id, name, source, alias, hostname, user, port, pre_connect, config_error, tunnels_json, created_at, updated_at
             FROM ssh_hosts
             WHERE id = ?1 OR alias = ?1 OR name = ?1
             ORDER BY CASE WHEN id = ?1 THEN 0 WHEN alias = ?1 THEN 1 ELSE 2 END
             LIMIT 1",
            params![host_or_id],
            map_ssh_host_row,
        )
        .optional()?
        .ok_or(StoreError::SshHostNotFound)
    }

    pub fn ssh_host_add_manual(
        &self,
        name: Option<&str>,
        hostname: &str,
        user: &str,
        port: u16,
        pre_connect: Option<&str>,
    ) -> Result<StoredSshHost, StoreError> {
        let hostname = hostname.trim();
        let user = user.trim();
        validate_ssh_host_fields(hostname, user, port)?;
        let display_name = name
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format_manual_label(user, hostname, port));
        let pre_connect = pre_connect
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let now = now_unix_secs();

        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        let id = unique_id(&tx, "ssh_hosts")?;
        tx.execute(
            "INSERT INTO ssh_hosts (id, name, source, alias, hostname, user, port, pre_connect, config_error, tunnels_json, created_at, updated_at)
             VALUES (?1, ?2, 'manual', NULL, ?3, ?4, ?5, ?6, NULL, '[]', ?7, ?7)",
            params![&id, &display_name, hostname, user, i64::from(port), &pre_connect, now],
        )?;
        let row = tx.query_row(
            "SELECT id, name, source, alias, hostname, user, port, pre_connect, config_error, tunnels_json, created_at, updated_at
             FROM ssh_hosts WHERE id = ?1",
            params![&id],
            map_ssh_host_row,
        )?;
        tx.commit()?;
        Ok(row)
    }

    pub fn ssh_host_update(
        &self,
        params: &pas_core::protocol::SshHostUpdateParams,
    ) -> Result<StoredSshHost, StoreError> {
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;
        let existing = tx
            .query_row(
                "SELECT id, name, source, alias, hostname, user, port, pre_connect, config_error, tunnels_json, created_at, updated_at
                 FROM ssh_hosts WHERE id = ?1",
                params![&params.id],
                map_ssh_host_row,
            )
            .optional()?
            .ok_or(StoreError::SshHostNotFound)?;

        let mut name = existing.name.clone();
        if let Some(ref next_name) = params.name {
            let trimmed = next_name.trim();
            if trimmed.is_empty() {
                return Err(StoreError::EmptyName { kind: "host" });
            }
            name = trimmed.to_string();
        }

        let (hostname, user, port) = if existing.source == pas_core::protocol::SshHostSource::Manual
        {
            let next_host = params
                .hostname
                .as_deref()
                .map(str::trim)
                .unwrap_or(&existing.hostname)
                .to_string();
            let next_user = params
                .user
                .as_deref()
                .map(str::trim)
                .unwrap_or(&existing.user)
                .to_string();
            let next_port = params.port.unwrap_or(existing.port);
            validate_ssh_host_fields(&next_host, &next_user, next_port)?;
            (next_host, next_user, next_port)
        } else {
            (existing.hostname, existing.user, existing.port)
        };

        let pre_connect = match &params.pre_connect {
            Some(Some(cmd)) => {
                let t = cmd.trim();
                if t.is_empty() {
                    None
                } else {
                    Some(t.to_string())
                }
            }
            Some(None) => None,
            None => existing.pre_connect,
        };

        let now = now_unix_secs();
        tx.execute(
            "UPDATE ssh_hosts
             SET name = ?2, hostname = ?3, user = ?4, port = ?5, pre_connect = ?6, updated_at = ?7
             WHERE id = ?1",
            params![
                &params.id,
                &name,
                &hostname,
                &user,
                i64::from(port),
                &pre_connect,
                now
            ],
        )?;
        let row = tx.query_row(
            "SELECT id, name, source, alias, hostname, user, port, pre_connect, config_error, tunnels_json, created_at, updated_at
             FROM ssh_hosts WHERE id = ?1",
            params![&params.id],
            map_ssh_host_row,
        )?;
        tx.commit()?;
        Ok(row)
    }

    pub fn ssh_host_remove(&self, id: &str) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let n = conn.execute("DELETE FROM ssh_hosts WHERE id = ?1", params![id])?;
        if n == 0 {
            return Err(StoreError::SshHostNotFound);
        }
        Ok(())
    }

    pub fn ssh_host_set_tunnels(
        &self,
        host_id: &str,
        tunnels: &[pas_core::protocol::SshTunnelConfig],
    ) -> Result<(), StoreError> {
        let json = serde_json::to_string(tunnels)
            .map_err(|e| StoreError::InvalidSshHost(e.to_string()))?;
        let now = now_unix_secs();
        let conn = self.conn.lock().expect("store lock poisoned");
        let n = conn.execute(
            "UPDATE ssh_hosts SET tunnels_json = ?2, updated_at = ?3 WHERE id = ?1",
            params![host_id, json, now],
        )?;
        if n == 0 {
            return Err(StoreError::SshHostNotFound);
        }
        Ok(())
    }

    pub fn ssh_hosts_sync_config(
        &self,
        entries: &[ConfigHostSyncEntry],
    ) -> Result<Vec<StoredSshHost>, StoreError> {
        let now = now_unix_secs();
        let mut conn = self.conn.lock().expect("store lock poisoned");
        let tx = conn.transaction()?;

        let mut existing_by_alias: std::collections::HashMap<String, String> =
            std::collections::HashMap::new();
        {
            let mut stmt = tx.prepare(
                "SELECT id, alias FROM ssh_hosts WHERE source = 'config' AND alias IS NOT NULL",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            for r in rows {
                let (id, alias) = r?;
                existing_by_alias.insert(alias, id);
            }
        }

        let mut keep_aliases: std::collections::HashSet<String> = std::collections::HashSet::new();
        for entry in entries {
            keep_aliases.insert(entry.alias.clone());
            if let Some(id) = existing_by_alias.get(&entry.alias) {
                tx.execute(
                    "UPDATE ssh_hosts
                     SET hostname = ?2, user = ?3, port = ?4, config_error = ?5, updated_at = ?6
                     WHERE id = ?1 AND source = 'config'",
                    params![
                        id,
                        &entry.hostname,
                        &entry.user,
                        i64::from(entry.port),
                        &entry.config_error,
                        now
                    ],
                )?;
            } else {
                let id = unique_id(&tx, "ssh_hosts")?;
                tx.execute(
                    "INSERT INTO ssh_hosts (id, name, source, alias, hostname, user, port, pre_connect, config_error, tunnels_json, created_at, updated_at)
                     VALUES (?1, ?2, 'config', ?2, ?3, ?4, ?5, NULL, ?6, '[]', ?7, ?7)",
                    params![
                        &id,
                        &entry.alias,
                        &entry.hostname,
                        &entry.user,
                        i64::from(entry.port),
                        &entry.config_error,
                        now
                    ],
                )?;
            }
        }

        for (alias, id) in existing_by_alias {
            if !keep_aliases.contains(&alias) {
                tx.execute(
                    "DELETE FROM ssh_hosts WHERE id = ?1 AND source = 'config'",
                    params![id],
                )?;
            }
        }

        tx.commit()?;
        drop(conn);
        self.ssh_hosts_list()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredSshHost {
    pub id: String,
    pub name: String,
    pub source: pas_core::protocol::SshHostSource,
    pub alias: Option<String>,
    pub hostname: String,
    pub user: String,
    pub port: u16,
    pub pre_connect: Option<String>,
    pub config_error: Option<String>,
    pub tunnels: Vec<pas_core::protocol::SshTunnelConfig>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigHostSyncEntry {
    pub alias: String,
    pub hostname: String,
    pub user: String,
    pub port: u16,
    pub config_error: Option<String>,
}

fn validate_ssh_host_fields(hostname: &str, user: &str, port: u16) -> Result<(), StoreError> {
    if hostname.is_empty()
        || hostname
            .chars()
            .any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(StoreError::InvalidSshHost(
            "El hostname no puede estar vacío ni tener espacios.".into(),
        ));
    }
    if user.chars().any(|c| c.is_control() || c.is_whitespace()) || user.starts_with('-') {
        return Err(StoreError::InvalidSshHost(
            "El usuario no es válido.".into(),
        ));
    }
    if port == 0 {
        return Err(StoreError::InvalidSshHost(
            "El puerto tiene que estar entre 1 y 65535.".into(),
        ));
    }
    Ok(())
}

fn format_manual_label(user: &str, hostname: &str, port: u16) -> String {
    let base = if user.is_empty() {
        hostname.to_string()
    } else {
        format!("{user}@{hostname}")
    };
    if port == 22 {
        base
    } else {
        format!("{base}:{port}")
    }
}

fn map_ssh_host_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StoredSshHost> {
    let source_str: String = row.get(2)?;
    let source = pas_core::protocol::SshHostSource::parse(&source_str).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            2,
            rusqlite::types::Type::Text,
            format!("source inválido en ssh_hosts: {source_str}").into(),
        )
    })?;
    let port_i64: i64 = row.get(6)?;
    let tunnels_json: String = row.get(9)?;
    let tunnels: Vec<pas_core::protocol::SshTunnelConfig> =
        serde_json::from_str(&tunnels_json).unwrap_or_default();
    Ok(StoredSshHost {
        id: row.get(0)?,
        name: row.get(1)?,
        source,
        alias: row.get(3)?,
        hostname: row.get(4)?,
        user: row.get(5)?,
        port: u16::try_from(port_i64).unwrap_or(22),
        pre_connect: row.get(7)?,
        config_error: row.get(8)?,
        tunnels,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AdoptionRecord {
    pub caller_key: String,
    pub operation_id: String,
    pub agent: AgentKind,
    pub account_id: Option<String>,
    pub conversation_id: String,
    pub session_id: String,
    pub existing: bool,
    pub created_at: i64,
}

impl Store {
    pub fn adoption_ledger_get(
        &self,
        caller_key: &str,
        operation_id: &str,
    ) -> Result<Option<AdoptionRecord>, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        conn.query_row(
            "SELECT caller_key, operation_id, agent, account_id, conversation_id, session_id, existing, created_at
             FROM adoption_ledger
             WHERE caller_key = ?1 AND operation_id = ?2",
            params![caller_key, operation_id],
            |row| {
                let agent_str: String = row.get(2)?;
                let agent = AgentKind::parse(&agent_str).ok_or_else(|| {
                    rusqlite::Error::FromSqlConversionFailure(
                        2,
                        rusqlite::types::Type::Text,
                        format!("agente inválido en adoption_ledger: {agent_str}").into(),
                    )
                })?;
                let acc_raw: String = row.get(3)?;
                let account_id = if acc_raw.is_empty() { None } else { Some(acc_raw) };
                let existing_i64: i64 = row.get(6)?;
                Ok(AdoptionRecord {
                    caller_key: row.get(0)?,
                    operation_id: row.get(1)?,
                    agent,
                    account_id,
                    conversation_id: row.get(4)?,
                    session_id: row.get(5)?,
                    existing: existing_i64 != 0,
                    created_at: row.get(7)?,
                })
            },
        )
        .optional()
        .map_err(StoreError::from)
    }

    pub fn adoption_ledger_put(&self, record: &AdoptionRecord) -> Result<bool, StoreError> {
        let conn = self.conn.lock().expect("store lock poisoned");
        let account_id = record.account_id.as_deref().unwrap_or("");
        let changed = conn.execute(
            "INSERT OR IGNORE INTO adoption_ledger
             (caller_key, operation_id, agent, account_id, conversation_id, session_id, existing, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                &record.caller_key,
                &record.operation_id,
                record.agent.as_str(),
                account_id,
                &record.conversation_id,
                &record.session_id,
                i64::from(record.existing),
                record.created_at,
            ],
        )?;
        Ok(changed > 0)
    }
}

#[cfg(test)]
mod chat_prefs_tests {
    use super::*;

    #[test]
    fn chat_prefs_roundtrip_reassign_and_delete() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(store.chat_prefs_get("s1").unwrap(), None);

        store.chat_prefs_set_mode("s1", "plan").unwrap();
        store.chat_prefs_set_model("s1", "model", "sonnet").unwrap();
        store.chat_prefs_set_effort("s1", "low").unwrap();
        assert_eq!(
            store.chat_prefs_get("s1").unwrap(),
            Some(ChatSessionPrefs {
                mode_id: Some("plan".into()),
                model_config_id: Some("model".into()),
                model_value: Some("sonnet".into()),
                effort_value: Some("low".into()),
            })
        );

        store.chat_prefs_reassign("s1", "s2").unwrap();
        assert_eq!(store.chat_prefs_get("s1").unwrap(), None);
        assert_eq!(
            store.chat_prefs_get("s2").unwrap(),
            Some(ChatSessionPrefs {
                mode_id: Some("plan".into()),
                model_config_id: Some("model".into()),
                model_value: Some("sonnet".into()),
                effort_value: Some("low".into()),
            })
        );

        store.chat_prefs_delete("s2").unwrap();
        assert_eq!(store.chat_prefs_get("s2").unwrap(), None);
    }
}
