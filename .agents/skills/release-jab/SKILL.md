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
- Use the requested version, otherwise reuse an already prepared newer version or
  increment the stable patch for a routine fix. Use X.Y.Z in files and vX.Y.Z on
  GitHub. Check for collisions before editing. Align package.json and its lockfile,
  src-tauri/tauri.conf.json, both Cargo.toml files and their Cargo.lock package
  entries under src-tauri and src-tauri/wsl-helper. Update versioned downloads
  and accurate signing statements in README.md and docs/setup.md.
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
   new commit before retrying. Require `gh run watch RUN_ID --exit-status`
   to succeed and verify all expected package jobs passed. Download artifacts
   by that run ID into separate clean directories. Desktop only builds the packages.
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
