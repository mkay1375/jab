# Configuration and storage

The application identifier is `com.mkay1375.jab`. Windows stores the board under `%LOCALAPPDATA%\com.mkay1375.jab` with inherited per-user ACLs. Linux uses `$XDG_DATA_HOME/com.mkay1375.jab` or `~/.local/share/com.mkay1375.jab`. Keep board and Codex databases on their owning local filesystems. Never use a network share or a WSL mount as a native Windows profile.

On macOS state lives in `~/Library/Application Support/com.mkay1375.jab/board.sqlite`. Replacing the app bundle leaves the board intact. The directory uses mode 0700, the database 0600 and a separate lock enforces one writer. Protect backups as carefully as chats. Prompts, notes and paths can be sensitive. GitHub credentials remain with GitHub CLI.

## Profiles

The app discovers `~/.codex` and `~/.chatgpt-business/codex`. Name or disable built-ins and add custom instances in Board settings. Enter absolute paths for the Codex home, optional desktop profile and control socket. A desktop profile is required for custom targeted launch. A configured socket supports read-only history lookup. The board falls back to local data when the socket is unavailable. No shared daemon is required.

For launches from a shell, these optional variables apply to the app process.

| Variable | Effect |
| --- | --- |
| JAB_CODEX_HOME or CODEX_HOME | Use a single local Codex home |
| JAB_CODEX_SOCKET | Select a Unix App Server control socket |
| JAB_GITHUB_HOSTS | Add comma-separated GitHub Enterprise hostnames |
| JAB_DATA_DIR | Override the private board directory for isolated testing. Use a dedicated directory as the app restricts its permissions. |

## Storage version 3

JAB opens its own database directly. Version 1 upgrades retain a `backup-*.sqlite` file. Version 2 upgrades use an in-place transaction with SQLite secure deletion enabled and create no new copy of the discarded data. A linked note carries over when the chat task has no note. Newer schemas are rejected.

New task IDs are local UUIDs. Existing IDs and profile-thread links remain usable. A task can have no session or several through `task_sessions`. Each environment, harness, profile and native session ID combination identifies one task. Existing threads map to local Codex. Version 3 removes the Todo table from the active database and skips legacy Todos during import. Existing chat tasks remain available. Previous backups and original import sources can still contain sensitive prompts. Connector files, host caches and pending jobs are excluded.

New [Todo drafts](usage.md#todos) live in the private board database independently of legacy Todos. The board loads a saved prompt separately when you view, edit or start the Todo. Back up this database only to a trusted location.

The board opens Codex databases read-only. The app owns its own database. Never copy an open SQLite database or share it with a previous board process.
