//! Resolve fixed integration names without using a shell or searching the working directory.
use std::{
    env,
    path::{Path, PathBuf},
    process::Command,
};

#[cfg(windows)]
fn locations(name: &str) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(system) = env::var_os("SystemRoot").map(PathBuf::from) {
        let dir = system.join("System32");
        match name {
            "powershell" => paths.push(dir.join("WindowsPowerShell/v1.0/powershell.exe")),
            "wsl" | "rundll32" | "taskkill" => paths.push(dir.join(format!("{name}.exe"))),
            _ => {}
        }
    }
    if let Some(local) = env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        if name == "wt" {
            paths.push(local.join("Microsoft/WindowsApps/wt.exe"));
        }
        if name == "git" {
            paths.push(local.join("Programs/Git/cmd/git.exe"));
        }
    }
    if let Some(dir) = env::var_os("ProgramFiles").map(PathBuf::from) {
        match name {
            "gh" => paths.push(dir.join("GitHub CLI/gh.exe")),
            "git" => paths.push(dir.join("Git/cmd/git.exe")),
            _ => {}
        }
    }
    paths
}

#[cfg(unix)]
fn locations(name: &str) -> Vec<PathBuf> {
    #[cfg(target_os = "macos")]
    let dirs = [
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/Library/Developer/CommandLineTools/usr/bin",
        "/Applications/Xcode.app/Contents/Developer/usr/bin",
    ];
    #[cfg(not(target_os = "macos"))]
    let dirs = ["/usr/bin", "/bin", "/usr/local/bin", "/snap/bin"];
    dirs.iter().map(|dir| Path::new(dir).join(name)).collect()
}

fn usable(path: &Path) -> bool {
    if !path.is_absolute() || !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(windows)]
    {
        true
    }
}

pub fn executable(name: &str) -> Option<PathBuf> {
    if name == "claude" {
        if let Some(home) = env::home_dir() {
            let path = home
                .join(".local/bin")
                .join(format!("claude{}", env::consts::EXE_SUFFIX));
            if usable(&path) {
                return Some(path);
            }
        }
    }
    if name == "codex" {
        if let Some(home) = env::home_dir() {
            for dir in [".local/bin", ".codex/bin"] {
                let path = home
                    .join(dir)
                    .join(format!("codex{}", env::consts::EXE_SUFFIX));
                if usable(&path) {
                    return Some(path);
                }
            }
        }
        #[cfg(target_os = "macos")]
        {
            let path = PathBuf::from("/Applications/Codex.app/Contents/Resources/codex");
            if usable(&path) {
                return Some(path);
            }
        }
    }
    let fixed = locations(name).into_iter().find(|p| usable(p));
    // Never replace OS entry points from PATH, or trigger macOS's Git installer stub.
    if fixed.is_some()
        || (!matches!(name, "codex" | "claude")
            && (!matches!(name, "git" | "gh") || cfg!(target_os = "macos")))
    {
        return fixed;
    }
    let file = format!("{name}{}", env::consts::EXE_SUFFIX);
    env::split_paths(&env::var_os("PATH")?)
        .map(|p| p.join(&file))
        .find(|p| usable(p))
}

// A global npm install on Windows normally exposes only a .cmd shim.
// Run its fixed JS entry with Node so no path or argument goes through cmd.exe.
#[cfg(any(windows, test))]
pub(crate) fn npm_command(dirs: &[std::path::PathBuf]) -> Option<Command> {
    let dir = dirs.iter().find(|dir| {
        dir.is_absolute()
            && dir.join("codex.cmd").is_file()
            && dir
                .join("node_modules/@openai/codex/bin/codex.js")
                .is_file()
    })?;
    let node = std::iter::once(dir)
        .chain(dirs)
        .map(|p| p.join("node.exe"))
        .find(|path| path.is_absolute() && path.is_file())?;
    let mut command = Command::new(node);
    command.arg(dir.join("node_modules/@openai/codex/bin/codex.js"));
    Some(command)
}

pub(crate) fn standalone_command() -> Option<Command> {
    let command = executable("codex").map(Command::new);
    #[cfg(windows)]
    let command = command.or_else(|| {
        npm_command(&std::env::split_paths(&std::env::var_os("PATH")?).collect::<Vec<_>>())
    });
    command
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn relative_tools_are_never_selected() {
        assert!(!usable(Path::new("git")));
        assert!(!usable(Path::new(".")));
        assert!(executable("jab-no-such-executable").is_none());
    }
}
