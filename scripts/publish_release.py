"""Publish the community packages verified by this Desktop run."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile


def installers(version):
    for cpu, windows, deb, image in (
        ("aarch64", "arm64", "arm64", "aarch64"),
        ("x86_64", "x64", "amd64", "amd64"),
    ):
        prefix = f"JAB_{version}_"
        yield f"{cpu}-apple-darwin", {f"{prefix}{cpu}.dmg"}
        yield f"{cpu}-pc-windows-msvc", {f"{prefix}{windows}-setup.exe"}
        yield f"{cpu}-unknown-linux-gnu", {
            f"{prefix}{deb}.deb", f"{prefix}{image}.AppImage", f"JAB-{version}-1.{cpu}.rpm",
        }


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def update_assets(version):
    for cpu, windows in (("aarch64", "arm64"), ("x86_64", "x64")):
        yield f"darwin-{cpu}", f"JAB_{version}_{cpu}.app.tar.gz"
        yield f"windows-{cpu}", f"JAB_{version}_{windows}-setup.exe"


def stage_updates(folder, output, version):
    key = os.environ["JAB_UPDATER_KEY"]
    repository = os.environ["GITHUB_REPOSITORY"]
    platforms = {}
    hashes = {}
    with tempfile.TemporaryDirectory() as work:
        pub = Path(work) / "key.pub"
        pub.write_bytes(base64.b64decode(key, validate=True))
        sig = Path(work) / "archive.minisig"
        for platform, name in update_assets(version):
            if (folder / f"{name}.pub").read_text() != key:
                raise ValueError(f"Updater key changed after packaging {name}")
            # Verify Windows signatures against the installer already staged from its manifest.
            if platform.startswith("darwin-"):
                shutil.copyfile(folder / name, output / name)
                hashes[name] = digest(output / name)
            shutil.copyfile(folder / f"{name}.sig", output / f"{name}.sig")
            hashes[f"{name}.sig"] = digest(output / f"{name}.sig")

            # Tauri wraps both the minisign key and detached signature in base64.
            signature = (output / f"{name}.sig").read_text().strip()
            sig.write_bytes(base64.b64decode(signature, validate=True))
            comment = subprocess.check_output([
                "minisign", "-V", "-Q", "-p", pub, "-x", sig, "-m", output / name,
            ], text=True).strip()
            if not comment.endswith(f"\tfile:{name}\tversion:{version}"):
                raise ValueError(f"Incorrect signed filename or version for {name}")
            platforms[platform] = {
                "url": f"https://github.com/{repository}/releases/download/v{version}/{name}",
                "signature": signature,
            }
    feed = output / "latest.json"
    feed.write_text(json.dumps({"version": version, "platforms": platforms}, indent=2) + "\n")
    hashes[feed.name] = digest(feed)
    return hashes


def stage(root, output, version):
    hashes = {}
    for target, expected in installers(version):
        manifest, = (root / f"unsigned-{target}").rglob("SHA256SUMS")
        for line in manifest.read_text().splitlines():
            checksum, raw = line.split("  ", 1)
            name = raw.removeprefix("./")
            # Tauri labels Intel DMGs x64. Keep the published download URL stable.
            public = name.replace("_x64.dmg", "_x86_64.dmg")
            if public not in expected:
                raise ValueError(f"Unexpected installer for {target}: {name}")
            expected.remove(public)
            source = manifest.parent / name
            if not source.stat().st_size or digest(source) != checksum:
                raise ValueError(f"Invalid installer: {name}")
            shutil.copyfile(source, output / public)
            hashes[public] = checksum
        if expected:
            raise ValueError(f"Missing installers: {sorted(expected)}")
    if "-" not in version:
        hashes.update(stage_updates(root / "updates", output, version))
    sums = output / "SHA256SUMS"
    sums.write_text("".join(f"{hashes[name]}  {name}\n" for name in sorted(hashes)))
    hashes[sums.name] = digest(sums)
    return hashes


def api(endpoint, method="GET", **fields):
    command = ["gh", "api", f"repos/{os.environ['GITHUB_REPOSITORY']}/{endpoint}", "-X", method]
    if fields:
        command.extend(["--input", "-"])
    return json.loads(subprocess.check_output(command, input=json.dumps(fields).encode() if fields else None))


def check_assets(release, hashes):
    missing = set(hashes)
    for asset in release["assets"]:
        name = asset["name"]
        if (name not in missing or asset["state"] != "uploaded"
                or asset.get("digest") != "sha256:" + hashes[name]):
            raise ValueError(f"Unexpected or mismatched release asset: {name}")
        missing.remove(name)
    return missing


def publish(output, hashes, version, sha):
    tag = f"v{version}"
    prerelease = "-" in version
    marker = f"<!-- JAB community {sha} -->"
    notes = (f"{marker}\nCommunity build. macOS uses ad hoc signing without notarization. "
             "Windows installers lack Authenticode signatures. Linux packages are unsigned.\n\n"
             "Quit JAB before upgrading. Choose the installer for your CPU and verify SHA256SUMS. "
             f"See [setup and upgrade instructions](https://github.com/{os.environ['GITHUB_REPOSITORY']}/blob/{sha}/docs/setup.md).")
    pages = subprocess.check_output([
        "gh", "api", "--paginate", "--slurp", f"repos/{os.environ['GITHUB_REPOSITORY']}/releases",
    ])
    matches = [r for page in json.loads(pages) for r in page if r["tag_name"] == tag]
    if matches:
        release, = matches
        if not release["draft"] or marker not in (release["body"] or "") or release["prerelease"] != prerelease:
            raise ValueError(f"Release already exists or draft does not match: {tag}")
        check_assets(release, hashes)

    ref = f"refs/tags/{tag}"
    refs = api(f"git/matching-refs/tags/{tag}")
    if not any(item["ref"] == ref for item in refs):
        api("git/refs", "POST", ref=ref, sha=sha)

    def verify_tag():
        if api(f"git/ref/tags/{tag}")["object"]["sha"] != sha:
            raise ValueError(f"Conflicting tag: {tag}")

    verify_tag()
    if not matches:
        release = api("releases", "POST", tag_name=tag, target_commitish=sha, draft=True,
                      prerelease=prerelease, name=f"JAB {version}", body=notes, generate_release_notes=True)
    endpoint = f"releases/{release['id']}"
    missing = check_assets(release, hashes)
    if missing:
        subprocess.run(["gh", "release", "upload", tag, "--repo", os.environ["GITHUB_REPOSITORY"],
                        *(str(output / name) for name in sorted(missing))], check=True)

    draft = api(endpoint)
    if (not draft["draft"] or draft["tag_name"] != tag or marker not in (draft["body"] or "")
            or draft["prerelease"] != prerelease or check_assets(draft, hashes)):
        raise ValueError("Incomplete or changed release draft")
    verify_tag()
    result = api(endpoint, "PATCH", draft=False)
    if result["draft"] or result["tag_name"] != tag or check_assets(result, hashes):
        raise ValueError("Check published release immediately")
    print(result["html_url"])


if __name__ == "__main__":
    version = json.loads(Path("package.json").read_text())["version"]
    if not re.fullmatch(r"\d+\.\d+\.\d+(-rc\.\d+)?", version):
        raise ValueError(f"Invalid release version: {version}")
    with tempfile.TemporaryDirectory() as directory:
        output = Path(directory)
        hashes = stage(Path(sys.argv[1]), output, version)
        publish(output, hashes, version, os.environ["GITHUB_SHA"])
