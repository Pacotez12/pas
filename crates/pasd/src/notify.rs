use std::collections::HashMap;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const DEFAULT_BODY: &str = "Abrí pas para responder.";
const MAX_BODY_CHARS: usize = 160;
pub const FOCUS_TTL: Duration = Duration::from_secs(120);
pub const NOTIFY_DEDUP_WINDOW: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WaitingNotice {
    pub session_id: String,
    pub title: String,
    pub summary: String,
    pub body: String,
    pub action_label: String,
}

impl WaitingNotice {
    pub fn new(
        session_id: impl Into<String>,
        title: impl Into<String>,
        last_line: Option<&str>,
    ) -> Self {
        let session_id = session_id.into();
        let title = title.into();
        let summary = format!("{title} está esperando tu respuesta");
        let body = last_line
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| truncate_chars(s, MAX_BODY_CHARS))
            .unwrap_or_else(|| DEFAULT_BODY.to_string());

        Self {
            session_id,
            title,
            summary,
            body,
            action_label: "Abrir".to_string(),
        }
    }
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max_chars.saturating_sub(1)).collect();
    out.push('…');
    out
}

#[derive(Debug, Default, Clone)]
pub struct FocusState {
    pub focused: bool,
    pub session_id: Option<String>,
    pub reported_at: Option<Instant>,
}

impl FocusState {
    pub fn report(&mut self, focused: bool, session_id: Option<String>, now: Instant) {
        self.focused = focused;
        self.session_id = session_id;
        self.reported_at = Some(now);
    }

    pub fn is_active(&self, now: Instant) -> bool {
        self.focused
            && self
                .reported_at
                .is_some_and(|t| now.saturating_duration_since(t) < FOCUS_TTL)
    }

    pub fn is_focused_on(&self, session_id: &str, now: Instant) -> bool {
        self.is_active(now) && self.session_id.as_deref() == Some(session_id)
    }
}

#[derive(Debug, Default)]
pub struct NotifyGate {
    last_sent: HashMap<String, (String, Instant)>,
}

impl NotifyGate {
    pub fn should_notify(
        &mut self,
        session_id: &str,
        summary: &str,
        now: Instant,
        focus: &FocusState,
    ) -> bool {
        if focus.is_focused_on(session_id, now) {
            return false;
        }
        if let Some((prev_summary, prev_at)) = self.last_sent.get(session_id)
            && prev_summary == summary
            && now.saturating_duration_since(*prev_at) < NOTIFY_DEDUP_WINDOW
        {
            return false;
        }
        self.last_sent
            .insert(session_id.to_string(), (summary.to_string(), now));
        true
    }
}

pub fn dbus_available() -> bool {
    let out = Command::new("gdbus")
        .args([
            "call",
            "--session",
            "--dest",
            "org.freedesktop.DBus",
            "--object-path",
            "/org/freedesktop/DBus",
            "--method",
            "org.freedesktop.DBus.NameHasOwner",
            "org.freedesktop.Notifications",
        ])
        .output();
    match out {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).contains("true"),
        _ => false,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecurringNotice {
    pub task_id: String,
    pub session_id: Option<String>,
    pub summary: String,
    pub body: String,
}

pub trait Notifier: Send + Sync {
    fn notify_waiting(&self, notice: WaitingNotice, on_open: Box<dyn FnOnce() + Send>);
    fn close(&self, _session_id: &str) {}
    fn notify_recurring(&self, _notice: RecurringNotice) {}
}

#[derive(Debug, Default)]
pub struct NoopNotifier;

impl Notifier for NoopNotifier {
    fn notify_waiting(&self, _notice: WaitingNotice, _on_open: Box<dyn FnOnce() + Send>) {}
}

#[derive(Debug, Default)]
pub struct DesktopNotifier {
    active_ids: Arc<Mutex<HashMap<String, u32>>>,
}

impl DesktopNotifier {
    pub fn new() -> Self {
        Self::default()
    }
}

impl Notifier for DesktopNotifier {
    fn notify_waiting(&self, notice: WaitingNotice, on_open: Box<dyn FnOnce() + Send>) {
        let active_ids = Arc::clone(&self.active_ids);
        let session_id = notice.session_id.clone();
        let _ = thread::Builder::new()
            .name("pas-notify".into())
            .spawn(move || {
                let result = notify_rust::Notification::new()
                    .appname("pas")
                    .summary(&notice.summary)
                    .body(&notice.body)
                    .action("open", &notice.action_label)
                    .show();

                match result {
                    Ok(handle) => {
                        let nid = handle.id();
                        if let Ok(mut map) = active_ids.lock() {
                            map.insert(session_id.clone(), nid);
                        }
                        handle.wait_for_action(|action| {
                            if action == "open" {
                                on_open();
                            }
                        });
                        if let Ok(mut map) = active_ids.lock()
                            && map.get(&session_id).copied() == Some(nid)
                        {
                            map.remove(&session_id);
                        }
                    }
                    Err(err) => {
                        tracing::warn!("no se pudo mostrar el aviso de escritorio: {err}");
                    }
                }
            });
    }

    fn close(&self, session_id: &str) {
        let nid = self
            .active_ids
            .lock()
            .ok()
            .and_then(|mut map| map.remove(session_id));
        if let Some(id) = nid {
            let _ = thread::Builder::new()
                .name("pas-notify-close".into())
                .spawn(move || {
                    let _ = Command::new("gdbus")
                        .args([
                            "call",
                            "--session",
                            "--dest",
                            "org.freedesktop.Notifications",
                            "--object-path",
                            "/org/freedesktop/Notifications",
                            "--method",
                            "org.freedesktop.Notifications.CloseNotification",
                            &id.to_string(),
                        ])
                        .output();
                });
        }
    }

    fn notify_recurring(&self, notice: RecurringNotice) {
        let _ = thread::Builder::new()
            .name("pas-notify-recurring".into())
            .spawn(move || {
                if let Err(err) = notify_rust::Notification::new()
                    .appname("pas")
                    .summary(&notice.summary)
                    .body(&notice.body)
                    .show()
                {
                    tracing::warn!("no se pudo mostrar el aviso de tarea recurrente: {err}");
                }
            });
    }
}
