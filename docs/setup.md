# Set up JAB

Choose x64 or ARM64 for your processor. Download the matching package from [GitHub Releases](https://github.com/mkay1375/jab/releases/latest). Windows installers lack Authenticode signatures. Linux packages are unsigned. Quit JAB before a manual upgrade and leave the local data directory in place.

- On Windows 11 install WebView2 and run the matching per-user setup executable. Keep the included WSL helper next to the app.
- On Ubuntu 22.04 or newer install the DEB with apt or make the AppImage executable and launch it with FUSE 2 installed. Use the RPM on a compatible Fedora system. Linux requires GTK 3 and WebKitGTK 4.1.
- Use **Board settings → Codex instances** to add or disable profiles. Initialize each with Codex first.

## macOS

Download JAB 0.13.0 for [Apple Silicon](https://github.com/mkay1375/jab/releases/download/v0.13.0/JAB_0.13.0_aarch64.dmg) or [Intel](https://github.com/mkay1375/jab/releases/download/v0.13.0/JAB_0.13.0_x86_64.dmg). Requires macOS 13 or later. Skip the 0.2.5 DMGs, which failed bundle signature verification.

Quit JAB, open the disk image, drag **JAB** to **Applications** and eject the image. Keep the existing data directory when upgrading.

These community builds use ad hoc signatures without Apple Developer ID signing or notarization. Gatekeeper may block the app. **Stop if macOS reports damage or malware.** See [Apple’s guidance on opening apps](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/mac).

## Using JAB

If chats are missing, open Codex once and refresh JAB. Check profile paths in **Board settings** if you moved a profile.

On macOS and Windows, closing the window leaves sync running when the tray is available. On Linux or without a tray, closing quits JAB. Use the menu bar icon to show the board or quit it. Use **Open at Login** in the menu bar to start automatically. To opt in to alerts, turn on **Desktop notifications** in **Board settings → General** and save. Notifications omit conversation titles, paths and messages. If they are blocked, check System Settings → Notifications.

## Updating JAB

If your menu says **Updates Disabled** or only opens GitHub Releases, manually install a stable release with update support once. Use the matching Windows setup executable or macOS DMG. Keep your board data in place. On builds without a configured updater, **Check for Updates…** opens [GitHub Releases](https://github.com/mkay1375/jab/releases/latest) for manual downloads.

On Windows, open the JAB system tray menu. On macOS, use the menu bar icon. Use these controls to manage stable releases for your processor.

- **Check for Updates…** checks now and asks before installing.
- **Automatically Check for Updates** is on by default. JAB checks 30 seconds after launch and every 24 hours while running. Turn it off to disable both automatic options.
- **Automatically Download and Install** is off by default. Enable it to let JAB install verified updates in the background without asking first.

JAB verifies the Tauri signature and version before installation. On Windows, installation closes JAB, shows progress and relaunches the app. Save any edits before installing or enabling automatic installation.

On macOS, choose **Restart JAB** to finish or **Later** to use the update the next time you open JAB. Apple's Gatekeeper checks still apply.

## Board data

JAB opens a fresh board automatically on a clean install. It discovers local Codex chats and keeps your existing JAB board and notes across upgrades. Older AI Task Board and Docker or Node installations keep their own data. JAB no longer offers a first-launch import. Keep a backup of any older board you still need.

## Open a chat

Select a linked task to open the conversation in its Codex profile. Allow Automation access for ChatGPT if macOS prompts you. For a custom profile, check that both the Codex home and desktop profile paths identify the intended account. Start new conversations and handle approvals directly in Codex.

## GitHub

Install GitHub CLI in each environment that needs PR sync. On macOS use the standard Homebrew location. Run `gh auth login` and `gh auth status` for the selected host. Confirm access to the repository if sync still fails. Last confirmed PR states remain visible while GitHub is unavailable.
