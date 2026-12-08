use pas_core::protocol::NotesCreateParams;

pub fn validate_create_params(params: &NotesCreateParams) -> Result<(), String> {
    if params.path.trim().is_empty() {
        return Err("Falta el archivo de la nota.".into());
    }
    if params.body.trim().is_empty() {
        return Err("La nota no puede estar vacía.".into());
    }
    if params.start_line == 0 || params.end_line < params.start_line {
        return Err("Rango de líneas inválido.".into());
    }
    Ok(())
}
