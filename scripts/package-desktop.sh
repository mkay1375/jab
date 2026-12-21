#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
target=${1:?specify a Rust macOS target}
mode=${2:-release}
case "$target" in
  aarch64-apple-darwin|x86_64-apple-darwin) ;;
  *) echo "Unsupported target $target" >&2; exit 2 ;;
esac
bundle=src-tauri/target/$target/release/bundle
mkdir -p src-tauri/target
report=src-tauri/target/sizes-$target.tsv
printf 'target\tprofile\texecutable\tinstalled\tdmg\n' | tee "$report"
build_variant() (
  profile=$1
  shift
  case "$profile" in
    baseline)
      export CARGO_PROFILE_RELEASE_OPT_LEVEL=3 CARGO_PROFILE_RELEASE_LTO=false
      export CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 CARGO_PROFILE_RELEASE_STRIP=none ;;
    s|z)
      export CARGO_PROFILE_RELEASE_OPT_LEVEL=$profile CARGO_PROFILE_RELEASE_LTO=true
      export CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 CARGO_PROFILE_RELEASE_STRIP=true ;;
  esac
  node_modules/.bin/tauri build --ci --target "$target" --bundles app,dmg "$@" -- --locked
  scripts/inspect-desktop.sh "$target" "$profile" "$bundle" | tee -a "$report"
)
case "$mode" in
  comparison)
    for variant in baseline z s; do build_variant "$variant"; done ;;
  release) build_variant release ;;
  signed)
    for key in JAB_UPDATER_URL JAB_UPDATER_KEY TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY APPLE_TEAM_ID APPLE_ID APPLE_PASSWORD; do
      [[ -n "${!key:-}" ]] || { echo "Missing $key" >&2; exit 1; }
    done
    [[ "$JAB_UPDATER_URL" == https://* ]]
    config=$(node -e 'console.log(JSON.stringify({
      bundle: {createUpdaterArtifacts: true, macOS: {signingIdentity: process.env.APPLE_SIGNING_IDENTITY}},
      plugins: {updater: {pubkey: process.env.JAB_UPDATER_KEY, endpoints: [process.env.JAB_UPDATER_URL]}}
    }))')
    build_variant signed --config "$config"
    app="$bundle/macos/JAB.app"
    codesign --verify --strict --deep "$app"
    xcrun stapler validate "$app"
    [[ -s "$app.tar.gz" && -s "$app.tar.gz.sig" ]]
    dmg=("$bundle"/dmg/*.dmg)
    xcrun notarytool submit "${dmg[0]}" --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_PASSWORD" --wait
    xcrun stapler staple "${dmg[0]}"
    xcrun stapler validate "${dmg[0]}"
    scripts/inspect-desktop.sh "$target" stapled "$bundle" | tee -a "$report"
    ;;
  *) echo "Use release, comparison or signed" >&2; exit 2 ;;
esac
