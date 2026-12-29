# 02a — Prepare the test environment for harness discovery

**Prerequisite** — [02](02-cross-platform.md) is integrated. Build the test infrastructure for [03](03-harnesses.md). Leave new production adapters and Settings to 03 and sending tasks to [04](04-dispatch.md).

**Done when** a contributor with JAB's development dependencies can run the offline suite without installed agents, accounts or API keys. A separate job must demonstrate that the real Claude Code and OpenCode CLIs create and continue synthetic conversations against a local model stub. Report which checks reached JAB and which exercised only the source tool.

## Test entry points

Add these commands to `package.json` and document them in [development.md](../../development.md). Keep all runners, downloads and fixtures out of application packages.

| Proposed command | What it must verify |
| --- | --- |
| `npm run test:harnesses` | Run deterministic fixtures with no network beyond loopback. Exercise the existing native Codex reader and board persistence. Validate the other inputs and expected results independently of future adapters. Include this coverage in normal PR checks without running it twice. |
| `npm run test:harnesses:cli -- --only <harness>` | Run a selected real tool against a disposable project. Support an explicit executable path and a documented way to provision pinned binaries on a clean runner. A missing requested tool must never count as a pass. |

Use an isolated manual CI job for the CLI checks. Pin the tool version, platform and verified package checksum or signature. Download only from official distributions where permitted, before restricting networking. Support local pre-provisioned binaries without updating them. Do not require a developer to install tools globally or provide personal credentials.

## Isolate every run

- Make fresh private directories for HOME, platform config, data, caches, temporary files, JAB storage, agent profiles and the working tree. Start with an allowlist of environment variables. Exclude inherited tokens, credential stores, real agent sockets, hooks, plugins and MCP servers. Never read or copy personal chats.
- Bind model stubs to ephemeral loopback ports. Restrict the test processes to the fixture endpoints and disposable data using an isolated runner or OS sandbox. A changed HOME alone cannot isolate a desktop keychain. If isolation is unavailable, stop before launching a real tool and report why.
- Use only fixed synthetic prompts and inert responses. Disable tools and automatic updates. Reject unexpected requests, including attempts to send work to a hosted model. Bound waits and output sizes, stop owned processes and remove temporary data on success, failure and cancellation. Retain only sanitized diagnostics.

## Offline cases

Give each case a source version or schema, synthetic inputs, a sequence of external changes and independent expected results. Include environment, harness, profile, native ID, project, ordered roles and messages, status and supported capabilities. Keep the fixture writer separate from the reader. Reuse [native discovery tests](../../../src-tauri/src/discovery/tests.rs) and [board tests](../../../src-tauri/src/engine/tests.rs) where they cover the same behavior.

| Source | Minimum evidence |
| --- | --- |
| Codex | Temporary SQLite state and history with committed WAL changes, a rollout and the same thread ID in two profiles. Verify independent cards, transcript order and persistence through the existing Rust backend. Keep Codex access read-only. |
| Claude Code | Project JSONL with two turns, a partial last line, a completed append and a replacement file. |
| OpenCode | Generate a temporary database or serve a local API fixture matching a pinned release. Check schema or API generation explicitly. A fixture for 1.x cannot certify 2.x. |
| Cursor | Model a local project transcript with and without matching chat metadata, ambiguous workspace names and a separate ACP metadata record with the same ID. Include missing CLI and signed-out states. Keep editor, terminal and ACP results separate. |
| Generic ACP | Provide a scripted stdio peer with paged listing and history replay, listing alone, and neither capability. Include overlapping pages, disconnects and timeouts. Record requests and fail if discovery creates a session, sends a prompt or approves a request. |
| Custom JSONL | Use the [03 mapping example](03-harnesses.md#adapter-contract-and-fixture) and its unknown-state append. Include a malformed mapping and a path outside the allowed root. |

For examples of test boundaries, see T3 Code's [Cursor replay tests](https://github.com/pingdotgg/t3code/blob/fb249cdf28cb70d83bd99c5fc6ebd9d6c19363e2/apps/server/replays/Cursor.replay.test.ts) and Orca's [Cursor workspace collisions](https://github.com/stablyai/orca/blob/a6436e0cfcb575405109bb2ad23d4e72a80fbe50/src/main/ai-vault/scanners/cursor/session-scanner-cursor-desktop-projects.test.ts) and [OpenCode schema fixture](https://github.com/stablyai/orca/blob/a6436e0cfcb575405109bb2ad23d4e72a80fbe50/src/main/ai-vault/scanners/opencode/sqlite/session-scanner-opencode-sqlite-fixture.ts). Generate JAB's own synthetic inputs. Avoid copying upstream transcripts or production databases.

## Real CLI checks

1. Start a deterministic streaming model stub. Configure [Claude Code's gateway](https://code.claude.com/docs/en/llm-gateway) and [OpenCode's provider endpoint](https://opencode.ai/docs/providers/) for the pinned versions with dummy credentials. The initial macOS arm64 experiment used Claude Code `2.1.331` and OpenCode `1.19.6` with a local `/v1/messages` endpoint. Use version-specific configuration. The experiment set `ANTHROPIC_BASE_URL` for Claude Code and the Anthropic provider’s `options.baseURL` ending in `/v1` for OpenCode 1.x.
2. Run each CLI outside JAB. Create one synthetic conversation, wait for the first reply and let the process exit. Capture the native ID. Start a fresh process in the same profile, continue that ID and wait for a distinct reply. Assert the second model request includes the first exchange. For Claude Code, check the project JSONL after `--resume`. For OpenCode, check `opencode export` after `opencode run --session`. Expect one conversation with four ordered messages in each profile.
3. For Cursor, provide a separate opt-in check for an isolated, installed version where possible. Record whether it can enumerate or read a known synthetic conversation without a paid request. If the interface requires online login or cannot be isolated, report that limitation. A replay, a version probe or a metadata listing cannot certify real transcript access. Never fall back to a live account.

## Acceptance and handoff

- Run the offline command twice with no agent binaries on PATH. Prove the existing Codex path reads fixture data without changing it. Verify an interrupted write, duplicate event, process timeout and unavailable source do not contaminate the next case.
- Run both required real CLIs on a clean supported runner. Include a negative check where the model endpoint is unavailable. Verify no external fallback, leftover processes or profile data. Report OS, architecture, tool version, test mode, exercised capabilities and pass, fail or skip with reason. Fail the job if either required CLI check is skipped or fails.
- Give 03 a way to pause after turn one, run JAB discovery, produce turn two externally and restart JAB against the same temporary board. In 03, verify one card per source identity, ordered history, accurate status and preserved manual edits. Until a production adapter passes these assertions, label its results as fixture or CLI evidence only.
- Follow [repository checks](../../../AGENTS.md). Document commands, setup, fixture provenance, version updates, cleanup and known coverage gaps. Browser fixtures alone cannot verify native discovery.
