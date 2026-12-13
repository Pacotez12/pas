// Un pasd viejo que tarda en cerrarse no tiene que borrar el socket del pasd nuevo.
use std::path::Path;
use std::process::{Child, Command};
use std::time::{Duration, Instant};

fn start(dir: &Path, sock: &Path, data: &str) -> Child {
    let child = Command::new(env!("CARGO_BIN_EXE_pasd"))
        .arg("--socket")
        .arg(sock)
        .arg("--data-dir")
        .arg(dir.join(data))
        .env("HOME", dir)
        .env("XDG_CONFIG_HOME", dir.join("cfg"))
        .env("XDG_DATA_HOME", dir.join("data"))
        .env("XDG_RUNTIME_DIR", dir)
        .spawn()
        .expect("no arrancó pasd");
    let t0 = Instant::now();
    while !sock.exists() {
        assert!(
            t0.elapsed() < Duration::from_secs(10),
            "pasd no creó el socket"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    child
}

#[test]
fn pasd_viejo_no_borra_el_socket_del_nuevo() {
    let dir = tempfile::tempdir().unwrap();
    let sock = dir.path().join("pasd.sock");
    let mut viejo = start(dir.path(), &sock, "a");
    std::fs::remove_file(&sock).unwrap(); // el nuevo toma el lugar
    let mut nuevo = start(dir.path(), &sock, "b");

    unsafe { libc::kill(viejo.id() as i32, libc::SIGTERM) };
    viejo.wait().unwrap();
    let sigue = sock.exists();

    let _ = nuevo.kill();
    let _ = nuevo.wait();
    assert!(sigue, "el pasd viejo borró el socket del nuevo");
}
