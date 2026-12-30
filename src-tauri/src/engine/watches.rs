use super::{text, Engine, Value};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Weak,
};

#[derive(Default)]
pub(super) struct Watches(HashMap<PathBuf, RecommendedWatcher>);

pub(super) fn relevant(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    name.ends_with(".jsonl")
        || ((name.starts_with("state_") || name.starts_with("thread_history_"))
            && (name.ends_with(".sqlite") || name.ends_with(".sqlite-wal")))
}
impl Watches {
    pub(super) fn update(&mut self, profiles: &[Value], engine: Weak<Engine>) {
        let paths: Vec<_> = profiles
            .iter()
            .filter(|p| {
                crate::harnesses::kind(p) == "codex"
                    && p["enabled"] == true
                    && p["distro"].is_null()
            })
            .map(|p| PathBuf::from(text(&p["home"])))
            .filter(|path| path.is_absolute() && path.is_dir())
            .collect();
        self.0.retain(|path, _| paths.contains(path));
        for path in paths {
            if self.0.contains_key(&path) {
                continue;
            }
            let weak = engine.clone();
            let Ok(mut watcher) =
                notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                    if event.is_ok_and(|e| e.paths.iter().any(|path| relevant(path))) {
                        if let Some(engine) = weak.upgrade() {
                            let _ = engine.local.try_send(());
                        }
                    }
                })
            else {
                continue;
            };
            if watcher.watch(&path, RecursiveMode::Recursive).is_ok() {
                self.0.insert(path, watcher);
            }
        }
    }
}
#[test]
fn removing_a_profile_drops_its_watcher() {
    let dir = tempfile::tempdir().unwrap();
    let mut watches = Watches::default();
    let p = serde_json::json!({"home":dir.path(),"enabled":true});
    watches.update(&[p.clone(), p], Weak::new());
    assert_eq!(watches.0.len(), 1);
    watches.update(&[], Weak::new());
    assert!(watches.0.is_empty());
    assert!(!relevant(Path::new("state_1.sqlite-shm")));
}
