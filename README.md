# JAB — Just a Board

A native macOS, Windows and Linux board for Codex chats and GitHub pull requests. Track active work, keep notes, defer a task and review recent conversations from a single window.

![Board with synthetic example tasks](docs/images/task-board.png)

## Features

- 📋 **Task tracking** — Group chats by project and move tasks between Open, On Hold and Resolved. [See lane controls](docs/images/card-drag-light.png).
- 📝 **[Todos](docs/usage.md#todos)** — Save prompts locally. On macOS or the default Windows profile, start a Todo in Codex Desktop and continue in the same chat.
- ⚡ **Live updates** — See running tasks, completed turns, failures and requests for input. Opt in to private desktop alerts when tasks stop running.
- 🔎 **Search and filters** — Narrow results by project, profile, date or attention. Switch between Board and List views.
- 💬 **Chat details** — Read transcripts, rename tasks and [add searchable notes](docs/images/compact-notes-editor-dark.jpg) without changing the underlying conversation.
- 🔗 **GitHub PRs** — Match pull requests automatically, review [suggested links](docs/images/pr-suggestions-dark.jpg) or link a PR manually.
- ✅ **Auto-resolution** — Resolve short completed tasks and closed or merged PRs after a configurable countdown. Cancel a countdown to keep the task open. Use the clock icon to override the board default for one task, then **Use Settings** in task details to restore it.
- 📰 **[Daily briefing](docs/usage.md#daily-briefing)** — Read a Persian update for each project in priority order. See what changed, what's running and a suggested follow-up, then open a task in Codex or the sidebar.
- 🖥️ **Multiple Codex instances** — Follow work across profiles including individually selected WSL distributions.
- 💻 **Terminal access** — Open Terminal in a task’s working directory, including its worktree.
- 🔌 **[Read-only MCP](docs/mcp.md)** — Let Codex search selected projects, inspect tasks and optionally read notes, conversation history and saved briefings.
- 🏠 **Local storage** — Keep settings, notes and task state in a private SQLite database on your computer.

## Getting started

### Windows and Linux

Download the x64 or ARM64 package from [GitHub Releases](https://github.com/mkay1375/jab/releases/latest). Choose the setup executable on Windows or AppImage, DEB or RPM on Linux. See [platform setup](docs/setup.md) for dependencies and WSL support.

### macOS

Download JAB 0.16.0 for [Apple Silicon](https://github.com/mkay1375/jab/releases/download/v0.16.0/JAB_0.16.0_aarch64.dmg) or [Intel](https://github.com/mkay1375/jab/releases/download/v0.16.0/JAB_0.16.0_x86_64.dmg). Requires macOS 13 or later.

Quit JAB, open the disk image, drag **JAB** to **Applications** and eject the image. Keep the existing data directory when upgrading.

These community builds use ad hoc signatures without Apple Developer ID signing or notarization. Gatekeeper may block the app. **Stop if macOS reports damage or malware.** See [Apple’s guidance on opening apps](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/mac).

## Guides

- [Setup and board data](docs/setup.md)
- [Using the board](docs/usage.md)
- [Configuration and private data](docs/configuration.md)
- [Development and tests](docs/development.md)
- [Building and signing packages](docs/release.md)
