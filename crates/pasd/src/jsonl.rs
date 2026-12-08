use std::fs::{self, File};
use std::io::{self, BufRead, Write};
use std::path::Path;

pub const MAX_JSONL_LINE_BYTES: usize = 10 * 1024 * 1024;

/// Reads lines from `reader`, skipping any line exceeding `MAX_JSONL_LINE_BYTES` (10 MiB)
/// with a single warning log so oversized transcript lines never OOM `pasd`.
/// Returns the number of skipped oversized lines.
pub fn read_lines_bounded<R: BufRead>(
    mut reader: R,
    mut on_line: impl FnMut(&str),
) -> io::Result<usize> {
    let mut skipped = 0usize;
    let mut buf = Vec::new();
    let mut oversized = false;
    let mut oversized_bytes = 0usize;

    loop {
        let avail = reader.fill_buf()?;
        if avail.is_empty() {
            if oversized {
                tracing::warn!(
                    bytes = oversized_bytes,
                    "línea de transcript supera 10 MiB, salteada"
                );
                skipped += 1;
            } else if !buf.is_empty() {
                if buf.last() == Some(&b'\r') {
                    buf.pop();
                }
                let line = String::from_utf8_lossy(&buf);
                on_line(&line);
            }
            break;
        }

        if let Some(nl) = avail.iter().position(|&b| b == b'\n') {
            let chunk = &avail[..nl];
            if oversized {
                oversized_bytes = oversized_bytes.saturating_add(chunk.len());
                tracing::warn!(
                    bytes = oversized_bytes,
                    "línea de transcript supera 10 MiB, salteada"
                );
                skipped += 1;
                oversized = false;
                oversized_bytes = 0;
            } else if buf.len().saturating_add(chunk.len()) > MAX_JSONL_LINE_BYTES {
                let total = buf.len().saturating_add(chunk.len());
                tracing::warn!(bytes = total, "línea de transcript supera 10 MiB, salteada");
                skipped += 1;
                buf.clear();
            } else {
                buf.extend_from_slice(chunk);
                if buf.last() == Some(&b'\r') {
                    buf.pop();
                }
                let line = String::from_utf8_lossy(&buf);
                on_line(&line);
                buf.clear();
            }
            reader.consume(nl + 1);
        } else {
            let len = avail.len();
            if oversized {
                oversized_bytes = oversized_bytes.saturating_add(len);
            } else if buf.len().saturating_add(len) > MAX_JSONL_LINE_BYTES {
                oversized_bytes = buf.len().saturating_add(len);
                oversized = true;
                buf.clear();
            } else {
                buf.extend_from_slice(avail);
            }
            reader.consume(len);
        }
    }

    Ok(skipped)
}

/// Writes `bytes` atomically: temp file in the same directory -> `fsync` -> `rename`.
pub fn atomic_write_file(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!(
        "{}.tmp.{}",
        path.extension().and_then(|e| e.to_str()).unwrap_or("dat"),
        std::process::id()
    ));
    let mut file = File::create(&tmp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    fs::rename(&tmp, path)?;
    Ok(())
}
