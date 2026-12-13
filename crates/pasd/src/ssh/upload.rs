use std::ffi::OsString;
use std::fs::{self, OpenOptions};
use std::io::Read;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use pas_core::protocol::SshHostSource;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::open::{LaunchRequest, Launcher};
use crate::store::StoredSshHost;

use super::SshError;
use super::master::{SshRuntimeEnv, build_control_args};

const UPLOAD_CHUNK_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UploadResult {
    pub remote_path: String,
    pub bytes: u64,
}

fn posix_single_quote(s: &str) -> String {
    let escaped = s.replace('\'', "'\\''");
    format!("'{escaped}'")
}

fn remote_dir_expr(remote_dir: &str) -> Result<String, SshError> {
    let dir = remote_dir.trim();
    if dir.chars().any(|c| c == '\0' || c == '\n' || c == '\r') {
        return Err(SshError::Other("La carpeta remota no es válida.".into()));
    }
    if dir.is_empty() || dir == "~" {
        return Ok("\"$HOME\"".to_string());
    }
    if let Some(rest) = dir.strip_prefix("~/") {
        let rest_clean = rest.trim_end_matches('/');
        if rest_clean.is_empty() {
            return Ok("\"$HOME\"".to_string());
        }
        return Ok(format!("\"$HOME\"/{}", posix_single_quote(rest_clean)));
    }
    let clean = dir.trim_end_matches('/');
    let clean = if clean.is_empty() { "/" } else { clean };
    Ok(posix_single_quote(clean))
}

pub fn build_remote_upload_script(
    remote_dir: &str,
    file_name: &str,
) -> Result<(String, String, String, String), SshError> {
    if file_name.is_empty()
        || file_name == "."
        || file_name == ".."
        || file_name.contains('/')
        || file_name
            .chars()
            .any(|c| c == '\0' || c == '\n' || c == '\r')
    {
        return Err(SshError::Other("Nombre de archivo inválido.".into()));
    }
    let dir_expr = remote_dir_expr(remote_dir)?;
    let quoted_name = posix_single_quote(file_name);
    let dest_expr = if dir_expr == "/" {
        format!("/{}", quoted_name)
    } else {
        format!("{dir_expr}/{quoted_name}")
    };
    let part_expr = format!("{dest_expr}.pas-part");
    let display_dest = if remote_dir.trim().is_empty() {
        format!("~/{file_name}")
    } else {
        let base = remote_dir.trim().trim_end_matches('/');
        if base.is_empty() {
            format!("/{file_name}")
        } else {
            format!("{base}/{file_name}")
        }
    };
    let stream_cmd = format!("cat > {part_expr} && wc -c < {part_expr}");
    let mv_cmd = format!("mv -f -- {part_expr} {dest_expr}");
    let rm_cmd = format!("rm -f -- {part_expr}");
    Ok((stream_cmd, mv_cmd, rm_cmd, display_dest))
}

pub async fn upload_file(
    host: &StoredSshHost,
    socket_path: &Path,
    env: &SshRuntimeEnv,
    local_path: &Path,
    remote_dir: &str,
) -> Result<UploadResult, SshError> {
    upload_file_with_chunk_hook(host, socket_path, env, local_path, remote_dir, None).await
}

pub async fn upload_file_with_chunk_hook(
    host: &StoredSshHost,
    socket_path: &Path,
    env: &SshRuntimeEnv,
    local_path: &Path,
    remote_dir: &str,
    mut on_first_chunk: Option<&mut (dyn FnMut() + Send)>,
) -> Result<UploadResult, SshError> {
    let lmeta = fs::symlink_metadata(local_path)
        .map_err(|e| SshError::Other(format!("No pude leer {}: {e}", local_path.display())))?;
    if lmeta.file_type().is_symlink() {
        return Err(SshError::SymlinkRejected);
    }
    if lmeta.is_dir() {
        return Err(SshError::DirectoryRejected);
    }
    if !lmeta.is_file() {
        return Err(SshError::Other(
            "Solo se pueden subir archivos regulares en esta etapa.".into(),
        ));
    }

    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(local_path)
        .map_err(|e| SshError::Other(format!("No pude abrir {}: {e}", local_path.display())))?;
    let initial_meta = file
        .metadata()
        .map_err(|e| SshError::Other(format!("No pude leer metadata de archivo: {e}")))?;
    let initial_len = initial_meta.len();
    let initial_modified = initial_meta.modified().ok();

    let file_name = local_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| SshError::Other("Nombre de archivo inválido.".into()))?;
    let (stream_cmd, mv_cmd, rm_cmd, display_dest) =
        build_remote_upload_script(remote_dir, file_name)?;

    let mut args = build_control_args(host, socket_path, env, &[]);
    args.push(stream_cmd);

    let mut child = Command::new("ssh")
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| SshError::Other(format!("No pude iniciar ssh para subir el archivo: {e}")))?;

    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| SshError::Other("No pude abrir stdin de ssh.".into()))?;

    let mut buf = vec![0u8; UPLOAD_CHUNK_BYTES];
    let mut bytes_sent: u64 = 0;
    let mut read_err: Option<SshError> = None;
    let mut hooked = false;

    loop {
        match file.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if !hooked {
                    hooked = true;
                    if let Some(ref mut cb) = on_first_chunk {
                        cb();
                    }
                }
                if let Err(e) = stdin.write_all(&buf[..n]).await {
                    read_err = Some(SshError::Other(format!(
                        "Error enviando datos por ssh: {e}"
                    )));
                    break;
                }
                bytes_sent += n as u64;
            }
            Err(e) => {
                read_err = Some(SshError::Other(format!("Error leyendo archivo local: {e}")));
                break;
            }
        }
    }
    let _ = stdin.shutdown().await;
    drop(stdin);

    let out = child
        .wait_with_output()
        .await
        .map_err(|e| SshError::Other(format!("Error esperando ssh: {e}")))?;

    if let Some(err) = read_err {
        cleanup_remote_part(host, socket_path, env, &rm_cmd).await;
        return Err(err);
    }

    let final_meta = file
        .metadata()
        .map_err(|e| SshError::Other(format!("Error verificando archivo local: {e}")))?;
    if final_meta.len() != initial_len
        || bytes_sent != initial_len
        || final_meta.modified().ok() != initial_modified
    {
        cleanup_remote_part(host, socket_path, env, &rm_cmd).await;
        return Err(SshError::FileChangedWhileReading);
    }

    if !out.status.success() {
        cleanup_remote_part(host, socket_path, env, &rm_cmd).await;
        let detail = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(SshError::Other(format!(
            "Falló la subida por ssh: {detail}"
        )));
    }

    let remote_size_str = String::from_utf8_lossy(&out.stdout);
    let remote_bytes: u64 = remote_size_str.trim().parse().map_err(|_| {
        SshError::Other(format!(
            "Respuesta inválida al verificar tamaño remoto: {:?}",
            remote_size_str.trim()
        ))
    })?;
    if remote_bytes != bytes_sent {
        cleanup_remote_part(host, socket_path, env, &rm_cmd).await;
        return Err(SshError::UploadSizeMismatch {
            expected: bytes_sent,
            actual: remote_bytes,
        });
    }

    let mut mv_args = build_control_args(host, socket_path, env, &[]);
    mv_args.push(mv_cmd);
    let mv_out = Command::new("ssh")
        .args(&mv_args)
        .stdin(Stdio::null())
        .output()
        .await
        .map_err(|e| SshError::Other(format!("Error ejecutando mv remoto: {e}")))?;
    if !mv_out.status.success() {
        cleanup_remote_part(host, socket_path, env, &rm_cmd).await;
        let detail = String::from_utf8_lossy(&mv_out.stderr).trim().to_string();
        return Err(SshError::Other(format!(
            "No pude finalizar el archivo en el servidor: {detail}"
        )));
    }

    Ok(UploadResult {
        remote_path: display_dest,
        bytes: bytes_sent,
    })
}

async fn cleanup_remote_part(
    host: &StoredSshHost,
    socket_path: &Path,
    env: &SshRuntimeEnv,
    rm_cmd: &str,
) {
    let mut rm_args = build_control_args(host, socket_path, env, &[]);
    rm_args.push(rm_cmd.to_string());
    let _ = Command::new("ssh")
        .args(&rm_args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await;
}

pub fn build_vscode_args(host: &StoredSshHost, remote_path: &str) -> Result<Vec<String>, SshError> {
    if host.source == SshHostSource::Manual && host.port != 22 {
        return Err(SshError::VscodeManualHostNeedsAlias);
    }
    let target = if host.source == SshHostSource::Config {
        host.alias
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(&host.hostname)
            .to_string()
    } else if host.user.is_empty() {
        host.hostname.clone()
    } else {
        format!("{}@{}", host.user, host.hostname)
    };
    let path = if remote_path.trim().is_empty() {
        "~".to_string()
    } else {
        remote_path.trim().to_string()
    };
    Ok(vec![
        "--remote".to_string(),
        format!("ssh-remote+{target}"),
        path,
    ])
}

pub fn open_vscode(
    host: &StoredSshHost,
    remote_path: &str,
    launcher: &dyn Launcher,
) -> Result<Vec<String>, SshError> {
    let args = build_vscode_args(host, remote_path)?;
    launcher
        .launch(LaunchRequest {
            program: PathBuf::from("code"),
            args: args.iter().map(OsString::from).collect(),
            cwd: None,
            initial: None,
        })
        .map_err(|e| SshError::Other(format!("No pude abrir VS Code: {e}")))?;
    Ok(args)
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::os::unix::fs::symlink;
    use std::sync::Arc;

    use sha2::{Digest, Sha256};
    use tempfile::tempdir;

    use super::*;
    use crate::ssh::{SshManager, test_support};
    use crate::store::Store;

    #[tokio::test]
    async fn upload_atomic_part_then_mv_same_size() {
        let sshd = test_support::TestSshd::start_with_pubkey(false).await;
        let dir = tempdir().unwrap();
        let kh = dir.path().join("kh");
        let remote_dir = dir.path().join("remote_dest");
        fs::create_dir_all(&remote_dir).unwrap();

        let local_file = dir.path().join("hello.txt");
        let payload = b"contenido atomico de prueba 1234567890\n";
        fs::write(&local_file, payload).unwrap();

        let (stream_cmd, mv_cmd, _rm_cmd, _) =
            build_remote_upload_script(remote_dir.to_str().unwrap(), "hello.txt").unwrap();
        assert!(stream_cmd.contains(".pas-part"));
        assert!(stream_cmd.contains("wc -c"));
        assert!(mv_cmd.contains("mv -f --"));

        let store = Arc::new(Store::open_in_memory().unwrap());
        let host = store
            .ssh_host_add_manual(Some("up-srv"), "127.0.0.1", &sshd.user, sshd.port, None)
            .unwrap();
        let mut env = sshd.runtime_env(&kh, dir.path().join("rt"));
        env.extra_ssh_options.push("-o".into());
        env.extra_ssh_options
            .push("StrictHostKeyChecking=no".into());
        let mgr = SshManager::with_env(store, env);
        mgr.connect(&host.id, false).unwrap();
        test_support::wait_for_connected(&mgr, &host.id).await;

        let res = mgr
            .upload(&host.id, &local_file, remote_dir.to_str().unwrap())
            .await
            .unwrap();
        assert_eq!(res.bytes, payload.len() as u64);
        assert_eq!(fs::read(remote_dir.join("hello.txt")).unwrap(), payload);
        assert!(!remote_dir.join("hello.txt.pas-part").exists());

        mgr.disconnect(&host.id).await.unwrap();
    }

    #[tokio::test]
    async fn upload_rejects_symlink_and_changed_file() {
        let sshd = test_support::TestSshd::start_with_pubkey(false).await;
        let dir = tempdir().unwrap();
        let kh = dir.path().join("kh");
        let remote_dir = dir.path().join("remote_dest");
        fs::create_dir_all(&remote_dir).unwrap();

        let real_file = dir.path().join("real.txt");
        fs::write(&real_file, vec![b'A'; 512 * 1024]).unwrap();
        let link_file = dir.path().join("link.txt");
        symlink(&real_file, &link_file).unwrap();

        let store = Arc::new(Store::open_in_memory().unwrap());
        let host = store
            .ssh_host_add_manual(Some("rej-srv"), "127.0.0.1", &sshd.user, sshd.port, None)
            .unwrap();
        let mut env = sshd.runtime_env(&kh, dir.path().join("rt"));
        env.extra_ssh_options.push("-o".into());
        env.extra_ssh_options
            .push("StrictHostKeyChecking=no".into());
        let mgr = SshManager::with_env(store, env);
        mgr.connect(&host.id, false).unwrap();
        test_support::wait_for_connected(&mgr, &host.id).await;

        let sym_err = mgr
            .upload(&host.id, &link_file, remote_dir.to_str().unwrap())
            .await
            .unwrap_err();
        assert!(matches!(sym_err, SshError::SymlinkRejected));

        let (h, sock, rt_env) = mgr.get_connected_target(&host.id).unwrap();
        let mut hook = || {
            let mut f = OpenOptions::new().append(true).open(&real_file).unwrap();
            f.write_all(b"MODIFIED_MID_STREAM").unwrap();
        };
        let chg_err = upload_file_with_chunk_hook(
            &h,
            &sock,
            &rt_env,
            &real_file,
            remote_dir.to_str().unwrap(),
            Some(&mut hook),
        )
        .await
        .unwrap_err();
        assert!(matches!(chg_err, SshError::FileChangedWhileReading));
        assert!(!remote_dir.join("real.txt").exists());
        assert!(!remote_dir.join("real.txt.pas-part").exists());

        mgr.disconnect(&host.id).await.unwrap();
    }

    #[tokio::test]
    async fn upload_100mb_sha256_matches() {
        let sshd = test_support::TestSshd::start_with_pubkey(false).await;
        let dir = tempdir().unwrap();
        let kh = dir.path().join("kh");
        let remote_dir = dir.path().join("remote_dest");
        fs::create_dir_all(&remote_dir).unwrap();

        let local_file = dir.path().join("blob100mb.bin");
        let total_size: usize = 100 * 1024 * 1024;
        let mut hasher = Sha256::new();
        {
            let mut f = fs::File::create(&local_file).unwrap();
            let block: Vec<u8> = (0..1024 * 1024)
                .map(|i| ((i * 31 + 7) % 251) as u8)
                .collect();
            for _ in 0..100 {
                f.write_all(&block).unwrap();
                hasher.update(&block);
            }
            f.flush().unwrap();
        }
        let expected_sha = hasher.finalize();

        let store = Arc::new(Store::open_in_memory().unwrap());
        let host = store
            .ssh_host_add_manual(Some("big-srv"), "127.0.0.1", &sshd.user, sshd.port, None)
            .unwrap();
        let mut env = sshd.runtime_env(&kh, dir.path().join("rt"));
        env.extra_ssh_options.push("-o".into());
        env.extra_ssh_options
            .push("StrictHostKeyChecking=no".into());
        let mgr = SshManager::with_env(store, env);
        mgr.connect(&host.id, false).unwrap();
        test_support::wait_for_connected(&mgr, &host.id).await;

        let res = mgr
            .upload(&host.id, &local_file, remote_dir.to_str().unwrap())
            .await
            .unwrap();
        assert_eq!(res.bytes, total_size as u64);

        let uploaded_path = remote_dir.join("blob100mb.bin");
        assert!(uploaded_path.exists());
        assert!(!remote_dir.join("blob100mb.bin.pas-part").exists());

        let mut actual_hasher = Sha256::new();
        let mut uf = fs::File::open(&uploaded_path).unwrap();
        let mut buf = vec![0u8; 1024 * 1024];
        loop {
            let n = uf.read(&mut buf).unwrap();
            if n == 0 {
                break;
            }
            actual_hasher.update(&buf[..n]);
        }
        assert_eq!(actual_hasher.finalize(), expected_sha);

        mgr.disconnect(&host.id).await.unwrap();
    }

    #[test]
    fn vscode_manual_host_non_22_needs_alias() {
        let manual_non_22 = StoredSshHost {
            id: "h1".into(),
            name: "u@10.0.0.5:2222".into(),
            source: SshHostSource::Manual,
            alias: None,
            hostname: "10.0.0.5".into(),
            user: "u".into(),
            port: 2222,
            pre_connect: None,
            config_error: None,
            tunnels: Vec::new(),
            created_at: 0,
            updated_at: 0,
        };
        let err = build_vscode_args(&manual_non_22, "/srv/app").unwrap_err();
        assert_eq!(
            err.to_string(),
            "Para abrirlo en VS Code, agregá este host a tu ~/.ssh/config."
        );

        let cfg_non_22 = StoredSshHost {
            id: "h2".into(),
            name: "srv-alfa".into(),
            source: SshHostSource::Config,
            alias: Some("srv-alfa".into()),
            hostname: "192.0.2.10".into(),
            user: "root".into(),
            port: 2222,
            pre_connect: None,
            config_error: None,
            tunnels: Vec::new(),
            created_at: 0,
            updated_at: 0,
        };
        assert_eq!(
            build_vscode_args(&cfg_non_22, "/srv/app").unwrap(),
            vec!["--remote", "ssh-remote+srv-alfa", "/srv/app"]
        );
    }
}
