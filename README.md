# <img src="https://mkay1375.github.io/jab/assets/jab.svg" width="32" height="32" alt=""> JAB — Just a Board

[![Latest release](https://img.shields.io/github/v/release/mkay1375/jab?label=release&color=514ED5)](https://github.com/mkay1375/jab/releases/latest)
[![Total downloads](https://img.shields.io/github/downloads/mkay1375/jab/total?color=16866D)](https://github.com/mkay1375/jab/releases)
[![MIT license](https://img.shields.io/github/license/mkay1375/jab?color=1572B6)](LICENSE)
[![Platforms: macOS, Windows and Linux](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-514ED5)](#getting-started)

## Your agent conversations on one board

JAB brings existing Codex, Claude Code\*, OpenCode\* and Cursor\* conversations together across projects and profiles. Read messages, track pull requests and see which tasks need attention. You can also monitor [custom JSONL\* logs and trusted ACP\* agents](docs/custom-harnesses.md).

\* Support for these harnesses is experimental and limited to read-only monitoring.

**[Download JAB](https://github.com/mkay1375/jab/releases/latest)** · [Website](https://mkay1375.github.io/jab/?utm_source=github&utm_medium=referral&utm_campaign=readme) · [Watch the demo](https://mkay1375.github.io/jab/?utm_source=github&utm_medium=referral&utm_campaign=readme#board) · [Getting started](#getting-started) · [Documentation](#documentation)

https://github.com/user-attachments/assets/1ca5247a-d63b-4c68-9ec9-2786f64577e4

## Why JAB?

- ⚡ **Know what's running.** Follow multiple Codex tasks in real time across projects and profiles.
- 🔔 **See what needs your attention.** Spot approval requests, questions from Codex, and failed runs. Get optional desktop alerts.
- 💬 **Pick up where you left off.** Read the conversation on the board or [open the chat in Codex](docs/usage.md#opening-chats-and-projects) on macOS and supported Windows profiles.
- 🔀 **Follow work through merge.** Track linked GitHub pull requests. JAB can automatically move a task to **Resolved** when its PR merges or closes.
- 🔒 **Keep your data local.** JAB stores your board, notes, and settings in a SQLite database on your computer.

## Getting started

Choose the package for your operating system and processor from the [latest release](https://github.com/mkay1375/jab/releases/latest). See the [setup guide](docs/setup.md) for dependencies, upgrades, and WSL support.

| Platform | Download | Install |
| --- | --- | --- |
| macOS 13 or later | [Apple Silicon](https://github.com/mkay1375/jab/releases/latest/download/JAB_aarch64.dmg) · [Intel](https://github.com/mkay1375/jab/releases/latest/download/JAB_x86_64.dmg) | Open the disk image, drag **JAB** to **Applications**, then eject the image. |
| Windows 11 | [x64](https://github.com/mkay1375/jab/releases/latest/download/JAB_x64-setup.exe) · [ARM64](https://github.com/mkay1375/jab/releases/latest/download/JAB_arm64-setup.exe) | Run the matching `-setup.exe` installer. |
| Linux | AppImage [x64](https://github.com/mkay1375/jab/releases/latest/download/JAB_amd64.AppImage) · [ARM64](https://github.com/mkay1375/jab/releases/latest/download/JAB_aarch64.AppImage)<br>DEB [x64](https://github.com/mkay1375/jab/releases/latest/download/JAB_amd64.deb) · [ARM64](https://github.com/mkay1375/jab/releases/latest/download/JAB_arm64.deb)<br>RPM [x64](https://github.com/mkay1375/jab/releases/latest/download/JAB_x86_64.rpm) · [ARM64](https://github.com/mkay1375/jab/releases/latest/download/JAB_aarch64.rpm) | Choose AppImage, DEB, or RPM for your distribution. |

Quit JAB before upgrading and keep your existing data directory.

**macOS users** — These community builds use ad hoc signatures without Apple Developer ID signing or notarization. Gatekeeper may block the app. **Stop if macOS reports damage or malware.** See [Apple’s guidance on opening apps](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/mac).

Open Codex once, then launch JAB to discover local Codex chats automatically. For other profiles, open **Board settings → Agents → Add agent** and [preview the conversations](docs/usage.md#monitor-agent-conversations). These profiles support read-only monitoring. Starting Todos remains available on eligible Codex profiles. To track pull requests, [set up GitHub CLI](docs/setup.md#github).

## More features

- **[Organize your work](docs/usage.md#lanes-and-manual-completion).** Move tasks between **Open**, **On Hold**, and **Resolved**. Add tags and searchable notes, or create [custom columns](docs/usage.md#custom-columns).
- **[Find a task](docs/usage.md#filters-views-and-history).** Switch between Board and List views and filter by project, profile, or date.
- **[Todos](docs/usage.md#todos).** Save prompts locally. On macOS or the default Windows profile, start a Todo in Codex Desktop and continue in the same chat.
- **[Automatic resolution](docs/usage.md#automatic-resolution).** Set a countdown for short tasks and linked PRs, cancel it to keep a task open, or override the default for a single task.
- **[Daily briefing](docs/usage.md#daily-briefing).** Get a Persian summary of what changed, what's in progress, and what to do next for each project.
- **Multiple Codex instances.** Track several profiles and choose which [WSL distributions](docs/usage.md#windows-subsystem-for-linux) to sync.
- **[Terminal access](docs/usage.md#opening-chats-and-projects).** Open a terminal in a task's working directory, including its worktree.
- **[Read-only MCP](docs/mcp.md).** Let Codex search selected projects and inspect tasks. Choose whether to share notes, conversation history, and saved briefings.

## Documentation

[Setup and board data](docs/setup.md) · [User guide](docs/usage.md) · [Configuration and private data](docs/configuration.md) · [Development and tests](docs/development.md) · [Building and signing packages](docs/release.md)

## Star the project

⭐ If JAB makes your Codex workflow easier, give it a star. It helps others discover the project.
