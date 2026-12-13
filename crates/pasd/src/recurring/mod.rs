pub mod runner;
pub mod schedule;

use chrono::{DateTime, Local, LocalResult, TimeZone};
use pas_core::protocol::{AgentKind, Mode};
use serde::{Deserialize, Deserializer, Serialize};

use schedule::Schedule;

pub const MAX_RECURRING_TASKS: usize = 20;
pub const MAX_RUNS_PER_TASK: usize = 100;
pub const LIST_RUNS_LIMIT: usize = 14;

pub trait Clock: Send + Sync {
    fn now_unix(&self) -> i64;
}

#[derive(Debug, Default)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_unix(&self) -> i64 {
        crate::quota::now_unix_secs()
    }
}

pub fn local_at(ts: i64) -> DateTime<Local> {
    match Local.timestamp_opt(ts, 0) {
        LocalResult::Single(dt) => dt,
        LocalResult::Ambiguous(earliest, _) => earliest,
        LocalResult::None => DateTime::from_timestamp(ts, 0)
            .map(|utc| utc.with_timezone(&Local))
            .unwrap_or_else(Local::now),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecurringTask {
    pub id: String,
    pub name: String,
    pub prompt: String,
    pub schedule: Schedule,
    pub project_id: String,
    pub worktree_path: Option<String>,
    pub agent: AgentKind,
    pub account_id: Option<String>,
    pub mode: Mode,
    pub fresh_session: bool,
    pub session_id: Option<String>,
    pub notify: bool,
    pub enabled: bool,
    pub skip_next_at: Option<i64>,
    #[serde(skip)]
    pub anchor_at: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunState {
    Running,
    Done,
    Skipped,
    Failed,
}

impl RunState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Done => "done",
            Self::Skipped => "skipped",
            Self::Failed => "failed",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "running" => Some(Self::Running),
            "done" => Some(Self::Done),
            "skipped" => Some(Self::Skipped),
            "failed" => Some(Self::Failed),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecurringRun {
    pub id: String,
    pub task_id: String,
    pub due_at: i64,
    pub state: RunState,
    pub reason: Option<String>,
    pub session_id: Option<String>,
    pub summary: Option<String>,
    pub started_at: Option<i64>,
    pub finished_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecurringTaskView {
    #[serde(flatten)]
    pub task: RecurringTask,
    pub next_at: Option<i64>,
    pub runs: Vec<RecurringRun>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
pub struct RecurringCreateParams {
    pub name: String,
    pub prompt: String,
    pub schedule: Schedule,
    pub project_id: String,
    #[serde(default)]
    pub worktree_path: Option<String>,
    pub agent: AgentKind,
    #[serde(default)]
    pub account_id: Option<String>,
    pub mode: Mode,
    #[serde(default = "default_true")]
    pub fresh_session: bool,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default = "default_true")]
    pub notify: bool,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Deserialize)]
pub struct RecurringUpdateParams {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub prompt: Option<String>,
    #[serde(default)]
    pub schedule: Option<Schedule>,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub worktree_path: Option<Option<String>>,
    #[serde(default)]
    pub agent: Option<AgentKind>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub account_id: Option<Option<String>>,
    #[serde(default)]
    pub mode: Option<Mode>,
    #[serde(default)]
    pub fresh_session: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub session_id: Option<Option<String>>,
    #[serde(default)]
    pub notify: Option<bool>,
    #[serde(default)]
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RecurringSetEnabledParams {
    pub id: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RecurringPreviewParams {
    pub schedule: Schedule,
    #[serde(default = "default_preview_count")]
    pub count: usize,
    #[serde(default)]
    pub from: Option<i64>,
}

fn default_preview_count() -> usize {
    5
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct RecurringWeekParams {
    #[serde(default)]
    pub from: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecurringWeekItem {
    pub task_id: String,
    pub task_name: String,
    pub agent: AgentKind,
    pub account_id: Option<String>,
    pub mode: Mode,
    pub enabled: bool,
    pub due_at: i64,
    pub status: String,
    pub run: Option<RecurringRun>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecurringWeekResult {
    pub from: i64,
    pub to: i64,
    pub items: Vec<RecurringWeekItem>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum RecurringTryParams {
    Wrapped { draft: RecurringCreateParams },
    Direct(RecurringCreateParams),
}

impl RecurringTryParams {
    pub fn into_draft(self) -> RecurringCreateParams {
        match self {
            Self::Wrapped { draft } | Self::Direct(draft) => draft,
        }
    }
}

pub fn local_midnight(ts: i64) -> i64 {
    let dt = local_at(ts);
    let naive = dt
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .expect("valid midnight");
    match Local.from_local_datetime(&naive) {
        LocalResult::Single(d) => d.timestamp(),
        LocalResult::Ambiguous(earliest, _) => earliest.timestamp(),
        LocalResult::None => dt.timestamp(),
    }
}

pub fn build_week(
    tasks: &[RecurringTask],
    runs: &[RecurringRun],
    from: i64,
    to: i64,
    now: i64,
) -> RecurringWeekResult {
    use std::collections::{HashMap, HashSet};

    let by_id: HashMap<&str, &RecurringTask> = tasks.iter().map(|t| (t.id.as_str(), t)).collect();
    let mut items = Vec::new();
    let mut seen: HashSet<(String, i64)> = HashSet::new();

    for run in runs {
        let Some(task) = by_id.get(run.task_id.as_str()) else {
            continue;
        };
        seen.insert((run.task_id.clone(), run.due_at));
        items.push(RecurringWeekItem {
            task_id: task.id.clone(),
            task_name: task.name.clone(),
            agent: task.agent,
            account_id: task.account_id.clone(),
            mode: task.mode,
            enabled: task.enabled,
            due_at: run.due_at,
            status: run.state.as_str().to_string(),
            run: Some(run.clone()),
        });
    }

    let start_ts = if from > now { from - 1 } else { now };
    for task in tasks.iter().filter(|t| t.enabled) {
        let mut cursor = local_at(start_ts);
        loop {
            let next = task.schedule.next_after(cursor);
            let due_at = next.timestamp();
            if due_at >= to {
                break;
            }
            if due_at >= from && seen.insert((task.id.clone(), due_at)) {
                let status = if task.skip_next_at == Some(due_at) {
                    "skipped"
                } else {
                    "scheduled"
                };
                items.push(RecurringWeekItem {
                    task_id: task.id.clone(),
                    task_name: task.name.clone(),
                    agent: task.agent,
                    account_id: task.account_id.clone(),
                    mode: task.mode,
                    enabled: task.enabled,
                    due_at,
                    status: status.to_string(),
                    run: None,
                });
            }
            cursor = next;
        }
    }

    items.sort_by(|a, b| {
        a.due_at
            .cmp(&b.due_at)
            .then_with(|| a.task_id.cmp(&b.task_id))
    });
    RecurringWeekResult { from, to, items }
}

pub fn preview_schedule(
    schedule: &Schedule,
    count: usize,
    from: Option<i64>,
    clock: &dyn Clock,
) -> Result<Vec<i64>, schedule::ScheduleError> {
    schedule.validate()?;
    let start = from.unwrap_or_else(|| clock.now_unix());
    let dt = local_at(start);
    Ok(schedule
        .upcoming(dt, count)
        .into_iter()
        .map(|d| d.timestamp())
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manager::Manager;
    use crate::rpc::dispatch;
    use crate::store::Store;
    use chrono::Timelike;
    use pas_core::protocol::{METHOD_PROJECT_ADD, Request};
    use serde_json::{Value, json};
    use std::fs;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicI64, Ordering};
    use tempfile::tempdir;

    struct FakeClock(AtomicI64);

    impl FakeClock {
        fn new(ts: i64) -> Self {
            Self(AtomicI64::new(ts))
        }
        fn set(&self, ts: i64) {
            self.0.store(ts, Ordering::Release);
        }
    }

    impl Clock for FakeClock {
        fn now_unix(&self) -> i64 {
            self.0.load(Ordering::Acquire)
        }
    }

    fn req(method: &str, params: Value) -> Request {
        Request {
            jsonrpc: "2.0".into(),
            id: 1,
            method: method.into(),
            params,
        }
    }

    async fn call(mgr: &Arc<Manager>, method: &str, params: Value) -> Result<Value, String> {
        let r = dispatch(mgr, req(method, params)).await;
        match r.error {
            Some(e) => Err(e.message),
            None => Ok(r.result.unwrap()),
        }
    }

    async fn setup_with_clock(
        ts: i64,
    ) -> (tempfile::TempDir, Arc<Manager>, String, Arc<FakeClock>) {
        let root = tempdir().unwrap();
        let clock = Arc::new(FakeClock::new(ts));
        let mgr = Manager::with_clock(
            200,
            Store::open(&root.path().join("data/pas.db")).unwrap(),
            Some(root.path().join("acc")),
            clock.clone(),
        );
        let p = root.path().join("repo");
        fs::create_dir_all(p.join(".git")).unwrap();
        let pid = call(&mgr, METHOD_PROJECT_ADD, json!({ "path": p }))
            .await
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        (root, mgr, pid, clock)
    }

    fn draft(pid: &str, name: &str) -> Value {
        json!({
            "name": name,
            "prompt": "Revisá los PRs abiertos",
            "project_id": pid,
            "agent": "claude",
            "mode": "chat",
            "schedule": { "kind": "days_at", "days": 31, "time": "08:30" }
        })
    }

    #[tokio::test]
    async fn create_validates_and_caps_20() {
        let now = Local
            .with_ymd_and_hms(2026, 12, 7, 8, 0, 0)
            .single()
            .unwrap()
            .timestamp();
        let (_root, mgr, pid, _clock) = setup_with_clock(now).await;

        let mut bad_days = draft(&pid, "x");
        bad_days["schedule"]["days"] = json!(0);
        assert!(
            call(&mgr, "recurring.create", bad_days)
                .await
                .unwrap_err()
                .to_lowercase()
                .contains("día")
        );

        let mut bad_prompt = draft(&pid, "x");
        bad_prompt["prompt"] = json!("  ");
        assert!(
            call(&mgr, "recurring.create", bad_prompt)
                .await
                .unwrap_err()
                .to_lowercase()
                .contains("pedido")
        );

        let mut bad_n = draft(&pid, "x");
        bad_n["schedule"] = json!({"kind": "every_hours", "n": 5, "from": "08:00", "to": "20:00"});
        assert!(
            call(&mgr, "recurring.create", bad_n)
                .await
                .unwrap_err()
                .to_lowercase()
                .contains("horas")
        );

        for i in 0..20 {
            call(&mgr, "recurring.create", draft(&pid, &format!("t{i}")))
                .await
                .unwrap();
        }
        let err = call(&mgr, "recurring.create", draft(&pid, "t21"))
            .await
            .unwrap_err();
        assert_eq!(
            err,
            "Llegaste a 20 tareas recurrentes. Borrá o pausá alguna para crear otra."
        );
    }

    #[tokio::test]
    async fn list_has_next_at_and_last_14() {
        let now = Local
            .with_ymd_and_hms(2026, 12, 7, 8, 0, 0)
            .single()
            .unwrap()
            .timestamp();
        let (_root, mgr, pid, _clock) = setup_with_clock(now).await;

        let created = call(&mgr, "recurring.create", draft(&pid, "PRs"))
            .await
            .unwrap();
        let tid = created["id"].as_str().unwrap();

        for i in 0..18 {
            mgr.store()
                .recurring_insert_run(
                    &format!("r{i}"),
                    tid,
                    now - (18 - i) * 60,
                    RunState::Done,
                    None,
                    None,
                    Some(&format!("ok {i}")),
                    Some(now - (18 - i) * 60),
                    Some(now - (18 - i) * 60 + 5),
                    false,
                )
                .unwrap();
        }

        let list = call(&mgr, "recurring.list", json!({})).await.unwrap();
        let arr = list.as_array().unwrap();
        assert_eq!(arr.len(), 1);
        assert!(arr[0]["next_at"].as_i64().unwrap() > now);
        let runs = arr[0]["runs"].as_array().unwrap();
        assert_eq!(runs.len(), 14);
        assert_eq!(runs[0]["summary"].as_str(), Some("ok 17"));
    }

    #[tokio::test]
    async fn preview_returns_5() {
        let now = Local
            .with_ymd_and_hms(2026, 12, 7, 9, 0, 0)
            .single()
            .unwrap()
            .timestamp();
        let (_root, mgr, _pid, _clock) = setup_with_clock(now).await;

        let res = call(
            &mgr,
            "recurring.preview",
            json!({ "schedule": { "kind": "days_at", "days": 31, "time": "08:30" }, "count": 5 }),
        )
        .await
        .unwrap();
        let arr = res.as_array().unwrap();
        assert_eq!(arr.len(), 5);
        for ts in arr {
            let dt = local_at(ts.as_i64().unwrap());
            assert_eq!((dt.hour(), dt.minute()), (8, 30));
            assert!(ts.as_i64().unwrap() > now);
        }
    }

    #[tokio::test]
    async fn week_merges_due_and_runs() {
        let from_dt = Local
            .with_ymd_and_hms(2026, 12, 7, 0, 0, 0)
            .single()
            .unwrap();
        let now_dt = Local
            .with_ymd_and_hms(2026, 12, 7, 10, 0, 0)
            .single()
            .unwrap();
        let (_root, mgr, pid, _clock) = setup_with_clock(now_dt.timestamp()).await;

        let created = call(&mgr, "recurring.create", draft(&pid, "PRs"))
            .await
            .unwrap();
        let tid = created["id"].as_str().unwrap();

        let morning_due = Local
            .with_ymd_and_hms(2026, 12, 7, 8, 30, 0)
            .single()
            .unwrap()
            .timestamp();
        mgr.store()
            .recurring_insert_run(
                "r-morning",
                tid,
                morning_due,
                RunState::Done,
                None,
                None,
                Some("todo bien"),
                Some(morning_due),
                Some(morning_due + 10),
                false,
            )
            .unwrap();

        let week = call(
            &mgr,
            "recurring.week",
            json!({ "from": from_dt.timestamp() }),
        )
        .await
        .unwrap();
        let items = week["items"].as_array().unwrap();
        assert!(
            items
                .iter()
                .any(|i| i["due_at"] == morning_due && i["status"] == "done")
        );
        let tue_due = Local
            .with_ymd_and_hms(2026, 12, 8, 8, 30, 0)
            .single()
            .unwrap()
            .timestamp();
        assert!(
            items
                .iter()
                .any(|i| i["due_at"] == tue_due && i["status"] == "scheduled")
        );
    }

    #[tokio::test]
    async fn set_enabled_and_skip_next() {
        let now = Local
            .with_ymd_and_hms(2026, 12, 7, 8, 0, 0)
            .single()
            .unwrap()
            .timestamp();
        let (_root, mgr, pid, _clock) = setup_with_clock(now).await;

        let created = call(&mgr, "recurring.create", draft(&pid, "PRs"))
            .await
            .unwrap();
        let id = created["id"].as_str().unwrap();
        let next = created["next_at"].as_i64().unwrap();

        let skipped = call(&mgr, "recurring.skip_next", json!({ "id": id }))
            .await
            .unwrap();
        assert_eq!(skipped["skip_next_at"].as_i64(), Some(next));

        let paused = call(
            &mgr,
            "recurring.set_enabled",
            json!({ "id": id, "enabled": false }),
        )
        .await
        .unwrap();
        assert_eq!(paused["enabled"], false);
        assert!(paused["next_at"].is_null());

        let resumed = call(
            &mgr,
            "recurring.set_enabled",
            json!({ "id": id, "enabled": true }),
        )
        .await
        .unwrap();
        assert_eq!(resumed["enabled"], true);
        assert!(resumed["next_at"].as_i64().is_some());
    }

    #[tokio::test]
    async fn delete_keeps_no_orphan_runs() {
        let now = Local
            .with_ymd_and_hms(2026, 12, 7, 8, 0, 0)
            .single()
            .unwrap()
            .timestamp();
        let (_root, mgr, pid, _clock) = setup_with_clock(now).await;

        let created = call(&mgr, "recurring.create", draft(&pid, "PRs"))
            .await
            .unwrap();
        let id = created["id"].as_str().unwrap();
        mgr.store()
            .recurring_insert_run(
                "r1",
                id,
                now,
                RunState::Done,
                None,
                None,
                Some("ok"),
                Some(now),
                Some(now + 1),
                false,
            )
            .unwrap();

        call(&mgr, "recurring.delete", json!({ "id": id }))
            .await
            .unwrap();
        assert!(mgr.store().recurring_list_runs(id, 100).unwrap().is_empty());
        assert_eq!(mgr.store().recurring_count_all_runs().unwrap(), 0);
    }

    #[tokio::test]
    async fn edit_while_running_keeps_run() {
        let now = Local
            .with_ymd_and_hms(2026, 12, 7, 8, 30, 0)
            .single()
            .unwrap()
            .timestamp();
        let (_root, mgr, pid, clock) = setup_with_clock(now).await;

        let created = call(&mgr, "recurring.create", draft(&pid, "PRs"))
            .await
            .unwrap();
        let id = created["id"].as_str().unwrap();
        mgr.store()
            .recurring_insert_run(
                "r-run",
                id,
                now,
                RunState::Running,
                None,
                Some("s1"),
                None,
                Some(now),
                None,
                false,
            )
            .unwrap();

        let later = Local
            .with_ymd_and_hms(2026, 12, 7, 8, 35, 0)
            .single()
            .unwrap()
            .timestamp();
        clock.set(later);

        let updated = call(
            &mgr,
            "recurring.update",
            json!({
                "id": id,
                "schedule": { "kind": "every_hours", "n": 2, "from": "08:00", "to": "20:00" }
            }),
        )
        .await
        .unwrap();

        let runs = updated["runs"].as_array().unwrap();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0]["id"], "r-run");
        assert_eq!(runs[0]["state"], "running");

        let expected_next = Local
            .with_ymd_and_hms(2026, 12, 7, 10, 0, 0)
            .single()
            .unwrap()
            .timestamp();
        assert_eq!(updated["next_at"].as_i64(), Some(expected_next));
    }
}
