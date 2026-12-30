//! Version 1 intentionally maps literal, top-level keys only.
use super::{Capabilities, Message, Page, Session, Status};
use anyhow::{anyhow, ensure, Context, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File, OpenOptions},
    io::Read,
    path::Path,
};

#[cfg(test)]
mod tests;

const MAX_BYTES: u64 = 4 * 1024 * 1024;
const MAX_LINE: usize = 256 * 1024;
const PAGE_SIZE: usize = 50;
const INVALID: &str = "Check the version 1 JSONL field mapping.";
const INVALID_ROW: &str = "Check the JSONL records, mapped fields and RFC 3339 timestamps.";
const IO_ERROR: &str = "Check the selected folder and JSONL file permissions.";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Mapping {
    version: u8,
    pattern: String,
    id: String,
    time: String,
    project: String,
    #[serde(default)]
    title: String,
    role: String,
    message: String,
    status: String,
    running: String,
}

fn mapping(profile: &Value) -> Result<Mapping> {
    let home = profile["home"].as_str().context("Select a JSONL folder.")?;
    // The Windows host validates WSL mappings before the Linux helper resolves the folder.
    let absolute = if profile["distro"].is_string() {
        home.starts_with('/') && !home.split('/').any(|part| part == "..")
    } else {
        let root = Path::new(home);
        root.is_absolute()
            && !root
                .components()
                .any(|c| c == std::path::Component::ParentDir)
    };
    ensure!(absolute, "Select an absolute JSONL folder.");
    let m: Mapping =
        serde_json::from_value(profile["config"].clone()).map_err(|_| anyhow!(INVALID))?;
    ensure!(m.version == 1, "Unsupported JSONL mapping version.");
    let pattern = &m.pattern;
    ensure!(
        pattern.len() <= 128
            && pattern.ends_with(".jsonl")
            && !pattern.contains("..")
            && pattern.matches('*').count() <= 1
            && pattern
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_. *".contains(&c)),
        "Use a .jsonl filename with at most one * and no directory components."
    );
    let mut keys = HashSet::new();
    for key in [&m.id, &m.time, &m.project, &m.role, &m.message, &m.status]
        .into_iter()
        .chain((!m.title.is_empty()).then_some(&m.title))
    {
        ensure!(
            !key.is_empty()
                && key.len() <= 128
                && key
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
                && keys.insert(key),
            INVALID
        );
    }
    ensure!(
        !m.running.trim().is_empty()
            && m.running.len() <= 128
            && !m.running.contains(char::is_control)
            && !matches!(
                m.running.as_str(),
                "unknown" | "stale" | "awaitingInput" | "completed" | "failed"
            ),
        INVALID
    );
    Ok(m)
}

pub(crate) fn validate(profile: &Value) -> Result<()> {
    mapping(profile).map(drop)
}

impl Mapping {
    fn matches(&self, name: &str) -> bool {
        match self.pattern.split_once('*') {
            Some((prefix, suffix)) => name
                .strip_prefix(prefix)
                .is_some_and(|s| s.ends_with(suffix)),
            None => self.pattern == name,
        }
    }

    fn record(&self, line: &[u8]) -> Result<(String, Event)> {
        let v: Value = serde_json::from_slice(line).map_err(|_| anyhow!(INVALID_ROW))?;
        let get = |key: &str| {
            v[key]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .context(INVALID_ROW)
        };
        let id = get(&self.id)?;
        let at = chrono::DateTime::parse_from_rfc3339(get(&self.time)?)
            .map_err(|_| anyhow!(INVALID_ROW))?
            .timestamp_millis();
        let role = get(&self.role)?;
        let cwd = get(&self.project)?;
        let title = if self.title.is_empty() || v[&self.title].is_null() {
            ""
        } else {
            v[&self.title].as_str().context(INVALID_ROW)?
        };
        ensure!(
            id.len() <= 1024
                && !id.contains(char::is_control)
                && matches!(role, "user" | "assistant")
                && cwd.len() <= 4096
                && !cwd.contains(char::is_control)
                && title.len() <= 4096,
            INVALID_ROW
        );
        let status = match v[&self.status].as_str() {
            Some(s) if s == self.running => Status::Running,
            Some("running") => Status::Running,
            Some("stale") => Status::Stale,
            Some("awaitingInput") => Status::AwaitingInput,
            Some("completed") => Status::Completed,
            Some("failed") => Status::Failed,
            _ => Status::Unknown,
        };
        Ok((
            id.into(),
            Event {
                at,
                role: role.into(),
                text: v[&self.message].as_str().context(INVALID_ROW)?.into(),
                cwd: cwd.into(),
                title: title.into(),
                state: v[&self.status]
                    .as_str()
                    .filter(|_| status != Status::Unknown)
                    .map(String::from),
                status,
            },
        ))
    }
}

struct Event {
    at: i64,
    role: String,
    text: String,
    cwd: String,
    title: String,
    state: Option<String>,
    status: Status,
}

fn message_title(text: &str, id: &str) -> String {
    let excerpt: String = text
        .split_whitespace()
        .flat_map(|word| word.chars().chain(std::iter::once(' ')))
        .take(80)
        .collect();
    if excerpt.is_empty() {
        id.to_owned()
    } else {
        excerpt.trim_end().to_owned()
    }
}

fn session(id: String, mut events: Vec<Event>) -> Session {
    events.sort_by_key(|e| e.at);
    let last = events.last().unwrap();
    let mut session = Session {
        title: events
            .iter()
            .rev()
            .find(|e| !e.title.trim().is_empty())
            .map(|e| e.title.clone())
            .unwrap_or_else(|| message_title(&events[0].text, &id)),
        id,
        created_at: Some(events[0].at),
        updated_at: Some(last.at),
        cwd: Some(last.cwd.clone()),
        status: last.status,
        attention: match last.status {
            Status::AwaitingInput => Some("Awaiting input".into()),
            Status::Failed => Some("Failed".into()),
            _ => None,
        },
        metadata: json!({"format":"jsonl","version":1,"state":last.state}),
        ..Default::default()
    };
    let mut seen = HashSet::new();
    for e in events {
        if seen.insert((e.at, e.role.clone(), e.text.clone())) {
            session.messages.push(Message {
                role: e.role,
                text: e.text,
                at: Some(e.at),
            });
        }
    }
    session
}

#[cfg(unix)]
fn fingerprint(file: &File, path: &Path) -> Result<Value> {
    use std::os::unix::fs::MetadataExt;
    let m = file.metadata().map_err(|_| anyhow!(IO_ERROR))?;
    let named = path.symlink_metadata().map_err(|_| anyhow!(IO_ERROR))?;
    ensure!(
        m.is_file() && named.is_file() && (m.dev(), m.ino()) == (named.dev(), named.ino()),
        IO_ERROR
    );
    Ok(json!([
        m.dev(),
        m.ino(),
        m.len(),
        m.mtime(),
        m.mtime_nsec(),
        m.ctime(),
        m.ctime_nsec()
    ]))
}

#[cfg(windows)]
fn fingerprint(file: &File, path: &Path) -> Result<Value> {
    use std::os::windows::{fs::MetadataExt, io::AsRawHandle};
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{
            FileIdInfo, GetFileInformationByHandleEx, GetFinalPathNameByHandleW, FILE_ID_INFO,
            FILE_NAME_NORMALIZED,
        },
    };
    let m = file.metadata().map_err(|_| anyhow!(IO_ERROR))?;
    ensure!(m.is_file() && m.file_attributes() & 0x400 == 0, IO_ERROR);
    let handle = HANDLE(file.as_raw_handle());
    let mut info = FILE_ID_INFO::default();
    let mut name = vec![0u16; 32768];
    // SAFETY: the file and output buffers remain live for both synchronous calls.
    let len = unsafe {
        GetFileInformationByHandleEx(
            handle,
            FileIdInfo,
            std::ptr::from_mut(&mut info).cast(),
            size_of::<FILE_ID_INFO>() as u32,
        )
        .map_err(|_| anyhow!(IO_ERROR))?;
        GetFinalPathNameByHandleW(handle, &mut name, FILE_NAME_NORMALIZED) as usize
    };
    ensure!(
        len < name.len()
            && Path::new(&String::from_utf16(&name[..len]).map_err(|_| anyhow!(IO_ERROR))?) == path,
        IO_ERROR
    );
    Ok(json!([
        info.VolumeSerialNumber,
        info.FileId.Identifier,
        m.len(),
        m.last_write_time()
    ]))
}

// Keep the checkpoint separate from pagination. Changed stores are reconciled as
// full snapshots because one session may span several files or arrive out of order.
pub(crate) fn scan(profile: &Value, page: Option<&str>, changes: &Value) -> Result<Page> {
    let map = mapping(profile)?;
    let root = Path::new(profile["home"].as_str().unwrap());
    ensure!(
        root.canonicalize().is_ok_and(|p| p == root),
        "Select the canonical JSONL folder again."
    );
    let mut files = BTreeMap::new();
    let mut budget = MAX_BYTES;
    let mut changed = false;
    for (index, entry) in fs::read_dir(root)
        .map_err(|_| anyhow!(IO_ERROR))?
        .enumerate()
    {
        ensure!(index < 4096, "Select a folder with at most 4096 entries.");
        let entry = entry.map_err(|_| anyhow!(IO_ERROR))?;
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| anyhow!(IO_ERROR))?;
        if !map.matches(&name) {
            continue;
        }
        ensure!(files.len() < 128, "Narrow the JSONL pattern to 128 files.");
        let path = entry.path();
        ensure!(
            entry.file_type().is_ok_and(|t| t.is_file())
                && path.canonicalize().is_ok_and(|p| p == path),
            "Use regular JSONL files inside the selected folder without links."
        );
        let mut options = OpenOptions::new();
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::custom_flags(
            &mut options,
            libc::O_NOFOLLOW | libc::O_NONBLOCK,
        );
        #[cfg(windows)]
        std::os::windows::fs::OpenOptionsExt::custom_flags(&mut options, 0x00200000);
        let file = options
            .read(true)
            .open(&path)
            .map_err(|_| anyhow!(IO_ERROR))?;
        let stamp = fingerprint(&file, &path)?;
        ensure!(path.canonicalize().is_ok_and(|p| p == path), IO_ERROR);
        let len = file.metadata().map_err(|_| anyhow!(IO_ERROR))?.len();
        budget = budget
            .checked_sub(len)
            .context("Limit matching JSONL files to 4 MiB total.")?;
        changed |= changes[&name]["stamp"] != stamp
            || changes[&name]["offset"]
                .as_u64()
                .is_none_or(|offset| offset > len);
        files.insert(name, (file, stamp, len));
    }
    let capabilities = Capabilities {
        list: true,
        history: true,
        follow: true,
        live: true,
        ..Default::default()
    };
    if page.is_none() && !changed && changes.as_object().is_some_and(|o| o.len() == files.len()) {
        return Ok(Page {
            changes: changes.clone(),
            capabilities,
            ..Default::default()
        });
    }
    let mut checkpoint = json!({});
    let mut rows = BTreeMap::<String, Vec<Event>>::new();
    let mut count = 0;
    for (name, (mut file, stamp, len)) in files {
        let mut data = Vec::new();
        (&mut file)
            .take(len)
            .read_to_end(&mut data)
            .map_err(|_| anyhow!(IO_ERROR))?;
        ensure!(
            data.len() as u64 == len && stamp == fingerprint(&file, &root.join(&name))?,
            "JSONL file changed during discovery. Retry."
        );
        let mut offset = 0;
        for line in data.split_inclusive(|&b| b == b'\n') {
            ensure!(line.len() <= MAX_LINE, "Limit JSONL lines to 256 KiB.");
            if !line.ends_with(b"\n") {
                break;
            }
            offset += line.len();
            if line.iter().all(u8::is_ascii_whitespace) {
                continue;
            }
            count += 1;
            ensure!(
                count <= 20000,
                "Limit the selected JSONL history to 20,000 records."
            );
            let (id, event) = map.record(line)?;
            rows.entry(id).or_default().push(event);
        }
        checkpoint[name] = json!({"stamp":stamp,"offset":offset});
    }
    let mut rows = rows
        .into_iter()
        .filter(|(id, _)| page.is_none_or(|after| id.as_str() > after))
        .peekable();
    let sessions: Vec<_> = rows
        .by_ref()
        .take(PAGE_SIZE)
        .map(|(id, events)| session(id, events))
        .collect();
    let next = rows.peek().map(|_| sessions.last().unwrap().id.clone());
    Ok(Page {
        sessions,
        // An update behind the continuation must trigger another full pass.
        // Never publish mixed snapshots as an up-to-date checkpoint.
        changes: if page.is_some() && changes != &checkpoint {
            Value::Null
        } else {
            checkpoint
        },
        next,
        capabilities,
        warning: None,
    })
}
