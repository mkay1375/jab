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

**macOS users should skip JAB 0.2.5.** Both DMGs fail strict code signature verification. The Apple Silicon executable has a linker-generated ad hoc signature that leaves the app bundle unsealed. The Intel app is unsigned. Keep your existing installation.

## Guides

- [Setup and board data](docs/setup.md)
- [Using the board](docs/usage.md)
- [Configuration and private data](docs/configuration.md)
- [Development and tests](docs/development.md)
- [Building and signing packages](docs/release.md)
