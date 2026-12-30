//! Shared local history traversal. Never interpret a recorded cwd as a read grant.
use super::{Capabilities, Message, Page, Session};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::fs::{File, Metadata};
use std::io::Read;
use std::path::{Path, PathBuf};

pub(super) const MIB: usize = 1024 * 1024;

pub(super) fn root(profile: &Value) -> Result<PathBuf> {
    let path = Path::new(
        profile["home"]
            .as_str()
            .context("Select a profile folder")?,
    );
    ensure!(
        path.is_absolute() && !path.is_symlink() && path.is_dir(),
        "Profile folder unavailable"
    );
    path.canonicalize()
        .ok()
        .context("Cannot access profile folder")
}

pub(super) fn info(path: &Path) -> Result<Option<Metadata>> {
    match path.symlink_metadata() {
        Ok(meta) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                ensure!(
                    meta.file_attributes() & 0x400 == 0,
                    "Unsupported reparse point"
                );
            }
            ensure!(
                meta.is_file() || meta.is_dir(),
                "Unsupported link or special file in profile"
            );
            Ok(Some(meta))
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => anyhow::bail!("Cannot inspect profile"),
    }
}

pub(super) fn stamp(meta: &Metadata) -> Value {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        json!([
            meta.dev(),
            meta.ino(),
            meta.len(),
            meta.mtime(),
            meta.mtime_nsec(),
            meta.ctime(),
            meta.ctime_nsec()
        ])
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        json!([
            meta.creation_time(),
            meta.file_size(),
            meta.last_write_time()
        ])
    }
}

pub(super) fn open(root: &Path, path: &Path) -> Result<File> {
    ensure!(
        info(path)?.is_some_and(|m| m.is_file())
            && path.canonicalize().is_ok_and(|p| p.starts_with(root)),
        "Profile file unavailable or outside selected folder"
    );
    let mut opts = File::options();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    opts.open(path).ok().context("Cannot read profile file")
}

pub(super) fn read(root: &Path, path: &Path, limit: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    open(root, path)?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()
        .context("Profile read failed")?;
    ensure!(bytes.len() <= limit, "Profile file exceeds size limit");
    Ok(bytes)
}

#[derive(Default)]
pub(super) struct Tree {
    visited: usize,
    pub files: BTreeMap<String, Source>,
}

#[derive(Default)]
pub(super) struct Source {
    pub path: Option<PathBuf>,
    pub cwd: Option<String>,
    pub title: Option<String>,
    pub created: Option<i64>,
    pub updated: Option<i64>,
}

impl Tree {
    pub fn entries(&mut self, dir: &Path) -> Result<Vec<PathBuf>> {
        if info(dir)?.is_none() {
            return Ok(vec![]);
        }
        let mut paths = Vec::new();
        for entry in dir.read_dir().ok().context("Cannot list profile folder")? {
            self.visited += 1;
            ensure!(self.visited <= 20000, "Profile directory limit exceeded");
            let path = entry.ok().context("Cannot list profile entry")?.path();
            if info(&path)?.is_some() {
                paths.push(path);
            }
        }
        Ok(paths)
    }

    pub fn add(&mut self, path: PathBuf) -> Result<()> {
        if path.extension().is_none_or(|ext| ext != "jsonl") || !path.is_file() {
            return Ok(());
        }
        let id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .context("Unsupported transcript name")?;
        ensure!(!id.is_empty() && id.len() <= 1024, "Invalid transcript ID");
        let entry = self.files.entry(id.to_owned()).or_default();
        ensure!(
            entry.path.replace(path).is_none(),
            "Conflicting transcript IDs within this profile"
        );
        Ok(())
    }
}

pub(super) fn page(history: bool) -> Page {
    Page {
        capabilities: Capabilities {
            list: true,
            history,
            follow: true,
            ..Default::default()
        },
        ..Default::default()
    }
}

pub(super) fn timestamp(row: &Value) -> Option<i64> {
    let time = &row["timestamp"];
    time.as_i64().or_else(|| {
        chrono::DateTime::parse_from_rfc3339(time.as_str()?)
            .ok()
            .map(|t| t.timestamp_millis())
    })
}

pub(super) fn content(raw: &Value) -> String {
    if let Some(text) = raw.as_str() {
        return text.trim().to_owned();
    }
    raw.as_array()
        .into_iter()
        .flatten()
        .filter_map(|block| {
            if block.get("type").is_some_and(|kind| kind != "text") {
                return None;
            }
            block.as_str().or_else(|| block["text"].as_str())
        })
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_owned()
}

pub(super) fn push(session: &mut Session, role: &str, text: String, at: Option<i64>) {
    if text.is_empty() {
        return;
    }
    if role == "user" && session.title.is_empty() {
        session.title = text.chars().take(120).collect()
    }
    session.created_at = session.created_at.or(at);
    session.updated_at = at.or(session.updated_at);
    session.messages.push(Message {
        role: role.to_owned(),
        text,
        at,
    });
}

pub(super) fn transcripts(
    root: &Path,
    tree: Tree,
    after: Option<&str>,
    changes: &Value,
    format: &str,
    consume: fn(&mut Session, &Value) -> Result<()>,
) -> Result<Page> {
    ensure!(tree.files.len() <= 2000, "Too many sessions in profile");
    let mut out = page(tree.files.is_empty() || tree.files.values().any(|s| s.path.is_some()));
    out.changes = json!({});
    if let Some(old) = changes.as_object() {
        for (id, checkpoint) in old {
            if tree.files.contains_key(id) {
                out.changes[id] = checkpoint.clone()
            }
        }
    }
    let mut budget = 8 * MIB;
    let mut last = None;
    let mut scanned = 0;
    let mut input_bytes = 0;
    for (id, source) in tree.files {
        if after.is_some_and(|a| id.as_str() <= a) {
            continue;
        }
        let meta = source
            .path
            .as_ref()
            .map(|p| info(p)?.context("Transcript moved during scan"))
            .transpose()?;
        let revision = json!([
            meta.as_ref().map(stamp),
            source.cwd,
            source.title,
            source.created,
            source.updated
        ]);
        if source.path.is_none() {
            out.warning = Some("Some sessions have metadata only".into())
        }
        if changes[&id]["revision"] == revision {
            continue;
        }
        if scanned >= 50 || budget < MIB || input_bytes >= 32 * MIB {
            out.next = last;
            break;
        }
        scanned += 1;
        let mut session = Session {
            id: id.clone(),
            cwd: source.cwd,
            title: source.title.unwrap_or_default(),
            created_at: source.created,
            metadata: json!({"format":format,"metadataOnly":source.path.is_none()}),
            ..Default::default()
        };
        let mut offset = 0;
        if let Some(path) = source.path {
            let bytes = read(root, &path, 16 * MIB)?;
            input_bytes += bytes.len();
            ensure!(
                info(&path)?.as_ref().map(stamp) == meta.as_ref().map(stamp),
                "Transcript changed during scan. Retry"
            );
            let mut ids = HashSet::new();
            for (index, line) in bytes.split_inclusive(|c| *c == b'\n').enumerate() {
                ensure!(
                    index < 50000 && line.len() <= 4 * MIB,
                    "Transcript record limit exceeded"
                );
                if !line.ends_with(b"\n") {
                    break;
                }
                offset += line.len();
                if line.iter().all(u8::is_ascii_whitespace) {
                    continue;
                }
                let row: Value = serde_json::from_slice(line)
                    .ok()
                    .context("Malformed transcript record")?;
                if let Some(uuid) = row["uuid"].as_str() {
                    if !ids.insert(uuid.to_owned()) {
                        continue;
                    }
                }
                consume(&mut session, &row)?;
            }
            if session.messages.is_empty() {
                last = Some(id.clone());
                out.changes[&id] = json!({"revision":revision,"offset":offset,"empty":true});
                if offset > 0 {
                    out.warning = Some("No supported text in a transcript".into())
                }
                continue;
            }
        }
        session.updated_at = source.updated.max(session.updated_at);
        if session.title.is_empty() {
            session.title = id.clone()
        }
        let size = serde_json::to_vec(&session)?.len();
        ensure!(size <= 8 * MIB, "Session exceeds history limit");
        if size > budget {
            out.next = last;
            break;
        }
        budget -= size;

        last = Some(id.clone());
        out.changes[&id] = json!({"revision":revision,"offset":offset});
        out.sessions.push(session);
    }
    ensure!(
        serde_json::to_vec(&out.changes)?.len() <= MIB,
        "Profile checkpoint exceeds size limit"
    );
    Ok(out)
}

#[cfg(test)]
mod tests;
