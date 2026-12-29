# 03 — Discover and monitor built-in and custom harnesses

**Prerequisite** — Complete [02](02-cross-platform.md) and [02a](02a-harness-test-environment.md). Reuse the test fixtures and the existing environment and task/session identities. Keep existing Codex send behavior available. Generalized execution belongs to [04](04-dispatch.md).

**Done when** a user can monitor Codex, Claude Code, OpenCode, Cursor and a locally configured custom harness on one board. Each built-in adapter must discover and read supported conversations created outside JAB and pick up new messages. Adding a custom file-based harness requires no rebuild.

## How T3 Code and Orca integrate agents

These observations are pinned to [T3 Code fb249cdf](https://github.com/pingdotgg/t3code/tree/fb249cdf28cb70d83bd99c5fc6ebd9d6c19363e2) and [Orca a6436e0c](https://github.com/stablyai/orca/tree/a6436e0cfcb575405109bb2ad23d4e72a80fbe50). Both separate running an agent from reading existing conversations. T3's [instance registry](https://github.com/pingdotgg/t3code/blob/fb249cdf28cb70d83bd99c5fc6ebd9d6c19363e2/apps/server/src/provider/ProviderInstanceRegistry.ts) manages configured providers. Its [local session scanner](https://github.com/pingdotgg/t3code/blob/fb249cdf28cb70d83bd99c5fc6ebd9d6c19363e2/apps/server/src/project/AgentSessionScanner.ts#L2307-L2399) resolves homes for Codex, Claude Code and Pi. Orca has separate readers for the history each tool stores.

| Harness | T3 Code | Orca |
| --- | --- | --- |
| Codex | [App Server adapter](https://github.com/pingdotgg/t3code/blob/fb249cdf28cb70d83bd99c5fc6ebd9d6c19363e2/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts) and local rollout import | [App Server client](https://github.com/stablyai/orca/blob/a6436e0cfcb575405109bb2ad23d4e72a80fbe50/src/main/codex/app-server/codex-app-server-client.ts) and a [rollout parser](https://github.com/stablyai/orca/blob/a6436e0cfcb575405109bb2ad23d4e72a80fbe50/src/main/ai-vault/scanners/codex/session-scanner-codex-parser.ts) |
| Claude Code | [Claude Agent SDK](https://github.com/pingdotgg/t3code/blob/fb249cdf28cb70d83bd99c5fc6ebd9d6c19363e2/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts) and local transcript import | [Claude Agent SDK](https://github.com/stablyai/orca/blob/a6436e0cfcb575405109bb2ad23d4e72a80fbe50/src/main/claude/claude-agent-sdk-loader.ts) and a [project transcript parser](https://github.com/stablyai/orca/blob/a6436e0cfcb575405109bb2ad23d4e72a80fbe50/src/main/ai-vault/scanners/claude/session-scanner-primary-parsers.ts) |
| OpenCode | [Version-specific clients](https://github.com/pingdotgg/t3code/blob/fb249cdf28cb70d83bd99c5fc6ebd9d6c19363e2/packages/provider-opencode/src/server/driver.ts) for [managed or external servers](https://github.com/pingdotgg/t3code/blob/fb249cdf28cb70d83bd99c5fc6ebd9d6c19363e2/docs/user/providers-opencode.md) | [ACP connection](https://github.com/stablyai/orca/blob/a6436e0cfcb575405109bb2ad23d4e72a80fbe50/src/main/opencode/acp/opencode-acp-connection.ts) and [version-aware SQLite discovery](https://github.com/stablyai/orca/blob/a6436e0cfcb575405109bb2ad23d4e72a80fbe50/src/main/ai-vault/scanners/opencode/session-scanner-opencode-sources.ts) with [read-only access](https://github.com/stablyai/orca/blob/a6436e0cfcb575405109bb2ad23d4e72a80fbe50/src/main/ai-vault/scanners/opencode/sqlite/session-scanner-opencode-sqlite-open.ts) |
| Cursor | [Cursor SDK creation and resume](https://github.com/pingdotgg/t3code/blob/fb249cdf28cb70d83bd99c5fc6ebd9d6c19363e2/packages/provider-cursor/src/server/CursorAgentSdk.ts#L735-L755) with separate [installation and auth states](https://github.com/pingdotgg/t3code/blob/fb249cdf28cb70d83bd99c5fc6ebd9d6c19363e2/packages/provider-cursor/src/server/status.ts) | [`cursor-agent` over ACP](https://github.com/stablyai/orca/blob/a6436e0cfcb575405109bb2ad23d4e72a80fbe50/src/main/cursor/cursor-acp-launch-spec.ts) for chat. The [transcript parser](https://github.com/stablyai/orca/blob/a6436e0cfcb575405109bb2ad23d4e72a80fbe50/src/main/ai-vault/scanners/cursor/session-scanner-cursor-parser.ts) reads local messages. Its [ACP history scan](https://github.com/stablyai/orca/blob/a6436e0cfcb575405109bb2ad23d4e72a80fbe50/src/main/ai-vault/scanners/cursor/session-scanner-cursor-acp-sessions.ts#L28-L48) reads metadata only for sessions Orca owns. |

Before coding, check current official interfaces and trace one external session per built-in harness from profile selection to message updates. Record tested versions, source paths and which patterns you adapted in Rust. Keep Electron, Node.js and JavaScript SDKs out of the shipped backend.

Follow T3's [ACP capability checks](https://github.com/pingdotgg/t3code/blob/fb249cdf28cb70d83bd99c5fc6ebd9d6c19363e2/packages/provider-acp-registry/src/server/driver.ts#L362-L365) and account for [agent-specific behavior in Orca](https://github.com/stablyai/orca/blob/a6436e0cfcb575405109bb2ad23d4e72a80fbe50/src/main/acp/acp-dialects/cursor-dialect.ts). For each source and profile, report installation, authentication and history availability independently. Test whether JAB can list external sessions, read their messages, follow changes, determine live status and open the correct conversation after reconnecting. A successful launch or resume proves none of the history capabilities.

## Implementation

1. Extract the Codex-specific logic behind a registry. Start with `src-tauri/src/discovery.rs`, `platform.rs`, `engine.rs`, `board.rs`, `storage.rs` and `frontend/src/lib/types.ts`. Preserve existing Codex associations when replacing hard-coded harness lookups. Define versioned operations for detecting installations, enumerating profiles and sessions, reading transcripts, subscribing to changes and opening a session. Advertise each capability independently, including live status, history and future execution support.
2. Normalize project path, session key, title, timestamps, role-tagged messages, status, attention reason and source metadata. Distinguish unknown, stale, running, awaiting input, completed and failed. Keep provider-specific cursors separate from task state. Store no raw credentials. Reuse associations on rediscovery, preserve manual titles, lanes and links, and never merge by title or path alone.
3. Implement dedicated read-only adapters for Claude Code, OpenCode and Cursor. Prefer official interfaces. For local formats, document the layout and test each supported version. Add a generic ACP adapter and a separate custom JSONL reader. Defer dedicated Pi and Gemini integrations.
4. Ship a versioned custom configuration schema, example and validation UI. At minimum support an explicitly selected JSONL directory, file pattern, field mappings for ID, timestamps, title, project, message and status, and a preview before enabling. Constrain reads to granted roots, handle symlink escapes, cap input sizes and reject unsupported schema versions. No arbitrary code evaluation. For ACP processes require explicit trust in the executable and arguments before starting them.
5. Add Settings to detect, add, rename, pause, reconnect and remove profiles. Show per-profile health and capabilities, badges, environment/harness/profile filters and source details. Preserve existing filter preferences through migration. Isolate failures and bound polling and concurrency. Handle partial lines, rotation, duplicate events, late updates and rescan after downtime. Removing a source must preserve local work.

## Cursor and ACP boundaries

Ship a built-in Cursor source that detects a selected profile, lists existing local conversations, reads user and assistant messages and follows external appends. Support a version-tested local transcript layout, including project `agent-transcripts` JSONL where available. Use [chat metadata](https://github.com/stablyai/orca/blob/a6436e0cfcb575405109bb2ad23d4e72a80fbe50/src/main/ai-vault/scanners/cursor/session-scanner-cursor-chat-meta.ts) or an [unambiguous workspace match](https://github.com/stablyai/orca/blob/a6436e0cfcb575405109bb2ad23d4e72a80fbe50/src/main/ai-vault/scanners/cursor/session-scanner-cursor-desktop-projects.ts) to resolve the project. Leave ambiguous paths unknown. A readable transcript must remain usable without a running CLI or SDK login.

Verify Cursor editor, terminal CLI and ACP coverage separately. Treat independent stores as distinct sources within the existing identity scheme, for example by assigning separate stable profiles. Never join them on a bare ID, title or project path. Report missing transcripts, unsupported versions and metadata-only sessions accurately. File modification time alone cannot establish running or completed status.

For trusted ACP peers, negotiate [session listing](https://agentclientprotocol.com/protocol/v1/session-list) and [history loading](https://agentclientprotocol.com/protocol/v1/session-setup) independently. Use only supported read-only operations. If loading would start work or modify the session, disable it even when the peer advertises it. Never create a session, resume a turn, send a prompt or grant a permission during discovery.

## Adapter contract and fixture

Separate paged discovery from the change stream. Each adapter returns session summaries plus an opaque continuation token. Persist progress only with committed changes, scoped to environment, harness and profile. Deduplicate overlapping pages by native identity. For files, track file identity and byte offset through the last complete record. Reset on replacement or truncation and reconcile against existing sessions. Never convert provider downtime to task completion.

Use this synthetic JSONL record as a minimum custom mapping test.

```json
{"session":"s1","at":"2026-01-02T03:04:05Z","cwd":"/workspace/demo-project","role":"assistant","text":"Checking tests","state":"busy"}
```

Map session to the native ID, at to UTC time, cwd to project, text and role to the transcript and busy to running. Append another record for s1 with an unknown state. Assert one session, two messages and unknown status after restart. Include the working mapping file alongside the fixture.

## Acceptance scenarios

- Connect the [02a scenarios](02a-harness-test-environment.md) to the production Rust discovery, sync and storage paths. Run the common contract against every advertised capability. Reuse the isolated CLI runs to prove JAB detects a session created externally and reads a second turn after restart.
- For Cursor, read a transcript without CLI credentials, append a message and verify the same card updates before and after restart. Document how the layout was checked against a specific version and label any fixture-only coverage. Cover missing metadata, colliding workspace names, identical IDs in independent stores and ACP peers with listing only or no history. Verify discovery never requests a write to the source or starts a turn.
- Start with identical IDs in different profiles, append a message externally, rotate the file, restart, pause one source and corrupt another. Assert accurate counts, ordering, transcript, status and no duplicates or cross-profile leakage.
- Verify malformed mappings and escaping paths fail safely. Exercise UI configuration, filters, unsupported actions and existing Codex dispatch. Include a capability matrix with supported versions and a tested example for custom authors.

## Verification and documentation

Follow AGENTS.md. Paths refer to the original repository. Follow moved code and the preceding PRs’ documented interfaces. Keep the shipped backend in Rust. Node is permitted only for development, frontend builds and tests. Compare release sizes per target against the preceding build and explain any material growth.

Use temporary app data, synthetic profiles, stub executables and local mock services. Never read live chats or send real tasks during tests. Run npm ci, npm test, npm run test:e2e and npm run format:check, plus the desktop formatting, lint, test and package checks documented by the project. Test the scenarios above at the appropriate layers. Browser fixtures alone cannot verify native behavior. Record actual OS and artifact coverage, skipped checks and remaining limitations.

Update setup, usage and developer docs with configuration, failure recovery, schema changes and test commands. Include reviewed synthetic screenshots for UI changes.
