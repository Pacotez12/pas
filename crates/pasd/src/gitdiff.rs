use std::fs;
use std::path::Path;
use std::process::Command;

use pas_core::protocol::{DiffFile, DiffFileStatus, DiffResult};

const EMPTY_TREE_OID: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GitDiffError {
    NotGit(String),
    GitFailed(String),
}

impl std::fmt::Display for GitDiffError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotGit(msg) | Self::GitFailed(msg) => f.write_str(msg),
        }
    }
}

impl std::error::Error for GitDiffError {}

fn run_git(cwd: &Path, args: &[&str]) -> Result<std::process::Output, GitDiffError> {
    Command::new("git")
        .current_dir(cwd)
        .args(args)
        .output()
        .map_err(|e| GitDiffError::GitFailed(format!("No pude ejecutar git: {e}")))
}

pub fn repo_root(cwd: &Path) -> Result<String, GitDiffError> {
    if !cwd.exists() {
        return Err(GitDiffError::NotGit(
            "Cambios necesita git en esta carpeta.".into(),
        ));
    }
    let out = run_git(cwd, &["rev-parse", "--show-toplevel"])?;
    if !out.status.success() {
        return Err(GitDiffError::NotGit(
            "Cambios necesita git en esta carpeta.".into(),
        ));
    }
    let top = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if top.is_empty() {
        return Err(GitDiffError::NotGit(
            "Cambios necesita git en esta carpeta.".into(),
        ));
    }
    Ok(top)
}

pub fn diff_uncommitted(cwd: &Path) -> Result<DiffResult, GitDiffError> {
    let root = repo_root(cwd)?;
    let root_path = Path::new(&root);

    let has_head = run_git(root_path, &["rev-parse", "--verify", "HEAD"])
        .map(|o| o.status.success())
        .unwrap_or(false);
    let base_ref = if has_head { "HEAD" } else { EMPTY_TREE_OID };

    let diff_out = run_git(
        root_path,
        &["-c", "core.quotePath=false", "diff", "-M", base_ref],
    )?;
    if !diff_out.status.success() {
        let stderr = String::from_utf8_lossy(&diff_out.stderr);
        return Err(GitDiffError::GitFailed(format!(
            "git diff falló: {}",
            stderr.trim()
        )));
    }
    let raw_diff = String::from_utf8_lossy(&diff_out.stdout);
    let mut files = parse_unified_files(&raw_diff);

    let untracked_out = run_git(
        root_path,
        &[
            "-c",
            "core.quotePath=false",
            "ls-files",
            "--others",
            "--exclude-standard",
            "-z",
        ],
    )?;
    if untracked_out.status.success() {
        for raw_rel in untracked_out.stdout.split(|&b| b == 0) {
            if raw_rel.is_empty() {
                continue;
            }
            let rel = String::from_utf8_lossy(raw_rel).to_string();
            if files.iter().any(|f| f.path == rel) {
                continue;
            }
            if let Some(df) = build_untracked_diff_file(root_path, &rel) {
                files.push(df);
            }
        }
    }

    Ok(DiffResult {
        repo_root: root,
        files,
    })
}

pub fn diff_trees(
    cwd: &Path,
    tree_before: &str,
    tree_after: &str,
) -> Result<DiffResult, GitDiffError> {
    let root = repo_root(cwd)?;
    let root_path = Path::new(&root);
    let diff_out = run_git(
        root_path,
        &[
            "-c",
            "core.quotePath=false",
            "diff",
            "-M",
            tree_before,
            tree_after,
        ],
    )?;
    if !diff_out.status.success() {
        let stderr = String::from_utf8_lossy(&diff_out.stderr);
        return Err(GitDiffError::GitFailed(format!(
            "git diff falló: {}",
            stderr.trim()
        )));
    }
    let raw_diff = String::from_utf8_lossy(&diff_out.stdout);
    let files = parse_unified_files(&raw_diff);
    Ok(DiffResult {
        repo_root: root,
        files,
    })
}

fn is_binary_bytes(bytes: &[u8]) -> bool {
    let sample = &bytes[..bytes.len().min(8192)];
    sample.contains(&0)
}

fn build_untracked_diff_file(root: &Path, rel: &str) -> Option<DiffFile> {
    let full = root.join(rel);
    let bytes = fs::read(&full).ok()?;
    if is_binary_bytes(&bytes) {
        return Some(DiffFile {
            path: rel.to_string(),
            old_path: None,
            status: DiffFileStatus::Binary,
            unified: String::new(),
            lines: 0,
        });
    }
    let text = String::from_utf8_lossy(&bytes);
    if text.is_empty() {
        let unified = format!(
            "diff --git a/{rel} b/{rel}\nnew file mode 100644\n--- /dev/null\n+++ b/{rel}\n"
        );
        return Some(DiffFile {
            path: rel.to_string(),
            old_path: None,
            status: DiffFileStatus::Added,
            lines: unified.lines().count() as u32,
            unified,
        });
    }

    let ends_with_nl = text.ends_with('\n');
    let body_lines: Vec<&str> = if ends_with_nl {
        text[..text.len() - 1].split('\n').collect()
    } else {
        text.split('\n').collect()
    };
    let count = body_lines.len();
    let mut unified = format!(
        "diff --git a/{rel} b/{rel}\nnew file mode 100644\n--- /dev/null\n+++ b/{rel}\n@@ -0,0 +1,{count} @@\n"
    );
    for line in &body_lines {
        unified.push('+');
        unified.push_str(line);
        unified.push('\n');
    }
    if !ends_with_nl {
        unified.push_str("\\ No newline at end of file\n");
    }
    Some(DiffFile {
        path: rel.to_string(),
        old_path: None,
        status: DiffFileStatus::Added,
        lines: count as u32,
        unified,
    })
}

fn split_diff_blocks(raw: &str) -> Vec<&str> {
    let mut starts = Vec::new();
    let mut offset = 0;
    for line in raw.split_inclusive('\n') {
        if line.starts_with("diff --git ") {
            starts.push(offset);
        }
        offset += line.len();
    }
    if starts.is_empty() {
        return Vec::new();
    }
    let mut blocks = Vec::with_capacity(starts.len());
    for i in 0..starts.len() {
        let start = starts[i];
        let end = starts.get(i + 1).copied().unwrap_or(raw.len());
        blocks.push(&raw[start..end]);
    }
    blocks
}

fn strip_ab_prefix(p: &str) -> String {
    let trimmed = p.trim();
    let unquoted = if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2 {
        &trimmed[1..trimmed.len() - 1]
    } else {
        trimmed
    };
    if let Some(rest) = unquoted.strip_prefix("a/") {
        rest.to_string()
    } else if let Some(rest) = unquoted.strip_prefix("b/") {
        rest.to_string()
    } else {
        unquoted.to_string()
    }
}

fn parse_header_fallback(header_line: &str) -> (String, String) {
    let rest = header_line
        .strip_prefix("diff --git ")
        .unwrap_or(header_line);
    if let Some(idx) = rest.find(" b/") {
        let a_part = &rest[..idx];
        let b_part = &rest[idx + 1..];
        return (strip_ab_prefix(a_part), strip_ab_prefix(b_part));
    }
    let parts: Vec<&str> = rest.splitn(2, ' ').collect();
    if parts.len() == 2 {
        (strip_ab_prefix(parts[0]), strip_ab_prefix(parts[1]))
    } else {
        (strip_ab_prefix(rest), strip_ab_prefix(rest))
    }
}

pub fn parse_unified_files(raw: &str) -> Vec<DiffFile> {
    let mut out = Vec::new();
    for block in split_diff_blocks(raw) {
        let mut is_new = false;
        let mut is_deleted = false;
        let mut is_binary = false;
        let mut rename_from: Option<String> = None;
        let mut rename_to: Option<String> = None;
        let mut minus_path: Option<String> = None;
        let mut plus_path: Option<String> = None;
        let mut header_line = "";
        let mut hunk_lines: u32 = 0;

        for (idx, line) in block.lines().enumerate() {
            if idx == 0 {
                header_line = line;
                continue;
            }
            if line.starts_with("new file mode ") {
                is_new = true;
            } else if line.starts_with("deleted file mode ") {
                is_deleted = true;
            } else if let Some(rest) = line.strip_prefix("rename from ") {
                rename_from = Some(rest.to_string());
            } else if let Some(rest) = line.strip_prefix("rename to ") {
                rename_to = Some(rest.to_string());
            } else if line.starts_with("Binary files ") || line == "GIT binary patch" {
                is_binary = true;
            } else if let Some(rest) = line.strip_prefix("--- ") {
                if rest != "/dev/null" {
                    minus_path = Some(strip_ab_prefix(rest));
                }
            } else if let Some(rest) = line.strip_prefix("+++ ") {
                if rest != "/dev/null" {
                    plus_path = Some(strip_ab_prefix(rest));
                }
            } else if line.starts_with("@@ ")
                || line.starts_with('+')
                || line.starts_with('-')
                || line.starts_with(' ')
            {
                hunk_lines += 1;
            }
        }

        let (hdr_a, hdr_b) = parse_header_fallback(header_line);
        let (status, path, old_path) = if is_binary {
            let p = plus_path.or(rename_to).or(minus_path).unwrap_or(hdr_b);
            (DiffFileStatus::Binary, p, rename_from)
        } else if let (Some(from), Some(to)) = (rename_from.clone(), rename_to.clone()) {
            (DiffFileStatus::Renamed, to, Some(from))
        } else if is_new {
            (DiffFileStatus::Added, plus_path.unwrap_or(hdr_b), None)
        } else if is_deleted {
            (DiffFileStatus::Deleted, minus_path.unwrap_or(hdr_a), None)
        } else {
            (
                DiffFileStatus::Modified,
                plus_path.or(minus_path).unwrap_or(hdr_b),
                None,
            )
        };

        out.push(DiffFile {
            path,
            old_path,
            status,
            unified: if is_binary {
                String::new()
            } else {
                block.to_string()
            },
            lines: if is_binary { 0 } else { hunk_lines },
        });
    }
    out
}
