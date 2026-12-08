use super::gh::{GhRunner, PrError};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{path::Path, time::Duration};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReviewComment {
    pub id: u64,
    pub path: String,
    pub line: u64,
    pub body: String,
}

pub fn refresh(
    gh: &dyn GhRunner,
    cwd: &Path,
    branch: &str,
    owner: &str,
    repo: &str,
) -> Result<(PrState, Vec<ReviewComment>), PrError> {
    let output = gh.run(
        cwd,
        &[
            "pr",
            "view",
            branch,
            "--json",
            "number,state,isDraft,url,statusCheckRollup,reviewDecision,reviews,comments",
        ],
        Duration::from_secs(20),
    )?;
    if !output.status.success() {
        return Err(PrError::Query);
    }
    let value: Value = serde_json::from_slice(&output.stdout).map_err(|_| PrError::Query)?;
    let number = value["number"].as_u64().ok_or(PrError::Query)?;
    let endpoint = format!("repos/{owner}/{repo}/pulls/{number}/comments");
    let output = gh.run(cwd, &["api", &endpoint], Duration::from_secs(20))?;
    if !output.status.success() {
        return Err(PrError::Query);
    }
    let values: Vec<Value> = serde_json::from_slice(&output.stdout).map_err(|_| PrError::Query)?;
    let query = "query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$number){reviewThreads(first:100){nodes{isResolved comments(first:1){nodes{databaseId}}}}}}}";
    let owner_arg = format!("owner={owner}");
    let repo_arg = format!("repo={repo}");
    let number_arg = format!("number={number}");
    let query_arg = format!("query={query}");
    let output = gh.run(
        cwd,
        &[
            "api",
            "graphql",
            "-f",
            &query_arg,
            "-f",
            &owner_arg,
            "-f",
            &repo_arg,
            "-F",
            &number_arg,
        ],
        Duration::from_secs(20),
    )?;
    if !output.status.success() {
        return Err(PrError::Query);
    }
    let threads: Value = serde_json::from_slice(&output.stdout).map_err(|_| PrError::Query)?;
    let nodes = threads["data"]["repository"]["pullRequest"]["reviewThreads"]["nodes"]
        .as_array()
        .ok_or(PrError::Query)?;
    let unresolved: std::collections::HashSet<u64> = nodes
        .iter()
        .filter(|v| v["isResolved"].as_bool() == Some(false))
        .filter_map(|v| v["comments"]["nodes"][0]["databaseId"].as_u64())
        .collect();
    let comments: Vec<ReviewComment> = values
        .iter()
        .filter(|v| v["id"].as_u64().is_some_and(|id| unresolved.contains(&id)))
        .filter_map(|v| {
            Some(ReviewComment {
                id: v["id"].as_u64()?,
                path: v["path"].as_str()?.into(),
                line: v["line"].as_u64().or_else(|| v["original_line"].as_u64())?,
                body: v["body"].as_str()?.into(),
            })
        })
        .collect();
    let state =
        parse_pr(&value, comments.len().min(u32::MAX as usize) as u32).ok_or(PrError::Query)?;
    Ok((state, comments))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CheckState {
    Pending,
    Running,
    Ok,
    Failed,
    Skipped,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Check {
    pub name: String,
    pub state: CheckState,
    pub secs: Option<u64>,
    pub run_id: Option<u64>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrState {
    pub number: u64,
    pub url: String,
    pub state: String,
    pub draft: bool,
    pub checks: Vec<Check>,
    pub unresolved_comments: u32,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrColor {
    Err,
    Need,
    Work,
    Ok,
}
impl PrState {
    pub fn color(&self) -> PrColor {
        if self.state == "merged" {
            PrColor::Ok
        } else if self.checks.iter().any(|c| c.state == CheckState::Failed) {
            PrColor::Err
        } else if self.unresolved_comments > 0 {
            PrColor::Need
        } else if self
            .checks
            .iter()
            .any(|c| matches!(c.state, CheckState::Running | CheckState::Pending))
        {
            PrColor::Work
        } else {
            PrColor::Ok
        }
    }
}
pub fn parse_pr(value: &Value, unresolved_comments: u32) -> Option<PrState> {
    let checks = value["statusCheckRollup"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|v| {
            let raw = v["conclusion"]
                .as_str()
                .filter(|s| !s.is_empty())
                .or_else(|| v["status"].as_str())
                .or_else(|| v["state"].as_str())
                .unwrap_or("PENDING");
            let state = match raw {
                "SUCCESS" => CheckState::Ok,
                "FAILURE" | "ERROR" | "TIMED_OUT" | "ACTION_REQUIRED" | "CANCELLED" => {
                    CheckState::Failed
                }
                "SKIPPED" | "NEUTRAL" => CheckState::Skipped,
                "IN_PROGRESS" => CheckState::Running,
                _ => CheckState::Pending,
            };
            Check {
                name: v["name"]
                    .as_str()
                    .or_else(|| v["context"].as_str())
                    .unwrap_or("")
                    .to_owned(),
                state,
                secs: None,
                run_id: v["detailsUrl"]
                    .as_str()
                    .and_then(|url| url.split("/actions/runs/").nth(1))
                    .and_then(|suffix| suffix.split('/').next())
                    .and_then(|id| id.parse().ok()),
            }
        })
        .collect();
    Some(PrState {
        number: value["number"].as_u64()?,
        url: value["url"].as_str()?.to_owned(),
        state: value["state"].as_str()?.to_lowercase(),
        draft: value["isDraft"].as_bool()?,
        checks,
        unresolved_comments,
    })
}
