import json
import os
import shutil
import subprocess
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import publish_release as release


class CommunityRelease(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.out = self.root / "output"
        self.out.mkdir()
        self.make_installers("1.2.3")

    def make_installers(self, version):
        for target, names in release.installers(version):
            folder = self.root / f"unsigned-{target}"
            folder.mkdir(exist_ok=True)
            lines = []
            for name in names:
                file = folder / name.replace("_x86_64.dmg", "_x64.dmg")
                file.write_text(target)
                lines.append(f"{release.digest(file)}  ./{file.name}\n")
            (folder / "SHA256SUMS").write_text("".join(lines))

    @unittest.skipUnless(shutil.which("minisign"), "requires minisign")
    @patch.dict(os.environ, GITHUB_REPOSITORY="example/jab")
    def test_stable_updates(self):
        signer = ["node_modules/.bin/tauri", "signer"]
        key = self.root / "key"
        subprocess.run(signer + ["generate", "--ci", "-p", "test", "-w", key],
                       check=True, stdout=subprocess.DEVNULL)
        public = (self.root / "key.pub").read_text().strip()
        os.environ["JAB_UPDATER_KEY"] = public
        folder = self.root / "updates"
        folder.mkdir()
        expected = {
            "darwin-aarch64": "JAB_1.2.3_aarch64.app.tar.gz",
            "darwin-x86_64": "JAB_1.2.3_x86_64.app.tar.gz",
            "windows-aarch64": "JAB_1.2.3_arm64-setup.exe",
            "windows-x86_64": "JAB_1.2.3_x64-setup.exe",
        }
        for platform, name in expected.items():
            if platform.startswith("windows-"):
                asset, = self.root.rglob(name)
            else:
                asset = folder / name
                asset.write_text(platform)
            (folder / f"{name}.pub").write_text(public)
            subprocess.run(signer + ["sign", "--app-version", "1.2.3", asset],
                           env=dict(os.environ, TAURI_SIGNING_PRIVATE_KEY=key.read_text(),
                                    TAURI_SIGNING_PRIVATE_KEY_PASSWORD="test"),
                           check=True, stdout=subprocess.DEVNULL)
            if asset.parent != folder:
                shutil.move(asset.parent / f"{name}.sig", folder)
        hashes = release.stage(self.root, self.out, "1.2.3")
        self.assertEqual(len(hashes), 18)
        feed = json.loads((self.out / "latest.json").read_text())
        self.assertEqual(feed["version"], "1.2.3")
        self.assertEqual(set(feed["platforms"]), set(expected))
        for platform, name in expected.items():
            entry = feed["platforms"][platform]
            self.assertEqual(hashes[name], release.digest(self.out / name))
            self.assertEqual(hashes[f"{name}.sig"], release.digest(self.out / f"{name}.sig"))
            self.assertEqual(entry["signature"], (folder / f"{name}.sig").read_text().strip())
            self.assertEqual(entry["url"], f"https://github.com/example/jab/releases/download/v1.2.3/{name}")
        # A valid package checksum cannot substitute for an updater signature.
        installer = self.root / "unsigned-aarch64-pc-windows-msvc" / expected["windows-aarch64"]
        installer.write_text("replaced")
        (installer.parent / "SHA256SUMS").write_text(f"{release.digest(installer)}  {installer.name}\n")
        with self.assertRaises(subprocess.CalledProcessError):
            release.stage(self.root, self.out, "1.2.3")
        self.make_installers("1.2.3")
        archive = folder / expected["darwin-aarch64"]
        archive.write_text("corrupted")
        with self.assertRaises(subprocess.CalledProcessError):
            release.stage(self.root, self.out, "1.2.3")
        (folder / f"{archive.name}.pub").write_text("wrong")
        with self.assertRaises(ValueError):
            release.stage(self.root, self.out, "1.2.3")

    def test_candidate_has_no_feed(self):
        self.make_installers("1.2.3-rc.1")
        hashes = release.stage(self.root, self.out, "1.2.3-rc.1")
        self.assertEqual(len(hashes), 11)
        self.assertIn("JAB_1.2.3-rc.1_x86_64.dmg", hashes)
        self.assertEqual(len((self.out / "SHA256SUMS").read_text().splitlines()), 10)

    def test_wrong_version(self):
        with self.assertRaises(ValueError):
            release.stage(self.root, self.out, "1.2.4")

    def test_corruption(self):
        next(self.root.rglob("*.deb")).write_text("bad")
        with self.assertRaises(ValueError):
            release.stage(self.root, self.out, "1.2.3")

    @patch.dict(os.environ, GITHUB_REPOSITORY="example/jab")
    @patch("publish_release.subprocess.run")
    @patch("publish_release.subprocess.check_output", return_value=b"[[]]")
    @patch("publish_release.api")
    def test_publish_only_complete_draft(self, api, pages, upload):
        tag = {"object": {"sha": "commit"}}
        draft = dict(id=1, tag_name="v1.2.3", draft=True, prerelease=False,
                     body="<!-- JAB community commit -->", assets=[])
        full = dict(draft, assets=[dict(name="file", state="uploaded", digest="sha256:abc")])
        for remote in (draft, full):
            api.reset_mock()
            api.side_effect = [[], {}, tag, draft, remote, tag,
                               dict(full, draft=False, html_url="example")]
            if remote == draft:
                with self.assertRaises(ValueError):
                    release.publish(self.out, {"file": "abc"}, "1.2.3", "commit")
                self.assertEqual(api.call_count, 5)
            else:
                release.publish(self.out, {"file": "abc"}, "1.2.3", "commit")
                api.assert_called_with("releases/1", "PATCH", draft=False)

    def test_draft_conflict(self):
        asset = dict(name="file", state="uploaded", digest="sha256:bad")
        with self.assertRaises(ValueError):
            release.check_assets({"assets": [asset]}, {"file": "abc"})


if __name__ == "__main__":
    unittest.main()
