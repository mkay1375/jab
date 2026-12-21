import os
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
        for target, names in release.installers("1.2.3"):
            folder = self.root / f"unsigned-{target}"
            folder.mkdir()
            lines = []
            for name in names:
                file = folder / name.replace("_x86_64.dmg", "_x64.dmg")
                file.write_text(target)
                lines.append(f"{release.digest(file)}  ./{file.name}\n")
            (folder / "SHA256SUMS").write_text("".join(lines))

    def test_assets(self):
        hashes = release.stage(self.root, self.out, "1.2.3")
        self.assertEqual(len(hashes), 11)
        self.assertIn("JAB_1.2.3_x86_64.dmg", hashes)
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
