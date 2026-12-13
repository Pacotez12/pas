//! Completa el PATH de pasd con el del shell de login del usuario.

const MARK: &str = "__PAS_PATH__";

/// `current` primero y en su orden; al final, lo de `login` que falte. Sin vacíos ni repetidos.
pub fn merge_path(current: &str, login: &str) -> String {
    let mut out: Vec<&str> = Vec::new();
    for dir in current.split(':').chain(login.split(':')) {
        if !dir.is_empty() && !out.contains(&dir) {
            out.push(dir);
        }
    }
    out.join(":")
}

pub fn extract_marked_path(output: &str) -> Option<String> {
    let start = output.find(MARK)? + MARK.len();
    let len = output[start..].find(MARK)?;
    Some(output[start..start + len].to_string())
}

/// Pregunta el PATH al shell de login (máximo 3 s). Si falla, None y pasd sigue con el suyo.
pub fn login_shell_path() -> Option<String> {
    let shell = std::env::var("SHELL").ok().filter(|s| !s.is_empty())?;
    let out = std::process::Command::new("timeout")
        .args([
            "3",
            &shell,
            "-lic",
            &format!("printf '{MARK}%s{MARK}' \"$PATH\""),
        ])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .ok()?;
    extract_marked_path(&String::from_utf8_lossy(&out.stdout))
}
