"""Exercise unsigned packages on a disposable native CI runner only."""

from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import time


def wait_for(app, path, status):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        time.sleep(0.5)
        if app.poll() is not None:
            raise RuntimeError(f"JAB exited with {app.returncode}")
        if not path.exists():
            continue
        with closing(sqlite3.connect(path)) as db:
            ready = db.execute(
                "SELECT value FROM browser_preferences_meta WHERE key='legacy-imported'"
            ).fetchone()
            tasks = db.execute("SELECT id, payload FROM tasks").fetchall()
        if ready != ("1",):
            continue
        if status is None and not tasks:
            return
        if len(tasks) == 1 and json.loads(tasks[0][1])["codexStatus"] == status:
            return tasks[0][0]
    raise RuntimeError(f"Timed out waiting for WebView and task status {status!r}")


def smoke(exe, root):
    profile = root / "Codex Zoë"
    data = root / "data"
    profile.mkdir()
    data.mkdir()
    env = {k: v for k, v in os.environ.items() if not k.startswith(("JAB_", "CODEX_", "GH_"))}
    env.update(HOME=str(root), JAB_DATA_DIR=str(data), JAB_CODEX_HOME=str(profile),
               GH_CONFIG_DIR=str(root / "gh"), WEBKIT_DISABLE_DMABUF_RENDERER="1")
    board = data / "board.sqlite"
    rollout = profile / "example.jsonl"

    def record(kind):
        with rollout.open("a", encoding="utf-8") as stream:
            print(json.dumps({"type": "event_msg", "payload": {"type": kind}}), file=stream)

    for attempt in range(2):
        app = subprocess.Popen([exe], env=env, cwd=root)
        try:
            if attempt == 0:
                wait_for(app, board, None)
                subprocess.run([exe], env=env, cwd=root, timeout=15, check=True)
                record("task_started")
                now = int(time.time())
                with closing(sqlite3.connect(profile / "state_1.sqlite")) as db:
                    db.execute("CREATE TABLE threads(id,created_at,updated_at,source,archived,thread_source,name,rollout_path)")
                    db.execute("INSERT INTO threads VALUES ('demo',?,?,'cli',0,'user','Demo',?)",
                               (now, now, str(rollout)))
                    db.commit()
                saved = wait_for(app, board, "Last recorded turn is in progress")
                record("task_complete")
            if wait_for(app, board, "Last turn completed") != saved:
                raise RuntimeError("Task identity changed")
        finally:
            if app.poll() is None:
                app.terminate()
                app.wait(timeout=15)


def unpack(package, root):
    if package.suffix == ".exe":
        # NSIS requires /D last and unquoted. Use a path without spaces.
        install = root / "JAB"
        subprocess.run(f'"{package}" /S /D={install}', check=True, timeout=180)
        if (install / "jab-wsl").read_bytes() != Path("src-tauri/target/wsl/jab-wsl").read_bytes():
            raise RuntimeError("Wrong WSL helper")
        return install / "jab.exe", install
    if package.suffix == ".AppImage":
        subprocess.run([package, "--appimage-extract"], cwd=root, check=True, stdout=subprocess.DEVNULL)
        install = root / "squashfs-root"
        return install / "AppRun", install
    if package.suffix == ".deb":
        subprocess.run(["dpkg-deb", "-x", package, root], check=True)
    else:
        subprocess.run(["bsdtar", "-xf", package, "-C", root], check=True)
    return root / "usr/bin/jab", root


def check_cpu(binary, arm):
    with binary.open("rb") as stream:
        header = stream.read(64)
        if header.startswith(b"MZ"):
            stream.seek(int.from_bytes(header[60:64], "little") + 4)
            actual = stream.read(2)
            expected = 0xAA64 if arm else 0x8664
        elif header.startswith(b"\x7fELF\x02"):
            actual = header[18:20]
            expected = 183 if arm else 62
        else:
            raise RuntimeError(f"Unknown executable format for {binary}")
        if int.from_bytes(actual, "little") != expected:
            raise RuntimeError(f"Wrong architecture for {binary}")


def verify(target):
    bundle = Path("src-tauri/target").resolve() / target / "release/bundle"
    output = Path("src-tauri/target/verified")
    output.mkdir(exist_ok=False)
    report = ["package\texecutable\tinstalled\tcompressed"]
    checksums = []
    for pattern in (["nsis/*.exe"] if os.name == "nt" else ["deb/*.deb", "rpm/*.rpm", "appimage/*.AppImage"]):
        package, = bundle.glob(pattern)
        print(f"Checking {package.name}", flush=True)
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            root = Path(tmp)
            launcher, install = unpack(package, root)
            binary = launcher if os.name == "nt" else install / "usr/bin/jab"
            check_cpu(binary, target.startswith("aarch64"))
            if os.name == "nt":
                check_cpu(install / "jab-wsl", target.startswith("aarch64"))
            size = sum(p.stat().st_size for p in install.rglob("*") if not p.is_symlink() and p.is_file())
            report.append(f"{package.name}\t{binary.stat().st_size}\t{size}\t{package.stat().st_size}")
            smoke(launcher, root)
        checksums.append(f"{hashlib.sha256(package.read_bytes()).hexdigest()}  {package.name}")
        os.link(package, output / package.name)
    print(*report, sep="\n")
    (output / "sizes.tsv").write_text("\n".join(report) + "\n", encoding="utf-8")
    (output / "SHA256SUMS").write_text("\n".join(checksums) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    verify(sys.argv[1])
