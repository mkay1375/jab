---
name: release-jab
description: Ship JAB changes through main, publish a versioned GitHub release, and upgrade JAB on this Mac. Use for a requested JAB release or a retry of that workflow. Ordinary commits, PRs and local builds are separate tasks.
---

# Release JAB

For a full release request, carry the selected work through publication and local
upgrade. Honor narrower requests and dry runs. For a retry, identify the intended
version and resume from verified state. Never bump again just because installation failed.

## Stop and notify the user

At every stage, including retries, stop the entire release immediately if any
required check fails or cannot be verified, or if you discover a critical issue
such as an unusable installer, startup failure, security risk or potential data
loss on any supported target. Do not tag, create or publish a release, update a
feed or upgrade this Mac while blocked. Never drop a failing target or proceed
with a warning in the release notes.

Tell the user in this chat immediately. Lead with **Release blocked** and give
the version, commit, affected targets, failed check or missing evidence, relevant
error and run link when available. State what already happened, what you stopped
and what must pass to resume. Leave existing drafts unpublished. If already
public, flag the live release and its URL, recommend avoiding the affected builds
and ask the user how to handle the published assets. Resume only after resolving
the issue and rechecking the exact candidate, including any rebuilt packages.

## Prepare the release

- Read AGENTS.md, docs/development.md, docs/release.md and .github/workflows/desktop.yml.
  Check Git status including staged and untracked files, upstream, open PRs, GitHub
  authentication and the origin repository (normally mkay1375/jab). Fetch main and tags.
  Inspect GitHub releases including drafts and compare the last published tag with
  the proposed changes. Resolve ambiguous scope before including unrelated work.
- Follow the [versioning guide](../../../docs/release.md#versioning) to select
  the version, check for collisions and synchronize release files. Verify the
  signing statements in README.md and docs/setup.md.
- Check the distribution plan against the current release and docs/release.md.
  The existing community packages use ad hoc macOS signing and unsigned Windows
  and Linux builds. Keep that channel clearly labeled when continuing it.
  For official signed releases follow the protected signing, notarization,
  Gatekeeper and staging-feed checks. Never silently downgrade signing.
- Run the applicable repository checks including npm ci, npm run build,
  npm run format:check, npm test, npm run test:e2e and the native checks in
  docs/release.md. Use isolated synthetic fixtures. Review the full release diff,
  stage only intended files, and commit with a GitHub noreply address when needed.

## Land the exact changes

- On main, push a reviewed fast-forward if allowed. For a branch, push with
  tracking, reuse or open its PR into main, verify the reviewed head, required
  checks and approvals, then merge using the repository strategy and
  gh pr merge --match-head-commit with the reviewed SHA. For an existing PR
  respect its owner's branch and use a follow-up version PR if needed.
  Never force push or bypass protection. Wait for actual merge completion.
- Fetch main again. Verify the resulting main commit contains the intended
  changes and version. Record its full SHA as the release commit. If additional
  changes appeared, review them before inclusion. Use a clean checkout of that
  commit for packaging. Never tag a pre-merge branch head by mistake.

## Publish from verified packages

1. Pull requests and main pushes run checks only. Dispatch packaging with
   `gh workflow run desktop.yml --ref main -f mode=release` (use `mode=signed`
   for protected builds). Record the run ID. For retries, reuse a matching
   dispatch if its artifacts are still available. Verify the Desktop run has
   event `workflow_dispatch`, branch `main`, the recorded full head SHA and
   title `Desktop packages (release)` or `Desktop packages (signed)` matching
   the requested mode. If main advanced before dispatch, stop and review the
   new commit before retrying.
   Monitor the jobs as described below. Normally require
   `gh run watch RUN_ID --exit-status` to succeed and verify every expected
   package job passed. The only exception is the documented queue cancellation
   below. Download CI artifacts by run ID into separate clean directories.
2. Verify package versions, architectures, smoke results and per-target checksums.
   Expect two DMGs, two Windows setup EXEs and two each of AppImage, DEB and RPM
   for x64 and ARM64. Select signed DMGs for signed releases. Keep helper binaries,
   reports and comparison builds out of the installer set. Handle signed updater
   archives and signatures separately per architecture per docs/release.md.
   Generate one SHA256SUMS over the final unique installer basenames with
   shasum -a 256 and verify it from the staging directory.
3. Before creating a tag or draft, mount each final staged DMG (Apple Silicon
   and Intel) read-only with hdiutil on macOS. Verify the mounted JAB.app bundle
   ID, version and executable architecture against the intended target. Run
   `codesign --verify --deep --strict "$mount/JAB.app"` on each complete bundle,
   including community builds. A linker signature on the executable alone is
   insufficient. Detach each image even on failure. Record results against the
   staged hashes. Require all targets to pass before proceeding.
4. Recheck remote tags and releases. Create and push only the intended tag at the
   recorded SHA if absent. Verify the remote tag resolves to it. Never move a tag
   or overwrite a conflicting asset. Create a GitHub draft via gh release create
   with --draft --verify-tag, a notes file covering changes, upgrade steps and signing
   limits, and the staged installers and SHA256SUMS. Resume a matching draft by
   adding only missing assets. Compare downloaded draft files to the local hashes.
5. Before publishing, including when resuming a draft, require the complete
   expected asset set and matching verification results for the exact commit,
   mode and file hashes. Publish with gh release edit --draft=false. Confirm the
   public tag, URL and asset list. Reuse an already published matching release
   after verification. Leave any separate updater endpoint unchanged unless requested.

## Handle a macOS packaging queue

- For community `mode=release` dispatches, including retries, poll
  `gh api --paginate repos/{owner}/{repo}/actions/runs/RUN_ID/jobs` every
  10 seconds instead of blocking on run completion. Track each macOS
  `package` job ID in the current attempt independently. If it stays
  `queued` for **more than 60 seconds** from job creation (or first observed
  queued if creation time is unavailable), recheck its status and start a
  local build for that target immediately. Never substitute for running or
  failed jobs, required checks, signed builds, or PR and push workflows.
- Use a clean checkout of the recorded release SHA on macOS, with separate
  build directories or sequential builds for the two targets. Follow
  docs/release.md with Node 24, stable Rust and `npm ci`. Set `target` to
  `aarch64-apple-darwin` or `x86_64-apple-darwin` from the queued job. Run
  `rustup target add "$target"`, `scripts/package-desktop.sh "$target" release`,
  `scripts/smoke-desktop.sh "src-tauri/target/$target/release/bundle/macos/JAB.app"`
  in an isolated test account, and the workflow's dependency tree check.
  Require a successful launch for that architecture (Rosetta for Intel on
  Apple Silicon). Generate and verify SHA256SUMS in the target's bundle/dmg
  directory. Record the SHA, target, size report, smoke results and hash.
- `gh run cancel RUN_ID` cancels the entire dispatch. Keep monitoring while
  building. Wait for frontend, native, check, both WSL helpers, Windows,
  Linux and any other non-replaced jobs to pass. Download and verify their
  package artifacts. Once all replacements are verified, refresh the run
  identity, attempt and jobs immediately before cancellation. Cancel only
  if the sole unfinished jobs are still queued macOS packages with verified
  replacements. If a job starts meanwhile, require its success and use its
  CI artifact. If the run finishes normally, use the normal success path.
- Confirm the final job results. Accept a cancelled run only when this
  deliberate cancellation affected exactly the recorded queued macOS
  package job IDs and all other required jobs passed. For community
  `mode=release` only, GitHub may also mark the inactive `sign` job
  cancelled. Verify that the workflow at the release SHA excludes signing
  in this mode and the job had no runner and no steps. Record its ID and
  this evidence. Never allow cancellation of an active signing job or
  apply this exception to signed builds.
  Record the run link, job IDs, queue durations and local evidence.
  Any failure, unexpected cancellation or
  missing evidence triggers the stop rule above. Stage one verified DMG per
  target alongside the CI installers and continue at publication step 2,
  including both mounted-image checks and draft download verification.

## Upgrade this Mac

- Identify the installed JAB.app by bundle ID com.mkay1375.jab in Applications
  or the user's Applications folder. Resolve multiple copies or an unexpected
  target before replacing anything. Check the installed version and avoid downgrades.
- Download the published DMG for the physical CPU (aarch64 on Apple Silicon,
  including under Rosetta, x86_64 on Intel). Verify its hash against the release
  manifest and available build evidence. Mount read-only with hdiutil, stage the
  bundle beside the destination with ditto and verify Info.plist identity and
  version, executable architecture and codesign --verify --deep --strict.
  Respect Gatekeeper and quarantine. Stop on security warnings.
- Quit JAB gracefully and confirm exit. Preserve Application Support, preferences,
  profiles and chat data. Move the old bundle to a unique backup, then rename the
  staged bundle into place. Detach the disk image even on failure. Launch the
  installed path and verify the running executable and version without capturing
  live board content. If replacement or launch fails, stop the new copy safely
  and restore the old bundle. Report any macOS approval still needed.
- Return the PR or commit, tag, release and workflow links, package checks,
  installed path, previous and current versions, launch result and backup location.
  Separate publication success from installation status and identify any blocked step.
