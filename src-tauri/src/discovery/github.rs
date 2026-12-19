use super::*;
use std::{
    io::{Read, Seek},
    process::{Command, Stdio},
    time::Duration,
};
use url::Url;
use wait_timeout::ChildExt;

fn repository(remote: &str) -> Option<Value> {
    let ssh = remote.split_once('@').and_then(|(user, rest)| {
        if !slug(user) {
            return None;
        }
        let (host, path) = rest.split_once(':')?;
        Some(format!("ssh://{host}/{path}"))
    });
    let url = Url::parse(ssh.as_deref().unwrap_or(remote)).ok()?;
    let host = url.host_str()?;
    if url.port().is_some()
        || !(host == "github.com"
            || std::env::var("JAB_GITHUB_HOSTS")
                .unwrap_or_default()
                .split(',')
                .any(|h| h.trim().eq_ignore_ascii_case(host)))
    {
        return None;
    }
    let (owner, name) = url
        .path()
        .strip_prefix('/')?
        .trim_end_matches('/')
        .split_once('/')?;
    let name = name.strip_suffix(".git").unwrap_or(name);
    (slug(owner) && slug(name)).then(|| json!({"host":host,"owner":owner,"name":name}))
}
fn slug(s: &str) -> bool {
    !matches!(s, "" | "." | "..")
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
}
pub fn parse_pull(input: &str) -> Option<Value> {
    let url = Url::parse(input.trim()).ok()?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let (path, num) = url
        .path()
        .strip_suffix('/')
        .unwrap_or(url.path())
        .rsplit_once("/pull/")?;
    if path.ends_with('/') || num.starts_with('0') || !num.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let number = num.parse::<u64>().ok()?;
    let mut repo = repository(&format!("https://{}{path}", url.host_str()?))?;
    repo["number"] = json!(number);
    (number <= 9007199254740991).then_some(repo)
}
pub fn repo_key(repo: &Value) -> String {
    format!(
        "{}/{}/{}",
        s(&repo["host"]),
        s(&repo["owner"]),
        s(&repo["name"])
    )
    .to_ascii_lowercase()
}
pub fn pull_url(p: &Value) -> String {
    format!(
        "https://{}/{}/{}/pull/{}",
        s(&p["host"]),
        s(&p["owner"]),
        s(&p["name"]),
        p["number"]
    )
}

fn run(binary: &str, args: &[&str], seconds: u64) -> Result<String> {
    let mut file = tempfile::tempfile()?;
    anyhow::ensure!(matches!(binary, "git" | "gh"), "Unknown integration");
    let executable = crate::platform::executable(binary).with_context(|| match binary {
        "gh" => "Install GitHub CLI and run gh auth login to sync pull requests.",
        _ => "Install Git to identify local worktrees.",
    })?;
    let mut command = Command::new(executable);
    #[cfg(target_os = "macos")]
    command.env("PATH", "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = command
        .args(args)
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .stdin(Stdio::null())
        .stdout(file.try_clone()?)
        .stderr(Stdio::null())
        .spawn()
        .with_context(|| format!("Cannot launch {binary}. Check its installation and PATH."))?;
    let Some(status) = child.wait_timeout(Duration::from_secs(seconds))? else {
        let _ = child.kill();
        let _ = child.wait();
        anyhow::bail!("{binary} timed out.")
    };
    anyhow::ensure!(
        status.success(),
        "{binary} failed. For GitHub, check gh auth status and repository access."
    );
    file.rewind()?;
    let mut out = String::new();
    file.take(8 * 1024 * 1024).read_to_string(&mut out)?;
    Ok(out)
}

pub(super) fn checkout(cwd: &str) -> (Option<String>, Option<Value>) {
    if !Path::new(cwd).is_absolute() || !Path::new(cwd).is_dir() {
        return (None, None);
    }
    let main = run(
        "git",
        &["-C", cwd, "worktree", "list", "--porcelain", "-z"],
        2,
    )
    .ok()
    .and_then(|out| {
        let block = out.split("\0\0").next()?;
        let first = block.split('\0').next()?.strip_prefix("worktree ")?;
        (Path::new(first).is_absolute() && !block.split('\0').any(|f| f == "bare"))
            .then(|| first.to_owned())
    });
    let origin = run(
        "git",
        &["-C", cwd, "config", "--get", "remote.origin.url"],
        2,
    )
    .ok()
    .and_then(|r| repository(r.trim()));
    (main, origin)
}
pub(super) fn remote_repo(remote: &Value, local: &Option<Value>) -> Value {
    remote
        .as_str()
        .filter(|r| !r.is_empty())
        .map_or_else(|| local.clone(), repository)
        .unwrap_or_default()
}
fn api(repo: &Value, endpoint: &str, paginate: bool) -> Result<Value> {
    let host = s(&repo["host"]);
    let path = format!(
        "repos/{}/{}{}",
        s(&repo["owner"]),
        s(&repo["name"]),
        endpoint
    );
    let mut args = vec!["api", "--hostname", host, "--method", "GET", &path];
    if paginate {
        args.extend(["--paginate", "--slurp"])
    }
    Ok(serde_json::from_str(&run("gh", &args, 10)?)?)
}
fn candidates(pages: &Value, repo: &Value, branch: &str, created: i64) -> Vec<Value> {
    let full = format!("{}/{}", s(&repo["owner"]), s(&repo["name"]));
    arr(pages)
        .iter()
        .flat_map(arr)
        .filter(|p| {
            p["head"]["ref"] == branch
                && s(&p["head"]["repo"]["full_name"]).eq_ignore_ascii_case(&full)
                && (p["state"] == "open"
                    || timestamp(&p["closed_at"]).is_some_and(|t| t / 1000 >= created))
        })
        .map(|p| {
            let mut pull = repo.clone();
            pull["number"] = p["number"].clone();
            pull
        })
        .collect()
}
pub fn refresh_pull(task: &Value) -> Result<Value> {
    refresh_with(task, api)
}

fn refresh_with(
    task: &Value,
    mut api: impl FnMut(&Value, &str, bool) -> Result<Value>,
) -> Result<Value> {
    let mut patch = json!({"githubError":false});
    let mut pull = &task["pull"];
    if pull.is_null() {
        let repo = &task["repo"];
        let branch = s(&task["branch"]);
        if repo.is_null() || branch.is_empty() || !task["match"].is_null() {
            return Ok(patch);
        }
        anyhow::ensure!(repo.is_object(), "Invalid GitHub repository");
        let mut check = repo.clone();
        check["number"] = json!(1);
        anyhow::ensure!(
            parse_pull(&pull_url(&check)).as_ref() == Some(&check),
            "Invalid GitHub repository"
        );
        let info = api(repo, "", false)?;
        if info["default_branch"]
            .as_str()
            .context("Missing GitHub default branch.")?
            == branch
        {
            return Ok(patch);
        }
        let query =
            url::form_urlencoded::Serializer::new(String::from("/pulls?state=all&per_page=100"))
                .append_pair("head", &format!("{}:{branch}", s(&repo["owner"])))
                .finish();
        let pages = api(repo, &query, true)?;
        match candidates(
            &pages,
            repo,
            branch,
            task["createdAt"].as_i64().unwrap_or(0),
        )
        .as_slice()
        {
            [] => return Ok(patch),
            [one] => {
                patch["pull"] = one.clone();
                patch["linkSource"] = json!("branch");
                pull = &patch["pull"];
            }
            _ => return Ok(json!({"githubError":false,"match":"Multiple PRs match this branch"})),
        }
    }
    anyhow::ensure!(
        parse_pull(&pull_url(pull)).as_ref() == Some(pull),
        "Invalid GitHub pull request"
    );
    let data = api(pull, &format!("/pulls/{}", pull["number"]), false)?;
    anyhow::ensure!(
        matches!(s(&data["state"]), "open" | "closed"),
        "Invalid GitHub response."
    );
    patch["pullState"] = if data["merged_at"].is_string() {
        json!("merged")
    } else {
        data["state"].clone()
    };
    patch["mergedAt"] = data["merged_at"].clone();
    patch["pullTitle"] = data["title"].clone();
    Ok(patch)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn branch_matching_checks_pages_owner_and_age() -> Result<()> {
        let repo = repository("git@github.com:acme/widget.git").unwrap();
        let task = json!({"repo":repo,"branch":"fix/a&b","createdAt":1700000000});
        let result = refresh_with(&task, |_, endpoint, paginate| {
            if endpoint.is_empty() {
                return Ok(json!({"default_branch":"main"}));
            }
            if paginate {
                assert!(endpoint.contains("head=acme%3Afix%2Fa%26b"));
                return Ok(
                    json!([[{"number":1,"state":"open","head":{"repo":{"full_name":"other/widget"},"ref":"fix/a&b"}},
 {"number":2,"state":"closed","closed_at":"2005-01-01T00:00:00Z","head":{"repo":{"full_name":"acme/widget"},"ref":"fix/a&b"}}],
 [{"number":3,"state":"open","head":{"repo":{"full_name":"Acme/widget"},"ref":"fix/a&b"}}]]),
                );
            }
            assert_eq!(endpoint, "/pulls/3");
            Ok(json!({"title":"Synthetic PR","state":"closed","merged_at":"2026-01-01T00:00:00Z"}))
        })?;
        assert_eq!(result["pull"]["number"], 3);
        assert_eq!(result["linkSource"], "branch");
        assert_eq!(result["pullState"], "merged");
        assert!(refresh_with(&task, |_, endpoint, _| {
            assert_eq!(endpoint, "");
            Ok(json!({"default_branch":"fix/a&b"}))
        })?["pull"]
            .is_null());
        assert!(refresh_with(
            &json!({"repo":"untrusted","branch":"abc"}),
            |_, _, _| panic!()
        )
        .is_err());
        Ok(())
    }
}
