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
}
impl Parser {
    fn answer(&mut self, text: &str) {
        if !text.trim().is_empty() {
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
            ("response_item", _) => self.evidence.record(item),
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
type Cache = Mutex<HashMap<PathBuf, (Version, Scan)>>;
pub(super) fn scan(home: &Path, path: &Path) -> Option<Scan> {
    static CACHE: LazyLock<Cache> = LazyLock::new(Default::default);
    let path = path.canonicalize().ok()?;
    if !path.starts_with(home.canonicalize().ok()?) || !path.is_file() {
        return None;
    }
    let file = File::open(&path).ok()?;
    let meta = file.metadata().ok()?;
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
    if let Some((v, result)) = CACHE.lock().ok()?.get(&path) {
        if *v == version {
            return Some(result.clone());
        }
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
    let mut cache = CACHE.lock().ok()?;
    if cache.len() >= 512 {
        cache.clear()
    }
    cache.insert(path, (version, result.clone()));
    Some(result)
}
