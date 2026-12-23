use super::*;
use objc2_app_kit::{NSRunningApplication as App, NSWorkspace};
use objc2_foundation::{
    NSAppleEventDescriptor as Event, NSAppleEventSendOptions as Options, NSString,
};
use std::{process::Stdio, thread, time::Duration};
use wait_timeout::ChildExt;

pub(super) const BUNDLE: &str = "com.openai.codex";
pub(super) fn bundle() -> Result<PathBuf> {
    let app = NSWorkspace::sharedWorkspace()
        .URLForApplicationWithBundleIdentifier(&NSString::from_str(BUNDLE))
        .context("Install ChatGPT to use desktop links.")?;
    Ok(PathBuf::from(
        app.path()
            .context("Missing ChatGPT application path.")?
            .to_string(),
    ))
}
fn matches_pid(pid: i32, p: &Value) -> Result<bool> {
    let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
    let mut data = vec![0u8; 1024 * 1024];
    let mut length = data.len();
    // SAFETY: the selector is three ints, the writable buffer has length
    // bytes and the null new-value pointer makes this a read-only request.
    let ret = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            3,
            data.as_mut_ptr().cast(),
            &mut length,
            std::ptr::null_mut(),
            0,
        )
    };
    ensure!(ret==0,"Could not verify the running ChatGPT profile. Check CODEX_HOME and the desktop profile path.");
    process_args::matches_process(&data[..length], p)
}
fn find(p: &Value) -> Result<Option<i32>> {
    let apps = App::runningApplicationsWithBundleIdentifier(&NSString::from_str(BUNDLE));
    let mut pid = None;
    for i in 0..apps.count() {
        let id = apps.objectAtIndex(i).processIdentifier();
        if id > 0 && matches_pid(id, p)? {
            ensure!(
                pid.is_none(),
                "Multiple ChatGPT windows use this profile. Quit duplicate instances first."
            );
            pid = Some(id);
        }
    }
    Ok(pid)
}
pub(super) fn run(command: &mut Command) -> Result<()> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let Some(status) = child.wait_timeout(Duration::from_secs(10))? else {
        let _ = child.kill();
        let _ = child.wait();
        bail!("Desktop action timed out.");
    };
    ensure!(status.success(), "Desktop action failed.");
    Ok(())
}
pub(super) fn ensure_running(p: &Value, verified: Option<&Path>) -> Result<i32> {
    let home = home(p)?;
    if let Some(profile) = p["profile"].as_str() {
        directory(profile)?;
    }
    let mut pid = find(p)?;
    if pid.is_none() {
        let mut open = Command::new("/usr/bin/open");
        // A Todo handoff must launch the exact path that passed verification.
        let application = verified.map(Path::to_owned).map_or_else(bundle, Ok)?;
        open.arg("-n")
            .arg(application)
            .arg("--env")
            .arg(format!("CODEX_HOME={home}"));
        if let Some(profile) = p["profile"].as_str() {
            open.arg("--env")
                .arg(format!("CODEX_ELECTRON_USER_DATA_PATH={profile}"))
                .arg("--args")
                .arg(format!("--user-data-dir={profile}"));
        }
        run(&mut open)?;
        for _ in 0..50 {
            thread::sleep(Duration::from_millis(200));
            pid = find(p)?;
            if pid.is_some() {
                break;
            }
        }
    }
    pid.context("Could not verify the launched ChatGPT profile. Check its home and profile paths.")
}
pub(super) fn send_link(pid: i32, link: &str) -> Result<()> {
    let target = Event::descriptorWithProcessIdentifier(pid);
    let gurl = u32::from_be_bytes(*b"GURL");
    let event = Event::appleEventWithEventClass_eventID_targetDescriptor_returnID_transactionID(
        gurl,
        gurl,
        Some(&target),
        -1,
        0,
    );
    event.setParamDescriptor_forKeyword(
        &Event::descriptorWithString(&NSString::from_str(link)),
        u32::from_be_bytes(*b"----"),
    );
    event
        .sendEventWithOptions_timeout_error(Options::NoReply | Options::NeverInteract, 5.0)
        .map_err(|e| {
            anyhow::anyhow!(
                "Allow JAB to control ChatGPT under Privacy & Security > Automation. {e}"
            )
        })?;
    Ok(())
}
pub(super) fn launch(p: &Value, link: &str) -> Result<()> {
    open_link(ensure_running(p, None)?, link)
}
pub(super) fn open_link(pid: i32, link: &str) -> Result<()> {
    send_link(pid, link)?;
    if let Some(app) = App::runningApplicationWithProcessIdentifier(pid) {
        app.activateWithOptions(objc2_app_kit::NSApplicationActivationOptions::empty());
    }
    Ok(())
}
