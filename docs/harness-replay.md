# Replay external conversations through JAB

After the [development build](development.md), run the offline board check with Node 24 on PATH.

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml harnesses_replay::offline_board_replay
```

The parent test starts a copy of the native test binary with a disposable home and no inherited credentials. Its child drives desktop preview, settings, sync, persistence and conversation commands. The child and CLI observer appear as ignored tests outside their wrappers. A missing child fails the parent check.

The [fixture writer](../test/harnesses/source.mjs) changes files externally. The board test checks separate cards for colliding IDs, ordered messages across restarts, pause and reconnect, a damaged database, partial and duplicate events, rotation, local edits and removal. The [scripted ACP peer](../test/harnesses/acp.mjs) records requests to check listing, overlapping pages and read-only history negotiation. These synthetic tests provide no evidence about installed clients, live status or login.

## Observe the isolated CLI job

Follow the [CLI runner setup](harness-testing.md) to prepare the pinned Linux arm64 Docker image first. The example uses `--provision` to download and verify each pinned CLI. On a supported POSIX host, run this from the repository root in Bash. Use a disposable directory that allows execution.

```bash
(
  set -euo pipefail
  observer=$(mktemp -d)
  trap 'rm "$observer/observe.sh" "$observer/jab-replay-tests" || true; rmdir "$observer"' EXIT
  cp test/harnesses/observe.sh "$observer/"
  cargo test --locked --manifest-path src-tauri/Cargo.toml --bin jab \
    --no-run --message-format=json | node --input-type=module -e '
      import { copyFileSync, readFileSync } from "node:fs";
      const tests = readFileSync(0, "utf8").trim().split("\n").map(line => JSON.parse(line))
        .filter(row => row.reason === "compiler-artifact" && row.target.name === "jab"
          && row.profile.test && row.executable);
      if (tests.length !== 1) throw Error("Expected one native test executable");
      copyFileSync(tests[0].executable, process.argv[1]);
    ' "$observer/jab-replay-tests"
  chmod 700 "$observer/observe.sh" "$observer/jab-replay-tests"
  for tool in claude opencode; do
    npm run test:harnesses:cli -- --only "$tool" --provision --observer "$observer/observe.sh"
  done
)
```

The runner supplies the harness, stage, disposable profile, disposable board directory and native ID. Use only its synthetic snapshots. The first process checks one card and the first exchange, then saves a title, note, lane and synthetic pull request link. The second process reopens the same database after an external continuation and checks the same card, edits and four ordered messages. The observer suppresses raw test output and fails on a missing test, failed assertion or process error. Without the observer, a CLI pass certifies only the source tool.
