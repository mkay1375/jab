# User guide

JAB keeps the board on this computer. On Mac and Windows, closing hides the window when the tray is available. Use the tray to reopen JAB, quit or enable **Open at Login**. On Linux or without a tray, closing quits. Open **Board settings → Agents** to check available integrations.

## Monitor agent conversations

The **Agents** section lists every saved profile, its sync status and the number of chats on the board. Claude Code, OpenCode, Cursor, Custom JSONL and ACP support is experimental.

1. Open **Board settings → Agents → Add agent**. Choose **This device** or an available WSL distribution. Scanning WSL can start the distribution. **Scan again** refreshes detected profiles.
2. Select **Codex**, **Claude Code**, **OpenCode** or **Cursor**. Select a detected profile or choose its data folder. For example, choose the Claude Code or Cursor folder containing `projects`, or the OpenCode folder containing its database. For WSL, enter an absolute Linux path.
3. Review the display name and expand a conversation to check the project and messages. Installation, authentication and history are separate checks. Local history can be readable even when sign-in is unknown. **Profile capabilities** shows whether JAB can follow updates and report live activity.
4. Choose **Add profile**, then **Save settings**. Each card identifies its source. Open details for the environment, session ID and status. Unknown means the source has no reliable status. Stale means the last observation may be out of date. Neither means the task completed.

In **Filters**, choose an environment, harness or individual profile. JAB remembers these choices on reload. Changing environment or harness clears the profile selection. Use **Reset** to clear filters. The same conversation ID in two profiles represents separate tasks. Starting Todos, opening Codex, accessing Terminal from a task, sharing through MCP and generating briefings remain limited to eligible Codex profiles.

### Custom JSONL

Choose **Custom JSONL** and grant access to the folder containing the logs. Start with **Use example**, which sets the file pattern to `*.jsonl` and fills the version 1 field names. For this record, JAB groups messages by `session`, reads time from `at` and treats `busy` as running.

```json
{"session":"s1","at":"2026-01-02T03:04:05Z","cwd":"/workspace/demo-project","role":"assistant","text":"Checking tests","state":"busy"}
```

Set **Title** if the log has a title field. Expand **Sample record and schema** to review the mapping. Select **Preview** and check the session ID, timestamp, project, role, message and status before adding the profile. For an empty preview, check the selected folder, pattern and complete newline-terminated records. For a validation error, correct the field names or file format and preview again.

### ACP agents

On **This device**, choose **ACP agent**. Enter the absolute executable path and one literal argument per line. JAB saves this configuration, so keep secrets out of it. **Check access** asks for native confirmation before running the program with your user permissions. Review the entire command before checking the trust box. Editing the command requires renewed trust.

Leave **Allow session/load** off unless you have verified that loading history cannot start work or change sessions. JAB checks listing and message access separately. A listing-only agent shows titles and metadata. An agent without listing cannot be added. Discovery does not send prompts or grant permissions.

### Pause, repair or remove a profile

In **Agents**, switch off sync and save to pause. Select the pencil to rename a profile, inspect its health or **Reconnect** a saved, enabled profile immediately. If sync fails, check folder access, the source format and any reported error, then reconnect. For a changed monitor folder, mapping or ACP command, remove the old profile and add the new configuration through setup. You can undo removal before saving. Pausing or removing a profile keeps local tasks, notes and links.

### Windows desktop links

With the Microsoft Store version of Codex installed, JAB opens chats and projects for the default Windows home (`%USERPROFILE%\.codex`). Restart JAB after installing Codex. Click a linked task to open its chat or select a project to start a new chat in that folder. Windows opens the app in its current account. JAB cannot switch accounts.

For Business, custom homes, WSL and Linux, tasks open in details and projects open in a terminal. WSL requires Windows Terminal.

### Windows Subsystem for Linux

In **Board settings → Agents**, select **List WSL distributions** and add a distribution for Codex. Leave Linux Codex home blank for the distro user's `~/.codex`, or enter an absolute Linux path. Save to start syncing. This can start a stopped distribution. Set up Codex and optional GitHub CLI credentials inside each distribution. Disable Sync to stop polling. If the cached data is stale, check the distro name, Linux permissions and profile path. Restore the bundled helper by reinstalling the matching package. JAB retries automatically. Keep the original instance to retain its task associations.

To receive alerts, open **Board settings → General**, turn on **Desktop notifications** and save. Notifications are off by default. They omit conversation titles, paths and messages. If alerts do not appear, check System Settings → Notifications.

A new chat from today appears in **Open** when the board discovers it. When GitHub confirms its linked PR was closed or merged, it shows a cancellable countdown before moving to **Resolved**. In **Board settings → Auto-resolve → Countdown, limits and PRs**, turn off **Auto-resolve closed or merged PRs** to keep these tasks open. This option is on by default and covers both merged PRs and PRs closed without merging. Turning it off cancels pending PR countdowns and prevents quick-answer rules from resolving closed or merged PR tasks; tasks already marked or auto-resolved stay resolved. Completed answers that take less than two minutes get a 30-second progress bar by default before moving to **Resolved** automatically; use **Cancel** to keep one in **Open**. In **Board settings**, you can change the countdown (1–3600 seconds), set the short-task limit (1–86400 seconds, default 120), set the maximum user messages per session (0–1000000, default 3), or disable auto-resolve. Sessions with more than the configured message count stay open even when their latest answer is quick; closed or merged PRs still qualify regardless of message count when their option is enabled. Set the maximum to 0 to keep user conversations open. Lowering it cancels time-based countdowns that exceed the new limit. Existing saved countdown preferences are preserved. Settings persist across restarts. Delay changes apply to new countdowns; disabling cancels pending countdowns.

## Todos

1. In Board view, select **+** in the **Todo** column. Choose a Codex instance and project, then enter your prompt. Leave **Model** on **Auto (Codex default)** or choose a model for this Todo. If the local model list is missing or incomplete, select **Custom model ID**. Choose **Reasoning effort** for this Todo or leave it on **Auto** to use the Codex default. Switching to a model that does not support your choice resets the effort to Auto. Changing instances resets both settings to Auto. For a local instance, choose **Browse folder…** at the bottom of the **Project** menu to pick a folder just for this Todo, even without saved projects. This does not add a project to Codex. Add an optional title or **Note**.
   Type `$` in the prompt to see enabled skills beside the text cursor. The picker follows the cursor as you edit a mention. Search by name or description. Name matches come first, and you can skip letters in a name, so `$wt` finds `write-tests`. Click a skill or use the arrow keys and Enter or Tab. Escape dismisses the list. Delete the last `$name` mention to detach a skill. You can attach up to 50 skills. Switching projects or instances clears the selection. Local macOS, Windows and Linux profiles use the Codex CLI (the verified bundled CLI when available on macOS and Windows). WSL profiles do not support the picker. JAB rechecks the selected skills before starting or queueing a Todo and sends them separately from the prompt.
2. Select **Save Todo** to keep the draft locally. With no title, the card shows up to 60 characters of the prompt. Give sensitive prompts a title to keep that text off the board and out of the Codex chat name.
3. On macOS or Windows, check the destination and select **Start in Codex**. The card stays in Todo while queued. Codex Desktop runs the prompt without an extra Enter press.
4. Once JAB sees the first message or turn, the task appears in **Open** with its note. A title you entered takes precedence. For an untitled Todo, JAB uses the first seven words of your prompt as the initial chat name, shortened for long text. It asks the same Codex account for a short title in the background. This can consume Codex usage. JAB tries up to three lightweight models and keeps the initial name if generation fails. Enter your own title to skip generation. JAB links by instance and chat ID, so identical prompts can start separate tasks.

Click a draft to edit it or use the trash icon to delete it. Collapse **Todo** to keep only its count visible. Search, project, environment and profile filters apply to drafts. Filtering to a different harness hides Todos. Switch back to Board view and clear task status, attention, origin or tag filters if the column is hidden.

![New Todo with an instance, project, model and reasoning effort selected and a private note separate from the prompt](images/todo-editor.png)

The private note stays out of the initial prompt. Once the Todo becomes a task, the usual settings for sharing task notes with MCP and daily briefings apply.

**If setup stops after creating a chat**, choose **Queue prompt** to send the first message in that same chat. This action is available only when JAB knows it has never attempted to queue the prompt. If Codex discarded an empty untitled chat, **Queue prompt** returns it to a draft. Check the draft and select **Start in Codex** again.

**If a Todo stays queued**, use **Open in Codex** to check the linked chat. **Retry wake** asks Desktop to pick up that same chat without resending the prompt. After an interrupted handoff JAB may be unable to confirm whether Codex received the prompt. Use **View Todo** to recover the text and check the chat before submitting anything manually. If the chat becomes active without a receipt, JAB keeps the original Todo for review and leaves the private note off the card. Deleting the Todo removes the local copy and cannot cancel work in Codex.

On Windows, install Codex Desktop from the Microsoft Store and open it once. **Start in Codex** and inline skill suggestions use its bundled CLI. No separate CLI installation is needed. Use the default Windows home and check the active account in Codex before starting. If you saved a Todo before Windows launch support, edit and save it again to confirm the home and project. For a browsed folder, select it again.

On macOS, starting a Todo requires an enabled local instance, a saved project or a folder chosen with **Browse folder…**, and a compatible OpenAI-signed ChatGPT app with its bundled Codex CLI. Open the selected desktop profile once before saving the Todo. If you saved it earlier, edit and save it again after setup. Custom instances also need a desktop profile folder. Each instance needs its own home and profile. If you configured an App Server socket, it must be reachable to check the chat before sending. Avoid using the new chat until the handoff completes. Codex checks for activity and accepts the submission in separate steps. If macOS blocks opening the chat, check **System Settings → Privacy & Security → Automation**. The queue and wake features are experimental and may change with Desktop updates. On unsupported Windows profiles, Linux and WSL, copy the saved prompt into Codex manually.

## Codex-generated chats

Turn on **Board settings → General → Show Codex-generated chats** to include automated chats on the board and in List. Hover over the sparkles icon to see its meaning. Use **Filters → Chat origin** to see only your chats or only generated chats. JAB uses the origin reported by Codex. Because the initial prompt can count as a user message, JAB treats a second recorded user message as a sign you took over the chat. It then uses your personal rules.

In **Auto-resolve**, the two switches work independently. You can keep your chats open while automated chats move to Resolved after their own countdown (30 seconds by default). By default, the countdown starts when JAB detects a running chat. Completing the run does not reset the timer. Check **Running** under **Keep open** to keep automated chats in Open while Codex works and start the full countdown when the run finishes. Moving the card to Resolved leaves Codex running. Your short-task, message and PR limits apply only to your chats. By default, failures and requests for input or approval stop the countdown and return auto-resolved chats to Open. When work resumes, a fresh countdown starts unless **Running** is checked. Clear **Failed runs** or **Waiting for input** to allow auto-resolve in that state. Hiding generated chats cancels their pending countdowns and excludes them from new briefings.

## Daily briefing

Open **Board settings → Daily briefing**, choose a syncing local Codex instance and save. Use a recent Codex CLI signed in with that Codex home. On macOS, JAB first looks for the verified CLI bundled with ChatGPT Desktop. If unavailable, or on other platforms, JAB checks the user’s local bin directories, the macOS Codex app, standard install locations and the app’s PATH for a native executable. On Windows, JAB also recognizes a global npm installation with Node on PATH. WSL instances can contribute context when enabled but cannot run the briefing.

Choose a **Model** and **Reasoning effort** in the same panel. Auto uses the CLI default. JAB reads the selected instance’s cached model list when available. Choose **Custom model ID** if a supported model is missing. The default effort is Medium. The report shows the CLI-reported model when available, otherwise the requested model or Auto. Changing model, effort or display settings preserves history.

### Choose a period

Select **Daily briefing → New briefing**. **Start of yesterday to now** includes the full period from midnight yesterday in your local time zone, even when you generate another report on the same day. **Since last briefing** starts after the last successful regular report or covers 24 hours if there is none. Both choices set the next starting point for **Since last briefing**. Each sidebar project and sharing selection has its own history, including **All projects**. Other board filters do not apply.

- Use **Yesterday**, **Last 24 hours**, **Last 7 days** or **Custom dates** for a separate recap. Custom dates include both local calendar days through the end date or the current time, whichever comes first. Recaps and failed runs leave the regular starting point unchanged.
- Leave **Include earlier requests** on to see decisions still waiting for input. Switch it off to focus on changes in the period.
- **Regenerate briefing** refreshes the latest regular briefing from its original start through now. Regenerating a recap or older report keeps its period fixed. A successful regeneration replaces only the selected entry. The date control lists saved runs, including multiple briefings from one day.

Use **Load previous 7 days** on the board if coverage is incomplete. JAB compares cached task states between regular runs and checks dated activity, including recorded merges, manual resolutions and reopenings. Historical reports cannot reconstruct every earlier state. They omit undated notes and recent chat excerpts when the period ends in the past. A finished turn or closed PR alone does not establish delivery.

### Read and adjust the report

Each active project gets a card in Persian. Codex orders the cards by what needs attention. Read **انجام‌شده** for the goal, attempts and results, **در حال انجام** for work still running, and **گام پیشنهادی** for a possible next step. Suggestions never start work. Use **Copy** for the whole report or the copy button on one card.

Search across projects or expand a task list to filter by the tasks cited in the card or the tasks still running. **Detailed** expands changed projects by default. **Show unchanged projects** expands the quiet list. Selecting a task follows the board's click preference for Codex or the sidebar. Use the other action beside the task or check its saved evidence. If a task is no longer available on the board, the saved evidence still opens.

Choose **Grouped by Codex** to correct assignments. Use the same name to merge projects, or a different name to split them. Edits apply to this report and future grouped briefings for this scope. The task board stays unchanged. After a split or merge, JAB shows counts until the next generation can summarize the new groups. **Reset** restores the original suggestions for this report. Turn off **Group related projects** to keep Codex projects separate.

### Data and history

Generation can consume Codex usage. JAB uses the selected account to group related workspaces, write each active project's card separately, check the cards against the evidence and order them. Four active projects with automatic grouping can use seven calls. JAB can send workspace and repository names, task titles (including first-message titles for unnamed chats), statuses, activity times and PR information. Check coverage warnings when the report samples a large board.

- **Task notes** includes up to 60 board notes. **Include other instances** expands the source selection to other syncing instances.
- **Recent chat excerpts** includes up to two recent messages from each of up to 12 open tasks.
- **Project context** is a separate opt-in. It can include the original request, latest request and up to two recent replies for each of up to 160 open or resolved chats. It takes precedence over **Recent chat excerpts**. Each excerpt and note is limited to 600 characters. JAB omits excerpts when it cannot verify their positions. For local database reads, replies require a matching completed turn. A configured socket must be available. WSL tasks can contribute board activity, but their chat excerpts are omitted in this mode. The new excerpts inform the text of the report without being saved as raw messages in it.

The CLI runs in a temporary folder with read-only permissions and ignores user configuration. Generation never posts to an existing chat. JAB stores up to 30 reports across all scopes in its private database, including source evidence and comparison snapshots. Changing sharing choices or turning briefings off hides previous reports. Changing enabled sources or homes can require selecting the generator again.

For very large reports, the MCP tool returns a shorter response marked `truncated` with task counts. Open the saved briefing in JAB for the full list.

Existing reports remain readable without a migration. The latest matching legacy report supplies a starting timestamp. Use **New briefing** for reports created before JAB recorded time ranges.

## Following tasks in Graph

Select **Graph** beside **Board** and **List** to browse projects. To locate a specific task from a **Board card** or **List row**, open its details and select **Show in graph**.

**All projects** shows up to 1,000 matching tasks per page, grouped by project. Use the arrows beside **Tasks** to browse more results. A project can appear on several pages, with its count showing tasks on the current page. Select a project to browse its tasks, or select a branch count to see all its children. Choose **All projects** above the graph to return.

![Graph showing how a project connects to tasks and the follow-up tasks they created](images/task-graph.png)

- Follow a branch across projects. Return using the path above the graph or **Alt + ←**. The arrows beside each heading page through larger groups. Open the panel icon on a task to inspect its details or follow its creator.
- Search with **/**. In Graph, **⌘K / Ctrl+K** jumps to a project in the loaded board. Search results include their ancestors for context. Use **Filters → Only linked tasks** to hide standalone tasks. Graph includes older resolved tasks by default.
- Drag to pan, scroll with two fingers, or use the arrow keys. Zoom at the pointer with the wheel or pinch. Press **0** to fit, **1** for 100%, **F** to center the selection, or **M** for the draggable overview map on wider screens. Press **?** for shortcuts and wheel preferences. **Esc** exits full screen.

JAB connects two loaded tasks when Codex records a successful `create_thread` result for the same instance and environment. Attached chats, forks and subagents alone don’t establish creation links. Missing history can leave tasks unlinked. Try **Load previous 7 days** or enable **Board settings → General → Show Codex-generated chats** to include automated work.

## Opening chats and projects

Click a card or a task name in List to open its linked chat in the original agent. To open the drawer first, choose **Open details** under **Board settings → General → Card and list clicks**. The card footer and list shortcut offer the other action. Choose **Open in agent** to restore the default. Tasks without a link always open details. The preference is saved on this board.

- **Codex** opens chats on macOS and supported Windows profiles.
- **Claude Code** uses [Claude Desktop resume](https://code.claude.com/docs/en/desktop#coming-from-the-cli) with the selected configuration directory. Install the Claude CLI and Desktop and use a Claude subscription. Close the session in the terminal first.
- **OpenCode** asks [OpenCode Desktop](https://github.com/anomalyco/opencode/blob/v2.7.0/packages/desktop/apps/desktop/src/workspace/system/deep_links/mod.rs) to find the session on its connected servers. The history reader still requires the [supported database layout](harness-readers.md).
- **Cursor** uses the [Agents Window link](https://forum.cursor.com/t/open-an-existing-desktop-chat-from-the-command-line-by-id/181284) for transcripts with a UUID. Metadata-only entries open details. Cursor may not recognize CLI chats.

Desktop links require an enabled local profile. OpenCode and Cursor use the app’s current account. JAB cannot switch profiles in those apps or verify which chat they display. If a chat does not open, use **Open details** to read the saved conversation and check its session ID.

Hover over a card or tab into it to reveal its action buttons and PR link. The drag handle, the sparkle on Codex-generated chats and the child thread badge stay visible. You can also cancel a countdown, review a request, view a question or retry a failed move without hovering. On Todos, **Queue prompt** and **Retry wake** stay visible. To keep the actions and PR link visible, turn off **Board settings → General → Show card actions on hover** and select **Save settings**. Buttons stay visible on touch screens. With reduced motion enabled, they appear immediately on hover.

In **Board settings**, choose a section in the sidebar. In narrow windows, use the sidebar button beside the section title. **General** previews appearance changes immediately. Dots mark sections with unsaved edits. **Save settings** applies changes across sections, and **Cancel** restores the saved appearance. See [Updating JAB](setup.md#updating-jab) for manual checks and automatic updates.

In **Agents**, use **Add agent → Codex → Add Codex instance manually** to enter a custom home. Select the pencil to edit an instance. Expand **Optional connections** to set a desktop profile folder or App Server socket where available. You can undo removal of an existing custom instance before saving.

In **Task details**, choose **Copy Codex link**, **Copy OpenCode link** or **Copy Cursor link** on either tab. The link contains the session ID without JAB profile information. Use **Open in Codex** when you need JAB to select the correct profile. Claude Code uses a resume command and has no copy action. If clipboard access is blocked, copy the selected text manually and choose **Done**. Tasks without a valid chat link omit the copy action.

Choose a project from the header or the expanded sidebar. Select **All projects** in either place to clear the project selection. The sidebar hides its project list when collapsed. The sidebar count includes tasks across projects that match your other board filters.

The **Recent / Pinned Projects** row stays at the bottom of Board and List. Scroll sideways and click a project to start a new Codex chat without changing your board filters. Projects without a Codex link open in their environment’s terminal.

Click the eye beside **Recent / Pinned Projects** to hide or show all shortcuts. The footer keeps its height and the history button stays in place. To close one shortcut, click **×** or focus the project and press Delete or Backspace. This leaves its chats and pin order intact. Click **Undo** or open **…** and choose **Restore** under **Closed**. JAB remembers hidden and closed shortcuts across restarts.

Use **…** at the end of the row to search saved projects and check or uncheck them. Drag the handles beside checked projects to change their order, or focus a handle and press Up or Down. JAB saves your pins and their order on this board across restarts. Unpinned projects with chat activity follow in most recently used order.

In Board or List, use **Go to project** in the sidebar (or **⌘K / Ctrl+K**) to search by name or folder across enabled Codex instances. Both this search and New Todo list existing folders from live Codex projects, the instance’s local project database, saved projects and saved workspaces. Chat history only affects ordering. Each folder appears once per instance. Folders with recent chat activity appear first, with alphabetical ordering for ties. Click a result or use the arrow keys and Enter to open Codex for a new conversation in that folder. Each result shows its instance and path. Both dialogs reload projects on open. Use **Refresh** to reload while the dialog is open. If an instance is unavailable, available projects remain searchable.

You can also [start a saved Todo](#todos) on macOS or Windows. Respond to approval requests in Codex. New conversations appear automatically when the selected profile syncs.

**Open Terminal** on a task card, list row, or in task details opens macOS Terminal in that task’s saved working directory, including its worktree. The folder must still exist on the Mac.

Use the Codex icon beside a project in a board lane or the expanded sidebar to start a new Codex chat in that project's folder. Links use the same profile-specific launcher as task links. Projects shared by multiple instances show a separate link for each destination. Sidebar project buttons continue to filter the board.

## Pull request matching

The board automatically links explicit PR attachments, confirmed PR creation results from the chat, or a unique feature branch from Codex’s Git metadata. Ordinary PR links in final replies appear as suggestions in task details; select **Link PR** to confirm ownership. Where the chat has a known GitHub repository, suggested reply URLs must match that repository. Existing associations inferred only from reply text are moved back to suggestions on upgrade, and any automatic resolution caused by those associations is cancelled; manual resolutions and manual PR links are preserved. Use **Link PR** or **Change PR** to handle missing or ambiguous links. Your choice and the last confirmed state are saved in Application Support. Creation discovery scans session logs in bounded chunks and caches unchanged logs. It recognizes static approval-prefix arrays, mixed command-result batches, and a quoted PR-body heredoc followed by creation. Mentions, inspections, failed creations, dynamic wrappers, and ambiguous results do not prove ownership; unsupported command forms may still require a manual link.

After a card changes status, JAB waits two seconds for further changes to that card before checking GitHub. The regular one-minute check still catches merges made outside the board. A merged PR shows **PR merged** and a merge icon beside its number, even when auto-resolve is off.

## Custom columns

Choose **Display → Add column** to name a column, pick its color and choose its position. To insert beside a specific column, click its six-dot handle and select **Add column to the right**. Use **Display → Go to column** to bring an offscreen column into view.

Drag a column by the handle next to its name, even when collapsed. With the keyboard, focus the handle, press Space, use the left and right arrows, then press Space again. Escape cancels. Todo stays first and only holds saved prompts. All task columns can move. Open, On Hold and Resolved keep their names and behavior.

Drag a card by its own grip or click the grip to choose a destination. You can also change the column in List or task details. Custom columns keep tasks across days and pause auto-resolution. The column menu lets you move several tasks here, rename the column, change its color or delete it. Deletion moves all remaining tasks to the destination you choose, including tasks hidden by filters.

JAB saves columns and task placement locally. Existing task layouts and saved Todos need no setup.

## Lanes and manual completion

When you mark a task resolved, its card shows **Resolving…**, a spinner, and a moving activity line while the save finishes. Every action on that task pauses, including opening its chat, editing, links, Terminal, auto-resolve, and dragging; the cursor stays normal. Other tasks remain usable. The same lock follows the task into List or an open task drawer, and also applies to moving tasks between lanes or resolving a column. After six seconds, the card shows **Still resolving…** with a reassurance message. There is no minimum wait: controls return as soon as the operation finishes. Failed saves leave the task available with **Try again**. Reduced-motion preferences replace the animation with a static indicator.

**On Hold** holds open tasks you want to revisit and stays visible even when empty. Collapse it into a rail when you want more room for other columns. Choose **Move to On Hold** on a card or in its details, and **Move to Open** when ready to continue. This choice survives syncs and restarts, stops auto-resolution, and keeps deferred tasks visible across days.

Cards moving between expanded columns lift slightly, follow a shallow arc, and land with a brief border cue. The movement takes 480 ms and respects your system's reduced-motion preference.

Click a column header to collapse it into a narrow vertical rail. Its name, task count, and attention count stay visible while the other columns share the freed width. Click the rail to reopen it. **Focus Open** collapses the other columns; **Expand all** restores them. Column layout is saved in the local board database. The latest saved change wins. On the first visit after upgrading, the app seeds the shared layout from its existing preference; otherwise On Hold and Resolved start collapsed. On smaller screens, scroll the columns horizontally.

When a visible card moves into a collapsed column, it shrinks toward the task count and the column stays closed. Turn on Reduce Motion in your system settings to skip the animation.

Each lane groups chats by project and sorts projects alphabetically. The project name appears once and opens the main Git checkout, even for chats in linked worktrees. Each chat’s Terminal action still opens its own working folder.

Attached chats appear in a **Child threads** count badge on the parent card and list row. Open the badge to see child activity and open a child in Codex. A blue dot means a child is running. An amber dot takes priority when a child needs attention. Search includes child titles. Only the parent counts toward lane totals.

If the parent is missing from loaded history, the child stays hidden by default. Turn on **Filters → Orphan Tasks** to include these chats with the other results. Resetting filters or reloading turns this option off. Once the parent loads, the child moves into its badge automatically.

In the Open lane, **Completed** groups finished turns and merged PRs together. Each card keeps its own status label and filter.

Within each project, cards are ordered by latest status change, newest first, within each status group. Use **Display → Sort by** to switch to creation date (newest first); the board remembers the choice across reloads and app restarts. Status-change times persist across restarts; chats without a recorded change fall back to creation time. Routine syncs, messages with unchanged status, and renames do not affect this order. Hover over a status icon to see its meaning. Use **Mark resolved** to finish a chat manually and **Move to Open** to reopen any completed chat, including one with a merged PR. New chat activity also moves completed chats back to Open automatically; they stay there until marked resolved again.

## Filters, views, and history

The sticky header puts the sidebar toggle, project selector, **Board**, **List**, **Graph**, search, **Filters** and **Display** on one line. Narrow windows use icons. Click the magnifying glass or press **/** to expand search. The attention shortcut is in **Filters**. **Display** contains **Sort by** in all three views, plus **Focus Open**, **Expand all**, and column width in Board view. **Filters** contains **Date**, **Hide older resolved chats**, **Environment**, **Harness**, **Profile**, and the status choices; its badge counts active filter groups.

Use **Filters → Date** in Board, List or Graph. **Last activity** includes activity in attached chats. **Created** uses the chat’s creation date. **Resolved** finds currently resolved tasks with a known resolution date in the loaded chat history. Importing an old chat into Resolved does not count as resolving it today.

Choose a preset, pick one day or select both ends of a range. Dates include both endpoints in your local time zone, up to 365 days back. Dots mark days with matching tasks already loaded. **Done** applies the date filter and loads any missing chat history back to the start date. Closing the panel or pressing Escape discards date edits. If you leave a confirmed range open overnight, JAB restores the first day when the loaded history shifts forward, within the 365-day limit.

You can keep working while older tasks load. If loading fails, use **Retry** to complete the results. An active date filter pauses **Hide older resolved chats** and hides Todo drafts. Click the date below the toolbar to edit it or its **×** to clear it and restore the previous setting.

Under **Filters → Status**, select any combination of **Needs attention**, **Turn completed**, **Running**, **PR open**, **PR merged**, **Resolved**, and **Other activity**. Changes apply immediately in Board, List and Graph. A task matches any selected status and must also match your project, instance, search, date, and attention filters. Status counts reflect those other filters. **PR merged** identifies a linked merged PR, including in the Resolved lane. **Resolved** covers other tasks in that lane. Reopened tasks show running or waiting activity while a new turn is in progress. A completed turn with a **PR open** activity badge is included under **PR open**.

Remove individual status selections with the chips below the toolbar, or choose **All statuses** to show every status. Deselecting every status shows an empty state with a recovery action. **Reset** inside Filters clears date, status and instance selections and turns off **Hide older resolved chats**. **Clear all filters** also clears search, project, and attention. The board remembers status selections across reloads. Use Tab and Space to select statuses, and Escape or Done to close Filters.

Running tasks show elapsed time for the current turn beside **Codex running**, for example **2m 5s**. It updates every second in Board, List, and task details, and survives page refreshes. A new turn starts a new timer. Elapsed time is shown only when Codex supplies the current turn's start time.

Choose **Board settings → General → Task runtime indicator**, then select **Save settings**.

- **Progress bar** is the default. Blue fills the bottom of the card over the first 30 minutes. Amber covers the blue over the next 30 minutes, then peach covers the amber. After 90 minutes the bar stays peach.
- **Bottom edge** spreads a glow from the center of the bottom edge. It pulses gently while the turn runs and contracts when it ends.
- **Aurora** brings waves of light up from the bottom of the card. They drift across the background and recede when the turn ends.
- **Off** hides the visual indicator and keeps the elapsed time beside **Codex running**.

To spot longer runs at a glance, follow the colors in **Bottom edge** and **Aurora**. They start blue and reach turquoise at 30 minutes, gold at 45 minutes, orange at 1 hour and red at 90 minutes. With reduced motion enabled in your system settings, the indicators appear and disappear immediately. Their colors still change with elapsed time.

![Five running cards in Aurora mode show the shift from blue at 5 minutes to red at 90 minutes](images/runtime-aurora.png)

The indicator resets for each new turn. It disappears when the task stops running or is resolved. Tasks without a reliable start time have no indicator.

Other statuses show **Now** for ages under a minute, then **x ago** in that same
position, for example **3m ago**, **2h ago**, or **1d ago**. Completed turns use their recorded finish
time; manually resolved tasks, automatic resolution, and merged PRs use their
corresponding resolution time. Waiting, failed, PR-open, and other activity use
the last known status change. The last activity timestamp is a fallback when a
more specific timestamp is unavailable; creation dates are not used. These ages
also update every second in Board, List, and task details.

**Hide older resolved chats** is on by default in Board and List. Saved tasks in Open, On Hold, and custom columns stay visible across midnight and app restarts, regardless of age. In Resolved, it shows only chats updated today in your local time zone, including those with an attached chat updated today.

The first sync loads chats active today. At the bottom of any task view, select **Load previous 7 days** to include the preceding week and turn off **Hide older resolved chats**. Each click extends the range by seven local calendar days, up to 365 days back. Older chats that JAB discovers for the first time through history start in **Resolved**. Cards already on the board stay in their columns.

The app reads lifecycle events from the current chat history file to detect resumed turns when the history database still contains an earlier interrupted turn. Pending Codex questions show **Waiting for input**, including asynchronous questions while Codex continues working. Answering the question clears that status. If Codex finishes independently, the board clears the earlier question unless the final message ends in a question or a recognized request such as “Please choose a branch.” A turn without a final message keeps the question pending.

The sidebar starts collapsed on desktop. Select the split-panel icon beside the project selector to expand or collapse it.

Drag the expanded sidebar’s right edge to resize it; the width is remembered on this board. You can also focus the edge and use the arrow keys, Home, or End. Double-click the edge to restore the default width. Its state is saved on this board. Open **Board settings → General → Appearance** to choose System, Light, or Dark; the default follows your system, and the saved choice applies when you open the app. Project labels use readable names such as **JAB**, while project folders and repository identifiers keep their original values. Search and filter tasks by project, instance, date, and attention, or switch between Board, List and Graph. Open task details for the prompt or latest saved request, chat transcript, PR link, and task actions. The full transcript remains available in the board window.

Select fields and their open menus follow the active theme in browsers that support customizable selects. Selected options have a checkmark; keyboard focus stays visible. Other browsers keep their native picker.

## Task tags

Use the tag icon on a card, list row or in task details to assign or remove tags. Type a name to find an existing tag, or choose **New tag**, pick a color and select **Create & add**. Changes save immediately in the local board database and leave Codex chats unchanged. Select **Done** to close the picker. If the task no longer matches your filters, it disappears when the picker closes.

Tags are shared across projects and instances on this board. Use the pencil beside a tag in the picker to rename it or change its color everywhere. Deleting a tag removes it from all tasks, including older history. To remove it from just one task, uncheck it instead.

Click a tag on a task or use **Filters → Tags**. **Match any** shows tasks with at least one selected tag. **Match all** requires every selected tag. **Untagged** replaces the selection and shows tasks without tags. Counts reflect your other filters. Search also matches tag names. Board and List share the same selection until you clear it or reload.

### Manage tags

Open **Manage tags** from the sidebar, **Filters** or the task tag picker. Search by name or choose **Unused** to find tags with no assignments anywhere in the local database. Counts include older history and tasks from disabled instances.

- Choose **New tag**, enter a name and pick a color. You can select tasks now or leave the tag unassigned.
- Select a tag to rename it, change its color or edit its assignments. The task list shows loaded tasks across projects. Choose **Save changes** to apply your edits. **View on board** replaces the current filters with this tag.
- To combine two tags, select the one to remove, choose **Merge** and select the tag to keep. Check the preview and confirm. Tasks that had both tags keep one copy. Any filter on the removed tag follows the retained tag.
- **Delete** removes a tag and its assignments. Both merge and delete apply across all history and preserve tasks and notes.

![Merge preview showing that a task tagged both Frontend and UI counts once and only UI will remain](images/tag-manager-merge.png)

## Renaming tasks

Open a task’s details and choose **Rename task** to change its title. The board keeps your chosen title across syncs and restarts. The Codex conversation keeps its original name.

## Automatic resolution

Each open task has a **Clock check** icon in its header. Accent color means
auto-resolve is On; gray means Off. Click it or focus it and press Space or Enter
to set a task-specific override. Hover for its current state and whether it
follows Settings. **Use Settings** in task details restores the current board default.
Overrides persist across syncs, app restarts. Turning a
task Off immediately cancels its pending countdown. Turning it On uses the
normal eligibility rules; it does not undo a cancelled countdown for the same
answer. The countdown, short-task and message limits, and PR rule still come
from Board settings. Changing the default updates tasks that follow Settings;
explicit overrides keep their own On or Off choice.

Cards show **Rename task** and **Add/Edit note** icons beside the title. The footer contains activity, a linked PR, **Open details**, **Open Terminal**, **Open in Codex** when available, **Move to On Hold/Open**, and **Resolve**. These actions stay visible, and every action keeps its keyboard focus through background updates. The Clock check icon is also available in List and task details.

![Auto-resolve in the settings sidebar with separate countdowns for your chats and Codex-generated chats](images/settings-rules.png)

**Restore defaults** resets the three numeric limits. The two switches keep their current values.

Short-task timing uses the latest turn’s recorded start and final answer, including resumed chats. The countdown appears on cards, in List, and in task details. Its deadline and cancellation are saved in the local database, so refreshing or closing the board does not reset them. Cancel applies to that answer; a later short answer can qualify again. New activity stops a pending countdown and reopens an automatically resolved task. Manual resolution and reopening stop the countdown too. **Undo** brings an automatically resolved task back to Open.

Tasks taking at least the configured short-task limit, unfinished/failed/interrupted turns, sessions above the user-message limit, and tasks without reliable timing or message counts stay in Open. Older completed tasks discovered during a sync are left alone. Local updates normally apply automatic resolution within one second after the countdown; unavailable or paused Codex sources wait until lifecycle state can be checked again.

## Synchronization

Open **Display** to check sync status or select **Sync now** to refresh the board.

The sync status shows **Synced now** for the first minute after a successful sync, then **Synced at** with its time. Errors and active syncs keep their own status messages.

The desktop app watches enabled Codex homes for local database and session changes. It checks file timestamps every second and periodically rescans for missed updates. The window refreshes from committed revisions and rechecks when it regains focus. GitHub checks run on a separate worker.

### Task notes and titles

Chats without a name or preview show a one-line shimmer in cards, List, and task
details. The placeholder uses the same height as one line of title text. A title
or preview arriving from Codex replaces it through the existing card title
animation; a board-specific rename also replaces it immediately. The shimmer
settles to a static placeholder after four sweeps and stays static when reduced
motion is enabled.

Choose the **Rename task** icon beside a card’s title to rename it in place. The tick saves
and the cross cancels; Enter saves a title and Escape cancels an edit.
Choose the **Add note / Edit note** icon, or click an existing note, to edit
board context. Cards without notes use no extra row. In task details,
**Add note** remains beneath the title.
Use the tick or Ctrl/Cmd+Enter to save a note and the cross or Escape to cancel.
Choose the **Clear note** eraser beside the tick to empty the draft. Save to remove
the note or cancel to keep the saved text. The eraser is disabled when the draft is empty.
Longer notes have a three-line preview with
**Show more**.
Notes are searchable and saved locally with the board. Editing a note leaves the Codex conversation unchanged.
