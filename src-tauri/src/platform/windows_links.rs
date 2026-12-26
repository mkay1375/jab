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

// Resolve the CLI from the same Store package that receives the wake link.
// Never let PATH or a project-local executable select the prompt recipient.
pub(crate) fn verified_cli() -> Result<PathBuf> {
    use windows::{ApplicationModel::PackageSignatureKind, Management::Deployment::PackageManager};
    let packages = PackageManager::new()?
        .FindPackagesByUserSecurityIdPackageFamilyName(&HSTRING::new(), &HSTRING::from(PACKAGE))?;
    for package in packages {
        if package.SignatureKind()? == PackageSignatureKind::Store
            && !package.IsDevelopmentMode()?
        {
            let cli = PathBuf::from(package.InstalledPath()?.to_os_string())
                .join("app/resources/codex.exe");
            if cli.is_file() {
                return Ok(cli);
            }
        }
    }
    bail!("Install or update Codex Desktop from the Microsoft Store and restart JAB.")
}

pub(super) fn supports_links() -> Result<bool> {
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
