# JAB — Just a Board

A native macOS, Windows and Linux board for Codex chats and GitHub pull requests. Track active work, keep notes, defer a task and review recent conversations from a single window.

![Board with synthetic example tasks](docs/images/task-board.png)

## Features

- 📋 **Task tracking** — Group chats by project and move tasks between Open, On Hold and Resolved. [See lane controls](docs/images/card-drag-light.png).
- 🖥️ **Multiple Codex instances** — Follow work across profiles including individually selected WSL distributions.
- ⚡ **Live updates** — See running tasks, completed turns, failures and requests for input. Opt in to private desktop alerts when tasks stop running.
- 🔗 **GitHub PRs** — Match pull requests automatically, review [suggested links](docs/images/pr-suggestions-dark.jpg) or link a PR manually.
- ✅ **Auto-resolution** — Resolve short completed tasks and closed or merged PRs after a configurable countdown. Cancel a countdown to keep the task open. Use the clock icon to override the board default for one task, then **Use Settings** in task details to restore it.
- 🔎 **Search and filters** — Narrow results by project, profile, date or attention. Switch between Board and List views.
- 💬 **Chat details** — Read transcripts, rename tasks and [add searchable notes](docs/images/compact-notes-editor-dark.jpg) without changing the underlying conversation.
- 💻 **Terminal access** — Open Terminal in a task’s working directory, including its worktree.
- 🏠 **Local storage** — Keep settings, notes and task state in a private SQLite database on your computer.

## Getting started

### Windows and Linux

Download the x64 or ARM64 package from [GitHub Releases](https://github.com/mkay1375/jab/releases/latest). Choose the setup executable on Windows or AppImage, DEB or RPM on Linux. See [platform setup](docs/setup.md) for dependencies and WSL support.

### macOS

1. **Download JAB** for [Apple Silicon](https://github.com/mkay1375/jab/releases/download/v0.2.0/JAB_0.2.0_aarch64.dmg) or [Intel](https://github.com/mkay1375/jab/releases/download/v0.2.0/JAB_0.2.0_x86_64.dmg).
2. **Install JAB** by opening the DMG and dragging **JAB** to **Applications**.
3. **Open JAB** from **Applications**. If macOS can’t verify the developer, follow [the Gatekeeper steps below](#if-gatekeeper-blocks-jab).

### If Gatekeeper blocks JAB

JAB 0.2.0 is ad hoc signed and lacks Apple Developer ID signing and notarization. Only proceed if you trust the download from this repository. **Stop if macOS says the app is damaged or will harm your Mac.**

1. Try opening **JAB** from **Applications**, then dismiss the verification alert.
2. Open **System Settings → Privacy & Security** and scroll to **Security**.
3. Click **Open Anyway** next to JAB. Authenticate if prompted, then click **Open** to confirm.

This creates an exception for JAB alone. If the button is missing, try opening JAB again. [Apple says the button is available for about an hour](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/mac).

## Guides

- [Setup and board data](docs/setup.md)
- [Using the board](docs/usage.md)
- [Configuration and private data](docs/configuration.md)
- [Development and tests](docs/development.md)
- [Building and signing packages](docs/release.md)
