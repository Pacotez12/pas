use pas_core::protocol::AgentKind;
use pasd::launch::{Initial, command_with_initial};
use pasd::open::LaunchRequest;
use std::path::PathBuf;

#[test]
fn initial_arguments_keep_trailing_flags_literal() {
    assert_eq!(
        command_with_initial(
            vec!["claude".into(), "--verbose".into()],
            AgentKind::Claude,
            Some(Initial {
                text: "--draft".into(),
                submit: true
            })
        )
        .0,
        vec!["claude", "--verbose", "--", "--draft"]
    );
    assert_eq!(
        command_with_initial(
            vec!["codex".into()],
            AgentKind::Codex,
            Some(Initial {
                text: "hola".into(),
                submit: false
            })
        )
        .1
        .unwrap()
        .text,
        "hola"
    );
    assert_eq!(
        command_with_initial(
            vec!["agy".into()],
            AgentKind::Agy,
            Some(Initial {
                text: "hola".into(),
                submit: true
            })
        )
        .1
        .unwrap()
        .submit,
        true
    );
}

#[test]
fn launch_request_carries_initial_without_losing_it() {
    let request = LaunchRequest {
        program: PathBuf::from("agent"),
        args: Vec::new(),
        cwd: None,
        initial: Some(Initial {
            text: "hola".into(),
            submit: true,
        }),
    };
    assert_eq!(request.initial.unwrap().text, "hola");
}
