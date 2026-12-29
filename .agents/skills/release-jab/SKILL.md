---
name: release-jab
description: Ship JAB changes through main, publish a versioned GitHub release, and build and install JAB locally on macOS, Windows or Linux. Use for a requested JAB release or a retry of that workflow. Ordinary commits, PRs and local builds are separate tasks.
---

# Release JAB

For a community release, start GitHub publication and upgrade the local
desktop in parallel. Finish the local upgrade without waiting for CI. Honor
narrower requests and dry runs.

## Failure handling

Stop before dispatch if preparation or required checks fail. After dispatch,
GitHub owns community publication. A queued or in-progress job is expected.
A failed or cancelled required job blocks publication. If known before local
installation, stop the upgrade too. If it fails later, report the installed
candidate and backup. Never substitute local artifacts or cancel a queued run
to bypass the checks.

For community releases only, an inactive `sign` job is optional. If GitHub
marks it cancelled, verify the release workflow excludes signing in this mode
and record the job ID and evidence that it had no runner and no steps. This
never excuses a cancelled run, a required job or an active signing job.
Stable community releases require a successful protected `sign-updates` job.
Follow **Approve stable updater signing** while monitoring the run.
Release candidates skip updater signing.

For a critical defect in the candidate (startup failure, security risk or
potential data loss), stop installation, cancel any active release run promptly,
check whether publication raced cancellation and leave drafts unpublished.
For a machine-specific issue such as permission denial, stop the local upgrade
and let CI continue. Never bump again just because installation failed.

Report **Release blocked** immediately for failed release checks. Include
version, SHA, affected targets, evidence, run link, what already happened and
what must pass to resume. For an affected public release, link it, recommend
avoiding affected builds and ask how to handle published assets. Recheck the
exact candidate after fixes. Never replace published assets.

## Sync local main

Verify origin is the intended repository. Before preparation and again
after landing the release commit, fetch origin
and record the fetched `origin/main` SHA. Use `git worktree list --porcelain`
to locate local `main`. If checked out, verify that checkout is still on
`main`, clean including untracked files and has no Git operation in progress.
Run `git -C <main-path> -c merge.autoStash=false merge --ff-only <fetched-sha>` there.
For an existing main outside all worktrees, verify the old tip is
an ancestor of the fetched SHA and use
`git update-ref refs/heads/main <fetched-sha> <old-tip>`. Verify the new tip.
Never switch the user's branch, stash, reset or overwrite local work.
If missing, dirty, divergent or otherwise unsafe, report the skipped sync
and continue release work in a separate clean worktree from the fetched SHA.
Preserve the requested PR or branch scope.

Read this skill, release guide, workflow and publisher from the fetched main
before preparation and recheck them at the reviewed release commit. Use that
commit's publishing rules for asset verification without asking the user to
choose between stale local instructions and the reviewed release.

## Prepare the release

- Read AGENTS.md, docs/development.md, docs/release.md and .github/workflows/desktop.yml.
  Check Git status including staged and untracked files, upstream, open PRs, GitHub
  authentication and the origin repository (normally mkay1375/jab). Fetch main and tags.
  Inspect GitHub releases including drafts and compare the last published tag with
  the proposed changes. Resolve ambiguous scope before including unrelated work.
- Identify the native desktop before choosing local checks or packaging.
  On Windows use PowerShell `[System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture`
  (X64 or Arm64). On Unix use `uname -s` and `uname -m`. Map x64/x86_64 to
  `x86_64` and arm64/aarch64 to `aarch64`. On Darwin check
  `sysctl -n hw.optional.arm64` for Apple Silicon even under Rosetta.
  In WSL (WSL_DISTRO_NAME or WSL kernel signature), use Windows PowerShell
  and a Windows checkout for the desktop. Use Linux only for its helper.
  If the host is ambiguous, unsupported or lacks a usable desktop, report
  the local step blocked. Continue publication if required checks pass.
- After a failed release, compare the failed run's head SHA with fetched
  `origin/main` and check for additional changes intended for this release.
  If unchanged, resume the same version and commit. Honor explicit requests
  to retry a specific commit. Otherwise, when new changes exist, include
  them in a fresh candidate and review the full diff from the last published
  stable tag. Resolve divergent history before proceeding.
- Apply the [versioning guide](../../../docs/release.md#versioning) to the combined changes.
  Reuse the prepared version only if it covers the required bump and no
  tag, draft, published release or active publication reserves it for another
  commit. Otherwise choose the next available appropriate version. Report
  the selected scope and version rationale before dispatch.
- Write and commit `docs/releases/<version>.md` with the release files for
  every stable release and release candidate. Use the exact package version
  without a `v`. Follow the [release notes guide](../../../docs/release.md#writing-release-notes).
  Read the full diff since the last stable tag, including changes inside
  integration PRs. Refresh the notes whenever the candidate changes.
- Lead with `## Upgrade notes` when action is needed. Include the affected
  platforms and concrete steps. Group user-visible outcomes under `## New`,
  `## Improved` or `## Fixed`, skipping empty sections. Write one single-line
  Markdown bullet per outcome. Explain what users can do and where to find it.
  Omit PR titles, numbers, author credits, version preparation and internal work.
  Never use GitHub-generated notes as a fallback.
- Synchronize release files and verify the signing statements in README.md
  and docs/setup.md. Leave download links and their displayed versions alone
  during preparation. Switch them only under **Verify stable downloads** after publication.
- Check the distribution plan against the current release and docs/release.md.
  The existing community packages use ad hoc macOS signing and unsigned Windows
  and Linux builds. Keep that channel clearly labeled when continuing it.
  For official signed releases follow the protected signing, notarization,
  Gatekeeper and staging-feed checks. Never silently downgrade signing.
- For stable community builds, read the public key with
  `gh variable get JAB_UPDATER_KEY -R mkay1375/jab --json value --jq .value`.
  Stop before dispatch if missing or empty. Check that the protected environment
  has the two signing secret names from docs/release.md. Never retrieve private
  key material or generate replacement keys during a release.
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
- Before dispatch, run `python3 -B scripts/publish_release.py --check-notes`
  in that checkout. Read the preview against the release diff. Stop if the
  changelog is missing, inaccurate, incomplete or written for developers.
  Land corrections through the normal review process before dispatch.
  Community publication appends installation and signing details automatically.

## Approve stable updater signing

A requested stable community release authorizes self-approval of its
`sign-updates` deployment in `mkay1375/jab`. Review workflow and dependency
changes before approval. Never approve PRs, signed-mode deployments, other
runs or environments under this authorization. Keep GitHub protections intact.

- From dispatch, poll the recorded run and its jobs every 30 seconds alongside
  local packaging and installation. Include resumed runs. For a pending gate,
  verify the recorded run ID and attempt, `.github/workflows/desktop.yml`,
  `workflow_dispatch`, `Desktop packages (release)`, branch `main`, exact
  reviewed head SHA and stable version. Require successful check, package,
  wsl-helper, Windows and Linux jobs across all targets and confirm only
  `sign-updates` can be awaiting this environment in the reviewed workflow.
- Set `endpoint="repos/mkay1375/jab/actions/runs/$RUN_ID/pending_deployments"`.
  Read `gh api "$endpoint"`. With exactly one pending entry for
  `desktop-release` and `current_user_can_approve` true, use its numeric
  `environment.id` as ID and approve without prompting:
  `gh api --method POST "$endpoint" -F "environment_ids[]=$ID" -f state=approved -f "comment=Reviewed JAB updater signing for $SHA"`.
- Verify the gate cleared and require signing success. Recheck state before
  retrying any ambiguous response. If already approved, continue watching.
  If permission is missing or another reviewer is required, report the run
  link once and keep watching. On a run or target mismatch withhold approval
  and report the blocker.

## Dispatch and install in parallel

1. For a community release, set SHA to the full reviewed main commit and run
   `gh workflow run desktop.yml --ref main -f mode=release -f expected_sha="$SHA"`.
   Record the run URL, ID and current attempt after dispatch or rerun. Verify the event is workflow_dispatch,
   branch main, head SHA exactly matches and title is `Desktop packages (release)`.
   If main raced the dispatch, stop and review the new commit. For an unchanged
   candidate, reuse a matching active run or rerun its failed jobs. For a new
   SHA, run all preparation checks and dispatch a fresh workflow even when
   reusing the version. Never rerun the superseded workflow. Check for an
   already published matching release before dispatch. Never create a second
   tag or manually publish a community draft.
2. Immediately follow **Build the local community package** for this host
   from the reviewed SHA. Keep local artifacts separate from publication.
3. Before changing the installation, check the run for known failures.
   Follow **Upgrade this Mac** or **Upgrade Windows or Linux** below.
   Skip a repeat install only if the installed copy is verified against
   the same SHA. A matching version alone is insufficient.
4. After verifying the newly installed app is running, immediately send one
   interactive Codex prompt with `request_user_input_async`. For example,
   "🔔 JAB {version} is installed and running on {OS}. I’m watching
   GitHub for publication. Would you like the local build details? No reply
   needed." Offer "Show details" and "No thanks". Include the backup location
   and Actions link in the update. Adapt the status if publication already
   finished. If prompts are unavailable, send the update in chat. Continue
   immediately without waiting for a reply.
5. Watch the recorded release run through completion, even if the local
   install was skipped or blocked by a machine-specific issue. Poll
   `gh run view RUN_ID --json status,conclusion,jobs` every 30 seconds.
   For stable community releases, continue the approval checks above until
   the gate clears. Monitor job results throughout the watch and
   apply **Failure handling** immediately for failed or cancelled jobs.
   If GitHub remains unreachable, report the last known status and run
   link with publication unverified.
6. Before reporting success, verify the expected tag resolves to the reviewed
   SHA and `gh release view TAG --json isDraft,url,assets,body` shows a published
   release with all ten expected installers and SHA256SUMS. Expect exactly
   11 assets for a prerelease with versioned installers. Stable releases use
   the ten permanent names in docs/release.md and require 18 assets including
   `JAB_<version>_aarch64.app.tar.gz`, `JAB_<version>_x86_64.app.tar.gz`,
   four `.sig` files for the two archives and two Windows installers, and `latest.json`. Verify the stable feed
   returns this version and all four platform URLs under the expected tag.
   Verify the public body contains the reviewed changelog, upgrade steps
   and community installation details without an appended PR list.
   Report any discrepancy as blocked. Include the verified release URL in
   the final report.
7. For a published stable release, follow **Verify stable downloads** below.

## Verify stable downloads

- Run this after successful publication and tag, asset and feed verification,
  including when resuming an already published release. Skip drafts and
  prereleases. Never change existing release assets to migrate links.
- In a clean worktree on a new branch from freshly fetched origin/main, run
  `GITHUB_REPOSITORY=mkay1375/jab python3 -B scripts/update_download_links.py "$VERSION"`
  with the verified bare stable version. The script checks GitHub's latest
  release and all ten download redirects and endpoints before editing README.md
  and docs/setup.md. On failure keep the old links, report the published
  release and the blocked documentation step, and retry after resolving the
  discrepancy. Do not redispatch or bump the release to retry documentation.
- If there is no diff, finish without a commit. Otherwise review the ten links,
  CPU labels, installation instructions and historical warnings. Run
  `git diff --check`. Land only these two files through a separate docs PR
  using **Land the exact changes** for review, checks and protected merge.
  Reuse an existing migration PR on retry. Verify both documents on fetched
  main. Keep the release tag pinned to the original release SHA and do not
  dispatch from the docs commit. Report the PR or any pending merge.

## Protected signed releases only

1. Dispatch `gh workflow run desktop.yml --ref main -f mode=signed`. Verify
   the exact reviewed main SHA, workflow_dispatch event and title
   `Desktop packages (signed)`. Require successful checks, all packages,
   protected approvals and both signing jobs. Wait for
   `gh run watch RUN_ID --exit-status` and download the run artifacts into
   separate clean directories. Complete the documented Gatekeeper and staging
   checks before publishing. Never install an ad hoc build for this mode.
2. Verify package versions, architectures, smoke results and per-target checksums.
   Expect two DMGs, two Windows setup EXEs and two each of AppImage, DEB and RPM
   for x64 and ARM64. Select signed DMGs for signed releases. Keep helper binaries,
   reports and comparison builds out of the installer set. Handle signed updater
   archives and signatures separately per architecture per docs/release.md.
   For stable releases use the same ten permanent installer names as the
   community channel before signing updates or generating checksums.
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
   with `--draft --verify-tag --notes-file <file>` and the staged installers
   and SHA256SUMS. Build the notes file from the reviewed changelog followed
   by the signed channel's installation instructions and signing limits.
   Verify the draft body matches that file. Resume a matching draft by
   adding only missing assets. Compare downloaded draft files to the local hashes.
5. Before publishing, including when resuming a draft, require the complete
   expected asset set and matching verification results for the exact commit,
   mode and file hashes. Publish with gh release edit --draft=false. Confirm the
   public tag, URL, release body and asset list. Reuse an already published matching release
   after verification. Leave any separate updater endpoint unchanged unless requested.
   For a published stable release, follow **Verify stable downloads**.

## Build the local community package

Use a clean checkout of the reviewed SHA, Node 24, stable Rust and `npm ci`.
For stable macOS and Windows builds set `JAB_UPDATER_KEY` to the retrieved
public key and `JAB_UPDATER_URL=https://github.com/mkay1375/jab/releases/latest/download/latest.json`
in the build environment. Leave both unset for prereleases and Linux.
Follow the [native prerequisites and commands](../../../docs/release.md#windows-and-linux-packages)
and the matching desktop workflow job. Run only the host's build.

- macOS Apple Silicon — run `rustup target add aarch64-apple-darwin` and
  `scripts/package-desktop.sh aarch64-apple-darwin release`. Require mounted
  DMG inspection and strict bundle signature checks. Record the sole DMG in
  `src-tauri/target/aarch64-apple-darwin/release/bundle/dmg` and its
  `shasum -a 256`. On Intel wait for the matching published DMG instead.
- Windows — in a matching CPU Linux environment (such as WSL), test and
  build `src-tauri/wsl-helper` from the same SHA for `<cpu>-unknown-linux-musl`
  with the locked release build in the guide. Copy its `jab-wsl` to
  `src-tauri/target/wsl/jab-wsl` in the Windows checkout even if WSL profiles
  are disabled. In PowerShell set `$target` to `<cpu>-pc-windows-msvc`, run
  `rustup target add $target` and
  `npx tauri build --ci --target $target --bundles nsis --config src-tauri/tauri.wsl.json -- --locked`.
  Run `python scripts/smoke-packages.py $target` in a disposable Windows
  environment with the same scripts, helper and bundle tree. NSIS runs
  silently and can change the user's installation even with a temporary path.
- Linux — set `target` to `<cpu>-unknown-linux-gnu` and run
  `NO_STRIP=true APPIMAGE_EXTRACT_AND_RUN=1 npx tauri build --ci --target "$target" --bundles deb,rpm,appimage -- --locked`.
  Test all three with
  `xvfb-run -a dbus-run-session -- python3 scripts/smoke-packages.py "$target"`.

Use fresh synthetic smoke environments. On Windows and Linux require a new
`src-tauri/target/verified` directory produced by a successful smoke run.
Record its SHA256SUMS and check the exact local installer against it before
installing (Get-FileHash -Algorithm SHA256 or sha256sum). If local tooling
or isolation is missing, report the local blocker and keep watching CI.

## Upgrade Windows or Linux

- Identify the existing executable, version, architecture and installation
  method. Resolve duplicates or unexpected paths first. Avoid downgrades.
  Quit gracefully and confirm exit. Back up the stopped board and settings
  privately, preserving profiles and chat data. For upgrades secure a verified
  previous installer, package or AppImage for rollback before making changes.
- Windows — check WebView2, run the verified per-user NSIS installer as the
  desktop user and wait for completion. Check the installed `jab.exe` and
  compare the adjacent `jab-wsl` byte for byte with the built helper.
- Linux — retain the installed format. For a fresh install prefer DEB on
  Ubuntu or RPM on compatible Fedora. Use `apt install ./<file>.deb` or
  `dnf install ./<file>.rpm` with normal authorization and check dependency
  resolution before proceeding. For AppImage check FUSE 2, stage an executable
  copy beside the destination (default `~/Applications/JAB.AppImage` for a new
  portable install), back up the old image and rename the new one into place.
- Respect OS security prompts. Launch as the desktop user and verify the
  running executable, CPU and version against the tested package without
  capturing live content. For AppImage trace the mounted executable to the
  installed image. On failure stop the candidate safely, restore the previous
  package or image and verify recovery. Preserve backups and report any
  unresolved recovery or approval. Keep the backup until publication succeeds.

## Upgrade this Mac

- Identify the installed JAB.app by bundle ID com.mkay1375.jab in Applications
  or the user's Applications folder. Resolve multiple copies or an unexpected
  target before replacing anything. Check the installed version and avoid downgrades.
- Use the verified local DMG for community Apple Silicon upgrades (including
  under Rosetta). Recheck its recorded hash. For signed or Intel installs,
  download the matching published DMG and verify its release checksum.
  Mount read-only with hdiutil, stage the
  bundle beside the destination with ditto and verify Info.plist identity and
  version, executable architecture and codesign --verify --deep --strict.
  Respect Gatekeeper and quarantine. Stop on security warnings.
- Quit JAB gracefully and confirm exit. For local builds run
  `scripts/smoke-desktop.sh` on the staged app with a temporary synthetic
  home and no other board running. Relaunch the old app on failure.
  Preserve Application Support, preferences, profiles and chat data. Move the old bundle to a unique backup, then rename the
  staged bundle into place. Detach the disk image even on failure. Launch the
  installed path and verify the running executable and version without capturing
  live board content. If replacement or launch fails, stop the new copy safely
  and restore the old bundle. Report any macOS approval still needed.
## Release report

- Return the PR or commit, intended tag, available release and workflow links, package checks,
  installed path, previous and current versions, launch result and backup location.
  Separate publication success from installation status and identify any blocked step.
