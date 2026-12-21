# Set up JAB

Choose x64 or ARM64 for your processor. Download the matching package from [GitHub Releases](https://github.com/mkay1375/jab/releases/latest). Windows and Linux packages are unsigned. Quit JAB before upgrading and leave the local data directory in place.

- On Windows 11 install WebView2 and run the matching per-user setup executable. Keep the included WSL helper next to the app.
- On Ubuntu 22.04 or newer install the DEB with apt or make the AppImage executable and launch it with FUSE 2 installed. Use the RPM on a compatible Fedora system. Linux requires GTK 3 and WebKitGTK 4.1.
- Use **Board settings → Codex instances** to add or disable profiles. Initialize each with Codex first.

## macOS

1. **Check your Mac.** Open the **Apple menu** → **About This Mac**. JAB requires macOS 13 or later.
2. **Download the right disk image** from [GitHub Releases](https://github.com/mkay1375/jab/releases/latest). For an Apple **Chip** (M1, M2 or newer), choose the file ending in `_aarch64.dmg`. For an Intel **Processor**, choose `_x86_64.dmg`.
3. **Install JAB.** Open the DMG, drag **JAB** to **Applications**, then eject the disk image.
4. **Open JAB** from **Applications**. If macOS can’t verify the developer, follow [the Gatekeeper steps below](#if-gatekeeper-blocks-jab).
5. **Start a chat in Codex.** JAB picks it up automatically. You can browse chats offline without signing in to GitHub.

### If Gatekeeper blocks JAB

JAB 0.2.4 is ad hoc signed and lacks Apple Developer ID signing and notarization. Only proceed if you trust the download from this repository. **Stop if macOS says the app is damaged or will harm your Mac.**

1. Try opening **JAB** from **Applications**, then dismiss the verification alert.
2. Open **System Settings → Privacy & Security** and scroll to **Security**.
3. Click **Open Anyway** next to JAB. Authenticate if prompted, then click **Open** to confirm.

This creates an exception for JAB alone. If the button is missing, try opening JAB again. [Apple says the button is available for about an hour](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/mac).

## Using JAB

If chats are missing, open Codex once and refresh JAB. Check profile paths in **Board settings** if you moved a profile.

On macOS and Windows, closing the window leaves sync running when the tray is available. On Linux or without a tray, closing quits JAB. Use the menu bar icon to show the board or quit it. Use **Open at Login** in the menu bar to start automatically. To opt in to alerts, select **Show desktop notifications when tasks stop running** in **Board settings** and save. Notifications omit conversation titles, paths and messages. If they are blocked, check System Settings → Notifications. The update menu stays disabled in unconfigured builds.

## Board data

JAB opens a fresh board automatically on a clean install. It discovers local Codex chats and keeps your existing JAB board and notes across upgrades. Older AI Task Board and Docker or Node installations keep their own data. JAB no longer offers a first-launch import. Keep a backup of any older board you still need.

## Open a chat

Select a linked task to open the conversation in its Codex profile. Allow Automation access for ChatGPT if macOS prompts you. For a custom profile, check that both the Codex home and desktop profile paths identify the intended account. Start new conversations and handle approvals directly in Codex.

## GitHub

Install GitHub CLI in each environment that needs PR sync. On macOS use the standard Homebrew location. Run `gh auth login` and `gh auth status` for the selected host. Confirm access to the repository if sync still fails. Last confirmed PR states remain visible while GitHub is unavailable.
