//! Target the packaged Codex app explicitly. A protocol association alone
//! cannot identify the app or select a non-default Codex home.
use super::*;
use std::sync::OnceLock;
use windows::{
    core::HSTRING,
    Foundation::Uri,
    System::{LaunchQuerySupportStatus, LaunchQuerySupportType, Launcher, LauncherOptions},
};

const PACKAGE: &str = "OpenAI.Codex_2p2nqsd0c76g0";

pub(super) fn eligible(profile: &Value) -> bool {
    matches!(profile["id"].as_str(), Some("personal" | "local"))
        && profile["enabled"] == true
        && profile["custom"] != true
        && profile["distro"].is_null()
        && profile["profile"].is_null()
        && env::home_dir().is_some_and(|root| {
            profile["home"].as_str().map(Path::new) == Some(root.join(".codex").as_path())
        })
}

fn supports_links() -> Result<bool> {
    let uri = Uri::CreateUri(&HSTRING::from("codex://new"))?;
    let status = Launcher::QueryUriSupportWithPackageFamilyNameAsync(
        &uri,
        LaunchQuerySupportType::Uri,
        &HSTRING::from(PACKAGE),
    )?
    .join()?;
    Ok(status == LaunchQuerySupportStatus::Available)
}

pub(super) fn available() -> bool {
    // Board snapshots build a pair of links per task.
    static AVAILABLE: OnceLock<bool> = OnceLock::new();
    *AVAILABLE.get_or_init(|| supports_links().unwrap_or(false))
}

pub(super) fn launch(profile: &Value, link: &str) -> Result<()> {
    ensure!(
        eligible(profile),
        "Windows can only open the default Codex home."
    );
    ensure!(supports_links()?, "Install Codex Desktop and restart JAB.");
    let uri = Uri::CreateUri(&HSTRING::from(link))?;
    let options = LauncherOptions::new()?;
    options.SetTargetApplicationPackageFamilyName(&HSTRING::from(PACKAGE))?;
    ensure!(
        Launcher::LaunchUriWithOptionsAsync(&uri, &options)?.join()?,
        "Windows could not open this link in Codex."
    );
    Ok(())
}
