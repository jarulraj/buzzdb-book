import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from scripts import export_book

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "site"))
import chapter_reader
import build


class BookSources(unittest.TestCase):
    def test_pdf_links_distinguish_sections_listings_and_papers(self):
        toc = export_book.load_toc(export_book.GLOBAL_TOC_PATH)
        chapters = export_book.load_chapters([1, 2], toc)
        for chapter in chapters:
            chapter.blocks = export_book.parse_markdown_blocks(
                "## Exercises\n\nSee [task](#a-trace) and [code](#ch1-example).\n\n"
                "### A trace\n\n1. Read [task](#a-trace).\n\n"
                "[Paper](https://example.org/paper)"
            )
            blocks = list(export_book.single_volume_blocks(chapter, {1, 2}))
            target = f"section-{chapter.toc.number}-a-trace"
            self.assertIn(f'name="{target}"', export_book.rl_inline(blocks[2].text))
            self.assertIn(f'href="#{target}"', export_book.rl_inline(blocks[1].text))
            self.assertIn(f"](#{target})", blocks[3].lines[0])
            self.assertIn('href="#ch1-example"', export_book.rl_inline(blocks[1].text))
            self.assertIn('href="https://example.org/paper"', export_book.rl_inline(blocks[4].text))
            self.assertIn("](#a-trace)", chapter.blocks[1].text)

    def test_standalone_download_qualifies_section_and_listing_links(self):
        chapters = export_book.load_chapters([1, 2], export_book.load_toc(export_book.GLOBAL_TOC_PATH))
        chapters[1].blocks = export_book.parse_markdown_blocks(
            "## Setup\n\nSee [this section](#setup) and [main](../chapter01/chapter.md#ch1-main-43-57)."
        )
        volume, chunks = export_book.build_tokensmith_markdown(chapters, "Test", "Book")
        self.assertIn('id="section-2-setup"', volume)
        self.assertIn("](#section-2-setup)", volume)
        self.assertIn("[main](#ch1-main-43-57)", volume)
        self.assertEqual(chunks[-1].section, "2.1 Setup")
        excerpt, _ = export_book.build_tokensmith_markdown(chapters[1:], "Test", "Book")
        self.assertIn("and main.", excerpt)
        self.assertNotIn("chapter01/chapter.md", excerpt)

    def test_web_and_export_share_reviewed_sources(self):
        toc = export_book.load_toc(export_book.GLOBAL_TOC_PATH)
        docs = export_book.load_chapters([entry.number for entry in toc], toc)
        pages = build.load_chapters(json.loads(build.GLOBAL_TOC.read_text()))
        self.assertEqual(set(pages), {entry.chapter_id for entry in toc})
        for doc in docs:
            page = pages[doc.toc.chapter_id]
            self.assertEqual(doc.path, page.source_path)
            self.assertEqual(doc.path.parent.parent, ROOT / "chapters")
            self.assertEqual(doc.toc.title, page.title)

            intro = doc.path.read_text().split("\n## ", 1)[0].split("\n", 1)[1].strip()
            self.assertTrue(intro)
            self.assertIn(build.inline_md(intro, page.source_commit), page.body_html.split("<section", 1)[0])
            self.assertEqual(page.toc[0].number, f"{doc.toc.number}.1")


class PageVersions(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.addCleanup(chapter_reader.has_history.cache_clear)
        chapter_reader.has_history.cache_clear()
        root = patch.object(chapter_reader, "ROOT", self.root)
        root.start()
        self.addCleanup(root.stop)
        self.git("init", "-q", "-b", "main")
        self.a = self.root / "chapter20.md"
        self.b = self.root / "chapter21.md"
        self.a.write_text("Recovery")
        self.b.write_text("Locks")
        self.git("add", ".")
        self.git("commit", "-qm", "Book baseline")

    def git(self, *args):
        return subprocess.check_output(
            ["git", "-c", "user.name=Test", "-c", "user.email=test@example.org",
             "-c", "commit.gpgsign=false", *args], cwd=self.root, text=True
        ).strip()

    def test_last_commit_is_per_page(self):
        first = self.git("rev-parse", "HEAD")
        self.b.write_text("New lock example")
        self.git("commit", "-qam", "Edit only 21")
        self.assertEqual(chapter_reader.page_revision(self.a.name)[0], first)
        self.assertEqual(chapter_reader.page_revision(self.b.name)[0], self.git("rev-parse", "HEAD"))
        footer = chapter_reader.contribution_footer(self.a, "Recovery & restart", "recovery/")
        self.assertIn("https://github.com/jarulraj/buzzbook/edit/main/chapter20.md", footer)
        self.assertIn("/commits/main/chapter20.md", footer)
        self.assertIn(f"/blob/{first}/chapter20.md", footer)
        self.assertIn("title=Recovery+%26+restart", footer)
        self.assertIn("data-local", footer)

    def test_uncommitted_text_has_no_permalink(self):
        self.a.write_text("Not committed")
        for staged in (False, True):
            if staged:
                self.git("add", self.a.name)
            footer = chapter_reader.contribution_footer(self.a, "Recovery", "recovery/")
            self.assertIn("Uncommitted changes", footer)
            self.assertNotIn("Permanent link", footer)
