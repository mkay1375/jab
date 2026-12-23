//! Drafts are local board data. Keep prompts in separate records so neither
//! ordinary snapshots nor discovery scans load them. This namespace is
//! independent of the retired Todo table and its legacy import path.
use super::*;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Status {
    Draft,
    Sending,
    Queued,
    Uncertain,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Draft {
    pub id: String,
    pub title: String,
    pub instance_id: String,
    pub cwd: String,
    pub note: String,
    pub status: Status,
    pub error: Option<String>,
    pub thread_id: Option<String>,
    pub started_at: Option<i64>,
    pub target: Value,
}

// A custom instance or a local override can change its destination without
// changing its ID. Never reinterpret consent to an earlier destination.
pub(crate) fn destination(p: &Value) -> Value {
    json!([p["home"], p["profile"], p["distro"], p["socket"]])
}

fn key(id: &str) -> String {
    format!("codex-draft/{id}")
}

fn prompt_key(id: &str) -> String {
    format!("codex-prompt/{id}")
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
        ensure!(
            destination(p) == self.target,
            "The Codex instance changed. Check the original profile before continuing."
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
        let profile = self.profile(b);
        let error = profile
            .as_ref()
            .err()
            .map(|e| e.to_string())
            .or_else(|| self.error.clone());
        // Do not open the just-created chat before the writer has exited.
        let open = match (self.status, profile, &self.thread_id) {
            (Status::Queued | Status::Uncertain, Ok(p), Some(id)) => platform::chat_link(p, id),
            _ => Value::Null,
        };
        json!({
            "id":self.id,"title":self.title,"instanceId":self.instance_id,
            "cwd":self.cwd,"note":self.note,"status":self.status,
            "error":error,"openUrl":open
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

    // Before reserving a queue operation we never transmit the prompt. After
    // reservation, only observation and a user-requested wake are safe.
    pub(super) fn recover_drafts(&self) -> Result<()> {
        for mut d in self.drafts()? {
            if d.status == Status::Sending {
                let (state, message) = if d.thread_id.is_some() {
                    (
                        Status::Uncertain,
                        "JAB closed during handoff. Check the chat in Codex before retrying wake.",
                    )
                } else {
                    (
                        Status::Draft,
                        "JAB closed before the prompt was queued. Check Codex for an empty chat.",
                    )
                };
                d.status = state;
                d.error = Some(message.into());
                d.persist(self)?;
            }
        }
        Ok(())
    }
}

// The normal scan starts at local midnight. Widen it only for yesterday's
// outstanding handoffs and only as far as the earliest such reservation.
// Old unresolved drafts must not cause unbounded history scans.
pub(crate) fn scan_since(drafts: &[Draft], profile: &Value, since: i64) -> i64 {
    let source = destination(profile);
    drafts
        .iter()
        .filter(|d| d.thread_id.is_some() && d.instance_id == profile["id"] && d.target == source)
        .filter_map(|d| d.started_at)
        .filter(|&start| start >= since - 25 * 3600)
        .fold(since, i64::min)
}
