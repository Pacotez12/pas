use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;

use clap::Parser;
use pas_core::socket::socket_path;
use pasd::config::Config;
use pasd::manager::Manager;
use pasd::notify::DesktopNotifier;
use pasd::quota::CODEX_POLL_INTERVAL;
use pasd::server;
use pasd::store::Store;
use tokio::signal::unix::{SignalKind, signal};

#[derive(Parser)]
#[command(name = "pasd", version)]
struct Args {
    #[arg(long)]
    socket: Option<PathBuf>,

    #[arg(long)]
    data_dir: Option<PathBuf>,

    #[arg(long, default_value_t = 1500)]
    idle_ms: u64,
}

fn default_data_dir() -> Result<PathBuf, String> {
    if let Some(xdg) = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
        return Ok(PathBuf::from(xdg).join("pas"));
    }
    if let Some(home) = std::env::var_os("HOME").filter(|v| !v.is_empty()) {
        return Ok(PathBuf::from(home).join(".local").join("share").join("pas"));
    }
    Err("No se encontró HOME ni XDG_DATA_HOME. Pasá --data-dir con la carpeta de datos.".into())
}

fn main() -> ExitCode {
    // Lanzado desde el escritorio o desde otra herramienta, el PATH puede no traer ~/.local/bin
    // y pasd no encontraría claude/codex/agy. Se completa antes de crear hilos (set_var).
    if let Some(login) = pasd::login_path::login_shell_path() {
        let current = std::env::var("PATH").unwrap_or_default();
        // SAFETY: todavía no hay otros hilos; el runtime de tokio se crea después.
        unsafe { std::env::set_var("PATH", pasd::login_path::merge_path(&current, &login)) };
    }
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("no se pudo crear el runtime de tokio")
        .block_on(run())
}

async fn run() -> ExitCode {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .init();

    let args = Args::parse();
    let path = match args.socket {
        Some(p) => p,
        None => match socket_path() {
            Ok(p) => p,
            Err(err) => {
                eprintln!("{err}");
                return ExitCode::FAILURE;
            }
        },
    };

    let data_dir = match args.data_dir {
        Some(d) => d,
        None => match default_data_dir() {
            Ok(d) => d,
            Err(err) => {
                eprintln!("{err}");
                return ExitCode::FAILURE;
            }
        },
    };

    let store = match Store::open(&data_dir.join("pas.db")) {
        Ok(s) => s,
        Err(err) => {
            eprintln!("{err}");
            return ExitCode::FAILURE;
        }
    };

    let listener = match server::bind(&path) {
        Ok(l) => l,
        Err(err) => {
            eprintln!("{err}");
            return ExitCode::FAILURE;
        }
    };

    // Identidad del socket que creamos: al salir solo lo borramos si sigue siendo el nuestro.
    let socket_id = socket_identity(&path);

    let config = match Config::load_default() {
        Ok(c) => c,
        Err(err) => {
            eprintln!("{err}");
            return ExitCode::FAILURE;
        }
    };

    tracing::info!("pasd escuchando en {}", path.display());
    let mgr = Manager::with_config(
        args.idle_ms,
        store,
        Some(data_dir.join("accounts")),
        Some(path.clone()),
        config,
        Arc::new(DesktopNotifier::new()),
    );
    mgr.init_dbus_check(Arc::new(pasd::notify::dbus_available));
    let quota_poller = mgr.spawn_quota_poller(CODEX_POLL_INTERVAL);
    let usage_scanner = mgr.spawn_usage_scanner();

    tokio::select! {
        _ = server::serve(listener, Arc::clone(&mgr)) => {}
        _ = shutdown_signal() => {
            tracing::info!("señal de apagado recibida, cerrando pasd");
        }
    }

    quota_poller.abort();
    usage_scanner.abort();

    mgr.kill_all_async().await;
    if socket_id.is_some() && socket_identity(&path) == socket_id {
        let _ = std::fs::remove_file(&path);
    }
    ExitCode::SUCCESS
}

fn socket_identity(path: &std::path::Path) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(path).ok().map(|m| (m.dev(), m.ino()))
}

async fn shutdown_signal() {
    let mut sigterm = signal(SignalKind::terminate()).expect("no se pudo instalar handler SIGTERM");
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = sigterm.recv() => {}
    }
}
