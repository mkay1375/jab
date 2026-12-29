"""Switch the download table only after GitHub serves the new stable installers."""
import os
import re
import subprocess
import sys
from pathlib import Path

from publish_release import api, installers, public_installer


def update_links(version, root=Path(".")):
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError("Expected a stable version")
    repository = os.environ["GITHUB_REPOSITORY"]
    latest = api("releases/latest")
    if latest["draft"] or latest["prerelease"] or latest["tag_name"] != f"v{version}":
        raise ValueError("Expected the published latest stable release")
    names = {public_installer(name, version) for _, files in installers(version) for name in files}
    uploaded = {a["name"] for a in latest["assets"] if a["state"] == "uploaded" and a["size"] > 0}
    if not names <= uploaded:
        raise ValueError(f"Missing stable installers: {sorted(names - uploaded)}")

    releases = f"https://github.com/{repository}/releases"
    base = f"{releases}/latest/download/"
    for name in sorted(names):
        head = ["curl", "-fsSI", "--max-time", "60", "-o", os.devnull]
        target = subprocess.check_output(head + ["-w", "%{redirect_url}", base + name], text=True)
        if target != f"{releases}/download/v{version}/{name}":
            raise ValueError(f"Latest link does not point to v{version} for {name}")
        subprocess.run(head + ["-L", target], check=True)

    def link(label, name):
        if name not in names:
            raise ValueError(f"Unknown installer: {name}")
        return f"[{label}]({base}{name})"

    arm = link("Apple Silicon", "JAB_aarch64.dmg")
    intel = link("Intel", "JAB_x86_64.dmg")
    rows = {
        "macOS": f"{arm} · {intel}",
        "Windows": link("x64", "JAB_x64-setup.exe") + " · " + link("ARM64", "JAB_arm64-setup.exe"),
        "Linux": "<br>".join(
            f"{fmt} " + " · ".join([link("x64", x64), link("ARM64", arm64)])
            for fmt, x64, arm64 in (
                ("AppImage", "JAB_amd64.AppImage", "JAB_aarch64.AppImage"),
                ("DEB", "JAB_amd64.deb", "JAB_arm64.deb"),
                ("RPM", "JAB_x86_64.rpm", "JAB_aarch64.rpm"),
            )
        ),
    }
    readme = root / "README.md"
    setup = root / "docs/setup.md"
    table = readme.read_text()
    for platform, links in rows.items():
        table, count = re.subn(rf"^(\| {platform}[^|\n]*\| )[^|\n]+(?= \|)", rf"\g<1>{links}", table, flags=re.M)
        if count != 1:
            raise ValueError(f"Check the {platform} download row")
    guide, count = re.subn(r"^Download JAB .*?(?= Requires macOS )",
                           f"Download JAB for {arm} or {intel}.", setup.read_text(), flags=re.M)
    if count != 1:
        raise ValueError("Check the macOS download paragraph")
    for path, text in ((readme, table), (setup, guide)):
        if path.read_text() != text:
            path.write_text(text)


if __name__ == "__main__":
    update_links(sys.argv[1])
