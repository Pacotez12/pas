use std::cmp::Reverse;
use std::collections::HashMap;
use std::path::PathBuf;

use chrono::{Datelike, Local, TimeZone, Timelike};
use pas_core::protocol::{
    AgentKind, UsageDay, UsageProjectItem, UsageQueryParams, UsageQueryResult, UsageRow,
    UsageTotals,
};

use crate::store::{Store, StoreError, UsageHourlyRow};

fn sum_totals(rows: &[UsageHourlyRow]) -> UsageTotals {
    let mut totals = UsageTotals::default();
    for r in rows {
        totals.turns += r.turns;
        totals.input += r.input;
        totals.cached_input += r.cached_input;
        totals.cache_write += r.cache_write;
        totals.output += r.output;
    }
    totals
}

pub fn query_usage(
    store: &Store,
    params: &UsageQueryParams,
) -> Result<UsageQueryResult, StoreError> {
    let account_id = params
        .account_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let current_rows = store.usage_query_rows(params.from, params.to, account_id, params.agent)?;

    let span = (params.to - params.from).max(0);
    let prev_from = params.from.saturating_sub(span);
    let prev_rows = store.usage_query_rows(prev_from, params.from, account_id, params.agent)?;

    let totals = sum_totals(&current_rows);
    let previous = sum_totals(&prev_rows);

    let mut heat = [[0u64; 24]; 7];

    #[derive(Default)]
    struct DayAcc {
        ts: i64,
        turns: u64,
        input: u64,
        cached_input: u64,
        cache_write: u64,
        output: u64,
        project_output: HashMap<String, u64>,
    }
    let mut days: HashMap<String, DayAcc> = HashMap::new();

    #[derive(Default)]
    struct ProjAcc {
        turns: u64,
        input: u64,
        cached_input: u64,
        cache_write: u64,
        output: u64,
    }
    let mut by_project_map: HashMap<(Option<String>, Option<String>, Option<String>), ProjAcc> =
        HashMap::new();

    #[derive(Default)]
    struct RowAcc {
        turns: u64,
        input: u64,
        cached_input: u64,
        cache_write: u64,
        output: u64,
    }
    let mut rows_map: HashMap<(Option<String>, Option<String>, AgentKind, Option<String>), RowAcc> =
        HashMap::new();

    for r in &current_rows {
        if let Some(dt) = Local.timestamp_opt(r.hour, 0).earliest() {
            let day_idx = dt.weekday().num_days_from_monday() as usize;
            let hour_idx = dt.hour() as usize;
            if day_idx < 7 && hour_idx < 24 {
                heat[day_idx][hour_idx] += r.turns;
            }
            let date_str = dt.format("%Y-%m-%d").to_string();
            let day_start = r.hour - (dt.hour() as i64 * 3600);
            let day_entry = days.entry(date_str).or_insert_with(|| DayAcc {
                ts: day_start,
                ..Default::default()
            });
            day_entry.turns += r.turns;
            day_entry.input += r.input;
            day_entry.cached_input += r.cached_input;
            day_entry.cache_write += r.cache_write;
            day_entry.output += r.output;
            if let Some(ref pid) = r.project_id {
                *day_entry.project_output.entry(pid.clone()).or_insert(0) += r.output;
            }
        }

        let proj_entry = by_project_map
            .entry((
                r.project_id.clone(),
                r.worktree_path.clone(),
                r.folder_path.clone(),
            ))
            .or_default();
        proj_entry.turns += r.turns;
        proj_entry.input += r.input;
        proj_entry.cached_input += r.cached_input;
        proj_entry.cache_write += r.cache_write;
        proj_entry.output += r.output;

        let row_entry = rows_map
            .entry((
                r.project_id.clone(),
                r.folder_path.clone(),
                r.agent,
                r.account_id.clone(),
            ))
            .or_default();
        row_entry.turns += r.turns;
        row_entry.input += r.input;
        row_entry.cached_input += r.cached_input;
        row_entry.cache_write += r.cache_write;
        row_entry.output += r.output;
    }

    let mut by_day: Vec<UsageDay> = days
        .into_iter()
        .map(|(date, acc)| {
            let top_project_id = acc
                .project_output
                .into_iter()
                .max_by(|(pid_a, out_a), (pid_b, out_b)| {
                    out_a.cmp(out_b).then_with(|| pid_b.cmp(pid_a))
                })
                .map(|(pid, _)| pid);
            UsageDay {
                date,
                ts: acc.ts,
                turns: acc.turns,
                input: acc.input,
                cached_input: acc.cached_input,
                cache_write: acc.cache_write,
                output: acc.output,
                top_project_id,
            }
        })
        .collect();
    by_day.sort_by_key(|d| d.ts);

    let mut by_project: Vec<UsageProjectItem> = by_project_map
        .into_iter()
        .map(
            |((project_id, worktree_path, folder_path), acc)| UsageProjectItem {
                project_id,
                worktree_path: worktree_path.map(PathBuf::from),
                folder_path: folder_path.map(PathBuf::from),
                turns: acc.turns,
                input: acc.input,
                cached_input: acc.cached_input,
                cache_write: acc.cache_write,
                output: acc.output,
            },
        )
        .collect();
    by_project.sort_by(|a, b| {
        a.project_id
            .is_none()
            .cmp(&b.project_id.is_none())
            .then_with(|| Reverse(a.output).cmp(&Reverse(b.output)))
            .then_with(|| a.project_id.cmp(&b.project_id))
            .then_with(|| a.worktree_path.cmp(&b.worktree_path))
            .then_with(|| a.folder_path.is_none().cmp(&b.folder_path.is_none()))
            .then_with(|| a.folder_path.cmp(&b.folder_path))
    });

    let mut rows: Vec<UsageRow> = rows_map
        .into_iter()
        .map(|((project_id, folder_path, agent, account_id), acc)| {
            let total_in = acc.input + acc.cached_input + acc.cache_write;
            let cache_ratio = if total_in == 0 {
                0.0
            } else {
                acc.cached_input as f64 / total_in as f64
            };
            UsageRow {
                project_id,
                folder_path: folder_path.map(PathBuf::from),
                agent,
                account_id,
                turns: acc.turns,
                output: acc.output,
                cache_ratio,
            }
        })
        .collect();
    rows.sort_by(|a, b| {
        a.project_id
            .is_none()
            .cmp(&b.project_id.is_none())
            .then_with(|| Reverse(a.output).cmp(&Reverse(b.output)))
            .then_with(|| a.project_id.cmp(&b.project_id))
            .then_with(|| a.folder_path.cmp(&b.folder_path))
            .then_with(|| a.agent.as_str().cmp(b.agent.as_str()))
    });

    let scanned_at = store.usage_scanned_at()?;
    let unreadable = store.usage_unreadable_counts()?;

    Ok(UsageQueryResult {
        totals,
        previous,
        by_day,
        by_project,
        heat,
        rows,
        scanned_at,
        unreadable,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{Datelike, Local, TimeZone, Timelike};
    use pas_core::protocol::AgentKind;
    use std::path::PathBuf;

    use crate::store::{UsageFileState, UsageHourlyDelta};

    fn seed(store: &Store, rows: &[UsageHourlyDelta]) {
        let mut st = UsageFileState {
            file_id: 0,
            path: PathBuf::from("/tmp/seed.jsonl"),
            agent: AgentKind::Claude,
            account_id: Some("a1".into()),
            inode: 1,
            size: 100,
            offset: 100,
            last_ids: vec![],
            last_cwd: None,
            unreadable: false,
        };
        store.usage_commit_batch(&mut st, rows).unwrap();
    }

    fn delta(
        hour: i64,
        project_id: Option<&str>,
        agent: AgentKind,
        account_id: Option<&str>,
        turns: u64,
        output: u64,
    ) -> UsageHourlyDelta {
        UsageHourlyDelta {
            hour,
            project_id: project_id.map(str::to_string),
            worktree_path: None,
            folder_path: None,
            agent,
            account_id: account_id.map(str::to_string),
            turns,
            input: 10,
            cached_input: 30,
            cache_write: 0,
            output,
        }
    }

    #[test]
    fn query_totals_and_previous_period() {
        let store = Store::open_in_memory().unwrap();
        let t0 = 1_796_083_200i64; // 2026-12-01T00:00:00Z
        let t1 = t0 + 86_400;
        seed(
            &store,
            &[
                delta(t0 - 3600, Some("p1"), AgentKind::Claude, Some("a1"), 2, 100),
                delta(t0 + 3600, Some("p1"), AgentKind::Claude, Some("a1"), 3, 250),
            ],
        );

        let res = query_usage(
            &store,
            &UsageQueryParams {
                from: t0,
                to: t1,
                account_id: None,
                agent: None,
            },
        )
        .unwrap();
        assert_eq!(res.totals.turns, 3);
        assert_eq!(res.totals.output, 250);
        assert_eq!(res.previous.turns, 2);
        assert_eq!(res.previous.output, 100);
    }

    #[test]
    fn by_project_includes_outside() {
        let store = Store::open_in_memory().unwrap();
        let t0 = 1_796_083_200i64;
        seed(
            &store,
            &[
                delta(t0 + 3600, None, AgentKind::Agy, None, 1, 900),
                delta(t0 + 3600, Some("p1"), AgentKind::Claude, Some("a1"), 2, 100),
            ],
        );
        let res = query_usage(
            &store,
            &UsageQueryParams {
                from: t0,
                to: t0 + 86_400,
                account_id: None,
                agent: None,
            },
        )
        .unwrap();
        assert_eq!(res.by_project.len(), 2);
        assert_eq!(res.by_project[0].project_id.as_deref(), Some("p1"));
        assert_eq!(res.by_project[1].project_id, None);
        assert_eq!(res.by_project[1].output, 900);
    }

    #[test]
    fn heat_is_7x24_local_time() {
        let store = Store::open_in_memory().unwrap();
        let t0 = 1_796_083_200i64;
        let hour = t0 + 3600 * 5;
        let dt = Local.timestamp_opt(hour, 0).earliest().unwrap();
        let d_idx = dt.weekday().num_days_from_monday() as usize;
        let h_idx = dt.hour() as usize;

        seed(
            &store,
            &[delta(
                hour,
                Some("p1"),
                AgentKind::Claude,
                Some("a1"),
                4,
                10,
            )],
        );
        let res = query_usage(
            &store,
            &UsageQueryParams {
                from: t0,
                to: t0 + 86_400,
                account_id: None,
                agent: None,
            },
        )
        .unwrap();
        assert_eq!(res.heat[d_idx][h_idx], 4);
        let total: u64 = res.heat.iter().flat_map(|r| r.iter()).sum();
        assert_eq!(total, 4);
    }

    #[test]
    fn filters_account_and_agent() {
        let store = Store::open_in_memory().unwrap();
        let t0 = 1_796_083_200i64;
        seed(
            &store,
            &[
                delta(t0 + 3600, Some("p1"), AgentKind::Claude, Some("a1"), 1, 10),
                delta(t0 + 3600, Some("p1"), AgentKind::Claude, Some("a2"), 2, 20),
                delta(t0 + 3600, Some("p1"), AgentKind::Codex, Some("x1"), 3, 30),
            ],
        );

        let by_agent = query_usage(
            &store,
            &UsageQueryParams {
                from: t0,
                to: t0 + 86_400,
                account_id: None,
                agent: Some(AgentKind::Codex),
            },
        )
        .unwrap();
        assert_eq!(by_agent.totals.output, 30);

        let by_account = query_usage(
            &store,
            &UsageQueryParams {
                from: t0,
                to: t0 + 86_400,
                account_id: Some("a2".into()),
                agent: None,
            },
        )
        .unwrap();
        assert_eq!(by_account.totals.output, 20);
    }
}
