# Development

Build on a Mac with Apple command-line tools, stable Rust, Node 24 and npm. Run `npm ci`, `npm run build`, then `cargo run --manifest-path src-tauri/Cargo.toml` for a local native build. Use a synthetic home and isolated app directory for testing. See [release checks](release.md) for both DMG targets and the restricted-PATH smoke script.

Keep access to Codex read-only in development and tests. Use stub executables and synthetic homes to test Todo dispatch. Discovery, database access, configured sockets and the MCP integration remain read-only in the app.

The only chat writes are the ones a user explicitly requests for a new Todo. On macOS and the default Windows home, **Start in Codex** uses a bundled `codex app-server` process to create a persistent thread and name it so the empty chat survives helper shutdown. Untitled Todos start with a short excerpt from the prompt. The creator persists explicit model and effort choices with `thread/settings/update` after naming. After that process exits, another queues the first message with `thread/queue/add` and exits. Combining the two can let the creating process consume the queue and interrupt the turn on exit. JAB sends the experimental `codex://threads/wake/<thread-id>` link to the verified macOS process or the targeted Windows Store package. On Windows, run `cargo test --locked --manifest-path src-tauri/Cargo.toml windows_bundled_todo -- --ignored` with Store Codex installed to check creation and queueing in a disposable home without waking Desktop.

After queue confirmation, a background worker queries the selected profile’s `model/list` for each untitled submission. It ranks visible models by lightweight family or description and version. These hints do not guarantee pricing. It tries up to three distinct models at their lowest advertised effort, with 20 seconds per attempt. Each attempt uses the bundled `codex exec --ephemeral` in a temporary directory with a read-only sandbox and up to 1,200 characters of the prompt. The worker checks the destination, local rename and current Codex name before replacing the initial excerpt. Codex exposes separate read and rename calls, so a concurrent rename between those calls can still race. Failures never resubmit a prompt.

JAB binds saved destinations to directory identities. It records the native ID when thread creation succeeds. **Queue prompt** can finish that handoff only before the first queue attempt. Once an attempt is recorded, recovery can only wake the selected thread. Discovery promotes the draft to a task when it sees activity on that thread in the same profile, even outside the loaded date range. Board snapshots omit full prompt records. Untitled drafts expose a preview of up to 60 characters, which can include the entire text of a short prompt.

Daily briefing is opt-in. The native worker uses the prompts and output schemas in `src-tauri/src/briefing/prompts/`. A grouping pass sees workspace metadata and task titles. Each writer sees only its project's sampled evidence. The reviewer checks drafts against the same sample. The ranker receives reviewed paragraphs and activity indicators. Each role runs in a separate ephemeral Codex CLI session. At most two project writers run at once. The worker skips unnecessary grouping or ranking calls for a single source or active project.

JAB owns task identity, status, permissions and dates. Model references are request-local numbers. Only checked references are mapped back to task IDs. The archive stores the final cards and task evidence after a scope check. A failed stage leaves the previous report and checkpoint intact. Older reports retain their original format. JAB never posts into tracked chats.

Schema v3 removes legacy Todo storage. Keep old drafts out of imports and snapshots.

The packaged executable embeds frontend/dist. Tauri uses the system WebView. The window listens for a committed revision before requesting a snapshot. Every invalidation fetches a full snapshot, so gaps and wake-ups converge without replay. The web transport is for development and tests only. Run `npm run dev:fixture` and `npm run dev:frontend` in separate terminals for a synthetic board.

| Area | Location |
| --- | --- |
| Window, commands, tray and updates | src-tauri/src/main.rs and updates.rs |
| Board state, mutation handling and timers | board.rs, engine.rs and lifecycle.rs |
| SQLite schema, recovery and preferences | storage.rs |
| Local Codex, transcript, rollout evidence and GitHub | discovery.rs and discovery/ |
| Profile-specific links, Terminal and project lookup | platform.rs and platform/ |
| WebView transport, components and pure helpers | frontend/src and public |
| Browser and IPC fixtures | frontend/e2e and test |

Run `npm test` for the frontend build, Rust, pure browser helpers and Vitest. Run `npm run test:e2e` and `npm run format:check` separately. Playwright starts isolated loopback fixtures. Its desktop test injects the Tauri bridge and shares a serialized note example with Rust. The auto-resolution fixture records 60 synthetic outputs of the former Node implementation at 8cd85c4.

Run `npm run test:harnesses` for offline fixture and native replay checks. On a Docker host supporting Linux arm64, run `npm run test:harnesses:cli -- --only claude --provision` or replace `claude` with `opencode` for isolated CLI evidence. See [harness testing](harness-testing.md) for cache setup, pinned executables, the native observer and coverage limits.

See the [contract checklist](native-parity.md), [storage](storage-parity.md), [readers](discovery-parity.md) and [platform actions](platform-parity.md).

### Benchmark the board

Run `npx playwright install webkit chromium`, `npm run build` and `node frontend/e2e/benchmark-board.mjs` from the repository root. To compare a second production build with the same fixture, pass its dist directory as the last argument. Run both on the same machine with similar background load.

The benchmark loads 1,000 synthetic cards in one open project at 1440 × 900. It counts mounted board cards and measures five timestamp updates followed by five visible title changes. Each frame result is the median of the longest gaps between animation callbacks per update, including 12 frames after delivery. Chromium also reports median main-thread task time over the sampling window. These measurements include browser and fixture overhead and exclude native discovery. They are diagnostic, with no CI timing threshold.

## Windows, Linux and WSL

The Windows desktop build requires Rust 1.100 or newer for [`ChildExt::main_thread_handle`](https://doc.rust-lang.org/std/os/windows/process/trait.ChildExt.html). JAB starts each trusted ACP launcher suspended and resumes it only after assigning it to a private Windows job. When the scan ends or times out, JAB closes the job to terminate the launcher and its helpers, cancels blocked pipe I/O and waits up to one second for the reader to exit.

Use the [native build matrix and manual checklist](release.md#windows-and-linux-packages). Run the app suite on each host and `cargo test --locked --manifest-path src-tauri/wsl-helper/Cargo.toml` on Unix. Use synthetic fixtures only. Windows needs the matching Linux helper for WSL actions. No distro is required for native monitoring.

I studied [T3 Code at f2a767e](https://github.com/pingdotgg/t3code/tree/f2a767efb4ba5c8c0b64330dbd2284ecd7c226a8). The installation guide and glossary in `docs/user/install.md` and `docs/internals/00_glossary.md` describe environment ownership. In `apps/desktop/src`, `ipc/methods/wsl.ts` and `wsl/DesktopWslEnvironment.ts` separate distro selection from runtime preparation. `backend/DesktopBackendManager.ts` supervises startup, readiness and retry, with server bootstrap in `apps/server/src/cli/config.ts`. The release matrix in `.github/workflows/release.yml` separates tests and per-target packaging.

JAB uses Rust and Tauri. The Windows host owns the UI, settings, tasks and writer lock. Schema v3 already keys sessions by environment, harness, profile and thread. Native profiles keep `local`. A WSL profile persists its distro and uses `wsl:<distribution>`. A project lookup keeps its environment and native path together. Host watchers ignore Linux paths. A bounded poll normally runs every 15 seconds. Each WSL operation launches the matching static Linux helper via wsl.exe in the selected distro using the installation directory and a fixed executable. WSL must support --cd and permit execution from the mounted installation drive. No startup script or service is installed.

The helper sends a version hello before receiving a request. Private pipes carry little-endian length-prefixed JSON limited to 16 MiB. A mismatched version or request ID, malformed reply, exited child or timeout discards the operation. The host retains cached tasks with a stale warning. Failed scans back off up to 64 seconds and the next successful snapshot reconciles existing IDs. The helper shares local discovery code and resolves Git, gh and profile paths inside Linux. Verify Windows Terminal and distro integration manually. Synthetic bridge tests cover protocol failures and the Linux helper fixture exercises real temporary SQLite data.

## Monitoring external sessions

Use [the offline replay](harness-replay.md) with Node 24 and temporary agent homes. Run `npm run test:harnesses` for the integrated fixtures. For the host authorization and rollback tests alone, run `cargo test --locked --manifest-path src-tauri/Cargo.toml engine::monitor_tests`. The [file readers](harness-readers.md) and [custom sources](custom-harnesses.md) document supported formats.

The Rust registry separates profile setup from polling. Discovery offers known folders. A native selection or detection grant binds the environment, harness and root. A preview validates the mapping before save. ACP runs only on the host after native confirmation, with a fingerprint of the executable bytes, resolved path, literal arguments and replay policy checked before launch. Never supply credentials in arguments. Recheck a changed executable by removing and adding its profile again.

The v1 reader contract in `src-tauri/src/harnesses/mod.rs` returns bounded pages and separate change checkpoints. The host polls up to four profiles concurrently and commits up to eight pages per profile per poll. A page transaction updates schema v3 session associations, local task fields, ordered transcript snapshots and the continuation together. The `monitor.v1.*` settings records carry cache and progress separately from task edits. Removing a monitor clears those records and its authorization. Adding the same environment, harness, root and configuration recovers the same profile ID and local edits. Imported boards require fresh grants. The WSL v2 protocol compiles the same file readers into the Linux helper. Rebuild both binaries together.

### Codex compatibility

JAB retains the profile-specific Codex path through `engine.rs`, `discovery.rs`, `Board::merge` and `task_sessions`. Pre-existing records without a harness tag resolve to Codex. The [App Server interface](https://developers.openai.com/codex/app-server/) documents `thread/list` for discovery and `thread/turns/list` for reading stored turns without resuming. The optional configured socket requests full items, reverses descending pages for display and passes the continuation back for older messages. The local fallback reads versioned state and thread history databases plus rollout evidence. Synthetic `state_10.sqlite` and `thread_history_1.sqlite` tests exercise committed WAL updates and separate profiles. These version numbers describe synthetic fixtures. No live desktop build was exercised. Todo handoff still uses the separate bundled Codex helpers and existing queue protocol. Only enabled Codex profiles qualify for that workflow, briefing generation and MCP access.
