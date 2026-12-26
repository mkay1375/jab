# Desktop port checklist

Baseline 8cd85c4. Compare synthetic examples in frontend/e2e/server.mjs with the original board, storage, connector and integration tests before retiring any oracle.

- Board and events → revisioned snapshot, subscribe before read, wake and recovery reload.
- Preferences, settings, layout, instances → private validated SQLite writes.
- History and refresh → today then seven-day increments through 365, independent Codex and GitHub readers.
- Chat and projects → enabled profile and paginated transcript.
- Open Codex and terminal → validated native launch.
- Legacy Todos → drop the old table and skip imported drafts. Never replay a previous submission.
- New Todos → local drafts, explicit macOS or default Windows profile handoff, exact profile and thread matching, wake-only recovery.
- Note and rename → retain task overrides on refresh.
- Notifications → opt in through Board settings. Keep alerts free of chat content and paths.
- Done, Later, auto-resolve override and cancellation → preserve manual intent, resume on new work, controlled deadlines.
- Pull → verify before replacement, clear and rediscover, preserve suggestions and cancel on reopen.
- Exclude connector claim, completion and HTTP routes from desktop.
- Check both architectures, permissions, import rollback, tray lifecycle and signed update rejection.
