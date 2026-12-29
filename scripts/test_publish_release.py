import json
import os
import shutil
import subprocess
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import publish_release as release
import update_download_links as links


class CommunityRelease(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.out = self.root / "output"
        self.out.mkdir()
        self.make_installers("1.2.3")
        self.enterContext(patch.object(release, "NOTES_DIR", self.root))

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
            "windows-aarch64": "JAB_arm64-setup.exe",
            "windows-x86_64": "JAB_x64-setup.exe",
        }
        for platform, name in expected.items():
            if platform.startswith("windows-"):
                source, = self.root.rglob(name.replace("JAB_", "JAB_1.2.3_"))
                asset = self.root / name
                shutil.copyfile(source, asset)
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
        installers = {
            "JAB_aarch64.dmg", "JAB_x86_64.dmg",
            "JAB_arm64-setup.exe", "JAB_x64-setup.exe",
            "JAB_amd64.deb", "JAB_arm64.deb",
            "JAB_amd64.AppImage", "JAB_aarch64.AppImage",
            "JAB_x86_64.rpm", "JAB_aarch64.rpm",
        }
        assets = installers | set(expected.values()) | {f"{name}.sig" for name in expected.values()}
        self.assertEqual(set(hashes), assets | {"latest.json", "SHA256SUMS"})
        self.assertEqual({file.name for file in self.out.iterdir()}, set(hashes))
        self.assertEqual((self.out / "SHA256SUMS").read_text().splitlines(), [
            f"{release.digest(self.out / name)}  {name}" for name in sorted(assets | {"latest.json"})
        ])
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
        installer = self.root / "unsigned-aarch64-pc-windows-msvc" / "JAB_1.2.3_arm64-setup.exe"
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

    @patch.dict(os.environ, GITHUB_REPOSITORY="example/jab")
    @patch("update_download_links.api")
    @patch("update_download_links.subprocess.check_output")
    @patch("update_download_links.subprocess.run")
    def test_links_wait_for_all_stable_downloads(self, head, redirect, api):
        readme = self.root / "README.md"
        guide = self.root / "docs/setup.md"
        guide.parent.mkdir()
        for path in (readme, guide):
            shutil.copyfile(path.relative_to(self.root), path)
        original = (readme.read_text(), guide.read_text())
        names = {release.public_installer(name, "1.2.3") for _, files in release.installers("1.2.3")
                 for name in files}
        assets = [dict(name=name, state="uploaded", size=10) for name in names]
        api.return_value = dict(tag_name="v1.2.3", draft=False, prerelease=False, assets=assets)
        with self.assertRaises(ValueError):
            links.update_links("1.2.3-rc.1", self.root)
        with self.assertRaises(ValueError):
            links.update_links("1.2.4", self.root)
        missing = assets.pop()
        with self.assertRaisesRegex(ValueError, "Missing stable"):
            links.update_links("1.2.3", self.root)
        assets.append(missing)
        redirect.return_value = "https://github.com/example/jab/releases/download/v1.2.2/old"
        with self.assertRaisesRegex(ValueError, "Latest link"):
            links.update_links("1.2.3", self.root)
        redirect.side_effect = lambda args, **kw: args[-1].replace("/latest/download/", "/download/v1.2.3/")
        head.side_effect = subprocess.CalledProcessError(22, "curl")
        with self.assertRaises(subprocess.CalledProcessError):
            links.update_links("1.2.3", self.root)
        self.assertEqual((readme.read_text(), guide.read_text()), original)

        head.side_effect = None
        links.update_links("1.2.3", self.root)
        updated = (readme.read_text(), guide.read_text())
        base = "https://github.com/example/jab/releases/latest/download/"
        for name in names:
            self.assertEqual(updated[0].count(base + name), 1)
        self.assertEqual(updated[1].count(base), 2)
        self.assertIn("Skip the 0.2.5 DMGs", updated[1])
        links.update_links("1.2.3", self.root)
        self.assertEqual((readme.read_text(), guide.read_text()), updated)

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
    @patch("publish_release.subprocess.check_output")
    @patch("publish_release.api")
    def test_bad_notes_stop_before_github(self, api, pages):
        (self.root / "1.2.2.md").write_text("## New\n- Open chats on Windows.")
        for text in (None, "  ", "## New", "## New\n- TBD", "## New\n- ",
                     "## New\n- **TBD**", "## New\n- TBD.", "## New\n- TODO: describe changes",
                     "## Upgrade notes\n- Restart JAB.", "## Fixed\n## New\n- Open chats.",
                     "## New\n- Prepare release by @example in #82",
                     "## What's Changed\n- Integrate updates (#81)"):
            with self.subTest(text=text):
                if text is not None:
                    (self.root / "1.2.3.md").write_text(text)
                with self.assertRaisesRegex(ValueError, "1.2.3.md"):
                    release.publish(self.out, {}, "1.2.3", "commit")
        pages.assert_not_called()
        api.assert_not_called()

    @patch.dict(os.environ, GITHUB_REPOSITORY="example/jab")
    @patch("publish_release.subprocess.check_output")
    @patch("publish_release.api")
    def test_resume_requires_exact_candidate_notes(self, api, pages):
        version = "1.2.3-rc.1"
        (self.root / "1.2.3.md").write_text("## New\n- Open chats.")
        with self.assertRaises(ValueError):
            release.release_notes(version)
        (self.root / f"{version}.md").write_text("## Fixed\n- Notes survive a restart.")
        body = release.community_body(version, "commit")
        self.assertIn("Notes survive a restart.", body)
        draft = dict(id=1, tag_name=f"v{version}", draft=True, prerelease=True, assets=[], body=body)
        pages.return_value = json.dumps([[dict(draft, body=body + "\n## What's Changed")]])
        with self.assertRaisesRegex(ValueError, "Release notes differ"):
            release.publish(self.out, {}, version, "commit")
        api.assert_not_called()

        pages.return_value = json.dumps([[draft]])
        tag = {"object": {"sha": "commit"}}
        refs = [{"ref": f"refs/tags/v{version}"}]
        api.side_effect = [refs, tag, dict(draft, body="edited")]
        with self.assertRaisesRegex(ValueError, "Release notes differ"):
            release.publish(self.out, {}, version, "commit")
        api.assert_called_with("releases/1")

        api.side_effect = [refs, tag, draft, tag, dict(draft, draft=False, html_url="example")]
        release.publish(self.out, {}, version, "commit")
        api.assert_called_with("releases/1", "PATCH", draft=False)

    @patch.dict(os.environ, GITHUB_REPOSITORY="example/jab")
    @patch("publish_release.subprocess.run")
    @patch("publish_release.subprocess.check_output", return_value=b"[[]]")
    @patch("publish_release.api")
    def test_publish_only_complete_draft(self, api, pages, upload):
        tag = {"object": {"sha": "commit"}}
        notes = "## Upgrade notes\n- Save edits first.\n\n## New\n- Todo prompts support `$` to find skills."
        (self.root / "1.2.3.md").write_text(notes)
        body = release.community_body("1.2.3", "commit")
        self.assertIn(f"<!-- JAB community commit -->\n{notes}\n\n## Installation", body)
        self.assertIn("SHA256SUMS", body)
        self.assertIn("without notarization", body)
        self.assertIn("example/jab/blob/commit/docs/setup.md", body)
        draft = dict(id=1, tag_name="v1.2.3", draft=True, prerelease=False,
                     body=body, assets=[])
        full = dict(draft, assets=[dict(name="file", state="uploaded", digest="sha256:abc")])
        for remote in (draft, full):
            api.reset_mock()
            api.side_effect = [[], {}, tag, draft, remote, tag,
                               dict(full, draft=False, html_url="example")]
            if remote == draft:
                with self.assertRaises(ValueError):
                    release.publish(self.out, {"file": "abc"}, "1.2.3", "commit")
                self.assertEqual(api.call_count, 5)
                creation = api.call_args_list[3]
                self.assertEqual(creation.args, ("releases", "POST"))
                self.assertEqual(creation.kwargs["body"], body)
                self.assertFalse(creation.kwargs["generate_release_notes"])
            else:
                release.publish(self.out, {"file": "abc"}, "1.2.3", "commit")
                api.assert_called_with("releases/1", "PATCH", draft=False)

    def test_draft_conflict(self):
        asset = dict(name="file", state="uploaded", digest="sha256:bad")
        with self.assertRaises(ValueError):
            release.check_assets({"assets": [asset]}, {"file": "abc"})


if __name__ == "__main__":
    unittest.main()
