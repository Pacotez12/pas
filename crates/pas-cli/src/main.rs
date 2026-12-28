mod hook;
mod statusline;

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Parser, Subcommand, ValueEnum};
use pas_core::CoreError;
use pas_core::autostart;
use pas_core::protocol::{
    CreateParams, CreateResult, ERR_WAIT_TIMEOUT, IdParams, ListParams, METHOD_SESSION_CREATE,
    METHOD_SESSION_KILL, METHOD_SESSION_LIST, METHOD_SESSION_READ, METHOD_SESSION_SEND,
    METHOD_SESSION_WAIT, METHOD_SSH_ASKPASS, ReadParams, ReadResult, SendParams, SendResult,
    SessionInfo, SessionState, SshAskpassParams, SshAskpassResult, WaitParams, WaitUntil,
    WorktreeRequest,
};
use pas_core::socket::socket_path;
use serde_json::Value;

#[derive(Parser)]
#[command(name = "pas", version)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    New {
        #[arg(long)]
        cwd: Option<PathBuf>,
        #[arg(long)]
        title: Option<String>,
        #[arg(long)]
        worktree: bool,
        #[arg(long, requires = "worktree")]
        branch: Option<String>,
        #[arg(long, requires = "worktree")]
        base: Option<String>,
        #[arg(long)]
        auto_close: bool,
        #[arg(required = true, trailing_var_arg = true, allow_hyphen_values = true)]
        command: Vec<String>,
    },
    List {
        #[arg(long)]
        json: bool,
        #[arg(long)]
        all: bool,
    },
    Send {
        session: String,
        text: String,
        #[arg(long)]
        no_enter: bool,
    },
    Read {
        session: String,
        #[arg(long)]
        lines: Option<usize>,
    },
    Wait {
        session: String,
        #[arg(long, value_enum, default_value_t = WaitUntilArg::Idle)]
        until: WaitUntilArg,
        #[arg(long, default_value_t = 600)]
        timeout: u64,
    },
    Kill {
        session: String,
    },
    Hook {
        agent: String,
        event: String,
    },
    Statusline {
        #[arg(long)]
        agent: String,
        #[arg(required = true, trailing_var_arg = true, allow_hyphen_values = true)]
        command: Vec<String>,
    },
    #[command(name = "ssh-askpass", hide = true)]
    SshAskpass {
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        prompt: Vec<String>,
    },
}

#[derive(Clone, Copy, ValueEnum)]
enum WaitUntilArg {
    Idle,
    Exited,
}

impl From<WaitUntilArg> for WaitUntil {
    fn from(value: WaitUntilArg) -> Self {
        match value {
            WaitUntilArg::Idle => WaitUntil::Idle,
            WaitUntilArg::Exited => WaitUntil::Exited,
        }
    }
}

#[tokio::main]
async fn main() -> ExitCode {
    let cli = Cli::parse();
    if let Commands::Hook { agent, event } = cli.command {
        hook::run(&agent, &event).await;
        return ExitCode::SUCCESS;
    }
    if let Commands::Statusline { agent, command } = cli.command {
        return statusline::run(&agent, &command).await;
    }
    if let Commands::SshAskpass { prompt } = cli.command {
        return run_ssh_askpass(&prompt.join(" ")).await;
    }
    match run(cli).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(CoreError::Rpc {
            code: ERR_WAIT_TIMEOUT,
            message,
        }) => {
            eprintln!("{message}");
            ExitCode::from(2)
        }
        Err(err) => {
            eprintln!("{err}");
            ExitCode::from(1)
        }
    }
}

async fn run(cli: Cli) -> Result<(), CoreError> {
    let path = socket_path()?;
    let mut client = autostart::connect_or_spawn(&path).await?;

    match cli.command {
        Commands::New {
            cwd,
            title,
            worktree,
            branch,
            base,
            auto_close,
            command,
        } => {
            // pasd runs in its own folder, so a relative --cwd must be resolved here.
            let cwd = match cwd {
                Some(dir) => std::path::absolute(dir)?,
                None => std::env::current_dir()?,
            };
            let worktree = if worktree {
                Some(WorktreeRequest { branch, base })
            } else {
                None
            };
            let parent_id = std::env::var("PAS_SESSION_ID")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let res: CreateResult = client
                .call(
                    METHOD_SESSION_CREATE,
                    CreateParams {
                        command,
                        cwd,
                        title,
                        env: BTreeMap::new(),
                        cols: 120,
                        rows: 40,
                        project_id: None,
                        account_id: None,
                        mode: pas_core::protocol::Mode::Terminal,
                        worktree,
                        worktree_id: None,
                        parent_id,
                        auto_close,
                    },
                )
                .await?;
            println!("{}", res.id);
        }
        Commands::List { json: as_json, all } => {
            let list: Vec<SessionInfo> = client
                .call(METHOD_SESSION_LIST, ListParams { include_quick: all })
                .await?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&list)?);
            } else {
                print_table(&list);
            }
        }
        Commands::Send {
            session,
            text,
            no_enter,
        } => {
            let res: SendResult = client
                .call(
                    METHOD_SESSION_SEND,
                    SendParams {
                        id: session,
                        text,
                        enter: !no_enter,
                    },
                )
                .await?;
            if let Some(warning) = res.warning {
                eprintln!("{warning}");
            }
        }
        Commands::Read { session, lines } => {
            let res: ReadResult = client
                .call(METHOD_SESSION_READ, ReadParams { id: session, lines })
                .await?;
            if !res.text.is_empty() {
                println!("{}", res.text);
            }
        }
        Commands::Wait {
            session,
            until,
            timeout,
        } => {
            let st: SessionState = client
                .call(
                    METHOD_SESSION_WAIT,
                    WaitParams {
                        id: session,
                        until: until.into(),
                        timeout_ms: timeout.saturating_mul(1000),
                    },
                )
                .await?;
            println!("{}", format_state(&st));
        }
        Commands::Kill { session } => {
            let _: Value = client
                .call(METHOD_SESSION_KILL, IdParams { id: session })
                .await?;
        }
        Commands::Hook { .. } | Commands::Statusline { .. } | Commands::SshAskpass { .. } => {
            unreachable!("hook, statusline y ssh-askpass se manejan antes de conectar a pasd")
        }
    }

    Ok(())
}

async fn run_ssh_askpass(prompt: &str) -> ExitCode {
    use std::io::Write;
    let host_name = std::env::var("PAS_SSH_HOST_NAME")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "El host SSH".to_string());
    let token = std::env::var("PAS_SSH_TOKEN").unwrap_or_default();

    let Ok(path) = socket_path() else {
        eprintln!("{host_name} necesita una contraseña. Abrí pas para escribirla.");
        return ExitCode::from(1);
    };
    let Ok(mut client) = pas_core::client::Client::connect(&path).await else {
        eprintln!("{host_name} necesita una contraseña. Abrí pas para escribirla.");
        return ExitCode::from(1);
    };
    let res: Result<SshAskpassResult, CoreError> = client
        .call(
            METHOD_SSH_ASKPASS,
            SshAskpassParams {
                token,
                prompt: prompt.to_string(),
            },
        )
        .await;
    match res {
        Ok(SshAskpassResult { answer: Some(ans) }) => {
            let mut stdout = std::io::stdout().lock();
            if writeln!(stdout, "{ans}").is_err() || stdout.flush().is_err() {
                return ExitCode::from(1);
            }
            ExitCode::SUCCESS
        }
        Ok(SshAskpassResult { answer: None }) => ExitCode::from(1),
        Err(err) => {
            eprintln!("{err}");
            ExitCode::from(1)
        }
    }
}

fn format_state(state: &SessionState) -> String {
    match state {
        SessionState::Starting => "arrancando".into(),
        SessionState::Running => "running".into(),
        SessionState::Waiting => "waiting".into(),
        SessionState::Idle => "idle".into(),
        SessionState::Interrupted => "interrupted".into(),
        SessionState::Exited { code: Some(c) } => format!("exited({c})"),
        SessionState::Exited { code: None } => "exited".into(),
    }
}

fn print_table(list: &[SessionInfo]) {
    let rows: Vec<(String, String, String, String)> = list
        .iter()
        .map(|s| {
            (
                s.id.clone(),
                s.title.clone(),
                format_state(&s.state),
                s.cwd.display().to_string(),
            )
        })
        .collect();

    let id_w = rows.iter().map(|r| r.0.len()).max().unwrap_or(0).max(2);
    let title_w = rows.iter().map(|r| r.1.len()).max().unwrap_or(0).max(6);
    let state_w = rows.iter().map(|r| r.2.len()).max().unwrap_or(0).max(6);

    println!(
        "{:<id_w$}  {:<title_w$}  {:<state_w$}  CWD",
        "ID", "TÍTULO", "ESTADO"
    );
    for (id, title, state, cwd) in rows {
        println!("{id:<id_w$}  {title:<title_w$}  {state:<state_w$}  {cwd}");
    }
}
