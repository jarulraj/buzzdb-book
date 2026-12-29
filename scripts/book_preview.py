"""Reuse the checked downloads from one Book run for both review and Pages."""

import json
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
from tempfile import TemporaryDirectory

from export_book import BOOK, MANIFEST_OUT, OUTPUT_ROOT, PDF_OUT, ROOT, TOKENSMITH_OUT, file_sha256

REPO = BOOK["repository"].removeprefix("https://github.com/")


def check_run(run: dict, commit: str) -> None:
    if (run["repository"]["full_name"] != REPO or run["head_repository"]["full_name"] != REPO
            or run["path"] != ".github/workflows/book.yml" or run["head_branch"] != "main"
            or run["event"] not in ("push", "workflow_dispatch") or run["conclusion"] != "success"):
        raise ValueError(f"Expected a successful Book run on {REPO}'s main branch")
    if run["head_sha"] != commit:
        raise ValueError(f"Preview is for {run['head_sha']}, but this checkout is at {commit}")


def install_downloads(archive: Path, expected: str | None) -> str:
    # Read only the three known files. Never extract paths supplied by the archive.
    outputs = (PDF_OUT, TOKENSMITH_OUT, MANIFEST_OUT)
    with tarfile.open(archive) as tar:
        for dest in outputs:
            member = tar.getmember(f"./downloads/{dest.name}")
            if not member.isfile():
                raise ValueError(f"Invalid Pages download: {dest.name}")
            with tar.extractfile(member) as source, (archive.parent / dest.name).open("wb") as target:
                shutil.copyfileobj(source, target)

    manifest = json.loads((archive.parent / MANIFEST_OUT.name).read_text())
    for key, dest in (("pdf", PDF_OUT), ("tokensmith_markdown", TOKENSMITH_OUT)):
        if (manifest["outputs"][key] != dest.name
                or file_sha256(archive.parent / dest.name) != manifest["sha256"][key]):
            raise ValueError(f"Download disagrees with the build manifest: {dest.name}")
    digest = manifest["sha256"]["pdf"]
    if expected is not None and digest != expected:
        raise ValueError("The PDF differs from the reviewed preview. Publication stopped.")

    for dest in outputs:
        dest.parent.mkdir(parents=True, exist_ok=True)
        (archive.parent / dest.name).replace(dest)
    return digest


def restore(value: str, *, reviewed: bool) -> str:
    pattern = r"([1-9][0-9]*):([0-9a-f]{64})" if reviewed else r"([1-9][0-9]*)"
    match = re.fullmatch(pattern, value)
    if not match:
        raise ValueError("Expected RUN_ID:PDF_SHA256 from --preview" if reviewed else "Expected a Book run ID")
    run_id = match[1]
    if subprocess.check_output(["git", "status", "--porcelain", "--", "chapters", "configs"], cwd=ROOT):
        raise ValueError("The manuscript has local edits. Use python site/build.py for an offline draft.")
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    run = json.loads(subprocess.check_output(["gh", "api", f"repos/{REPO}/actions/runs/{run_id}"]))
    check_run(run, commit)
    PDF_OUT.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=PDF_OUT.parent) as folder:
        subprocess.run(["gh", "run", "download", run_id, "--repo", REPO, "--name", "github-pages",
                        "--dir", folder], check=True)
        digest = install_downloads(Path(folder) / "artifact.tar", match[2] if reviewed else None)
    return f"{run_id}:{digest}"


def save_preview(receipt: str) -> None:
    """Keep the copy under review separate from subsequent offline builds."""
    directory = OUTPUT_ROOT / "preview"
    directory.mkdir(parents=True, exist_ok=True)
    preview = directory / PDF_OUT.name
    shutil.copyfile(PDF_OUT, preview)
    (directory / "pages.txt").write_text(receipt + "\n", encoding="ascii")
    print(f"Preview: {preview}")
    print(f"Pages preview input: {receipt}")
