// pasd lanzado desde el escritorio (o desde otra herramienta) puede arrancar con un PATH mínimo
// sin ~/.local/bin, y entonces no encuentra claude/codex/agy. Se completa con el PATH del shell
// de login del usuario, sin cambiar la prioridad de lo que ya venía.
use pasd::login_path::{extract_marked_path, merge_path};

#[test]
fn agrega_lo_que_falta_al_final_sin_reordenar() {
    assert_eq!(
        merge_path(
            "/usr/local/bin:/usr/bin",
            "/home/u/.local/bin:/usr/bin:/home/u/.cargo/bin"
        ),
        "/usr/local/bin:/usr/bin:/home/u/.local/bin:/home/u/.cargo/bin"
    );
}

#[test]
fn sin_path_de_login_no_cambia_nada() {
    assert_eq!(merge_path("/usr/bin", ""), "/usr/bin");
    assert_eq!(merge_path("", "/a:/b"), "/a:/b");
    assert_eq!(merge_path("/a::/b", "/b::/c"), "/a:/b:/c");
}

#[test]
fn lee_el_path_entre_marcas_aunque_el_shell_imprima_basura() {
    let out = "\x1b[?2004hbienvenido\n__PAS_PATH__/x:/y__PAS_PATH__\nchau";
    assert_eq!(extract_marked_path(out).as_deref(), Some("/x:/y"));
    assert_eq!(extract_marked_path("sin marcas"), None);
}
