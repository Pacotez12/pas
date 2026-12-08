use pasd::pr::watch::{PrColor, parse_pr};
use pasd::pr::{
    gh::{GhError, GhRunner},
    watch::refresh,
};
use std::{os::unix::process::ExitStatusExt, path::Path, process::Output, time::Duration};

#[test]
fn failed_check_takes_priority_over_comments_and_running() {
    let data = serde_json::json!({"number": 54, "url": "https://github.com/o/r/pull/54", "state": "OPEN", "isDraft": false, "statusCheckRollup": [
        {"__typename":"CheckRun", "name":"test", "status":"COMPLETED", "conclusion":"FAILURE"},
        {"__typename":"CheckRun", "name":"build", "status":"IN_PROGRESS", "conclusion":""}
    ]});
    let pr = parse_pr(&data, 1).unwrap();
    assert_eq!(pr.color(), PrColor::Err);
    assert_eq!(pr.checks.len(), 2);
}

#[test]
fn refresh_fetches_pr_and_review_comments() {
    struct Fake;
    impl GhRunner for Fake {
        fn run(&self, _: &Path, args: &[&str], _: Duration) -> Result<Output, GhError> {
            let value = if args[0] == "pr" {
                serde_json::json!({"number":54,"url":"https://github.com/o/r/pull/54","state":"OPEN","isDraft":false,"statusCheckRollup":[]})
            } else if args[1] == "graphql" {
                serde_json::json!({"data":{"repository":{"pullRequest":{"reviewThreads":{"nodes":[{"isResolved":false,"comments":{"nodes":[{"databaseId":7}]}}]}}}}})
            } else {
                assert_eq!(args, &["api", "repos/o/r/pulls/54/comments"]);
                serde_json::json!([{"id":7,"path":"app.rs","line":18,"body":"Falta algo"}])
            };
            Ok(Output {
                status: std::process::ExitStatus::from_raw(0),
                stdout: serde_json::to_vec(&value).unwrap(),
                stderr: vec![],
            })
        }
    }
    let (state, comments) = refresh(&Fake, Path::new("."), "topic", "o", "r").unwrap();
    assert_eq!(state.number, 54);
    assert_eq!(state.unresolved_comments, 1);
    assert_eq!(comments[0].body, "Falta algo");
}

#[test]
fn failed_check_retains_run_id_for_log_retrieval() {
    let data = serde_json::json!({"number":54,"url":"https://github.com/o/r/pull/54","state":"OPEN","isDraft":false,"statusCheckRollup":[{"name":"tests","status":"COMPLETED","conclusion":"FAILURE","detailsUrl":"https://github.com/o/r/actions/runs/12345/job/99"}]});
    let pr = parse_pr(&data, 0).unwrap();
    assert_eq!(pr.checks[0].run_id, Some(12345));
}

#[test]
fn merged_pr_is_green_even_if_old_check_failed() {
    let data = serde_json::json!({"number":54,"url":"https://github.com/o/r/pull/54","state":"MERGED","isDraft":false,"statusCheckRollup":[{"name":"tests","conclusion":"FAILURE"}]});
    assert_eq!(parse_pr(&data, 1).unwrap().color(), PrColor::Ok);
}

#[test]
fn resolved_review_threads_are_not_reported_as_new() {
    struct Fake;
    impl GhRunner for Fake {
        fn run(&self, _: &Path, args: &[&str], _: Duration) -> Result<Output, GhError> {
            let value = match args[0] {
                "pr" => {
                    serde_json::json!({"number":54,"url":"https://github.com/o/r/pull/54","state":"OPEN","isDraft":false,"statusCheckRollup":[]})
                }
                _ if args[1] == "graphql" => {
                    serde_json::json!({"data":{"repository":{"pullRequest":{"reviewThreads":{"nodes":[{"isResolved":true,"comments":{"nodes":[{"databaseId":7}]}},{"isResolved":false,"comments":{"nodes":[{"databaseId":8}]}}]}}}}})
                }
                _ => {
                    serde_json::json!([{"id":7,"path":"a.rs","line":1,"body":"resuelto"},{"id":8,"path":"b.rs","line":2,"body":"pendiente"}])
                }
            };
            Ok(Output {
                status: std::process::ExitStatus::from_raw(0),
                stdout: serde_json::to_vec(&value).unwrap(),
                stderr: vec![],
            })
        }
    }
    let (state, comments) = refresh(&Fake, Path::new("."), "topic", "o", "r").unwrap();
    assert_eq!(state.unresolved_comments, 1);
    assert_eq!(comments[0].id, 8);
}
