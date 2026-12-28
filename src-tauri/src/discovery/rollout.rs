use super::*;
use std::{
    collections::HashSet,
    fs::File,
    io::{BufRead, BufReader, Read},
    path::PathBuf,
};

#[derive(Default, Clone)]
pub(super) struct Scan {
    pub count: u64,
    pub replies: u64,
    // A best-effort scan is fine for display, but cannot prove emptiness.
    pub incomplete: bool,
    pub has_content: bool,
    pub session_id: Option<String>,
    pub status: String,
    pub turn: Value,
    pub turn_id: Option<String>,
    pub created: Vec<Value>,
    pub helper_pulls: Vec<Value>,
    pub messages: Vec<String>,
}
#[derive(Default)]
struct Parser {
    result: Scan,
    questions: HashSet<String>,
    answer: String,
    started: Option<i64>,
    completed: Option<i64>,
    id: String,
    evidence: evidence::Evidence,
    helper: evidence::Helper,
}
impl Parser {
    fn answer(&mut self, text: &str) {
        if !text.trim().is_empty() {
            self.helper.confirm(text, &mut self.result.helper_pulls);
            self.answer = text.trim().to_owned();
            self.result.messages.retain(|t| t != text);
            self.result.messages.insert(0, text.to_owned());
            self.result.messages.truncate(3)
        }
    }
    fn record(&mut self, event: &Value) {
        let item = &event["payload"];
        if event["type"] == "session_meta" {
            self.result.incomplete |= self.result.session_id.is_some() || !item["id"].is_string();
            self.result.session_id = item["id"].as_str().map(str::to_owned);
        }
        // A partial history may contain only an answer or a tool call.
        // Only setup metadata is compatible with a known empty chat.
        self.result.has_content |= !matches!(
            (s(&event["type"]), s(&item["type"])),
            ("session_meta", _)
                | (
                    "event_msg",
                    "thread_name_updated" | "thread_settings_applied"
                )
        );
        let call = s(&item["call_id"]);
        let name = s(&item["name"]);
        if event["type"] == "response_item"
            && item["type"] == "message"
            && item["role"] == "assistant"
        {
            self.result.replies += 1;
        }
        match (s(&event["type"]), s(&item["type"])) {
            ("event_msg", "task_started") => {
                self.result.status = "inProgress".into();
                self.questions.clear();
                self.answer.clear();
                self.helper = Default::default();
                self.started = timestamp(&event["timestamp"]);
                self.completed = None;
                self.id = s(&item["turn_id"]).to_owned();
            }
            ("event_msg", "task_complete") => {
                self.result.status = "completed".into();
                self.completed = timestamp(&event["timestamp"]);
                if let Some(id) = item["turn_id"].as_str() {
                    self.id = id.to_owned()
                }
                self.answer(s(&item["last_agent_message"]));
            }
            ("event_msg", "turn_aborted") => self.result.status = "interrupted".into(),
            ("event_msg", "user_message") => {
                self.result.count += 1;
                self.questions.clear()
            }
            ("response_item", "message") if item["role"] == "user" => self.questions.clear(),
            ("response_item", "message")
                if item["role"] == "assistant" && item["phase"] == "final_answer" =>
            {
                self.answer(
                    &arr(&item["content"])
                        .iter()
                        .map(|p| s(&p["text"]))
                        .collect::<Vec<_>>()
                        .join("\n"),
                )
            }
            ("response_item", "function_call")
                if matches!(
                    name.strip_prefix("functions.").unwrap_or(name),
                    "request_user_input" | "request_user_input_async"
                ) =>
            {
                self.questions.insert(call.to_owned());
            }
            ("response_item", "function_call_output") => {
                if self.questions.contains(call)
                    && !serde_json::from_str::<Value>(s(&item["output"]))
                        .is_ok_and(|r| r["accepted"] == true)
                {
                    self.questions.remove(call);
                }
                self.evidence.record(item);
            }
            ("response_item", _) => {
                self.helper.record(item);
                self.evidence.record(item)
            }
            _ => (),
        }
    }
    fn finish(mut self) -> Scan {
        static PROMPT: LazyLock<regex::Regex> = LazyLock::new(|| {
            regex::Regex::new(
                r"(?i)^(?:please\s+)?(?:choose|select|confirm|provide|specify|tell me)\b",
            )
            .unwrap()
        });
        let last = self.answer.rsplit("\n\n").next().unwrap_or_default().trim();
        let needs_input = last.is_empty()
            || PROMPT.is_match(last)
            || (last.ends_with('?') && !last.starts_with(['>', '`']));
        let out = &mut self.result;
        if !self.questions.is_empty()
            && (out.status == "inProgress" || (out.status == "completed" && needs_input))
        {
            out.status = "waitingForInput".into()
        }
        if let Some(start) = self.started {
            if self.id.is_empty() {
                self.id = start.to_string()
            }
            if matches!(out.status.as_str(), "inProgress" | "waitingForInput") {
                out.turn = json!({"id":self.id,"startedAt":start})
            }
            if out.status == "completed" && !self.answer.is_empty() {
                if let Some(end) = self.completed {
                    out.turn = json!({"id":self.id,"startedAt":start,"completedAt":end})
                }
            }
        }
        out.turn_id = (!self.id.is_empty()).then_some(self.id);
        out.created = self.evidence.pulls;
        self.result
    }
}

#[cfg(windows)]
type Version = (u64, std::time::SystemTime, std::time::SystemTime);
#[cfg(unix)]
type Version = (u64, u64, i64, i64, i64, i64);

const MAX_ENTRIES: usize = 4096;
const MAX_MESSAGE_BYTES: usize = 64 * 1024 * 1024;
static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(Default::default);

#[derive(Default)]
struct Cache {
    entries: HashMap<PathBuf, (Version, Scan, Instant)>,
    active: HashMap<PathBuf, (Version, Instant)>,
    message_bytes: usize,
    last_pruned: Option<Instant>,
}

impl Cache {
    fn get(&mut self, path: &Path, version: Version) -> Option<Scan> {
        let (stored, scan, seen) = self.entries.get_mut(path)?;
        if *stored != version {
            return None;
        }
        *seen = Instant::now();
        if let Some((_, last_active)) = self.active.get_mut(path) {
            *last_active = *seen;
        }
        Some(scan.clone())
    }

    fn insert(&mut self, path: PathBuf, version: Version, scan: &Scan) {
        let now = Instant::now();
        let bytes = |s: &Scan| s.messages.iter().map(String::len).sum::<usize>();
        if self
            .last_pruned
            .is_none_or(|t| now.duration_since(t).as_secs() >= 60)
        {
            self.entries.retain(|_, (_, cached, seen)| {
                if now.duration_since(*seen).as_secs() < 120 {
                    return true;
                }
                self.message_bytes -= bytes(cached);
                false
            });
            self.active
                .retain(|_, (_, seen)| now.duration_since(*seen).as_secs() < 120);
            self.last_pruned = Some(now);
        }
        // A newly started chat still needs polling when the parsed cache is full.
        if matches!(scan.status.as_str(), "inProgress" | "waitingForInput") {
            self.active.insert(path.clone(), (version, now));
        } else {
            self.active.remove(&path);
        }
        if let Some((_, previous, _)) = self.entries.remove(&path) {
            self.message_bytes -= bytes(&previous);
        }
        // Discovery walks the same files in order. Clearing or evicting the
        // oldest at capacity would turn every subsequent scan into misses.
        let size = bytes(scan);
        if self.entries.len() < MAX_ENTRIES && self.message_bytes + size <= MAX_MESSAGE_BYTES {
            self.message_bytes += size;
            self.entries.insert(path, (version, scan.clone(), now));
        }
    }
}

// macOS can defer a change event while Codex keeps the log open. Only
// probe active logs read in the last sync, outside the cache lock.
#[allow(
    dead_code,
    reason = "The one-shot WSL helper shares this reader but never polls"
)]
pub(crate) fn active_changed(since: Instant) -> bool {
    let active: Vec<_> = {
        let Ok(cache) = CACHE.lock() else {
            return false;
        };
        cache
            .active
            .iter()
            .filter(|(_, (_, seen))| *seen >= since)
            .map(|(path, (version, _))| (path.clone(), *version))
            .collect()
    };
    active.iter().any(|(path, stored)| {
        path.symlink_metadata().ok().and_then(|m| version(&m)) != Some(*stored)
    })
}

fn version(meta: &std::fs::Metadata) -> Option<Version> {
    #[cfg(windows)]
    let version = (meta.len(), meta.modified().ok()?, meta.created().ok()?);
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    #[cfg(unix)]
    let version = (
        meta.ino(),
        meta.len(),
        meta.mtime(),
        meta.mtime_nsec(),
        meta.ctime(),
        meta.ctime_nsec(),
    );
    Some(version)
}

pub(super) fn scan(home: &Path, path: &Path) -> Option<Scan> {
    let path = path.canonicalize().ok()?;
    if !path.starts_with(home.canonicalize().ok()?) || !path.is_file() {
        return None;
    }
    let file = File::open(&path).ok()?;
    let meta = file.metadata().ok()?;
    let version = version(&meta)?;
    if let Some(result) = CACHE.lock().ok()?.get(&path, version) {
        return Some(result);
    }
    // Reparse changed files. A larger file can be a same-inode rewrite.
    let mut reader = BufReader::with_capacity(65536, file.take(meta.len()));
    let mut parser = Parser::default();
    let mut line = Vec::new();
    let start = Instant::now();
    loop {
        if start.elapsed().as_secs() >= 5 {
            return None;
        }
        line.clear();
        let n = reader
            .by_ref()
            .take(1024 * 1024 + 1)
            .read_until(b'\n', &mut line)
            .ok()?;
        if n == 0 {
            break;
        }
        if !line.ends_with(b"\n") {
            parser.result.incomplete = true;
            reader.skip_until(b'\n').ok()?;
            continue;
        }
        match serde_json::from_slice::<Value>(&line) {
            Ok(event) if event["type"].is_string() && event["payload"].is_object() => {
                parser.record(&event)
            }
            _ => parser.result.incomplete = true,
        }
    }
    if reader.get_ref().limit() != 0 {
        parser.result.incomplete = true;
    }
    let result = parser.finish();
    CACHE.lock().ok()?.insert(path, version, &result);
    Some(result)
}

#[test]
fn large_scans_keep_unchanged_files_even_at_capacity() {
    let mut cache = Cache::default();
    #[cfg(unix)]
    let version = Version::default();
    #[cfg(windows)]
    let version = (0, std::time::UNIX_EPOCH, std::time::UNIX_EPOCH);
    let mut scan = Scan {
        messages: vec!["a".into()],
        ..Scan::default()
    };
    for i in 0..=MAX_ENTRIES {
        cache.insert(i.to_string().into(), version, &scan);
    }
    let first = Path::new("0");
    assert!(cache.get(first, version).is_some());
    assert!(cache.get(Path::new("512"), version).is_some());
    assert_eq!(cache.entries.len(), MAX_ENTRIES);

    let mut changed = version;
    changed.0 += 1;
    assert!(cache.get(first, changed).is_none());
    scan.messages = vec!["updated".into()];
    cache.insert(first.into(), changed, &scan);
    assert_eq!(cache.get(first, changed).unwrap().messages, ["updated"]);
    assert_eq!(cache.message_bytes, MAX_ENTRIES - 1 + "updated".len());

    let new = Path::new("new");
    scan.status = "inProgress".into();
    cache.insert(new.into(), version, &scan);
    assert!(cache.get(new, version).is_none());
    assert_eq!(cache.active[new].0, version);
    scan.status = "completed".into();
    cache.insert(new.into(), changed, &scan);
    assert!(!cache.active.contains_key(new));
}
