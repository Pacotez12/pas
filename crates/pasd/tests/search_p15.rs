use pas_core::protocol::ChatEvent;
use pasd::search::index::SearchIndex;
use pasd::search::{Who, fold, search_session};
use tempfile::tempdir;

#[test]
fn case_and_accent_insensitive() {
    assert_eq!(fold("Árbol ÚTIL"), "arbol util");
}

#[test]
fn ranges_map_to_original_text() {
    let hits = search_session(
        &[ChatEvent::UserMessage {
            text: "Hola mundo".into(),
        }],
        "MUN",
        Who::Any,
    );
    assert_eq!(hits[0].ranges, vec![(5, 8)]);
}

#[test]
fn filter_by_who() {
    let events = [
        ChatEvent::UserMessage {
            text: "secreto".into(),
        },
        ChatEvent::AgentChunk {
            text: "respuesta".into(),
        },
    ];
    assert!(search_session(&events, "secreto", Who::Agent).is_empty());
    assert_eq!(search_session(&events, "respuesta", Who::Agent).len(), 1);
}

#[test]
fn tools_search_summary_not_hidden_output() {
    let events = [ChatEvent::ToolCall {
        id: "1".into(),
        title: "Buscar archivo".into(),
        status: "done".into(),
        auto_reviewed: false,
    }];
    assert_eq!(search_session(&events, "buscar", Who::Any).len(), 1);
}

#[test]
fn indexes_user_agent_tool_text() {
    let dir = tempdir().unwrap();
    let index = SearchIndex::open(dir.path().join("search.db")).unwrap();
    index
        .index_event(
            "s1",
            0,
            &ChatEvent::UserMessage {
                text: "compilar proyecto".into(),
            },
        )
        .unwrap();
    index
        .index_event(
            "s1",
            1,
            &ChatEvent::AgentChunk {
                text: "Listo".into(),
            },
        )
        .unwrap();
    index
        .index_event(
            "s1",
            2,
            &ChatEvent::ToolCall {
                id: "t".into(),
                title: "Buscar archivos".into(),
                status: "done".into(),
                auto_reviewed: false,
            },
        )
        .unwrap();
    assert_eq!(index.query("buscar", 10).unwrap()[0].session_id, "s1");
}

#[test]
fn fts_special_chars_are_literal() {
    let dir = tempdir().unwrap();
    let index = SearchIndex::open(dir.path().join("search.db")).unwrap();
    index
        .index_event(
            "s",
            0,
            &ChatEvent::UserMessage {
                text: "NEAR * - :".into(),
            },
        )
        .unwrap();
    assert_eq!(index.query("NEAR * - :", 10).unwrap().len(), 1);
}

#[test]
fn rebuild_skips_corrupt_lines_and_deduplicates_live_writes() {
    let dir = tempdir().unwrap();
    std::fs::write(
        dir.path().join("s.jsonl"),
        "{\"type\":\"user_message\",\"text\":\"uno\"}\nno-json\n",
    )
    .unwrap();
    let index = SearchIndex::open(dir.path().join("search.db")).unwrap();
    index
        .index_event("s", 0, &ChatEvent::UserMessage { text: "uno".into() })
        .unwrap();
    index.rebuild(dir.path()).unwrap();
    assert_eq!(index.query("uno", 10).unwrap().len(), 1);
}

#[test]
fn search_session_handles_2000_messages_quickly() {
    let mut events = Vec::with_capacity(2000);
    events.push(ChatEvent::UserMessage {
        text: "primer mensaje con palabra clave buscada".into(),
    });
    for i in 1..1999 {
        events.push(if i % 2 == 0 {
            ChatEvent::AgentChunk {
                text: format!("respuesta intermedia numero {i} sin coincidencia"),
            }
        } else {
            ChatEvent::UserMessage {
                text: format!("consulta intermedia numero {i}"),
            }
        });
    }
    events.push(ChatEvent::AgentChunk {
        text: "ultimo mensaje tambien con palabra clave".into(),
    });

    let started = std::time::Instant::now();
    let hits = search_session(&events, "palabra clave", Who::Any);
    let elapsed = started.elapsed();

    assert_eq!(hits.len(), 2);
    assert_eq!(hits[0].item_id, 0);
    assert_eq!(hits[1].item_id, 1999);
    assert!(
        elapsed < std::time::Duration::from_millis(300),
        "búsqueda en 2000 mensajes tardó {elapsed:?}"
    );
}

#[test]
fn global_index_combines_and_with_explicit_prefix_and_respects_limit() {
    let dir = tempdir().unwrap();
    let index = SearchIndex::open(dir.path().join("search.db")).unwrap();

    index
        .index_event(
            "s-match-1",
            0,
            &ChatEvent::UserMessage {
                text: "despliegue seguro en produccion hoy".into(),
            },
        )
        .unwrap();
    index
        .index_event(
            "s-match-2",
            0,
            &ChatEvent::AgentChunk {
                text: "despliegue hacia producto final".into(),
            },
        )
        .unwrap();
    index
        .index_event(
            "s-only-first",
            0,
            &ChatEvent::UserMessage {
                text: "despliegue en staging".into(),
            },
        )
        .unwrap();
    index
        .index_event(
            "s-only-second",
            0,
            &ChatEvent::UserMessage {
                text: "produccion estable".into(),
            },
        )
        .unwrap();
    index
        .index_event(
            "s-prefix-on-first-not-exact",
            0,
            &ChatEvent::UserMessage {
                text: "despliegues en produccion".into(),
            },
        )
        .unwrap();

    // Implícito: AND entre términos y prefijo en el último término.
    let and_prefix = index.query("despliegue prod", 10).unwrap();
    let ids: Vec<&str> = and_prefix.iter().map(|h| h.session_id.as_str()).collect();
    assert_eq!(and_prefix.len(), 2, "hits inesperados: {ids:?}");
    assert!(ids.contains(&"s-match-1"));
    assert!(ids.contains(&"s-match-2"));

    // Prefijo explícito con '*' también debe combinar AND + prefijo.
    let explicit_prefix = index.query("despliegue prod*", 10).unwrap();
    let explicit_ids: Vec<&str> = explicit_prefix
        .iter()
        .map(|h| h.session_id.as_str())
        .collect();
    assert_eq!(
        explicit_prefix.len(),
        2,
        "hits con prefijo explícito '*': {explicit_ids:?}"
    );
    assert!(explicit_ids.contains(&"s-match-1"));
    assert!(explicit_ids.contains(&"s-match-2"));

    // Prefijo explícito también en primer término ('desplieg* prod*') o límite estricto.
    for i in 0..30 {
        index
            .index_event(
                &format!("s-bulk-{i:02}"),
                0,
                &ChatEvent::UserMessage {
                    text: format!("despliegue en produccion lote {i}"),
                },
            )
            .unwrap();
    }
    assert_eq!(index.query("despliegue prod", 5).unwrap().len(), 5);
    assert_eq!(index.query("despliegue prod", 0).unwrap().len(), 0);
}
