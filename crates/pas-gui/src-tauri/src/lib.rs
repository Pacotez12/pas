use std::sync::Arc;

use pas_core::socket::socket_path;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use crate::bridge::{Bridge, EventSink, FRONTEND_EVENT_FOCUS_REQUEST};

pub mod app_icon;
pub mod bridge;
pub mod commands;
pub mod windows;

struct TauriEventSink(AppHandle);

impl EventSink for TauriEventSink {
    fn emit(&self, event: &str, payload: Value) {
        if event == FRONTEND_EVENT_FOCUS_REQUEST
            && let Some(win) = self.0.get_webview_window("main")
        {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
        }
        if let Err(err) = self.0.emit(event, payload) {
            tracing::warn!("no se pudo emitir el evento {event}: {err}");
        }
    }
}

pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .try_init();

    let sock = match socket_path() {
        Ok(path) => path,
        Err(err) => {
            eprintln!("No se pudo determinar la ruta del socket de pasd: {err}");
            std::process::exit(1);
        }
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            if let Ok(resource_dir) = app.path().resource_dir() {
                let remote_dir = resource_dir.join("remote");
                if remote_dir.is_dir() {
                    // SAFETY: se configura antes de crear el bridge y sus tareas async.
                    unsafe { std::env::set_var("PAS_REMOTE_BIN_DIR", remote_dir) };
                }
            }
            let sink = Arc::new(TauriEventSink(app.handle().clone()));
            let bridge = Bridge::new(sock.clone(), sink);
            app.manage(bridge);
            let icon_app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                commands::apply_saved_icon_to_window(icon_app, None).await;
            });
            if let Some(main_win) = app.get_webview_window("main") {
                let handle = app.handle().clone();
                main_win.on_window_event(move |event| {
                    if matches!(
                        event,
                        tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed
                    ) {
                        for label in ["todos", "mini"] {
                            if let Some(win) = handle.get_webview_window(label) {
                                let _ = win.close();
                            }
                        }
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_projects,
            commands::add_project,
            commands::remove_project,
            commands::rename_project,
            commands::move_project,
            commands::unpin_project,
            commands::repo_gh_accounts,
            commands::repo_gh_repos,
            commands::repo_inspect,
            commands::repo_associate,
            commands::list_groups,
            commands::create_group,
            commands::rename_group,
            commands::list_sessions,
            commands::quick_open,
            commands::quick_new,
            commands::quick_list,
            commands::create_session,
            commands::trust_get,
            commands::trust_set,
            commands::kill_session,
            commands::remove_session,
            commands::keep_session,
            commands::gui_focus,
            commands::quota_refresh,
            commands::notify_status,
            commands::claude_conversations,
            commands::list_accounts,
            commands::add_account,
            commands::rename_account,
            commands::remove_account,
            commands::install_account_hooks,
            commands::uninstall_account_hooks,
            commands::list_quotas,
            commands::acp_status,
            commands::acp_install,
            commands::chat_prompt,
            commands::chat_permission,
            commands::chat_cancel,
            commands::chat_history,
            commands::chat_search,
            commands::search_global,
            commands::search_reset_index,
            commands::chat_terminal_command,
            commands::worktree_suggest_branch,
            commands::worktree_branches,
            commands::worktree_create,
            commands::worktree_list,
            commands::worktree_merge,
            commands::worktree_remove,
            commands::open_path,
            commands::open_exists,
            commands::discover_projects,
            commands::discover_accounts,
            commands::chat_read_visual,
            commands::chat_open_visual,
            commands::pas_data_dir,
            commands::default_agy_dir,
            commands::session_input,
            commands::session_resize,
            commands::session_snapshot,
            commands::subscribe,
            commands::unsubscribe,
            commands::reconnect,
            commands::load_layout,
            commands::save_layout,
            commands::terminal_settings,
            commands::terminal_import_preview,
            commands::terminal_import_apply,
            commands::agents_versions,
            commands::agents_update,
            commands::read_keybindings,
            commands::write_keybindings,
            commands::rename_session,
            commands::ports_get,
            commands::ports_set,
            commands::ports_watch,
            commands::ports_unwatch,
            commands::setup_get,
            commands::setup_save,
            commands::setup_trust,
            commands::setup_convert_orca_yaml,
            commands::setup_retry,
            commands::setup_skip_and_start,
            commands::setup_cancel,
            commands::setup_test,
            commands::checkpoint_list,
            commands::checkpoint_plan,
            commands::checkpoint_restore,
            commands::checkpoint_note,
            commands::session_send,
            commands::pas_rpc,
            commands::ssh_remote_connect,
            commands::pas_remote_rpc,
            commands::pr_request,
            commands::diff_get,
            commands::notes_list,
            commands::notes_create,
            commands::notes_update,
            commands::notes_delete,
            commands::notes_delete_sent,
            commands::notes_mark_sent,
            commands::app_icon_set,
            windows::open_window,
            windows::focus_session,
            windows::set_mini_always_on_top,
            windows::get_mini_always_on_top,
        ])
        .run(tauri::generate_context!())
        .expect(
            "No se pudo iniciar la ventana de pas. Revisá que el entorno gráfico esté disponible.",
        );
}
