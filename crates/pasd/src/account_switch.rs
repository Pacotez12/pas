use std::collections::HashSet;

use pas_core::protocol::{AccountInfo, AgentKind, Quota};

pub fn next_account(
    accounts: &[AccountInfo],
    agent: AgentKind,
    current: &str,
    order: &[&str],
    used: &[&str],
    quotas: &[(&str, Quota)],
) -> Option<String> {
    let used: HashSet<&str> = used.iter().copied().collect();
    order.iter().find_map(|id| {
        if *id == current || used.contains(*id) {
            return None;
        }
        let account = accounts.iter().find(|account| account.id == **id)?;
        if account.agent != agent {
            return None;
        }
        let exhausted = quotas
            .iter()
            .find(|(quota_id, _)| *quota_id == *id)
            .and_then(|(_, quota)| crate::quota_exhausted::detect_data(Some(quota), crate::quota::now_unix_secs()))
            .is_some();
        (!exhausted).then(|| (*id).to_string())
    })
}
