// Aceptación P9 · SSH etapa A, parte sin red (spec docs/superpowers/specs/2026-12-05-pas-p9-ssh.md §1-2, plan tareas 1-2).
// Escrita por el orquestador; no se cambia para que pase. Nunca toca el ~/.ssh real: todo va con -F a un archivo temporal.
//
// Contrato (módulo pasd::ssh):
//  - hosts::parse_config_hosts(path: &Path) -> Vec<String>: los Host del archivo en orden, siguiendo Include (relativo a la
//    carpeta del archivo, con comodines de archivo), sin patrones con * o ? ni negados (!), sin duplicados. Include inexistente se ignora.
//  - hosts::resolve(config: Option<&Path>, alias: &str) -> Result<Resolved { hostname: String, user: String, port: u16 }, SshError>
//    corre `ssh -G [-F config] -- <alias>` con tope de 5 s; nunca conecta. Error -> mensaje
//    "No pude leer la configuración SSH de <alias>: <primera línea del error>."
//  - master::reconnect_delays() -> Vec<u64> = [1, 2, 4, 8, 16, 30, 30, 30, 30, 30] (10 intentos, segundos).
//  - askpass::classify(prompt: &str) -> PromptKind { Password | Passphrase | HostKeyNew | HostKeyChanged | Otp }.
use std::fs;
use std::time::Instant;

use pasd::ssh::askpass::{PromptKind, classify};
use pasd::ssh::hosts::{parse_config_hosts, resolve};
use pasd::ssh::master::reconnect_delays;
use tempfile::tempdir;

#[test]
fn hosts_siguen_include_y_saltean_comodines() {
    let d = tempdir().unwrap();
    fs::create_dir_all(d.path().join("conf.d")).unwrap();
    fs::write(
        d.path().join("config"),
        "Include conf.d/*.conf\nInclude no-existe.conf\n\nHost srv-alfa\n  HostName 192.0.2.10\n  User root\n\nHost *.interno !bastion web-? \n  User x\n\nHost srv-prod demo\n  HostName 10.0.0.5\n\nHost *\n  ServerAliveInterval 30\nMatch host foo\n  User y\n",
    )
    .unwrap();
    fs::write(
        d.path().join("conf.d/a.conf"),
        "Host srv-delta\n  HostName 192.0.2.20\nHost srv-alfa\n",
    )
    .unwrap();
    let hosts = parse_config_hosts(&d.path().join("config"));
    assert_eq!(hosts, vec!["srv-delta", "srv-alfa", "srv-prod", "demo"]);
}

#[test]
fn resolve_usa_ssh_g_sin_conectar() {
    let d = tempdir().unwrap();
    let cfg = d.path().join("config");
    fs::write(
        &cfg,
        "Host srv-alfa\n  HostName 192.0.2.10\n  User root\n  Port 2222\n",
    )
    .unwrap();
    let t = Instant::now();
    let r = resolve(Some(&cfg), "srv-alfa").expect("resolve");
    assert_eq!(
        (r.hostname.as_str(), r.user.as_str(), r.port),
        ("192.0.2.10", "root", 2222)
    );
    assert!(t.elapsed().as_secs() < 5);
}

#[test]
fn alias_que_empieza_con_guion_no_es_un_flag() {
    let d = tempdir().unwrap();
    let cfg = d.path().join("config");
    fs::write(&cfg, "Host -oProxyCommand=touch\n  HostName 10.9.9.9\n").unwrap();
    let marca = d.path().join("pwned");
    let _ = resolve(
        Some(&cfg),
        &format!("-oProxyCommand=touch {}", marca.display()),
    );
    assert!(!marca.exists(), "el alias se interpretó como opción de ssh");
}

#[test]
fn error_de_configuracion_claro() {
    let d = tempdir().unwrap();
    let cfg = d.path().join("config");
    fs::write(&cfg, "Host roto\n  Port no-es-numero\n").unwrap();
    let e = resolve(Some(&cfg), "roto").unwrap_err().to_string();
    assert!(
        e.starts_with("No pude leer la configuración SSH de roto: "),
        "{e}"
    );
}

#[test]
fn escalera_de_reconexion() {
    assert_eq!(reconnect_delays(), vec![1, 2, 4, 8, 16, 30, 30, 30, 30, 30]);
}

#[test]
fn clasifica_los_pedidos_de_ssh() {
    assert_eq!(
        classify("root@192.0.2.10's password: "),
        PromptKind::Password
    );
    assert_eq!(
        classify("Enter passphrase for key '/home/u/.ssh/id_ed25519': "),
        PromptKind::Passphrase
    );
    assert_eq!(
        classify(
            "The authenticity of host 'gt (10.0.0.5)' can't be established.\nED25519 key fingerprint is SHA256:abc.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? "
        ),
        PromptKind::HostKeyNew
    );
    assert_eq!(
        classify(
            "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\n"
        ),
        PromptKind::HostKeyChanged
    );
    assert_eq!(classify("Verification code: "), PromptKind::Otp);
}
