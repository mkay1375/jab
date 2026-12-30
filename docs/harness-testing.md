# Test external harnesses

These development checks use synthetic data only. No account, agent installation, model key or live JAB instance is needed. The test scripts live outside the frontend bundle and Rust includes its fixture tests only in test builds.

## Offline suite

Install the native build dependencies in [development](development.md), including Node 24 and stable Rust. Populate the caches once while online with `npm ci` and `cargo fetch --locked --manifest-path src-tauri/Cargo.toml`. Then run `npm run test:harnesses`. It builds the embedded assets, runs Node fixture tests and invokes the locked Cargo suite offline with the `harnesses` filter. Check the named tests in the output. The ignored Rust children run only through their parent or the CLI observer.

Ordinary PR checks and `npm test` already run these Node tests through `test/*.test.mjs` and the Rust tests through the native suite. No second CI invocation is needed.

### Synthetic inputs and expectations

The [writer](../test/harnesses/source.mjs) and [fixture assertions](../test/harnesses.test.mjs) are independent. For a manual replay, pass an absolute, empty private temporary directory to `node test/harnesses/source.mjs "$root" first`. Keep JAB storage outside that directory. Run the same command with `partial`, `second`, `duplicate` and `rotate` in order, reading between stages. The writer requires its marker on subsequent calls and rejects links. Remove your disposable directory when finished. Automated runs clean their own directories.

All examples use environment `local` and project `/workspace/demo-project` unless unknown. The shared ID is `11111111-2222-4333-8444-555555555555`. The two exchanges are user “Check alpha”, assistant “Alpha ready”, user “Check beta”, assistant “Beta ready”. Each source uses a separate profile. These are fixture expectations, including the limits on what the source can establish.

| Source and profile | Native ID and external changes | Expected evidence |
| --- | --- | --- |
| Codex state_10 and thread_history_1, alpha and beta | `same` in both profiles, committed WAL data and a completion rollout | Native JAB discovery, two persisted cards, “Check” followed by the corresponding profile name, completed turn. Compare main files, WAL and rollout bytes with the writers still open. SQLite shared memory is transient. |
| Claude project JSONL, claude | Shared ID. Partial user record after exchange one, completed append, duplicate assistant UUID, file replacement | List, history and file follow. Two messages until append completes, then four unique messages. Assistant end-turn records alone give no guarantee of live status. |
| OpenCode SQLite, opencode | `ses_demo`. A 1.19.6 column subset for project, session, message and part, followed by a committed second exchange | List, history and polling. Session version and ordered text parts are checked. No 2.x or live-status claim. |
| Cursor project JSONL, editor | Shared ID with matching chats metadata, then append and metadata removal | History and follow with the CLI missing. Two workspace paths encode to the same folder, so the project becomes unknown without metadata. Status unknown. |
| Cursor terminal and ACP | Signed-out terminal with no transcript, separate ACP metadata for the shared ID | No terminal history. ACP metadata only. Never import editor messages into either profile. |
| Generic ACP protocol 1 | Shared ID overlaps the next page, which also has `s2` | `replay` lists and loads the first exchange. `list` lists only. `none` supports neither. Status unknown. `disconnect` and `timeout` are unavailable sources. |
| Custom JSONL, custom | `s1` with the [flat mapping](../test/harnesses/mapping.json), then an unmapped state | One session, assistant “Checking tests” running, then assistant “Waiting” unknown. Select the custom directory separately. Reject malformed fields and the parent traversal in escape.json. |

The [stdio peer](../test/harnesses/acp.mjs) accepts a mode and an absolute temporary request log path. It records methods, cursors and session IDs and exits on unsupported operations, including permission responses. The tests exercise interrupted input, failures, deadline termination and a fresh peer after failure. The [native replay](harness-replay.md) checks what reached the board. A passing Node case alone certifies only the fixture.

## Real tools on Linux arm64

Use a trusted local Docker engine capable of Linux arm64, Node 24, curl and tar. The manual **Isolated harness CLI and JAB replay** workflow builds the native observer on an Ubuntu arm64 runner and requires both matrix entries. For a local source-tool check run the following from the repository root.

```sh
npm run test:harnesses:cli -- --only claude --provision
npm run test:harnesses:cli -- --only opencode --provision
```

The [runner](../test/harnesses/cli.mjs) fetches public npm archives for @anthropic-ai/claude-code-linux-arm64 2.1.331 and opencode-linux-arm64 1.19.6, checks SHA-512 before extraction and SHA-256 on the executable and pulls the pinned Node image. No package lifecycle scripts run. To reuse your own verified Linux binary, pre-pull the image below and replace `--provision` with `--executable /absolute/path/to/binary`. The runner checks a copy without updating the supplied binary. Missing tools, mismatches and unavailable isolation fail.

```sh
docker pull --platform linux/arm64 node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
```

Only the copied executable and [test driver](../test/harnesses/inside.mjs) are mounted read-only. The unprivileged container has a read-only root, private temporary filesystem, no host sockets, no network except its own loopback and no persistent logs. Each tool receives an allowlisted environment with separate home, config, cache, data, state and temporary paths. Updates and tools are disabled. The driver uses a dummy key and a streaming Messages stub on an ephemeral port. Claude uses ANTHROPIC_BASE_URL and OpenCode uses the Anthropic provider baseURL ending in /v1. Unexpected requests fail the run.

A fresh process resumes the native ID. The stub requires the first exchange in the second request. The driver checks Claude project JSONL or OpenCode export and SQLite for one conversation with four ordered messages. A final request must reach the unavailable endpoint (HTTP 503) and fail or time out during retries. External fallback cannot reach a hosted service. The runner bounds output, process duration and memory, removes the container and deletes snapshots and temporary profiles. After a host crash inspect only containers with the `jab-cli-` prefix and private temporary directories with that prefix. Never upload profiles, raw outputs or request bodies.

For board evidence use the [observer recipe](harness-replay.md) with `--observer /absolute/path/to/observe.sh`. This explicitly trusted executable runs on the host. It receives the harness, stage, profile snapshot path, shared temporary board path and native ID. Turn two waits for the first observer to succeed. Without the observer these checks certify the source CLI only.

`npm run test:harnesses:cli -- --only cursor` reports a skip and returns nonzero. No pinned isolated signed-out interface for reading a known synthetic transcript is established here. No login, live profile, paid request or version-only probe is used.

To update pins, review the official package metadata and distribution terms, compare npm dist.integrity with the downloaded archive, hash the selected executable and update the package, version, member and hashes together. Recheck the streaming request shape and actual project or database layout in isolation. Update the schema fixture and expected results, run offline tests twice and require both observer jobs before claiming a new version.
