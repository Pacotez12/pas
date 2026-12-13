use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

pub type ProjectId = String;
pub type CanonicalizeFn = Box<dyn FnMut(&Path) -> std::io::Result<PathBuf> + Send>;

#[derive(Debug, Clone)]
struct Candidate {
    project_id: ProjectId,
    worktree_path: Option<PathBuf>,
    resolved_path: PathBuf,
    components: usize,
}

pub struct Attributor {
    candidates: Vec<Candidate>,
    canon: CanonicalizeFn,
    memo: HashMap<PathBuf, (Option<ProjectId>, Option<PathBuf>)>,
}

fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Prefix(p) => out.push(p.as_os_str()),
            Component::RootDir => out.push(comp.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push(comp.as_os_str());
                }
            }
            Component::Normal(s) => out.push(s),
        }
    }
    out
}

fn resolve_path(canon: &mut CanonicalizeFn, path: &Path) -> PathBuf {
    if let Ok(resolved) = canon(path) {
        return resolved;
    }
    let normalized = normalize_lexical(path);
    let mut suffix: Vec<std::ffi::OsString> = Vec::new();
    let mut cur = normalized.as_path();
    while let Some(parent) = cur.parent() {
        if let Some(name) = cur.file_name() {
            suffix.push(name.to_os_string());
        } else {
            break;
        }
        if let Ok(mut resolved) = canon(parent) {
            for part in suffix.into_iter().rev() {
                resolved.push(part);
            }
            return resolved;
        }
        cur = parent;
    }
    normalized
}

impl Attributor {
    pub fn new(projects: &[(ProjectId, PathBuf, Vec<PathBuf>)]) -> Self {
        Self::with_canonicalizer(projects, Box::new(|p| std::fs::canonicalize(p)))
    }

    pub fn with_canonicalizer(
        projects: &[(ProjectId, PathBuf, Vec<PathBuf>)],
        mut canon: CanonicalizeFn,
    ) -> Self {
        let mut candidates = Vec::new();
        for (project_id, proj_path, worktrees) in projects {
            let resolved_proj = resolve_path(&mut canon, proj_path);
            let components = resolved_proj.components().count();
            candidates.push(Candidate {
                project_id: project_id.clone(),
                worktree_path: None,
                resolved_path: resolved_proj,
                components,
            });
            for wt_path in worktrees {
                let resolved_wt = resolve_path(&mut canon, wt_path);
                let wt_components = resolved_wt.components().count();
                candidates.push(Candidate {
                    project_id: project_id.clone(),
                    worktree_path: Some(resolved_wt.clone()),
                    resolved_path: resolved_wt,
                    components: wt_components,
                });
            }
        }
        // Longest component prefix wins; worktree beats project root on tie.
        candidates.sort_by(|a, b| {
            b.components
                .cmp(&a.components)
                .then_with(|| b.worktree_path.is_some().cmp(&a.worktree_path.is_some()))
        });
        Self {
            candidates,
            canon,
            memo: HashMap::new(),
        }
    }

    pub fn attribute(&mut self, cwd: &Path) -> (Option<ProjectId>, Option<PathBuf>) {
        if let Some(cached) = self.memo.get(cwd) {
            return cached.clone();
        }
        let resolved_cwd = resolve_path(&mut self.canon, cwd);
        let result = self
            .candidates
            .iter()
            .find(|cand| resolved_cwd.starts_with(&cand.resolved_path))
            .map(|cand| (Some(cand.project_id.clone()), cand.worktree_path.clone()))
            .unwrap_or((None, None));
        self.memo.insert(cwd.to_path_buf(), result.clone());
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    use tempfile::tempdir;

    #[test]
    fn exact_match_wins() {
        let root = tempdir().unwrap();
        let outer = root.path().join("workspace");
        let inner = outer.join("app");
        fs::create_dir_all(&inner).unwrap();
        let mut attr = Attributor::new(&[
            ("outer".into(), outer.clone(), vec![]),
            ("inner".into(), inner.clone(), vec![]),
        ]);
        assert_eq!(attr.attribute(&inner), (Some("inner".into()), None));
        assert_eq!(attr.attribute(&outer), (Some("outer".into()), None));
    }

    #[test]
    fn longest_prefix_by_component() {
        let root = tempdir().unwrap();
        let b = root.path().join("b");
        let bc = root.path().join("bc");
        let sub = b.join("src");
        fs::create_dir_all(&sub).unwrap();
        fs::create_dir_all(&bc).unwrap();
        let mut attr = Attributor::new(&[("pb".into(), b, vec![])]);
        assert_eq!(attr.attribute(&bc), (None, None));
        assert_eq!(attr.attribute(&sub), (Some("pb".into()), None));
    }

    #[test]
    fn symlinked_project_resolves() {
        let root = tempdir().unwrap();
        let real = root.path().join("real_app");
        let sub = real.join("crates");
        let link = root.path().join("link_app");
        fs::create_dir_all(&sub).unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let mut attr = Attributor::new(&[("app".into(), real, vec![])]);
        assert_eq!(attr.attribute(&link), (Some("app".into()), None));
        assert_eq!(
            attr.attribute(&link.join("crates")),
            (Some("app".into()), None)
        );
    }

    #[test]
    fn worktree_inside_project() {
        let root = tempdir().unwrap();
        let proj = root.path().join("repo");
        let wt = proj.join(".worktrees/feat");
        let wt_sub = wt.join("src");
        let main_sub = proj.join("src");
        fs::create_dir_all(&wt_sub).unwrap();
        fs::create_dir_all(&main_sub).unwrap();

        let mut attr = Attributor::new(&[("p1".into(), proj, vec![wt.clone()])]);
        assert_eq!(attr.attribute(&main_sub), (Some("p1".into()), None));
        assert_eq!(
            attr.attribute(&wt_sub),
            (Some("p1".into()), Some(fs::canonicalize(&wt).unwrap()))
        );
    }

    #[test]
    fn none_is_outside_projects() {
        let root = tempdir().unwrap();
        let proj = root.path().join("repo");
        let other = root.path().join("other");
        fs::create_dir_all(&proj).unwrap();
        fs::create_dir_all(&other).unwrap();
        let mut attr = Attributor::new(&[("p1".into(), proj, vec![])]);
        assert_eq!(attr.attribute(&other), (None, None));
    }

    #[test]
    fn memo_hits_counted() {
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_c = Arc::clone(&calls);
        let mut attr = Attributor::with_canonicalizer(
            &[("p1".into(), PathBuf::from("/proj"), vec![])],
            Box::new(move |p| {
                calls_c.fetch_add(1, Ordering::SeqCst);
                Ok(p.to_path_buf())
            }),
        );
        let before_first = calls.load(Ordering::SeqCst);
        assert_eq!(
            attr.attribute(Path::new("/proj/a")),
            (Some("p1".into()), None)
        );
        let after_first = calls.load(Ordering::SeqCst);
        assert!(after_first > before_first);
        assert_eq!(
            attr.attribute(Path::new("/proj/a")),
            (Some("p1".into()), None)
        );
        assert_eq!(calls.load(Ordering::SeqCst), after_first);
    }
}
