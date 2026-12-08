use pas_core::protocol::AgentKind;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Initial {
    pub text: String,
    pub submit: bool,
}

pub fn command_with_initial(
    mut command: Vec<String>,
    agent: AgentKind,
    initial: Option<Initial>,
) -> (Vec<String>, Option<Initial>) {
    let Some(initial) = initial else {
        return (command, None);
    };
    if initial.submit {
        let text = initial.text.clone();
        match agent {
            AgentKind::Claude => {
                command.push("--".into());
                command.push(text);
            }
            AgentKind::Codex => command.push(text),
            AgentKind::Agy => {}
        }
        (
            command,
            if agent == AgentKind::Agy {
                Some(initial)
            } else {
                None
            },
        )
    } else if agent == AgentKind::Claude {
        command.push("--prefill".into());
        command.push(initial.text);
        (command, None)
    } else {
        (command, Some(initial))
    }
}
