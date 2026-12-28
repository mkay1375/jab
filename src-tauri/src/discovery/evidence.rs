//! Static grammar only. Never evaluate a tool call found in a session.
use super::*;
use regex::Regex;

fn creates(mut cmd: &str) -> bool {
    static BODY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"^cat[ \t]+>[ \t]*/[A-Za-z0-9_./-]+[ \t]+<<[ \t]*'([A-Za-z_][A-Za-z0-9_]*)'[ \t]*\n",
        )
        .unwrap()
    });
    if let Some(m) = BODY.captures(cmd) {
        let Some((_, rest)) = cmd[m[0].len() - 1..].split_once(&format!("\n{}\n", &m[1])) else {
            return false;
        };
        cmd = rest
    }
    if cmd.contains(['$', '`', '<', '>', '|']) {
        return false;
    }
    let mut chars = cmd.chars().peekable();
    let mut quote = None;
    let mut word = String::new();
    let mut words = Vec::new();
    let mut created = false;
    while let Some(c) = chars.next() {
        if let Some(q) = quote {
            if c == q {
                quote = None
            } else {
                word.push(c)
            }
        } else if matches!(c, '\'' | '"') {
            quote = Some(c)
        } else if matches!(c, '\\' | '#') {
            return false;
        } else if c.is_whitespace() || matches!(c, ';' | '&') {
            if !word.is_empty() {
                words.push(std::mem::take(&mut word))
            }
            if matches!(c, ';' | '&' | '\n') {
                if c == '&' && chars.next() != Some('&') {
                    return false;
                }
                if !words.is_empty() {
                    if created {
                        return false;
                    }
                    created = is_creation(&words);
                    words.clear()
                }
            }
        } else {
            word.push(c)
        }
    }
    if !word.is_empty() {
        words.push(word)
    }
    if quote.is_some() {
        return false;
    }
    if words.is_empty() {
        return created;
    }
    !created && is_creation(&words)
}
fn is_creation(words: &[String]) -> bool {
    words.len() >= 3
        && words[0] == "gh"
        && words[1] == "pr"
        && matches!(words[2].as_str(), "create" | "new")
        && !words.iter().any(|w| {
            matches!(
                w.split('=').next(),
                Some("--help" | "-h" | "--web" | "-w" | "--dry-run")
            )
        })
}

#[derive(Clone, Copy)]
enum Call {
    Create,
    Poll(i64),
    Input(i64),
    Other,
}
struct Input<'a>(&'a str);
impl Input<'_> {
    fn take(&mut self, token: &str) -> bool {
        self.0 = self.0.trim_start();
        if let Some(rest) = self.0.strip_prefix(token) {
            self.0 = rest;
            true
        } else {
            false
        }
    }
    fn ident(&mut self) -> Option<String> {
        self.0 = self.0.trim_start();
        let len = self
            .0
            .bytes()
            .take_while(|b| b.is_ascii_alphanumeric() || *b == b'_')
            .count();
        if len == 0 {
            return None;
        }
        let name = self.0[..len].to_owned();
        self.0 = &self.0[len..];
        Some(name)
    }
    fn literal(&mut self) -> Option<Value> {
        let mut parser = serde_json::Deserializer::from_str(self.0).into_iter::<Value>();
        let value = parser.next()?.ok()?;
        self.0 = &self.0[parser.byte_offset()..];
        Some(value)
    }
    fn call(&mut self, name: &str) -> Option<Call> {
        self.take("{").then_some(())?;
        let mut args = json!({});
        while !self.take("}") {
            let key = if self.0.starts_with('"') {
                self.literal()?.as_str()?.to_owned()
            } else {
                self.ident()?
            };
            if args.get(&key).is_some() || !self.take(":") {
                return None;
            }
            let value = self.literal()?;
            if value.is_object()
                || value.is_array()
                    && (key != "prefix_rule" || !arr(&value).iter().all(Value::is_string))
            {
                return None;
            }
            args[key] = value;
            if !self.take(",") {
                self.take("}").then_some(())?;
                break;
            }
        }
        match name {
            "exec_command" => Some(if creates(s(&args["cmd"])) {
                Call::Create
            } else {
                Call::Other
            }),
            "write_stdin" => {
                let id = args["session_id"].as_i64()?;
                Some(if args.get("chars").is_none() || args["chars"] == "" {
                    Call::Poll(id)
                } else {
                    Call::Input(id)
                })
            }
            _ => None,
        }
    }
    fn tool(&mut self) -> Option<Call> {
        self.take("await ");
        self.take("tools.").then_some(())?;
        let name = self.ident()?;
        self.take("(").then_some(())?;
        let call = self.call(&name)?;
        self.take(")").then_some(call)
    }
    fn wrapped(&mut self) -> Option<Vec<Call>> {
        let mut calls = vec![];
        while !self.0.trim().is_empty() {
            if self.take("//") {
                self.0 = self.0.split_once('\n')?.1;
                continue;
            }
            if self.take("text") {
                self.take("(").then_some(())?;
                calls.push(self.tool()?);
                self.take(")").then_some(())?;
            } else if self.take("const ") {
                let id = self.ident()?;
                if matches!(id.as_str(), "tools" | "text" | "Promise") || !self.take("=") {
                    return None;
                }
                self.take("await ");
                if self.take("Promise.allSettled") || self.take("Promise.all") {
                    self.take("(").then_some(())?;
                    self.take("[").then_some(())?;
                    loop {
                        calls.push(self.tool()?);
                        if !self.take(",") {
                            break;
                        }
                    }
                    for token in ["]", ")"] {
                        self.take(token).then_some(())?;
                    }
                    self.take(";");
                    for token in ["for", "(", "const "] {
                        self.take(token).then_some(())?;
                    }
                    let var = self.ident()?;
                    if matches!(var.as_str(), "tools" | "text" | "Promise") || var == id {
                        return None;
                    }
                    for token in ["of ", &id, ")"] {
                        self.take(token).then_some(())?;
                    }
                    let block = self.take("{");
                    for token in ["text", "(", &var, ")"] {
                        self.take(token).then_some(())?;
                    }
                    self.take(";");
                    if block {
                        self.take("}").then_some(())?;
                    }
                } else {
                    calls.push(self.tool()?);
                    self.take(";");
                    for token in ["text", "(", &id, ")"] {
                        self.take(token).then_some(())?;
                    }
                }
            } else {
                return None;
            }
            self.take(";");
        }
        Some(calls)
    }
}

fn commands(item: &Value) -> Option<Vec<Call>> {
    if item["type"] == "function_call" {
        let mut input = Input(s(&item["arguments"]));
        let call = input.call(s(&item["name"]).rsplit('.').next()?)?;
        input.0.trim().is_empty().then_some(vec![call])
    } else if item["name"] == "exec" {
        Input(s(&item["input"])).wrapped()
    } else {
        None
    }
}
fn result(text: &str) -> Option<Value> {
    if let Ok(mut v) = serde_json::from_str::<Value>(text) {
        if v["status"] == "fulfilled" {
            return Some(v["value"].take());
        }
        return Some(v);
    }
    static HEADER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^Chunk ID: [^\n]+\nWall time: \d+(?:\.\d+)? seconds\n(?:Process exited with code (-?\d+)| ?Process running with session ID (\d+))\n(?:Original token count: \d+\n)?(?:Final output|Output):\n").unwrap()
    });
    let m = HEADER.captures(text)?;
    let num = |i: usize| m.get(i)?.as_str().parse::<i64>().ok();
    Some(json!({"output":&text[m[0].len()..],"exit_code":num(1),"session_id":num(2)}))
}
#[derive(Default)]
pub(super) struct Evidence {
    calls: HashMap<String, Vec<Call>>,
    sessions: HashMap<i64, String>,
    pub pulls: Vec<Value>,
}
impl Evidence {
    pub fn record(&mut self, item: &Value) {
        let Some(id) = item["call_id"].as_str() else {
            return;
        };
        match s(&item["type"]) {
            "function_call" | "custom_tool_call" => {
                if self.calls.len() >= 512 {
                    self.calls.clear()
                }
                self.calls.remove(id);
                if let Some(commands) = commands(item) {
                    self.calls.insert(id.into(), commands);
                } else if s(&item["input"]).contains("write_stdin")
                    || s(&item["name"]).ends_with("write_stdin")
                {
                    // A dynamic or unprinted write may alter a pending session.
                    self.sessions.clear();
                }
            }
            "function_call_output" | "custom_tool_call_output" => {
                let Some(calls) = self.calls.remove(id) else {
                    return;
                };
                let blocked: Vec<_> = calls
                    .iter()
                    .filter_map(|c| {
                        if let Call::Input(id) = c {
                            self.sessions.remove(id);
                            Some(*id)
                        } else {
                            None
                        }
                    })
                    .collect();
                let output = &item["output"];
                let results = if output.is_array() {
                    arr(output)
                        .iter()
                        .map(|part| result(s(&part["text"])))
                        .collect::<Vec<_>>()
                } else {
                    vec![result(s(output))]
                };
                if results.len() != calls.len() {
                    return;
                }
                for (call, res) in calls.into_iter().zip(results) {
                    let Some(res) = res else { continue };
                    let session = res["session_id"].as_i64();
                    if session.is_some_and(|id| blocked.contains(&id)) {
                        continue;
                    }
                    let (mut data, session) = match call {
                        Call::Create => (String::new(), session),
                        Call::Poll(n) if !blocked.contains(&n) => {
                            let Some(old) = self.sessions.remove(&n) else {
                                continue;
                            };
                            (old, session.or(Some(n)))
                        }
                        _ => continue,
                    };
                    let Some(text) = res["output"].as_str() else {
                        continue;
                    };
                    data.push_str(text);
                    if data.len() > 65536 {
                        data = data[data.ceil_char_boundary(data.len() - 65536)..].to_owned()
                    }
                    if res["exit_code"].is_null() {
                        if let Some(n) = session {
                            if self.sessions.len() >= 512 {
                                self.sessions.clear()
                            }
                            self.sessions.insert(n, data);
                        }
                    } else if res["exit_code"] == 0 {
                        let mut urls = data
                            .lines()
                            .map(str::trim)
                            .filter_map(|line| parse_pull(line).filter(|p| pull_url(p) == line));
                        if let Some(p) = urls.next() {
                            if urls.next().is_none()
                                && data
                                    .trim()
                                    .lines()
                                    .next_back()
                                    .is_some_and(|line| line.trim() == pull_url(&p))
                            {
                                add(&mut self.pulls, p)
                            }
                        }
                    }
                }
            }
            _ => (),
        }
    }
}

// Some stored shell helpers print only stdout. Never evaluate the helper or
// treat "Script completed" as a shell exit code. Require a matching push,
// creation URL and final answer in the same turn.
#[derive(Default)]
pub(super) struct Helper {
    pending: Option<(String, String, String)>,
    candidates: Vec<Value>,
}

impl Helper {
    pub fn record(&mut self, item: &Value) {
        let Some(id) = item["call_id"].as_str().filter(|id| !id.is_empty()) else {
            return;
        };
        if item["type"] == "custom_tool_call" && item["name"] == "exec" {
            static CREATE: LazyLock<Regex> = LazyLock::new(|| {
                Regex::new(concat!(
                    r#"^await\s+eval\(load\("[\w-]*"\)\)\(`git push (?:-u|--set-upstream) origin ([\w./-]+) && "#,
                    r#"gh pr create --repo ([\w.-]+/[\w.-]+) --head ([\w./-]+) --base [\w./-]+ "#,
                    r#"(?:--fill|--title '[^'`$\\\r\n]+' --body-file [\w./-]+)`"#,
                    r#"(?:,\s*\{(?:\.\.\.load\("\w+"\),\s*)?(?:\w+:\s*(?:"[^"\\\r\n]*"|\d+),?\s*)*\})?\);?$"#
                )).unwrap()
            });
            self.pending = CREATE
                .captures(s(&item["input"]).trim())
                .filter(|m| m[1] == m[3])
                .map(|m| (id.into(), m[1].into(), m[2].into()));
        } else if item["type"] == "custom_tool_call_output"
            && self.pending.as_ref().is_some_and(|p| p.0 == id)
        {
            let (_, branch, repo) = self.pending.take().unwrap();
            let [header, body] = arr(&item["output"]) else {
                return;
            };
            let text = s(&body["text"]).trim_end();
            let Some((push, url)) = text.rsplit_once('\n') else {
                return;
            };
            let Some(pull) = parse_pull(url) else { return };
            let destinations = [
                format!("https://github.com/{repo}"),
                format!("github.com:{repo}"),
                format!("git@github.com:{repo}"),
                format!("ssh://git@github.com/{repo}"),
            ];
            let mapping = format!("{branch} -> {branch}");
            let tracking = format!("branch '{branch}' set up to track 'origin/{branch}'.");
            let ok = format!("ok {branch}");
            let mut lines = push.lines().skip_while(|line| line.starts_with("remote:"));
            if s(&header["text"]).starts_with("Script completed\n")
                && pull_url(&pull) == url
                && repo_key(&pull) == format!("github.com/{repo}").to_ascii_lowercase()
                && lines
                    .next()
                    .and_then(|line| line.strip_prefix("To "))
                    .is_some_and(|dest| {
                        destinations.iter().any(|expected| {
                            dest == expected || dest.strip_suffix(".git") == Some(expected)
                        })
                    })
                && lines
                    .next()
                    .and_then(|line| line.trim_start().strip_prefix("* [new branch]"))
                    .is_some_and(|s| s.trim() == mapping)
                && lines.next() == Some(tracking.as_str())
                && lines.next().is_none_or(|line| line == ok)
                && lines.next().is_none()
                && mentioned_pulls(push).next().is_none()
            {
                add(&mut self.candidates, pull);
            }
        }
    }

    pub fn confirm(&mut self, answer: &str, confirmed: &mut Vec<Value>) {
        let candidates = std::mem::take(&mut self.candidates);
        if let [pull] = candidates.as_slice() {
            let url = pull_url(pull);
            if answer.contains(&url) && mentioned_pulls(answer).map(|p| pull_url(&p)).eq([url]) {
                add(confirmed, pull.clone());
            }
        }
    }
}
