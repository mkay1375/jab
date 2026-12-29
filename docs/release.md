# Packaging JAB

The macOS bundle identifier is `com.mkay1375.jab`. Keep it stable across upgrades. Both builds require macOS 13 or later. Use a clean macOS build machine with Apple developer tools, Node 24, npm and stable Rust via rustup.

## Versioning

Choose a version during release preparation. Leave versions unchanged in routine feature, fix and documentation PRs.

1. Honor an explicit version request subject to collision checks. After a failed release, resume the original commit and version if main and the intended scope are unchanged or the user explicitly requests that commit. An installation failure alone never requires a bump.
2. Unless the user pinned the original commit, include newer main changes and any intended additional work in a fresh candidate. For every new candidate, review all changes since the latest published stable tag. Use the largest applicable bump in the table below. Documentation alone needs no app release.
3. Check remote tags and GitHub releases, including drafts, for collisions before editing. Reuse a prepared unpublished version if it satisfies the combined bump and is free for this commit. If a tag, draft, published release or active publication reserves it for another commit, or the bump is insufficient, choose the next available version satisfying the table. Stop to resolve a conflict with an explicit version request. Resume a matching draft only for the same release commit. Never move a published tag or replace published artifacts. Ship corrections under a new version.

| Change | Example starting from `0.2.6` |
| --- | --- |
| Patch for bug fixes, packaging repairs or visual polish that preserves the workflow | `0.2.7` |
| Minor for a new capability such as merging tags, a substantial workflow change or a breaking change before 1.0 | `0.3.0` |
| First stable release when maintainers explicitly declare JAB stable | `1.0.0` |

For breaking changes, describe the impact and upgrade steps in the release notes. After 1.0, bump the major version for incompatible changes, minor for compatible features and patch for compatible fixes.

For a release candidate, append `-rc.1` to the intended version. Advance from `0.3.0-rc.1` to `0.3.0-rc.2` for another candidate or to `0.3.0` for the final release.

### Keep release files in sync

Use the bare version in files and prefix the Git tag with `v` (for example, `0.3.0` and `v0.3.0`). Verify these together before committing the bump.

- Match `package.json`, both the top-level and root package versions in `package-lock.json`, and `src-tauri/tauri.conf.json`.
- In `src-tauri/` and `src-tauri/wsl-helper/`, match each `Cargo.toml` package version to its own `Cargo.lock` entry (`jab` and `jab-wsl`, respectively).
- Keep existing downloads working during preparation. Leave the links in `README.md` and `docs/setup.md` unchanged until [stable downloads](#stable-downloads) pass verification after publication. Preserve historical warnings.

## Writing release notes

Write the public changelog in `docs/releases/<version>.md` and commit it with the version change. Use the exact version from `package.json` without a `v`, including any `-rc.1` suffix. See [0.13.0](releases/0.13.0.md) for an example. If the candidate changes, update the notes even when the version stays the same.

Read the full diff since the last published stable tag. Write for someone using JAB. Explain what changed, who can use it and where to find it. Use the labels shown in the app. Combine related work into one bullet per outcome. Leave out PR titles, numbers, contributor credits, version bumps, internal tooling and tests. Describe fixes in terms of the problem users experienced. Include performance numbers only when supported by measurements.

- Start with `## Upgrade notes` when people need to take action. Identify affected platforms, breaking changes and steps to keep existing data or settings.
- Include at least one of `## New`, `## Improved` or `## Fixed`. Omit empty sections. Put each item on a single line starting with `- `. Inline Markdown is welcome.
- Run `python3 -B scripts/publish_release.py --check-notes` from the repository root and read the preview before dispatch. The check catches missing files, malformed sections, placeholders and common PR references. Review the wording against the actual changes.

Community publication adds installation instructions, a setup link and signing limitations after the changelog. For protected signed releases, use the same changelog and append the verified installation and signing details for that channel. Compare the draft and published text with the reviewed notes. Stop on any mismatch.

## Local checks and size reports

```sh
rustup component add rustfmt clippy
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm ci
npm run build
npm run format:check
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked
npm test
npx playwright install chromium
npm run test:e2e
for target in aarch64-apple-darwin x86_64-apple-darwin
do
  cargo tree --manifest-path src-tauri/Cargo.toml --target "$target" --locked --duplicates
  scripts/package-desktop.sh "$target" comparison
done
```

Inspect the tree for multiple async runtimes or TLS implementations. For a single build use `scripts/package-desktop.sh aarch64-apple-darwin release`. The underlying command is `npx tauri build --ci --target aarch64-apple-darwin --bundles app,dmg -- --locked`. Use Cargo's default target directory. The inspector requires one DMG in the target's bundle directory, checks architecture and identity, rejects extra executables, backend scripts and development assets, and inspects native linkage.

Each run replaces `src-tauri/target/sizes-<target>.tsv`. Preserve this file before another run. Columns record exact logical file bytes for the executable, all regular files inside the installed .app including that executable, and the compressed DMG. Comparison builds overwrite one another. Baseline uses release optimization 3, no explicit LTO, 16 codegen units and no stripping. The z and s builds each enable full LTO, one codegen unit and stripping. Compare profiles using the same compiler and signing mode. Before selecting a smaller build, repeat the launch and recovery tests with it. A cross-build alone provides no launch evidence.

## macOS bundle signatures

Community builds use the Tauri signing identity `-` to ad hoc sign the complete app before creating the DMG. The protected build overrides it with the configured Developer ID identity. The inspector runs `codesign --verify --deep --strict` on both the build output and the app mounted read-only from the DMG. It compares their executables and property lists. A successful launch alone cannot establish bundle integrity. The workflow retains the `unsigned-` artifact prefix for community packages.

## Smoke test

On a disposable Mac account with no real chats, credentials or other running board, disconnect networking, mount the matching DMG and drag the app into Applications. Run the following from the checkout on the test machine.

```sh
scripts/smoke-desktop.sh '/Applications/JAB.app'
```

The harness starts the binary in a temporary home with an empty PATH, synthetic profile and isolated data. It starts without an existing data directory, checks WebView preference IPC, a second launch and a live synthetic title update, samples for backend children and TCP listeners, and terminates its own process. This does not disable networking or exercise the WebView controls.

Also test on a clean Mac without build tools. Open the installed app from Finder, verify a new board opens without a setup prompt, close and reopen from the tray, launch twice and quit. Check both profiles, notes, lane changes and settings after restart. Verify the active database has no Todo table and existing chat tasks remain intact. Confirm notifications are off by default, opt in from Board settings and verify that alerts omit private details. Verify no orphan process after quit. Record architecture, OS, bytes, effective profile, which packages launched and failures. Label community packages with their signing limitations. Keep comparison artifacts internal.

## Homebrew distribution

A [third-party Homebrew tap](https://docs.brew.sh/Taps) can distribute the app as a cask. Publish the two verified DMGs first. Pin the version and SHA-256 for each architecture in the cask and install the enclosed JAB.app. Update the cask with each release. Test upgrades with the app closed and keep its Application Support directory intact.

Homebrew handles installation and upgrades. [Gatekeeper](https://support.apple.com/en-us/102445) still checks downloaded apps. For official signed releases, use [Developer ID signing and notarization](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/) before publishing the DMGs. This repository does not currently publish a tap.

## Signing and updates

The [GitHub Actions workflow](../.github/workflows/desktop.yml) uses read-only repository permissions except for the community publication job. Pull requests and pushes to `main` skip CI when every changed file is under `docs/` (including screenshots), ends in `.md`, or is the root `LICENSE` file.

For other changes, Linux runs type checking, formatting and unit tests alongside eight Playwright jobs. Each browser job runs one worker against its own synthetic board. To reproduce a shard locally, run `npm run test:e2e -- --fully-parallel --workers=1 --shard=1/8` with the matching shard number.

Two Ubuntu jobs run Rust formatting and Clippy in parallel with the native tests. Tests run serially under Xvfb and D-Bus. Linux also exercises the macOS link and process parsers, directory identities and Unix handoff protocol with synthetic fixtures. Each builds the frontend assets for Tauri while restoring its own Rust dependency cache from `main` or an earlier run of the same in-repository pull request. The required `check` waits for every frontend, browser and native job to pass.

Manual runs also build the WSL helper and package and smoke-test Linux and Windows. Only manual `release` and `signed` runs on `main` use Mac runners, after `check` passes. The Apple Silicon package job runs Clippy and the native suite, including Apple signature verification. Both Mac architectures run package smoke tests. Only `release` publishes a community release. Signing still requires separate approval.

The `comparison` dispatch builds Linux and Windows only. For macOS size comparisons, run `scripts/package-desktop.sh "$target" comparison` locally as shown above.

The release-jab skill fast-forwards local `main` before preparation and after landing the release when safe. It preserves dirty or divergent checkouts and uses the fetched release instructions. It dispatches `gh workflow run desktop.yml --ref main -f mode=release -f expected_sha="$SHA"` with the reviewed main commit. It detects the desktop OS and native CPU and starts a separate local build from that commit on Apple Silicon, Windows or Linux. After inspection and synthetic smoke tests it installs the local DMG, per-user NSIS installer or matching Linux package. Intel Macs use the published DMG. Once the installed app launches and passes verification, Codex sends an interactive notification and continues watching the same GitHub run without waiting for a reply. It verifies the published tag and assets before reporting success. Local installation can precede a CI failure. Keep the backup until publication succeeds. The local package can differ byte-for-byte from CI and is never uploaded.

### Stable downloads

GitHub resolves `https://github.com/mkay1375/jab/releases/latest/download/<filename>` to the latest stable release. Publish one installer per target with these case-sensitive names.

| Package | x64 | ARM64 |
| --- | --- | --- |
| macOS | `JAB_x86_64.dmg` | `JAB_aarch64.dmg` |
| Windows | `JAB_x64-setup.exe` | `JAB_arm64-setup.exe` |
| Linux AppImage | `JAB_amd64.AppImage` | `JAB_aarch64.AppImage` |
| Linux DEB | `JAB_amd64.deb` | `JAB_arm64.deb` |
| Linux RPM | `JAB_x86_64.rpm` | `JAB_aarch64.rpm` |

Build artifacts and their smoke-test manifests retain the version. The publisher checks the exact versioned inputs and writes `SHA256SUMS` using the final public names. Windows updater signing uses a copy with the public filename. The signature still binds the app version. The macOS updater archives retain their versions. All four updater URLs stay pinned to the release tag. Prereleases keep versioned installer names.

Once the stable release is public and verified, run the following from a fresh branch off main with `VERSION` set to the published version without `v`.

```sh
GITHUB_REPOSITORY=mkay1375/jab python3 -B scripts/update_download_links.py "$VERSION"
git diff --check
```

The command checks all ten latest links before switching the README download table and setup guide. Review and merge the one-time documentation PR separately from the release. Repeat the check on later stable releases. Unchanged links produce no diff. A failed link check can be retried without publishing again.

### Stable community updates on macOS and Windows

GitHub Releases hosts the [stable feed](https://github.com/mkay1375/jab/releases/latest/download/latest.json). Tauri signing authenticates each update package and its version. The app still uses ad hoc macOS signing. No paid Apple Developer account is required. Review [upgrade instructions](setup.md#updating-jab) before dispatch.

Before the first updater-enabled release, configure the [Tauri updater](https://v2.tauri.app/plugin/updater/) once.

1. Protect the GitHub environment `desktop-release` with required reviewers and restrict deployments to protected `main`. Review workflow and dependency changes before approving a run.
2. On a trusted offline machine with the locked CLI installed, run `npx --no-install tauri signer generate -w /secure/path/jab.key` outside the repository's tracked files. Choose a strong password. Back up the key and password securely. Losing the private key prevents updates to existing installations. Replacing the pair without a migration would require a manual reinstall.
3. Set the **repository variable** `JAB_UPDATER_KEY` to the single base64 line from `jab.key.pub`. Store the contents of `jab.key` and the password as **environment secrets** `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` in `desktop-release`. Never commit either secret or pass them to community package builds.
4. For a local stable install, set `JAB_UPDATER_KEY` from the same repository variable and `JAB_UPDATER_URL=https://github.com/mkay1375/jab/releases/latest/download/latest.json` when running the package script. Without those values, the menu opens GitHub Releases for manual upgrades.

To test publication locally, install Minisign, run `npm ci`, then run `python3 -B scripts/test_publish_release.py` with Python 3.11 or newer.

In stable `release` runs, the macOS and Windows jobs embed the public key and GitHub URL. The macOS jobs archive the inspected app. Windows uses the same per-user NSIS installer that passed the smoke test. After checks and packaging pass, the release-jab skill approves the protected `sign-updates` deployment for the reviewed stable release SHA when GitHub allows the current account to approve. Otherwise an eligible reviewer must approve it. It signs each archive and Windows installer with `tauri signer sign --app-version`. The publish job checks the supplied SHA and target manifests, verifies the signatures and signed versions, and generates `latest.json` with separate `darwin-aarch64`, `darwin-x86_64`, `windows-aarch64` and `windows-x86_64` download URLs. It stages 18 assets covering ten installers, two architecture-specific `.app.tar.gz` archives, four `.sig` files, `latest.json` and `SHA256SUMS`. Release candidates skip updater signing and publish only the ten installers and checksums as a prerelease, leaving the stable feed unchanged.

Only the publish job has contents write access. It creates a lightweight tag at the run commit, uses the reviewed changelog, checks the draft body and GitHub asset digests, then publishes. Verify the stable feed returns the released version and points to both macOS archives and both Windows installers under that tag.

Rerun failed jobs on the original run only when retrying the same commit and version. The job can fill missing assets in its own matching draft. A different tag commit, unexpected asset, changed digest or published release stops publication. Investigate collisions before retrying. Never move a tag or overwrite published files.

### Optional Apple signing and notarization

The separate `signed` mode uses the protected environment above and requires [Apple Developer ID signing](https://v2.tauri.app/distribute/sign/macos/).

1. Store the base64-encoded Developer ID Application certificate and private key export (.p12) in `APPLE_CERTIFICATE`. Use separate environment secrets `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_TEAM_ID`, `APPLE_ID` and `APPLE_PASSWORD` (Apple app-specific password).
2. Configure the Tauri signing credentials above and set `JAB_UPDATER_URL` in the environment to a separate HTTPS endpoint for notarized builds. Keep this channel separate from the ad hoc community feed.
3. After versioning and reviewing main, manually dispatch Desktop with mode signed. Both community targets must pass before the environment approval. Each protected job signs, notarizes and checks the app, requests a notarization ticket for the DMG and staples it. Download the signed DMG, .app.tar.gz, .sig and byte report for each target. Signed runs leave publication and the update endpoint to the operator.
4. Before separate publication, verify both downloads with Gatekeeper on clean Macs. Test a staging feed with disposable keys, an increased version and the matching target entries `darwin-aarch64` and `darwin-x86_64`. Pair an archive with a signature from a different build and verify rejection and unchanged installed version after relaunch. Test the correct pair next. Keep architecture-specific URLs separate even if archive names match. Never distribute signing secrets with the app.

## Initial release measurements

Measured on macOS 27.2.1 (Apple Silicon) with Rust 1.100.1. Values are bytes for local development builds without Developer ID signing or notarization. The installed column totals regular files in the application bundle. The comparison builds ran during development, before the final IPC changes. The first Apple Silicon baseline exposed an unconfigured updater startup failure. Use the final rows for future comparisons.

| Target | Release profile | Executable | Installed app | DMG |
| --- | --- | ---: | ---: | ---: |
| Apple Silicon | Baseline | 21,310,688 | 21,348,673 | 6,215,808 |
| Apple Silicon | s | 9,718,000 | 9,755,985 | 3,924,262 |
| Apple Silicon | z | 7,638,976 | 7,676,961 | 3,555,684 |
| Intel | Baseline | 21,656,160 | 21,694,145 | 6,388,521 |
| Intel | s | 10,095,632 | 10,133,617 | 4,148,376 |
| Intel | z | 8,909,568 | 8,947,553 | 3,660,847 |
| Apple Silicon | Final z | 7,774,256 | 7,812,241 | 3,640,949 |
| Intel | Final z | 9,036,896 | 9,074,881 | 3,728,683 |

Both comparisons favored z with full LTO, one codegen unit and symbol stripping. The normal dependency trees for both targets use Tokio 1.54.2 and native-tls 0.2.18. No second async runtime or second TLS implementation appeared. The app inspector checked Mach-O architecture, linkage and bundle contents. The system WebView runs the bundled React interface.

## Verification scope

- Ran the Apple Silicon app natively and the Intel app through Rosetta. The isolated package harness checked two homes with the same thread ID, recovery from an invalid profile database, SQLite persistence, WebView preference initialization, a live title change, another launch, termination and restart. It sampled TCP listeners and backend children.
- Launched the Apple Silicon package again with outbound TCP and UDP blocked, an empty tool PATH and no execution from Homebrew, Xcode or Command Line Tools. Both synthetic tasks and the WebView preference marker were present. Tray interaction was not verified because the UI automation session expired.
- Rust tests exercised import and rollback, profile-specific links, Terminal arguments, duplicate session ownership, auto-resolution, conversation history and PR evidence. A loopback updater test accepted signed test data and rejected modified bytes.
- Browser checks covered both synthetic web requests and an injected desktop bridge. They exercised search, drag and undo, settings, note editing, history, task composition and retry confirmation.
- No physical Intel Mac, clean OS without developer tools installed, live ChatGPT session, Apple Events authorization, live GitHub changes, login registration, notification delivery, signing, notarization or production update was tested. Privileged actions used synthetic data. The local packages are development builds.

## Windows and Linux packages

Desktop runs separate x64 and ARM64 jobs for each OS. The community macOS jobs use Apple Silicon and Intel runners. Windows jobs use Windows Server 2025 and Windows 11 ARM. Linux jobs use Ubuntu 22.04 on each architecture. Use the same CPU for development builds, especially for [AppImage](https://v2.tauri.app/distribute/appimage/). The platform config files keep the identifier and embedded frontend shared across targets.

- Windows 11 requires the Evergreen WebView2 Runtime. Install it before offline setup. The per-user NSIS installer can bootstrap it online if missing. Install the matching CPU package with JAB closed. Keep the bundled Linux executable beside the app, even when WSL is disabled.
- Linux targets Ubuntu 22.04 or newer with GTK 3 and WebKitGTK 4.1. Use the DEB on Ubuntu, or mark the AppImage executable and run it with FUSE 2 available. The RPM targets compatible Fedora systems with WebKitGTK 4.1 and glibc 2.35 or newer. Validate dependency resolution on the target distribution before release. The CI extraction test alone does not establish Fedora or Debian support.
- Download the matching unsigned artifact from the Desktop run. Verify the checksums in the package directory with `sha256sum -c SHA256SUMS`, `shasum -a 256 -c SHA256SUMS` on macOS or compare `Get-FileHash -Algorithm SHA256 .\<installer>.exe` with SHA256SUMS on Windows. Checksums distributed alongside downloads detect corruption. Verify the workflow, repository and commit separately.
- Tauri update signatures are separate from OS code signing. Official signed distribution requires Authenticode signing and timestamping Windows binaries and installer, signing Linux packages or repository metadata, and publishing authenticated checksums for the final bytes. The signed dispatch only signs macOS. For manual Windows upgrades, quit and rerun the installer. Linux has no update feed. Upgrade with the package manager or replace the AppImage. Keep the same application data directory. Back up the stopped board before testing upgrades.

### Reproduce packaging

Use Node 24, stable Rust and the target's native toolchain. Run `npm ci` in the checkout. For Linux install the apt dependencies from the workflow and run the following on each CPU.

```sh
target="$(uname -m)-unknown-linux-gnu"
NO_STRIP=true APPIMAGE_EXTRACT_AND_RUN=1 npx tauri build --ci --target "$target" --bundles deb,rpm,appimage -- --locked
xvfb-run -a dbus-run-session -- python3 scripts/smoke-packages.py "$target"
```

For Windows build the WSL resource on Linux from the exact same commit. Install musl-tools, then run the following.

```sh
target="$(uname -m)-unknown-linux-musl"
rustup target add "$target"
cd src-tauri/wsl-helper
cargo test --locked --target "$target"
cargo build --release --locked --target "$target"
```

Transfer `target/<target>/release/jab-wsl` from that crate to `src-tauri/target/wsl/jab-wsl` in the Windows checkout. Use Visual Studio C++ build tools, the Windows SDK, Python 3.10+ and PowerShell. Select `aarch64-pc-windows-msvc` for ARM64.

```powershell
$target = 'x86_64-pc-windows-msvc'
rustup target add $target
npx tauri build --ci --target $target --bundles nsis --config src-tauri/tauri.wsl.json -- --locked
python scripts/smoke-packages.py $target
```

### Verification and release record

Use a fresh disposable runner for each package job. For Windows updater tests, build two successive versions with a disposable key and an isolated HTTPS feed. On x64 and ARM64, verify a mismatched signature leaves the old version running. Then use the correct signature, confirm the matching installer runs and JAB relaunches with the new version, board, settings and matching WSL helper. Check both prompted and opt-in automatic installation.

The Windows smoke test installs NSIS silently and checks the installed helper bytes. Linux extracts each DEB, RPM and AppImage into its own temporary directory and starts the packaged executable or AppRun under Xvfb and D-Bus. Both check CPU headers, WebView preference initialization, empty startup, second launch, a synthetic Unicode profile, running-to-completed activity and stable identity after process termination and restart. The WSL tests run in Linux. Windows CI does not provision or launch a WSL distro.

Save the new `src-tauri/target/verified/sizes.tsv` and SHA256SUMS with each build. Compare each row against the preceding build for the same target and packaging format. Report changes to executable, installed regular files and compressed bytes. The first Windows and Linux builds establish baselines. Windows includes one additional static Rust helper. AppImages include shared libraries omitted from distro packages. Investigate unexpected growth by comparing extracted file lists and the Cargo dependency tree. Use a clean output directory for each verification run.

Before distributing, record OS, CPU, commit and results on each target. On Windows and Linux install through the normal native UI or package manager, verify empty onboarding, add synthetic profiles with spaces and Unicode paths, open the expected terminal, disconnect optional services, change notes and settings, close, relaunch, quit, upgrade and verify the same tasks and preferences. Exercise tray availability and notification denial. On Windows test native and two opt-in WSL distros sharing a synthetic thread ID. Check separate tasks, independent folder targeting, a stopped distro, a missing or incompatible helper and recovery after restoring the matching package. Check that no real user credentials or chats are present on test machines.
