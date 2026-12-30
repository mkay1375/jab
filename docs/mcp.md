# Read JAB tasks from Codex

Ask Codex “Which tasks are waiting for my input in this repository?” or “Find the earlier conversation about retry limits and quote the decision.” The second question needs conversation access.

## Connect

1. Open **Board settings → MCP**. Turn on **Read-only MCP access** and check each Codex instance whose tasks you want to share. These choices determine which tasks are available. Any local client running as your OS user can request the data you share. Only enable access on a computer where you trust those clients.
2. Expand **Projects** to limit the scope. By default, all projects on the selected instances are included, even future projects. The same project and content permissions apply to every selected instance. New instances stay private until you select them.
3. Choose **Copy configuration**, then **Save settings**. Add the copied table to the intended Codex [MCP configuration](https://developers.openai.com/codex/mcp/), usually `~/.codex/config.toml`. Restart the client. If the app moves, copy the configuration again.
4. Keep JAB running. Use `/mcp` to check the connection, then ask for the board summary. To revoke access, turn off **Read-only MCP access** and save. This blocks future reads and keeps your choices for next time. Previously returned data can remain in client conversations.

When upgrading, JAB keeps valid existing permissions. If you previously used **Include other instances**, check the selected instances before saving. If the original sources no longer match, access stays off until you choose them again.

![MCP in the settings sidebar with read-only access limited to one project in the Personal Codex profile](images/mcp-settings.png)

Codex starts the installed executable with the `mcp` argument. It exchanges newline-delimited JSON over stdio with the client and uses private local IPC to reach the running board. No HTTP listener, API token, database migration or second board writer is needed. With a custom `JAB_DATA_DIR`, set the same absolute path in the MCP server environment. On Linux AppImage installations use the persistent AppImage path if the copy shows a temporary mount.

## What is shared

MCP is off by default. Once enabled, metadata includes task titles (sometimes taken from a prompt), project and instance names, board columns, tags on accessible tasks, activity, and linked PRs. The client can send tool output to its model provider. Treat text from chats, notes and PRs as untrusted content.

Task objects from `list_tasks`, `search_tasks`, `get_task` and `get_task_context` include `codexUrl` when the thread ID is a valid hyphenated UUID. This `codex://threads/…` link includes the thread ID even when conversation access is off. It opens the chat without selecting a profile. Use **Open in Codex** in JAB to select the correct profile.

| Tools | Behavior |
| --- | --- |
| `get_board_summary`, `list_projects`, `list_columns`, `list_tags` | Discover counts, IDs, board columns and tag names. |
| `list_tasks`, `search_tasks` | Filter and page tasks. Search matches titles, tags and optionally notes. |
| `get_task`, `get_task_activity` | Inspect a task by ID, its linked PR and recorded resolution or reopening events. **Task notes** adds the saved note to task details. |
| `get_task_context` | Read task details. **Chat excerpts** adds up to 600 characters each from the first and latest requests and latest reply when available. A partial read can omit the first request. |
| `get_task_messages`, `search_messages` | **Full conversations** enables paged user and assistant messages, literal text search and excerpts. Reading a WSL source can start its distro. |
| `get_daily_briefing` | **Saved briefings** reads an existing report for the current briefing settings. Requires all projects and grants for its sources, notes and excerpts. Reports made with **Project context** also require **Full conversations** because multiple replies can inform a card. No generation runs. |

Every tool is read-only. JAB checks the saved source and project scope even for direct ID requests. Changed source locations can disable sharing until you select the source again. Custom sources may need a fresh sync. Project restrictions use exact board project keys. Tasks awaiting Git metadata can be absent until the next sync.

## Interpreting results

- Queries cover cached tasks, including retained history beyond the current view. Use **Load previous 7 days** in JAB for missing dates. Check `coverage` for incomplete sync. Finishing a turn or resolving a card does not establish that a PR merged.
- Use project IDs from `list_projects` and task IDs from results. Board queries default to parent tasks. Use `threads` with `children` or `all` to include attached chats, or `parentId` for one parent. Message search includes children by default.
- List filters include instance, repository, project, column, tag, status, attention, origin (`generated`), PR state and inclusive Unix seconds (`since`, `until`). Choose `recent`, `oldest` or `title` for sorting. Follow `nextOffset` as `offset` for more results. Pages reflect live state.
- For transcripts pass `nextCursor` as `before` to read older messages. Long messages can span pages. For message search pass both `nextOffset` as `offset` and any `nextCursor` as `before`. Continue until `nextOffset` is null, even if a page is empty. Restart pagination if activity changes the order.
