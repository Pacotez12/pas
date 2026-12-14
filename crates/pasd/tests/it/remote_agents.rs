use pasd::ssh::remote_agents::{
    AgentAvailability, RemoteConnectionPlan, build_agent_probe_command,
    build_remote_connection_plan, parse_agent_probe_output,
};
use std::path::Path;

#[test]
fn agent_probe_marks_missing_tools_without_losing_host_context() {
    assert_eq!(
        build_agent_probe_command(),
        "for agent in claude codex agy; do if command -v \"$agent\" >/dev/null 2>&1; then printf '%s=1\\n' \"$agent\"; else printf '%s=0\\n' \"$agent\"; fi; done"
    );
    assert_eq!(
        parse_agent_probe_output("claude=1\ncodex=0\nagy=1\n"),
        AgentAvailability {
            claude: true,
            codex: false,
            agy: true,
        }
    );
}

#[test]
fn remote_connection_plan_uses_private_runtime_paths_and_explicit_forward() {
    let plan = build_remote_connection_plan(
        "host-alfa",
        "2.4.0",
        Path::new("/run/user/1000/pas"),
        Path::new("/srv/tester"),
    )
    .unwrap();

    assert_eq!(
        plan,
        RemoteConnectionPlan {
            host_id: "host-alfa".into(),
            version_dir: "/srv/tester/.local/share/pas-remote/2.4.0".into(),
            remote_socket: "/srv/tester/.local/share/pas-remote/2.4.0/pasd.sock".into(),
            local_socket: "/run/user/1000/pas/remote-host-alfa.sock".into(),
        }
    );
    assert!(plan.local_socket.starts_with("/run/user/1000/pas/"));
    assert_eq!(
        plan.remote_socket
            .file_name()
            .and_then(|name| name.to_str()),
        Some("pasd.sock")
    );
}

#[test]
fn remote_connection_plan_rejects_path_traversal_in_version_or_host_id() {
    assert!(
        build_remote_connection_plan(
            "host/alfa",
            "2.4.0",
            Path::new("/tmp/pas"),
            Path::new("/srv/tester"),
        )
        .is_err()
    );
    assert!(
        build_remote_connection_plan(
            "host-alfa",
            "../2.4.0",
            Path::new("/tmp/pas"),
            Path::new("/srv/tester"),
        )
        .is_err()
    );
}
