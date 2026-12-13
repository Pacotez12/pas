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
