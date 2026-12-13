use std::fs;
use std::path::{Path, PathBuf};

use pas_core::protocol::{ERR_INVALID_PARAMS, RpcError};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteDirEntry {
    pub name: String,
    pub path: String,
    pub is_git: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteDirListResult {
    pub home: String,
    pub path: String,
    pub parent: Option<String>,
    pub dirs: Vec<RemoteDirEntry>,
}

fn rpc_err(message: impl Into<String>) -> RpcError {
    RpcError {
        code: ERR_INVALID_PARAMS,
        message: message.into(),
    }
}

pub fn list_home_dirs(
    home_dir: Option<&Path>,
    requested: Option<&str>,
) -> Result<RemoteDirListResult, RpcError> {
    let home = home_dir
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
        })
        .ok_or_else(|| rpc_err("No encontré HOME para listar carpetas del servidor."))?;
    let canon_home = fs::canonicalize(&home).map_err(|_| {
        rpc_err("No pude abrir tu carpeta personal en el servidor. Revisá los permisos.")
    })?;

    let raw = requested.map(str::trim).unwrap_or("");
    let candidate = if raw.is_empty() || raw == "~" {
        canon_home.clone()
    } else if let Some(rest) = raw.strip_prefix("~/") {
        canon_home.join(rest)
    } else {
        let p = PathBuf::from(raw);
        if !p.is_absolute() {
            return Err(rpc_err(
                "La ruta tiene que ser absoluta o empezar con ~ dentro de tu carpeta personal.",
            ));
        }
        p
    };

    let canon_target = fs::canonicalize(&candidate).map_err(|_| {
        rpc_err("No encontré esa carpeta en el servidor. Revisá la ruta y volvé a intentar.")
    })?;
    if !canon_target.starts_with(&canon_home) {
        return Err(rpc_err(
            "Solo podés navegar carpetas dentro de tu carpeta personal.",
        ));
    }
    if !canon_target.is_dir() {
        return Err(rpc_err("Esa ruta no es una carpeta."));
    }

    let parent = if canon_target == canon_home {
        None
    } else {
        canon_target
            .parent()
            .filter(|p| p.starts_with(&canon_home))
            .map(|p| p.to_string_lossy().into_owned())
    };

    let mut dirs = Vec::new();
    let entries = fs::read_dir(&canon_target).map_err(|err| {
        rpc_err(format!(
            "No pude leer la carpeta {}: {err}.",
            canon_target.display()
        ))
    })?;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let Ok(canon_entry) = fs::canonicalize(entry.path()) else {
            continue;
        };
        if !canon_entry.starts_with(&canon_home) || !canon_entry.is_dir() {
            continue;
        }
        let is_git = canon_entry.join(".git").exists();
        dirs.push(RemoteDirEntry {
            name,
            path: canon_entry.to_string_lossy().into_owned(),
            is_git,
        });
    }
    dirs.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then(a.name.cmp(&b.name))
    });

    Ok(RemoteDirListResult {
        home: canon_home.to_string_lossy().into_owned(),
        path: canon_target.to_string_lossy().into_owned(),
        parent,
        dirs,
    })
}
