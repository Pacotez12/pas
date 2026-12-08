use std::path::Path;

const MAX_TITLE_CHARS: usize = 40;

pub fn clean_first_prompt(raw: &str) -> String {
    let before_code = raw.split("```").next().unwrap_or("");
    let first_line = before_code
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && !is_bare_long_path(line))
        .unwrap_or("");
    if first_line.is_empty() {
        return String::new();
    }

    let mut s = first_line.to_string();
    loop {
        let trimmed = s.trim_start_matches(|c: char| {
            c.is_whitespace() || matches!(c, ',' | '.' | ':' | ';' | '!' | '¡' | '-')
        });
        let lower = trimmed.to_ascii_lowercase();
        let stripped = [
            "buen día",
            "buen dia",
            "buenas tardes",
            "buenas noches",
            "buenas",
            "hola",
            "che",
            "por favor",
        ]
        .into_iter()
        .find_map(|prefix| {
            if lower.starts_with(prefix) {
                let after = &trimmed[prefix.len()..];
                if after.is_empty()
                    || after.starts_with(|c: char| {
                        c.is_whitespace() || matches!(c, ',' | '.' | ':' | '!' | ';')
                    })
                {
                    return Some(after.to_string());
                }
            }
            None
        });
        if let Some(next) = stripped {
            s = next;
        } else {
            s = trimmed.to_string();
            break;
        }
    }

    let s = s.trim();
    if s.is_empty() {
        return String::new();
    }

    let mut chars = s.chars();
    let capitalized = match chars.next() {
        Some(first) => {
            let up: String = first.to_uppercase().collect();
            format!("{up}{}", chars.as_str())
        }
        None => String::new(),
    };

    truncate_word_boundary(&capitalized, MAX_TITLE_CHARS)
}

fn is_bare_long_path(line: &str) -> bool {
    !line.contains(' ') && (line.starts_with('/') || line.starts_with("~/")) && line.len() > 24
}

fn truncate_word_boundary(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let prefix: String = s.chars().take(max_chars).collect();
    let mut cut = if let Some(last_space) = prefix.rfind(' ')
        && last_space > 0
    {
        prefix[..last_space].trim_end().to_string()
    } else {
        s.chars()
            .take(max_chars.saturating_sub(1))
            .collect::<String>()
            .trim_end()
            .to_string()
    };
    if cut.chars().count() >= max_chars {
        cut = cut
            .chars()
            .take(max_chars.saturating_sub(1))
            .collect::<String>()
            .trim_end()
            .to_string();
    }
    cut.push('…');
    cut
}

pub fn derive_session_title(
    transcript_path: Option<&Path>,
    first_prompt: Option<&str>,
    agent_label: &str,
) -> String {
    if let Some(path) = transcript_path
        && let Some(title) = crate::claude::read_conversation_title(path)
        && !title.trim().is_empty()
    {
        return title.trim().to_string();
    }
    if let Some(prompt) = first_prompt {
        let cleaned = clean_first_prompt(prompt);
        if !cleaned.is_empty() {
            return cleaned;
        }
    }
    format!("Sesión de {agent_label}")
}
