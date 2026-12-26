//! Drafts are local board data. Keep prompts in separate records so neither
//! ordinary snapshots nor discovery scans load them. This namespace is
//! independent of the retired Todo table and its legacy import path.
use super::*;

#[cfg(windows)]
type DirectoryId = (u64, [u8; 16]);
#[cfg(not(windows))]
type DirectoryId = (u64, u64);

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Status {
    Draft,
    Created,
    Queued,
    Uncertain,
    Review,
}

#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Skill {
    pub name: String,
    pub path: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Draft {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub saved_at: Option<i64>,
    #[serde(default)]
    pub preview: Option<String>,
    pub instance_id: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub reasoning: String,
    #[serde(default)]
    pub skills: Vec<Skill>,
    pub cwd: String,
    pub note: String,
    pub status: Status,
    pub error: Option<String>,
    pub thread_id: Option<String>,
    pub target: Value,
    #[serde(default)]
    pub browsed: bool,
    pub project: Option<DirectoryId>,
}

// A native selection is valid only for this draft and unchanged destination.
#[derive(PartialEq)]
pub(crate) struct PickedFolder {
    id: String,
    instance: String,
    cwd: String,
    pub target: Value,
    pub project: Option<DirectoryId>,
}

impl PickedFolder {
    pub fn new(id: &str, p: &Value, cwd: &str) -> Self {
        Self {
            id: id.into(),
            instance: text(&p["id"]).into(),
            cwd: cwd.into(),
            target: destination(p),
            project: directory_identity(p, cwd),
        }
    }
}

pub(crate) fn directory_identity(p: &Value, path: &str) -> Option<DirectoryId> {
    #[cfg(any(target_os = "macos", all(test, unix)))]
    if p["distro"].is_null() {
        use std::os::unix::fs::MetadataExt;
        // Follow symlinks so redirecting one invalidates the saved destination.
        let dir = std::fs::metadata(path).ok()?;
        return dir.is_dir().then(|| (dir.dev(), dir.ino()));
    }
    #[cfg(not(any(target_os = "macos", windows, all(test, unix))))]
    let _ = (p, path);
    #[cfg(windows)]
    if p["distro"].is_null() {
        return platform::identity(std::path::Path::new(path));
    }
    None
}

// A custom instance or a local override can change its destination without
// changing its ID. Never reinterpret consent to an earlier destination.
fn configured_destination(p: &Value) -> Value {
    json!([p["home"], p["profile"], p["distro"], p["socket"]])
}

pub(crate) fn destination(p: &Value) -> Value {
    #[cfg(any(target_os = "macos", all(test, unix)))]
    return destination_at(p, platform::desktop_handoff::default_profile().as_deref());
    #[cfg(not(any(target_os = "macos", windows, all(test, unix))))]
    return json!([configured_destination(p), null, null]);
    #[cfg(windows)]
    return json!([
        configured_destination(p),
        p["home"]
            .as_str()
            .and_then(|path| directory_identity(p, path)),
        null
    ]);
}

#[cfg(any(target_os = "macos", all(test, unix)))]
pub(crate) fn destination_at(p: &Value, default: Option<&std::path::Path>) -> Value {
    let home = p["home"]
        .as_str()
        .and_then(|path| directory_identity(p, path));
    let desktop = platform::desktop_handoff::desktop_identity(p, default);
    json!([configured_destination(p), home, desktop])
}

fn key(id: &str) -> String {
    format!("codex-draft/{id}")
}

fn prompt_key(id: &str) -> String {
    format!("codex-prompt/{id}")
}

// Compute only at save time. Snapshots never need the prompt record.
pub fn preview(prompt: &str) -> String {
    use unicode_segmentation::UnicodeSegmentation;
    let clean = prompt.split_whitespace().collect::<Vec<_>>().join(" ");
    match clean.grapheme_indices(true).nth(60) {
        Some((end, _)) => format!("{}…", clean[..end].trim_end()),
        None => clean,
    }
}

impl Draft {
    pub fn load(b: &Board, id: &str) -> Result<Option<Self>> {
        let draft: Option<Self> = serde_json::from_value(b.store.setting(&key(id))?)?;
        ensure!(
            draft.as_ref().is_none_or(|d| d.id == id),
            "Invalid Todo ID."
        );
        Ok(draft)
    }

    pub fn find(b: &Board, id: &str) -> Result<Self> {
        Self::load(b, id)?.context("Todo was not found.")
    }

    pub fn profile<'a>(&self, b: &'a Board) -> Result<&'a Value> {
        let p = profile(&b.profiles, &json!(self.instance_id))?;
        let current = destination(p);
        #[cfg(windows)]
        if self.status == Status::Draft && self.target[1].is_null() && current[1].is_array() {
            anyhow::bail!(
                "Check the Codex home and project, then save this Todo again before starting."
            );
        }
        ensure!(
            current == self.target,
            "The Codex instance changed. Check the original profile before continuing."
        );
        ensure!(
            directory_identity(p, &self.cwd) == self.project,
            "The project folder changed. Check the original folder before continuing."
        );
        Ok(p)
    }

    pub fn prompt(&self, b: &Board) -> Result<String> {
        Ok(serde_json::from_value(
            b.store.setting(&prompt_key(&self.id))?,
        )?)
    }

    pub fn save(&self, b: &Board, prompt: &str) -> Result<()> {
        let tx = b.store.db.unchecked_transaction()?;
        b.store
            .save_setting(&prompt_key(&self.id), &json!(prompt))?;
        self.persist(b)?;
        tx.commit()?;
        Ok(())
    }

    pub fn persist(&self, b: &Board) -> Result<()> {
        b.store.save_setting(&key(&self.id), &json!(self))
    }

    pub fn remove(&self, b: &Board) -> Result<()> {
        b.store.db.execute(
            "DELETE FROM settings WHERE key IN (?,?)",
            [key(&self.id), prompt_key(&self.id)],
        )?;
        Ok(())
    }

    fn snapshot(&self, b: &Board) -> Value {
        let active = b.active_handoffs.contains_key(&self.id);
        // Snapshots run on every refresh. Leave filesystem checks for
        // explicit actions, including opening a pending Todo by ID.
        let profile = profile(&b.profiles, &json!(self.instance_id)).and_then(|p| {
            ensure!(
                configured_destination(p) == self.target[0],
                "The Codex instance changed. Check the original profile before continuing."
            );
            Ok(p)
        });
        let error = profile
            .as_ref()
            .err()
            .map(|e| e.to_string())
            .or_else(|| self.error.clone());
        // Do not open the just-created chat before the writer has exited.
        let open = match (active, self.status, profile, &self.thread_id) {
            (false, Status::Queued | Status::Uncertain | Status::Review, Ok(p), Some(id)) => {
                platform::chat_link(p, id)
            }
            _ => Value::Null,
        };
        json!({
            "id":self.id,"title":self.title,"preview":self.preview,"savedAt":self.saved_at,"instanceId":self.instance_id,
            "model":self.model,"reasoning":self.reasoning,"cwd":self.cwd,"browsed":self.browsed,"note":self.note,"status":if active {json!("sending")} else {json!(self.status)},
            "error":error.filter(|_| !active),"openUrl":open
        })
    }
}

impl Board {
    pub(crate) fn drafts(&self) -> Result<Vec<Draft>> {
        let mut query = self.store.db.prepare(
            "SELECT key,payload FROM settings WHERE key GLOB 'codex-draft/*' ORDER BY rowid DESC",
        )?;
        let mut rows = query.query([])?;
        let mut drafts = vec![];
        while let Some(row) = rows.next()? {
            let item: Draft = serde_json::from_str(row.get_ref(1)?.as_str()?)?;
            ensure!(
                row.get_ref(0)?.as_str()? == key(&item.id),
                "Invalid Todo ID."
            );
            drafts.push(item)
        }
        Ok(drafts)
    }

    pub(super) fn draft_snapshot(&self) -> Result<Vec<Value>> {
        Ok(self.drafts()?.iter().map(|d| d.snapshot(self)).collect())
    }
}

// Include unconfirmed thread IDs no matter when the chat was queued. Never
// expand discovery of unrelated conversations beyond the user's history window.
pub(crate) fn outstanding<'a>(drafts: &'a [Draft], profile: &Value) -> Vec<&'a str> {
    let source = std::cell::LazyCell::new(|| destination(profile));
    drafts
        .iter()
        .filter(|d| {
            d.thread_id.is_some()
                && d.status != Status::Review
                && d.instance_id == profile["id"]
                && d.target == *source
        })
        .filter_map(|d| d.thread_id.as_deref())
        .collect()
}

// A chat first linked today may have finished before the history cutoff.
// Keep it in discovery while the link date makes it eligible for reconciliation.
pub(crate) fn discovery_ids<'a>(
    drafts: &'a [Draft],
    visible: &'a HashMap<String, Value>,
    profile: &Value,
    since: i64,
) -> Vec<&'a str> {
    let mut ids = outstanding(drafts, profile);
    ids.extend(visible.values().filter_map(|task| {
        if task["instanceId"] == profile["id"]
            && task["todoLinkedAt"].as_i64()? >= since
            && task["updatedAt"].as_f64().unwrap_or_default() < since as f64
        {
            task["threadId"].as_str()
        } else {
            None
        }
    }));
    ids
}
