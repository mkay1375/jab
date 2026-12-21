#!/bin/bash
# Print logical bytes, independent of APFS compression and block allocation.
set -euo pipefail
cd "$(dirname "$0")/.."
target=${1:?specify a Rust macOS target}
variant=${2:-release}
bundle=${3:-src-tauri/target/$target/release/bundle}
case "$target" in
  aarch64-apple-darwin) arch=arm64 ;;
  x86_64-apple-darwin) arch=x86_64 ;;
  *) echo "Unsupported target $target" >&2; exit 2 ;;
esac
shopt -s nullglob
images=("$bundle"/dmg/*.dmg)
if [[ ${#images[@]} != 1 ]]; then
  echo "Expected exactly one DMG in $bundle/dmg. Use a clean build directory." >&2
  exit 1
fi
app="$bundle/macos/JAB.app"
exe="$app/Contents/MacOS/$(plutil -extract CFBundleExecutable raw "$app/Contents/Info.plist")"
[[ "$(lipo -archs "$exe")" == "$arch" ]]
[[ "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" == com.mkay1375.jab ]]
[[ "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" == "$(node -p "require('./package.json').version")" ]]
# Verify the delivered bundle too. A linker signature alone leaves resources unsealed.
codesign --verify --deep --strict "$app"
(
  mount=$(mktemp -d)
  trap 'rmdir "$mount"' EXIT
  hdiutil attach -readonly -nobrowse -mountpoint "$mount" "${images[0]}" >&2
  trap 'hdiutil detach "$mount" >&2 && rmdir "$mount"' EXIT
  codesign --verify --deep --strict "$mount/JAB.app"
  cmp "$app/Contents/Info.plist" "$mount/JAB.app/Contents/Info.plist"
  cmp "$exe" "$mount/JAB.app/Contents/MacOS/$(basename "$exe")"
)
if otool -L "$exe" | grep -Ei 'lib(node|v8)|electron|chromium|/opt/homebrew/|/usr/local/'; then
  echo "Unexpected runtime linkage" >&2
  exit 1
fi
# Check source assets before embedding as well as files shipped beside the binary.
python3 - "$target" "$variant" "$app" "$exe" "${images[0]}" <<'PY'
import pathlib, re, sys

target, variant, app, exe, dmg = sys.argv[1:]
app, exe, dmg = map(pathlib.Path, (app, exe, dmg))
for root in (app, pathlib.Path('frontend/dist')):
    if not root.is_dir():
        sys.exit(f'Missing {root}')
    for path in root.rglob('*'):
        name = path.name.lower()
        if (path.is_symlink() or
            re.match(r'^(node(_modules)?|nodejs|electron|chrom(e|ium)|fixtures?|tests?|e2e|server\.js|backend\.js|\.env)(\.|$)', name)
            or name.endswith(('.map', '.mjs', '.cjs', '.ts', '.tsx', '.dsym', '.dylib', '.sqlite'))
            or (root == app and path.is_file() and path != exe and
                (path.stat().st_mode & 0o111 or name.endswith('.js')))):
            sys.exit(f'Unexpected distribution file {path}')
installed = sum(p.stat().st_size for p in app.rglob('*') if p.is_file())
print(target, variant, exe.stat().st_size, installed, dmg.stat().st_size, sep='\t')
PY
