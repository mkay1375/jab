# Repository Guidelines

## Project Structure & Module Organization
JAB is a native macOS application for Codex chats and GitHub pull requests. The Rust backend and test modules live in `src-tauri/src/`. React and TypeScript live in `frontend/src/`, shared browser helpers and CSS in `public/`, pure browser tests in `test/`, and synthetic fixtures in `frontend/e2e/`. Read `docs/development.md` and `docs/release.md` for local checks. Demos are local-only in ignored `demos/` and must not be committed.

## Build, Test, and Development Commands
- `npm ci`: install the locked dependencies.
- `npm run build`: type-check and build the React frontend.
- `npm run dev:frontend`: run the localhost Vite development server; proxy to the synthetic server from `npm run dev:fixture`.
- `npm run typecheck`: check the frontend TypeScript types.
- `npm run test:frontend`: run Vitest component and state tests.
- `npm run test:e2e`: run Playwright with isolated synthetic fixtures.
- `npm test` builds the frontend and runs Rust, pure browser and Vitest tests. Skip a separate `npm run build` when running it.
- `npm run format:check` checks frontend formatting.
- `npm run desktop` builds the app and DMG using stable Rust and Node 24.

Vite build output and browser-test artifacts are ignored.

## Local Validation
Run targeted checks by default without waiting for a user request. Choose checks based on the behavior affected, combining them when a task spans multiple areas.

- Documentation only — review the diff and run `git diff --check`. Skip application tests.
- Visual changes — verify the affected views with synthetic fixtures. For styling alone, visual verification is sufficient.
- TypeScript and React — run `npm run typecheck` and relevant tests with `npm run test:frontend -- <file>`. Check formatting where relevant.
- Browser helpers — run `node --test test/<feature>.test.mjs`.
- User workflows — run relevant Playwright cases with `npm run test:e2e -- -g "<pattern>"`. Avoid browser sessions for changes that do not affect the UI or browser behavior.
- Rust — run `cargo test --locked --manifest-path src-tauri/Cargo.toml <filter>` and use Cargo fmt and Clippy from `docs/release.md` where relevant.
- High-risk changes — run the full affected suites, including integration and upgrade tests for storage or migration changes. For broad refactors or unclear impact, run `npm test` and `npm run test:e2e`.

Reuse installed dependencies and build caches when valid. Batch checks at task completion and rerun only those affected by later edits or needed to diagnose failures. Confirm filtered runs exercised the intended tests. Keep output to summaries and relevant failures. Report what ran and any validation gaps.

## CI and Releases
Follow the [versioning guide](docs/release.md#versioning) when choosing or updating a release version. Leave version bumps to release preparation.

Rely on GitHub Actions for full frontend, native, formatting and Playwright checks on pull requests and pushes to `main`. Avoid duplicating the full CI suite locally for routine submissions. Reserve desktop packaging and installation smoke checks for release preparation or changes affecting packaging or installation. Follow `docs/release.md` for those checks.

## Coding Style & Naming Conventions
Follow the existing two-space indentation, single-quoted JavaScript strings, and semicolons. Use ES module imports with explicit file extensions. Use rustfmt for backend modules. React components use `.tsx`, typed frontend helpers use `.ts`, and shared browser modules use `.js`. Use descriptive camelCase identifiers and lowercase, hyphen-separated filenames such as `board-stream.mjs`. Keep integration logic in dedicated modules and browser state helpers separate from DOM rendering.

## Testing Guidelines
Use Rust tests with synthetic data for backend behavior. For pure browser helpers use `node:test` and `node:assert/strict`, naming files `test/<feature>.test.mjs`. Add regression coverage for changed behavior, especially task lifecycle, synchronization, persistence, profile-specific launch, and opt-in notifications. Keep Codex access read-only. Keep legacy Todos out of the active database and test that upgrades preserve existing chats and task notes. Existing integration tests use temporary directories and stub executables; follow that pattern and clean up fixtures and environment changes. No numeric coverage threshold is configured.

Choose the fastest test that can reproduce the regression. Check existing coverage first and extend a related test when it shares the same setup and user goal. Cover business rules and edge cases in Rust or pure helper tests. Use Vitest for component state, validation and retries.

Reserve Playwright for critical workflows across layers and behavior that needs a real browser, such as focus, drag and drop, layout or reload persistence. For each new browser test, explain in the PR which failure cheaper tests would miss. Avoid repeating permutations across suites, asserting incidental CSS values or combining unrelated workflows to reduce the count. Prefer observable state or Playwright's clock to fixed waits.

## Commit & Pull Request Guidelines
Recent commits use short, imperative subjects such as “Add persistent On Hold lane and sort tasks by latest activity”; follow that style. PRs should explain the behavior change, relevant issue links, and validation performed. Document any upgrade steps in the PR. For visual changes, share screenshots directly in chat.

### Batch merges

JAB requires linear history on `main`. When using `merge-prs`, squash each original PR into the integration branch in order. For the final integration PR into `main`, override the skill’s merge-commit requirement and use `gh pr merge <batch> --rebase --match-head-commit <reviewed-head>`. Keep the combined review, CI, approval and target checks.

GitHub rewrites commit IDs during rebase. In place of the two-parent and original SHA ancestry checks, fetch `main` and verify the range from the pinned base through the reported merge result is linear and reachable from `main`. Match every reviewed commit in order, including integration fixes, by comparing commit counts and each corresponding Git tree. Record the old and new SHAs and confirm the final tree matches the reviewed head. Stop before cleanup or release on any mismatch.

## Configuration & Agent Instructions
Keep tokens, chat data, and local configuration out of commits. Preserve localhost binding and private runtime-state permissions. Read `RTK.md` in this directory if it exists and follow its instructions.

## Screenshots & Personal Information
- Keep a screenshot in `docs/images/` only when the README or a guide uses it to explain something readers would struggle to understand from text alone. Link it beside the relevant instructions with descriptive alt text. Skip redundant theme and window-size variants.
- When changing the UI, check the README and guides for screenshots showing the affected views. Recapture outdated images and update their captions and links in the same PR. Remove images and references that no longer help readers, and delete files after their last use.
- Share review-only screenshots in chat. Keep them out of the PR and the repository.
- Capture screenshots and demos from isolated synthetic fixtures. Do not use the live board, real chats, task titles, prompts, account details, or private project names.
- Use fictitious names and generic paths such as `/workspace/demo-project`. Keep personal usernames, email addresses, home directories, credentials, and profile paths out of shared images and documentation.
- Review every image visually before committing it; check extracted text and image metadata when available. Keep any personal captures in ignored local storage, never in tracked screenshot directories.
- Do not commit `demos/`, demo-only helpers, `.board/`, `.env` files, or local Compose overrides. Use a GitHub noreply email for commits.
- If personal material has already been committed, flag it and, when authorized, remove every affected historical version as well as replacing the current file. Verify that replacement assets contain only synthetic data.
