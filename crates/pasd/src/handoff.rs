use std::io::{self, Read, Write};

pub fn copy_transcript(mut source: impl Read, mut destination: impl Write) -> io::Result<u64> {
    io::copy(&mut source, &mut destination)
}

pub fn summary(
    title: &str,
    agent: &str,
    cwd: &str,
    prompt: &str,
    reply: &str,
    files: &[String],
    request: &str,
) -> String {
    let reply: String = reply.chars().take(600).collect();
    format!(
        "Vengo de otra sesión (\"{title}\", {agent}) en {cwd}.\nÚltimo pedido: {prompt}\nÚltima respuesta: {reply}\nArchivos cambiados: {}\nPedido nuevo: {request}",
        files.join(", ")
    )
}
pub fn copy_to_handoff(
    source: &std::path::Path,
    dir: &std::path::Path,
    id: &str,
) -> io::Result<std::path::PathBuf> {
    use std::fs::{self, File, OpenOptions};
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    if id.is_empty()
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid handoff id",
        ));
    }
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)?;
    let mut input = File::open(source)?;
    let path = dir.join(format!("{id}.jsonl"));
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&path)?;
    if let Err(error) = copy_transcript(&mut input, &mut output) {
        drop(output);
        let _ = fs::remove_file(&path);
        return Err(error);
    }
    Ok(path)
}
pub fn prune_handoffs(dir: &std::path::Path, now: std::time::SystemTime) -> io::Result<()> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    for entry in entries {
        let entry = entry?;
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("jsonl") {
            continue;
        }
        let metadata = std::fs::symlink_metadata(&path)?;
        if metadata.is_file()
            && now
                .duration_since(metadata.modified()?)
                .is_ok_and(|age| age >= std::time::Duration::from_secs(7 * 86400))
        {
            std::fs::remove_file(path)?;
        }
    }
    Ok(())
}
pub fn validate_target(
    state: Option<&pas_core::protocol::SessionState>,
) -> Result<(), &'static str> {
    use pas_core::protocol::SessionState;
    match state {
        Some(SessionState::Idle) => Ok(()),
        Some(SessionState::Starting | SessionState::Running | SessionState::Waiting) => {
            Err("Esa sesión empezó a trabajar. Elegí otra o esperá.")
        }
        Some(SessionState::Exited { .. } | SessionState::Interrupted) | None => {
            Err("Esa sesión ya no está abierta. Elegí otra.")
        }
    }
}
