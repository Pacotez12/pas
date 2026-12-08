use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use super::listen::{ListeningPort, PlaceKey};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlacePortsSnapshot {
    pub place: PlaceKey,
    pub block: Option<(u16, u16)>,
    pub listening: Vec<ListeningPort>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PortsChangedEvent {
    pub project_id: String,
    pub places: Vec<PlacePortsSnapshot>,
}

#[derive(Debug, Default)]
pub struct PortsWatcherRegistry {
    inner: Mutex<HashMap<u64, String>>,
    next_id: Mutex<u64>,
    last_sent: Mutex<HashMap<String, Vec<PlacePortsSnapshot>>>,
}

impl PortsWatcherRegistry {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    pub fn add_watcher(&self, project_id: String) -> u64 {
        let mut id_guard = self.next_id.lock().expect("next_id lock");
        *id_guard += 1;
        let id = *id_guard;
        drop(id_guard);
        self.inner
            .lock()
            .expect("watchers lock")
            .insert(id, project_id);
        id
    }

    pub fn remove_watcher(&self, watcher_id: u64) {
        self.inner
            .lock()
            .expect("watchers lock")
            .remove(&watcher_id);
    }

    pub fn watcher_count(&self) -> usize {
        self.inner.lock().expect("watchers lock").len()
    }

    pub fn watched_projects(&self) -> Vec<String> {
        let guard = self.inner.lock().expect("watchers lock");
        let mut projs: Vec<String> = guard.values().cloned().collect();
        projs.sort();
        projs.dedup();
        projs
    }

    pub fn diff_and_update(
        &self,
        project_id: &str,
        next: Vec<PlacePortsSnapshot>,
    ) -> Option<PortsChangedEvent> {
        let mut last = self.last_sent.lock().expect("last_sent lock");
        if last.get(project_id) == Some(&next) {
            return None;
        }
        last.insert(project_id.to_string(), next.clone());
        Some(PortsChangedEvent {
            project_id: project_id.to_string(),
            places: next,
        })
    }
}
