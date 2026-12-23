use super::*;

// macOS KERN_PROCARGS2 contains argc, a padded executable path, then the
// NUL-separated arguments and environment. Compare whole fields so profile
// paths containing spaces cannot match a different profile by prefix.
pub(super) fn matches_process(data: &[u8], p: &Value) -> Result<bool> {
    let argc = u32::from_ne_bytes(data.get(..4).context("Missing argc.")?.try_into()?) as usize;
    let start = data[4..]
        .iter()
        .position(|b| *b == 0)
        .context("Missing executable.")?
        + 4;
    let offset = data[start..]
        .iter()
        .position(|b| *b != 0)
        .context("Missing argv.")?
        + start;
    let mut fields = data[offset..].split(|b| *b == 0);
    let args = fields.by_ref().take(argc).collect::<Vec<_>>();
    ensure!(
        args.len() == argc && argc > 0,
        "Invalid ChatGPT process arguments."
    );
    let mut profile = None;
    for (index, arg) in args.iter().enumerate() {
        let value = if *arg == b"--user-data-dir" {
            Some(
                *args
                    .get(index + 1)
                    .context("Missing desktop profile path.")?,
            )
        } else {
            arg.strip_prefix(b"--user-data-dir=")
        };
        if let Some(path) = value {
            ensure!(
                profile.replace(path).is_none(),
                "Ambiguous desktop profile."
            );
        }
    }
    let mut codex = None;
    for field in fields.take_while(|f| !f.is_empty()) {
        if let Some(path) = field.strip_prefix(b"CODEX_HOME=") {
            codex = Some(path);
        }
        if let Some(path) = field.strip_prefix(b"CODEX_ELECTRON_USER_DATA_PATH=") {
            if profile.is_some_and(|v| v != path) {
                return Ok(false);
            }
            profile = Some(path);
        }
    }
    if profile != p["profile"].as_str().map(str::as_bytes) {
        return Ok(false);
    }
    Ok(match codex {
        Some(path) => Some(path) == p["home"].as_str().map(str::as_bytes),
        None => p["id"] == "personal",
    })
}

#[test]
fn verify_exact_profile_and_home() {
    let p = json!({"profile":"/demo/user","home":"/demo/codex"});
    let data = b"\x02\0\0\0/app\0\0/app\0--user-data-dir=/demo/user\0CODEX_HOME=/demo/codex\0";
    assert!(matches_process(data, &p).unwrap());
    assert!(!matches_process(&data[..data.len() - 3], &p).unwrap());
    assert!(!matches_process(data, &json!({"profile":"/demo/use","home":"/demo/codex"})).unwrap());
}
