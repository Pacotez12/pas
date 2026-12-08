use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use crate::commands::pas_data_dir_path;

pub const FRONTEND_EVENT_FOCUS_SESSION: &str = "pas://focus-session";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowKind {
    Todos,
    Mini,
}

impl WindowKind {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "todos" => Ok(Self::Todos),
            "mini" => Ok(Self::Mini),
            other => Err(format!("Tipo de ventana desconocido: {other}")),
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Todos => "todos",
            Self::Mini => "mini",
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            Self::Todos => "pas · Todos",
            Self::Mini => "pas",
        }
    }

    pub fn default_size(self) -> (u32, u32) {
        match self {
            Self::Todos => (980, 680),
            Self::Mini => (240, 420),
        }
    }

    pub fn min_size(self) -> (u32, u32) {
        match self {
            Self::Todos => (640, 420),
            Self::Mini => (200, 240),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowGeometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MonitorRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ResolvedGeometry {
    pub position: Option<(i32, i32)>,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct WindowsStateFile {
    #[serde(default)]
    pub todos: Option<WindowGeometry>,
    #[serde(default)]
    pub mini: Option<WindowGeometry>,
    #[serde(default)]
    pub mini_always_on_top: bool,
}

pub fn load_windows_state(path: &Path) -> WindowsStateFile {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return WindowsStateFile::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_windows_state(path: &Path, state: &WindowsStateFile) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("No se pudo crear la carpeta de configuración: {e}"))?;
    }
    let json = serde_json::to_string_pretty(state)
        .map_err(|e| format!("No se pudo serializar la geometría de ventanas: {e}"))?;
    std::fs::write(path, json)
        .map_err(|e| format!("No se pudo guardar la geometría de ventanas: {e}"))
}

pub fn resolve_window_geometry(
    saved: Option<WindowGeometry>,
    monitors: &[MonitorRect],
    default_size: (u32, u32),
) -> ResolvedGeometry {
    let fallback = ResolvedGeometry {
        position: None,
        width: default_size.0,
        height: default_size.1,
    };
    let Some(g) = saved else {
        return fallback;
    };
    if g.width < 160 || g.height < 160 {
        return fallback;
    }
    let center_x = i64::from(g.x) + i64::from(g.width) / 2;
    let center_y = i64::from(g.y) + i64::from(g.height) / 2;
    let on_monitor = monitors.iter().any(|m| {
        let right = i64::from(m.x) + i64::from(m.width);
        let bottom = i64::from(m.y) + i64::from(m.height);
        center_x >= i64::from(m.x)
            && center_x < right
            && center_y >= i64::from(m.y)
            && center_y < bottom
    });
    if !on_monitor {
        return fallback;
    }
    ResolvedGeometry {
        position: Some((g.x, g.y)),
        width: g.width,
        height: g.height,
    }
}

pub trait WindowRegistry {
    fn has_window(&self, label: &str) -> bool;
    fn focus_window(&mut self, label: &str) -> Result<(), String>;
    fn create_window(&mut self, kind: WindowKind) -> Result<(), String>;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenOutcome {
    Created,
    Focused,
}

pub fn open_or_focus_with<R: WindowRegistry>(
    registry: &mut R,
    kind: WindowKind,
) -> Result<OpenOutcome, String> {
    if registry.has_window(kind.label()) {
        registry.focus_window(kind.label())?;
        return Ok(OpenOutcome::Focused);
    }
    registry.create_window(kind)?;
    Ok(OpenOutcome::Created)
}

fn windows_state_path() -> Result<PathBuf, String> {
    Ok(pas_data_dir_path()?.join("gui-windows.json"))
}

fn save_geometry_for(app: &AppHandle, kind: WindowKind) {
    let Some(win) = app.get_webview_window(kind.label()) else {
        return;
    };
    let Ok(scale) = win.scale_factor() else {
        return;
    };
    let Ok(pos) = win.outer_position() else {
        return;
    };
    let Ok(size) = win.inner_size() else {
        return;
    };
    let logical_pos = pos.to_logical::<i32>(scale);
    let logical_size = size.to_logical::<u32>(scale);
    if logical_size.width < 160 || logical_size.height < 160 {
        return;
    }
    let Ok(path) = windows_state_path() else {
        return;
    };
    let mut state = load_windows_state(&path);
    let geom = WindowGeometry {
        x: logical_pos.x,
        y: logical_pos.y,
        width: logical_size.width,
        height: logical_size.height,
    };
    match kind {
        WindowKind::Todos => state.todos = Some(geom),
        WindowKind::Mini => state.mini = Some(geom),
    }
    let _ = save_windows_state(&path, &state);
}

struct TauriWindowRegistry<'a> {
    app: &'a AppHandle,
}

impl WindowRegistry for TauriWindowRegistry<'_> {
    fn has_window(&self, label: &str) -> bool {
        self.app.get_webview_window(label).is_some()
    }

    fn focus_window(&mut self, label: &str) -> Result<(), String> {
        let Some(win) = self.app.get_webview_window(label) else {
            return Err(format!("No existe la ventana {label}."));
        };
        let _ = win.unminimize();
        let _ = win.show();
        win.set_focus()
            .map_err(|e| format!("No se pudo enfocar la ventana {label}: {e}"))?;
        Ok(())
    }

    fn create_window(&mut self, kind: WindowKind) -> Result<(), String> {
        let state = windows_state_path()
            .map(|p| load_windows_state(&p))
            .unwrap_or_default();
        let saved = match kind {
            WindowKind::Todos => state.todos,
            WindowKind::Mini => state.mini,
        };
        let monitors: Vec<MonitorRect> = self
            .app
            .available_monitors()
            .unwrap_or_default()
            .into_iter()
            .map(|m| {
                let scale = m.scale_factor();
                let pos = m.position().to_logical::<i32>(scale);
                let size = m.size().to_logical::<u32>(scale);
                MonitorRect {
                    x: pos.x,
                    y: pos.y,
                    width: size.width,
                    height: size.height,
                }
            })
            .collect();

        let resolved = resolve_window_geometry(saved, &monitors, kind.default_size());
        let (min_w, min_h) = kind.min_size();

        let mut builder =
            WebviewWindowBuilder::new(self.app, kind.label(), WebviewUrl::App("index.html".into()))
                .title(kind.title())
                .inner_size(f64::from(resolved.width), f64::from(resolved.height))
                .min_inner_size(f64::from(min_w), f64::from(min_h))
                .resizable(true);

        if let Some((x, y)) = resolved.position {
            builder = builder.position(f64::from(x), f64::from(y));
        }
        if kind == WindowKind::Mini && state.mini_always_on_top {
            builder = builder.always_on_top(true);
        }

        let win = builder
            .build()
            .map_err(|e| format!("No se pudo abrir la ventana {}: {e}", kind.label()))?;

        let icon_app = self.app.clone();
        let icon_label = kind.label().to_string();
        tauri::async_runtime::spawn(async move {
            crate::commands::apply_saved_icon_to_window(icon_app, Some(icon_label)).await;
        });

        let app_handle = self.app.clone();
        win.on_window_event(move |event| match event {
            WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                save_geometry_for(&app_handle, kind);
            }
            WindowEvent::CloseRequested { .. } => {
                save_geometry_for(&app_handle, kind);
            }
            _ => {}
        });
        Ok(())
    }
}

#[tauri::command]
pub fn open_window(app: AppHandle, kind: String) -> Result<String, String> {
    let parsed = WindowKind::parse(&kind)?;
    let mut reg = TauriWindowRegistry { app: &app };
    match open_or_focus_with(&mut reg, parsed)? {
        OpenOutcome::Created => Ok("created".into()),
        OpenOutcome::Focused => Ok("focused".into()),
    }
}

#[tauri::command]
pub fn focus_session(app: AppHandle, session_id: String) -> Result<(), String> {
    let Some(win) = app.get_webview_window("main") else {
        return Err("No se encontró la ventana principal de pas.".into());
    };
    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
    win.emit(
        FRONTEND_EVENT_FOCUS_SESSION,
        serde_json::json!({ "session_id": session_id }),
    )
    .map_err(|e| format!("No se pudo enfocar la sesión en la ventana principal: {e}"))
}

#[tauri::command]
pub fn set_mini_always_on_top(app: AppHandle, enabled: bool) -> Result<bool, String> {
    if let Ok(path) = windows_state_path() {
        let mut state = load_windows_state(&path);
        state.mini_always_on_top = enabled;
        save_windows_state(&path, &state)?;
    }
    if let Some(win) = app.get_webview_window(WindowKind::Mini.label()) {
        win.set_always_on_top(enabled)
            .map_err(|e| format!("No se pudo cambiar 'Siempre encima': {e}"))?;
        return Ok(win.is_always_on_top().unwrap_or(false));
    }
    Ok(enabled)
}

#[tauri::command]
pub fn get_mini_always_on_top() -> Result<bool, String> {
    let path = windows_state_path()?;
    Ok(load_windows_state(&path).mini_always_on_top)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    struct FakeRegistry {
        open: HashSet<String>,
        created_count: usize,
        focused_count: usize,
    }

    impl FakeRegistry {
        fn new() -> Self {
            Self {
                open: HashSet::new(),
                created_count: 0,
                focused_count: 0,
            }
        }
    }

    impl WindowRegistry for FakeRegistry {
        fn has_window(&self, label: &str) -> bool {
            self.open.contains(label)
        }

        fn focus_window(&mut self, label: &str) -> Result<(), String> {
            if !self.open.contains(label) {
                return Err(format!("No existe {label}"));
            }
            self.focused_count += 1;
            Ok(())
        }

        fn create_window(&mut self, kind: WindowKind) -> Result<(), String> {
            self.open.insert(kind.label().to_string());
            self.created_count += 1;
            Ok(())
        }
    }

    #[test]
    fn window_geometry_falls_back_when_monitor_missing() {
        let monitors = [MonitorRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        }];
        let on_second_monitor = WindowGeometry {
            x: 2050,
            y: 120,
            width: 900,
            height: 600,
        };
        assert_eq!(
            resolve_window_geometry(Some(on_second_monitor), &monitors, (980, 680)),
            ResolvedGeometry {
                position: None,
                width: 980,
                height: 680,
            }
        );

        let on_primary = WindowGeometry {
            x: 100,
            y: 80,
            width: 900,
            height: 600,
        };
        assert_eq!(
            resolve_window_geometry(Some(on_primary), &monitors, (980, 680)),
            ResolvedGeometry {
                position: Some((100, 80)),
                width: 900,
                height: 600,
            }
        );
    }

    #[test]
    fn open_window_twice_reuses_label() {
        let mut reg = FakeRegistry::new();
        assert_eq!(
            open_or_focus_with(&mut reg, WindowKind::Todos).unwrap(),
            OpenOutcome::Created
        );
        assert_eq!(
            open_or_focus_with(&mut reg, WindowKind::Todos).unwrap(),
            OpenOutcome::Focused
        );
        assert_eq!(reg.created_count, 1);
        assert_eq!(reg.focused_count, 1);
        assert!(reg.has_window("todos"));
    }
}
