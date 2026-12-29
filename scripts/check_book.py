"""Check published artifacts against one another and optionally a local BuzzDB checkout."""
import argparse
from collections import Counter
from functools import cache
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import subprocess
from urllib.parse import unquote, urlsplit

from pypdf import PdfReader

from export_book import BOOK, CHAPTERS, MANIFEST_OUT, PDF_OUT, ROOT, TOKENSMITH_OUT, file_sha256

PUBLIC = ROOT / "site" / "public"
DOWNLOADS = PUBLIC / "downloads"
BUZZDB = "https://github.com/jarulraj/buzzdb/blob/"
LISTING = re.compile(
    r'^#### [^\n]+? in [\x60]([^:]+):(\d+)-(\d+)[\x60] <a id="([^"]+)"></a>'
    r'.*?\n\x60{3}[^\n]*\n(.*?)\n\x60{3}', re.M | re.S
)


def check(condition, message):
    if not condition:
        raise ValueError(message)


class Page(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.path = path
        self.ids = set()
        self.links = []
        self.feed(path.read_text(encoding="utf-8"))
        self.close()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if "id" in attrs:
            key = attrs["id"]
            check(key not in self.ids, f"{self.path}: duplicate #{key}")
            self.ids.add(key)
        if tag == "img":
            check(attrs.get("alt"), f"{self.path}: missing image description")
        for name in ("src", "href"):
            if name in attrs and not attrs[name].startswith("data:"):
                self.links.append(attrs[name])

    def validate(self, pages):
        for link in self.links:
            url = urlsplit(link)
            if url.scheme in ("http", "https"):
                continue
            path = (self.path.parent / unquote(url.path)).resolve() if url.path else self.path
            check(not url.scheme and not url.netloc and path.is_relative_to(PUBLIC) and path.is_file(),
                  f"{self.path}: missing or non-portable link {link}")
            if url.fragment:
                check(path in pages and unquote(url.fragment) in pages[path].ids,
                      f"{self.path}: missing target {link}")


@cache
def source_lines(checkout, commit, filename):
    return subprocess.check_output(
        ["git", "-C", str(checkout), "show", f"{commit}:{filename}"], text=True
    ).splitlines()


def check_chapter(entry, page, pin, checkout):
    number = entry["chapter_number"]
    source = CHAPTERS / f"chapter{number:02d}" / "chapter.md"
    text = source.read_text(encoding="utf-8")
    check({"overview", "key-terms", "exercises", "recommended-papers"} <= page.ids,
          f"{source}: missing opening or end matter")
    check(f"{BOOK['repository']}/edit/main/{source.relative_to(ROOT)}" in page.links,
          f"{source}: missing edit link")
    for url in set(page.links):
        if not url.startswith(BUZZDB):
            continue
        match = re.fullmatch(r"([a-f0-9]{40})/([^#]+)#L(\d+)(?:-L(\d+))?", url[len(BUZZDB):])
        check(match and match[1] == pin, f"{source}: unexpected source revision {url}")
        if checkout:
            lines = source_lines(checkout, pin, match[2])
            check(0 < int(match[3]) <= int(match[4] or match[3]) <= len(lines),
                  f"{source}: invalid range {url}")

    listings = LISTING.findall(text)
    check(len(listings) == len(re.findall(r'^#### .*<a id="', text, re.M)), f"{source}: malformed caption")
    for filename, start, end, anchor, listing in listings:
        check(anchor in page.ids, f"{source}: missing #{anchor}")
        numbered = re.findall(r"^(\d+)\t(.*)$", listing, re.M)
        check(numbered, f"{source}: missing numbered lines for {anchor}")
        for n, code in numbered:
            line = int(n)
            check(0 < int(start) <= line <= int(end), f"{anchor}: unexpected line {n}")
            if checkout:
                lines = source_lines(checkout, pin, filename)
                check(line <= len(lines) and lines[line-1].strip() == code.strip(),
                      f"{source}: text differs from {pin[:7]}:{filename}:{n}")


def check_downloads(entries):
    manifest = json.loads(MANIFEST_OUT.read_text())
    check((DOWNLOADS / MANIFEST_OUT.name).read_bytes() == MANIFEST_OUT.read_bytes(), "Stale manifest")
    for key, artifact in (("pdf", PDF_OUT), ("tokensmith_markdown", TOKENSMITH_OUT)):
        check(manifest["outputs"][key] == artifact.name and
              file_sha256(artifact) == manifest["sha256"][key] == file_sha256(DOWNLOADS / artifact.name),
              f"Stale download: {artifact.name}")
    for entry, record in zip(entries, manifest["chapters"], strict=True):
        source = CHAPTERS / f"chapter{entry['chapter_number']:02d}" / "chapter.md"
        check(entry["chapter_id"] == record["chapter_id"] and file_sha256(source) == record["source_sha256"],
              f"{source}: stale export")

    text = TOKENSMITH_OUT.read_text()
    markers = re.findall(r'^<!-- tokensmith:chunk id="([^"]+)" chapter="(\d+)"', text, re.M)
    check(len({key for key, _ in markers}) == len(markers) == manifest["chunking"]["chunk_count"]
          and Counter(n for _, n in markers) == manifest["chunking"]["chunks_by_chapter"]
          and {int(n) for _, n in markers} == {e["chapter_number"] for e in entries},
          "Missing or duplicate TokenSmith chunks")
    anchors = re.findall(r'<a id="([^"]+)"></a>', text)
    missing = set(re.findall(r"\]\(#([a-z0-9-]+)\)", text)) - set(anchors)
    check(len(anchors) == len(set(anchors)) and not missing and "](../chapter" not in text,
          f"Invalid single-volume Markdown links: {sorted(missing)}")

    pdf = PdfReader(PDF_OUT)
    check(pdf.metadata.title == BOOK["title"] and pdf.metadata.author == BOOK["author"], "PDF metadata")
    outline = [dest.title for dest in pdf.outline if not isinstance(dest, list)]
    check(outline[-2:] == ["Epilogue", "Glossary and Index"], "Missing or misplaced PDF epilogue")
    destinations = set()
    for page in pdf.pages:
        for annotation in page.get("/Annots", []):
            target = annotation.get_object().get("/Dest")
            if target:
                check(target[0].get_object().get("/Type") == "/Page", "Invalid PDF link")
                destinations.add(target[0].idnum)
    check(len(destinations) >= len(entries), "Missing PDF destinations")
    print(f"{len(pdf.pages)} PDF pages, {len(markers)} search chunks")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--buzzdb", type=Path, help="Verify listings against a local BuzzDB checkout.")
    args = parser.parse_args()
    entries = [chapter for part in BOOK["parts"] for chapter in part["chapters"]]
    pins = json.loads((CHAPTERS / "buzzdb_revisions.json").read_text())
    pages = {path: Page(path) for path in PUBLIC.rglob("*.html")}
    appendix = PUBLIC / "appendix.html"
    prologue = PUBLIC / "prologue.html"
    epilogue = PUBLIC / "epilogue.html"
    index = PUBLIC / "index.html"
    extras = {index, prologue, epilogue, appendix}
    check(len(pages) == len(entries) + len(extras) and extras <= pages.keys(),
          "Unexpected page count or missing contents, prologue, epilogue or appendix")
    for path in (prologue, epilogue, appendix):
        check(path.name in pages[index].links, f"Missing {path.stem} in contents")
        check(f"{BOOK['repository']}/edit/main/chapters/{path.stem}.md" in pages[path].links,
              f"Missing {path.stem} edit link")
    check(len({e["chapter_id"] for e in entries}) == len(entries) == len(pins), "Invalid chapter list")
    for page in pages.values():
        page.validate(pages)
    for entry in entries:
        page = pages[PUBLIC / "chapters" / entry["chapter_id"] / "index.html"]
        check("../../epilogue.html" in page.links, f"{page.path}: missing epilogue link")
        check("../../appendix.html" in page.links, f"{page.path}: missing glossary link")
        terms = {key for key in page.ids if key.startswith("term-")}
        check(terms and terms <= pages[appendix].ids, f"{page.path}: missing glossary entries")
        for key in terms:
            reference = f"chapters/{entry['chapter_id']}/index.html#{key}"
            check(reference in pages[appendix].links, f"Missing definition link: {reference}")
        check_chapter(entry, page, pins[f"chapter{entry['chapter_number']:02d}"], args.buzzdb)
    check_downloads(entries)
    print(f"Checked {len(entries)} chapters and {len(pages)} web pages.")


if __name__ == "__main__":
    main()
