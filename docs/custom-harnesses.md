# Monitor a custom agent

Open **Settings → Agents → Add agent**. Choose **Custom JSONL** for a directory of saved conversations or **ACP agent** for a trusted local program. Preview the source, review the project and messages, add the profile and save Settings. JAB polls saved, enabled profiles. Each profile has its own session IDs. Neither reader opens a conversation in another app or sends tasks.

## Try a JSONL folder

Create a dedicated directory and save this line as `demo.jsonl` in UTF-8. End each record with a newline.

```json
{"session":"s1","at":"2026-01-02T03:04:05Z","cwd":"/workspace/demo-project","role":"assistant","text":"Checking tests","state":"busy"}
```

Select the directory and choose **Use example**. The [working mapping](../test/harnesses/mapping.json) contains the same values. JAB stores the selected directory separately. The preview should show **Checking tests** running for session `s1`. After saving, append the following line and reopen JAB.

```json
{"session":"s1","at":"2026-01-02T03:04:06Z","cwd":"/workspace/demo-project","role":"assistant","text":"Waiting","state":"unmapped"}
```

The same conversation should now have two messages and unknown status.

### Mapping schema v1

| Setting | Meaning |
| --- | --- |
| `version` | Integer 1. Unknown settings and unsupported versions fail validation. |
| `pattern` | Case-sensitive filename ending in `.jsonl`. Use at most one `*` wildcard, for example `run-*.jsonl`. Other permitted characters are ASCII letters, digits, space, hyphen, underscore and dot. No `..`, directories or recursion. Maximum 128 bytes. |
| `id`, `time`, `project` | Keys for the stable session ID (up to 1,024 bytes), RFC 3339 timestamp with time zone and project path. Project paths are labels. The reader never opens them. |
| `title` | Optional key. The most recent nonblank title wins. Otherwise JAB collapses whitespace in the first message and uses up to 80 characters as the title. A blank first message falls back to the session ID. |
| `role`, `message` | Keys for `user` or `assistant` and message text. |
| `status`, `running` | Key for the source state and a literal that also means running, such as `busy`. Built-in states are `running`, `awaitingInput`, `completed`, `failed` and `stale`. Missing or unrecognized states map to unknown. |

Use distinct, literal top-level keys of 1–128 ASCII letters, digits, dots, underscores or hyphens. A dot is part of the key. Fields contain strings. JAB evaluates no expressions. Keep secrets out of mapped fields.

Only regular files directly under the selected canonical directory qualify. Matching links fail the scan. Use a folder with at most 4,096 entries, 128 matching files, 4 MiB total matching data and 20,000 records. Each line including its newline can occupy up to 256 KiB.

JAB tracks file identity, size, timestamps and the last complete byte offset. Unchanged scans skip file contents. Changes trigger a bounded reread so late messages, file replacement, truncation and sessions spanning files can be reconciled. Keep all records needed for a conversation in matching files after rotation. JAB orders records by UTC millisecond, breaking ties by filename and record order. Equal timestamps, roles and text within a session collapse to one message. The last record determines status. A partial final line waits for its newline. Fix invalid complete lines or narrow the pattern and reconnect. Preview needs at least one valid conversation.

## Check a trusted ACP agent

Use a local absolute executable path and one literal argument per line. Windows requires an `.exe`. No shell expansion occurs. JAB saves this command, so omit secrets. Version 1 accepts `executable`, `args` (up to 64 strings and 16 KiB combined), `version` and optional boolean `readOnlyLoad` (default false).

**Checking access starts a program with your user permissions.** Verify the executable, arguments and any scripts they reference. JAB clears the inherited environment except for Windows SystemRoot and starts the program in its executable directory. This does not sandbox the program. JAB verifies the command and executable contents on subsequent scans. Changes to scripts supplied as arguments are outside that check. After a program update, remove and add the source again to review the new command.

Leave **Allow session/load** off unless you have verified that loading only replays history. Some agents may start work or change sessions when loaded. Protocol support alone cannot establish that replay is safe. Confirm the exact command in the native dialog.

| ACP v1 support | What JAB can monitor |
| --- | --- |
| No session listing | Cannot add the source, even if loading is supported. |
| Listing alone or replay disabled | Metadata only, including ID, project, optional title and update time. |
| Listing and confirmed read-only loading | Metadata plus replayed user and assistant text. Consecutive chunks from the same role without message IDs are combined. |

JAB negotiates [initialization](https://agentclientprotocol.com/protocol/v1/initialization), [listing](https://agentclientprotocol.com/protocol/v1/session-list) and [loading](https://agentclientprotocol.com/protocol/v1/session-setup) independently over [stdio](https://agentclientprotocol.com/protocol/v1/transports). A scan uses one connection and keeps pagination tokens in memory. It deduplicates overlapping pages by session ID. It sends only `initialize`, `session/list` and, when allowed, `session/load` with no MCP servers. An incoming permission or other client request stops discovery. JAB infers neither sign-in nor live status from a successful probe.

A scan allows five seconds, 16 pages, 50 distinct sessions, 500 entries per page, 10,000 frames, 256 KiB per frame and 4 MiB of responses overall. If a peer disconnects, requires authentication, exceeds limits or sends invalid data, check its configuration outside JAB before reconnecting. ACP is local only.

## Evidence and checks

The Rust readers live in [jsonl.rs](../src-tauri/src/harnesses/jsonl.rs) and [acp.rs](../src-tauri/src/harnesses/acp.rs). The ACP reader follows [T3 Code’s separate capability checks](https://github.com/pingdotgg/t3code/blob/fb249cdf28cb70d83bd99c5fc6ebd9d6c19363e2/packages/provider-acp-registry/src/server/driver.ts#L362-L365). [Orca’s Cursor dialect](https://github.com/stablyai/orca/blob/a6436e0cfcb575405109bb2ad23d4e72a80fbe50/src/main/acp/acp-dialects/cursor-dialect.ts) illustrates why provider-specific behavior needs separate evidence.

Run `npm run test:harnesses` with Node 24 and Rust. The reader tests use schema v1 and a [scripted ACP v1 peer](../test/harnesses/acp.mjs). Focused reader tests ran on macOS 27.2.1 arm64 with Rust 1.98.0 and Node 24.19.0. These synthetic checks do not certify any installed agent, login, sandbox or remote service.
