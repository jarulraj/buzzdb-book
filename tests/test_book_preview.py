import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import book_preview as preview


class BookPreview(unittest.TestCase):
    def test_requires_successful_main_run_from_this_commit(self):
        repo = {"full_name": preview.REPO}
        run = dict(repository=repo, head_repository=repo, path=".github/workflows/book.yml",
                   head_branch="main", head_sha="abc", event="push", conclusion="success")
        preview.check_run(run, "abc")
        preview.check_run(dict(run, event="workflow_dispatch"), "abc")
        for key, value in (("event", "pull_request"), ("conclusion", "failure"),
                           ("head_branch", "draft"), ("head_sha", "other"),
                           ("head_repository", {"full_name": "other/repo"}), ("path", "other.yml")):
            with self.subTest(key=key), self.assertRaises(ValueError):
                preview.check_run({**run, key: value}, "abc")

    def test_publish_cannot_fall_back_to_a_local_build(self):
        for value in ("", "123", "123:", "123:bad", "../123:" + "a" * 64):
            with self.subTest(value=value), self.assertRaises(ValueError):
                preview.restore(value, reviewed=True)

    def test_mismatches_leave_existing_files_intact(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pdf, md, manifest = [root / "out" / p.name for p in
                                 (preview.PDF_OUT, preview.TOKENSMITH_OUT, preview.MANIFEST_OUT)]
            archive = root / "artifact.tar"
            digest = hashlib.sha256(b"checked PDF").hexdigest()
            info = {"outputs": {"pdf": pdf.name, "tokensmith_markdown": md.name},
                    "sha256": {"pdf": digest, "tokensmith_markdown": hashlib.sha256(b"book").hexdigest()}}
            with tarfile.open(archive, "w") as tar:
                for path, content in ((pdf, b"checked PDF"), (md, b"book"), (manifest, json.dumps(info).encode())):
                    member = tarfile.TarInfo("./downloads/" + path.name)
                    member.size = len(content)
                    tar.addfile(member, io.BytesIO(content))
            with patch.multiple(preview, PDF_OUT=pdf, TOKENSMITH_OUT=md, MANIFEST_OUT=manifest, OUTPUT_ROOT=root):
                self.assertEqual(preview.install_downloads(archive, None), digest)
                preview.save_preview("123:" + digest)
                pdf.write_bytes(b"new draft")
                with self.assertRaisesRegex(ValueError, "differs"):
                    preview.install_downloads(archive, "0" * 64)
                self.assertEqual(pdf.read_bytes(), b"new draft")
                self.assertEqual((root / "preview" / pdf.name).read_bytes(), b"checked PDF")
                self.assertEqual(preview.install_downloads(archive, digest), digest)
                self.assertEqual(pdf.read_bytes(), b"checked PDF")
