use std::path::PathBuf;
use std::os::unix::process::CommandExt;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::time::{Duration, Instant};

use crate::config::KeepAwakeMode;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PowerStatus {
    pub mode: KeepAwakeMode,
    pub active: bool,
    pub working_count: usize,
    pub available: bool,
}

pub struct PowerInhibitor {
    bin: PathBuf,
    mode: KeepAwakeMode,
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    available: bool,
}

impl PowerInhibitor {
    pub fn from_environment(mode: KeepAwakeMode) -> Self {
        let bin = std::env::var_os("PAS_INHIBIT_BIN")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("systemd-inhibit"));
        Self::new(bin, mode)
    }

    pub fn new(bin: PathBuf, mode: KeepAwakeMode) -> Self {
        let available = bin.is_file() || bin == PathBuf::from("systemd-inhibit");
        Self {
            bin,
            mode,
            child: None,
            stdin: None,
            available,
        }
    }

    pub fn update(&mut self, working_count: usize) {
        self.reap_dead();
        let should_be_active = match self.mode {
            KeepAwakeMode::Never => false,
            KeepAwakeMode::Working => working_count > 0,
            KeepAwakeMode::Always => true,
        };
        if should_be_active && self.child.is_none() && self.available {
            let mut command = Command::new(&self.bin);
            command
                .args([
                    "--what=sleep",
                    "--who=pas",
                    "--why=Hay agentes trabajando",
                    "--mode=block",
                    "cat",
                ])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            unsafe {
                command.pre_exec(|| {
                    // El grupo propio permite limpiar también los descendientes de un wrapper.
                    if libc::setpgid(0, 0) != 0 {
                        return Err(std::io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
            let child = command.spawn();
            match child {
                Ok(mut child) => {
                    self.stdin = child.stdin.take();
                    self.child = Some(child);
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    self.available = false;
                }
                Err(_) => {
                    self.available = false;
                }
            }
        } else if !should_be_active {
            self.stop();
        }
    }

    pub fn set_mode(&mut self, mode: KeepAwakeMode, working_count: usize) {
        self.mode = mode;
        self.update(working_count);
    }

    pub fn status(&mut self, working_count: usize) -> PowerStatus {
        self.update(working_count);
        PowerStatus {
            mode: self.mode,
            active: self.child.is_some(),
            working_count,
            available: self.available,
        }
    }

    pub fn stop(&mut self) {
        let Some(mut child) = self.child.take() else { return };
        self.stdin.take();
        let deadline = Instant::now() + Duration::from_millis(250);
        loop {
            match child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
                _ => break,
            }
        }
        let pid = child.id() as i32;
        let _ = unsafe { libc::kill(-pid, libc::SIGKILL) };
        let _ = child.kill();
        let _ = child.wait();
    }

    fn reap_dead(&mut self) {
        let Some(child) = self.child.as_mut() else { return };
        match child.try_wait() {
            Ok(Some(status)) => {
                self.child = None;
                self.stdin = None;
                if !status.success() {
                    self.available = false;
                }
            }
            Ok(None) => {}
            Err(_) => {
                self.available = false;
                self.stop();
            }
        }
    }
}

impl Drop for PowerInhibitor {
    fn drop(&mut self) {
        self.stop();
    }
}
