import html
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from unittest.mock import patch

from scripts import export_book

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "site"))
import chapter_reader
import build


class BookSources(unittest.TestCase):
    def test_print_and_web_math(self):
        source = "*Cost<sub>INLJ</sub>* = C<sub>N-1</sub> + x<sup>2n</sup>"
        self.assertEqual(build.inline_md(source),
                         "<em>Cost<sub>INLJ</sub></em> = C<sub>N-1</sub> + x<sup>2n</sup>")
        self.assertEqual(build.inline_md("`<sub>x</sub>`"), "<code>&lt;sub&gt;x&lt;/sub&gt;</code>")
        self.assertNotIn("<sub", build.inline_md('<sub class="x">y</sub>'))
        self.assertEqual(build.table_cells(r"| `|Outer|` | \|R\| | 200 |"), ["`|Outer|`", "|R|", "200"])

    def test_math_in_prose_and_backticks(self):
        cases = {
            "`h_{L+1}(key) = key % (N_0 * 2^{L+1})`": "h<sub>L+1</sub>(key) = key mod (N<sub>0</sub> × 2<sup>L+1</sup>)",
            "`γ_{sum}(σ_{id < 2}(R))`": "γ<sub>sum</sub>(σ<sub>id &lt; 2</sub>(R))",
            "`F^(H-1)`": "F<sup>H−1</sup>",
            "O(N * 2^N)": "O(N × 2<sup>N</sup>)",
            "Tᵢ → Tⱼ": "T<sub>i</sub> → T<sub>j</sub>",
            "`ceil(log₂₅₆(10⁸))`": "⌈log<sub>256</sub>(10<sup>8</sup>)⌉",
            "`p ≈ (1 - e^(-kn/m))^k`": "p ≈ (1 − e<sup>−kn/m</sup>)<sup>k</sup>",
            "`min_{s ∈ S}`": "min<sub>s ∈ S</sub>",
        }
        for source, expected in cases.items():
            with self.subTest(source=source):
                self.assertIn(expected, build.inline_md(source))
        html, _ = build.markdown_blocks_to_html(["First", "step", "`F_max = floor(32 / 2)`", "`F_max = 16`"])
        self.assertIn("First step", html)
        self.assertEqual(html.count('class="equation"'), 2)

    def test_literal_code_and_links_stay_literal(self):
        for code in ("SELECT * FROM t", "read_ts", "log_manager", "page_id * PAGE_SIZE", "a ^ b",
                     "mask ^ bit", "tryAcquire(T_A, R1, S)", "T_A.value", "ptr->read()", "x++"):
            with self.subTest(code=code):
                self.assertEqual(build.inline_md(f"`{code}`"), f"<code>{html.escape(code)}</code>")
        self.assertIn('href="https://example.org/T_i"', build.inline_md("[Read](https://example.org/T_i)"))

    def test_contents_byline_and_prologue_art(self):
        toc = json.loads(build.GLOBAL_TOC.read_text())
        contents = build.render_index(toc, {})
        prologue = build.render_prologue(build.book_entries(toc["parts"]))
        self.assertIn(f'<a href="{toc["author_url"]}" rel="author">{toc["author"]}</a><br>'
                      f'{toc["affiliation"]}', contents)
        self.assertNotIn('rel="author"', prologue)
        self.assertNotIn('src="static/illustrations/', contents)
        self.assertIn('src="static/illustrations/contents.webp"', prologue)
        self.assertTrue((chapter_reader.ASSETS / "illustrations/contents.webp").is_file())

    def test_prologue_footnote_and_return_link(self):
        body = build.prologue_body()
        self.assertIn('BuzzDB.<sup><a role="doc-noteref" id="ref-1" href="#note-1"', body)
        self.assertIn('role="doc-footnote" id="note-1"', body)
        self.assertIn('role="doc-backlink" href="#ref-1"', body)
        note = 'BuzzDB is named after <a href="https://ramblinwreck.com/buzz">Buzz</a>, the mascot of Georgia Tech.'
        self.assertEqual(body.count(note), 1)
        self.assertNotIn("[^1]", body)
        self.assertIn("at your disposal is that you can try it.", body)

    def test_prologue_requires_paired_footnotes(self):
        for text in ("A note.[^1]", "Text.\n\n[^1]: Unused note."):
            with self.subTest(text=text), patch.object(build.export_book, "prologue_text", return_value=text):
                with self.assertRaises(ValueError):
                    build.prologue_body()

    def test_epilogue_navigation_and_listing(self):
        toc = json.loads(build.GLOBAL_TOC.read_text())
        entries = build.book_entries(toc["parts"])
        contents = build.render_index(toc, {})
        first, last = entries[0]["chapter_id"], entries[-1]["chapter_id"]
        self.assertLess(contents.index('id="epilogue-entry"'), contents.index('id="appendix-entry"'))
        outline = chapter_reader.book_outline(entries)
        self.assertLess(outline.index(f'href="chapters/{last}/index.html"'), outline.index('href="epilogue.html"'))
        self.assertLess(outline.index('href="epilogue.html"'), outline.index('href="appendix.html"'))
        epilogue = build.render_epilogue(entries)
        self.assertIn(f'class="previous" href="chapters/{last}/index.html"', epilogue)
        self.assertEqual(epilogue.count('class="next" href="appendix.html"'), 2)
        self.assertIn('class="previous" href="epilogue.html"', build.render_appendix(entries))
        query = ["SELECT key, SUM(value)", "FROM sales_table", "GROUP BY key;"]
        highlighted = "\n".join(chapter_reader.highlight(query, "sql"))
        self.assertIn('<span class="keyword">SELECT</span>', highlighted)
        self.assertIn(f'<code class="language-sql">{highlighted}</code>', epilogue)
        for number, section in [(1, "a-declarative-query"), (1, "shared-files"),
                                (5, "writing-a-page-back"), (18, "ordering-log-writes-and-page-writes")]:
            slug = entries[number - 1]["chapter_id"]
            self.assertIn(f'href="chapters/{slug}/index.html#{section}">Chapter {number}</a>', epilogue)
        self.assertIn(f'href="chapters/{first}/index.html#ch1-main-43-57">lines 49 and 50</a>', epilogue)

    def test_epilogue_in_full_and_partial_exports(self):
        toc = export_book.load_toc(export_book.GLOBAL_TOC_PATH)
        chapters = export_book.load_chapters([1, toc[-1].number], toc)
        book, _ = export_book.build_tokensmith_markdown(chapters, "Test", "Book")
        closing = book.split("## Epilogue")[1]
        self.assertIn('<a id="chapter-1"></a>', book)
        for section in ("a-declarative-query", "shared-files"):
            self.assertIn(f'<a id="section-1-{section}"></a>', book)
            self.assertIn(f"[Chapter 1](#section-1-{section})", closing)
        self.assertNotIn("[Chapter 5](", closing)
        self.assertIn("[lines 49 and 50](#ch1-main-43-57)", closing)
        start, _ = export_book.build_tokensmith_markdown(chapters[:1], "Test", "Book")
        self.assertNotIn("## Epilogue", start)
        end, _ = export_book.build_tokensmith_markdown(chapters[-1:], "Test", "Book")
        self.assertIn("lines 49 and 50", end.split("## Epilogue")[1])
        self.assertNotIn("](#ch1-main-43-57)", end)
        self.assertNotIn("[Chapter 1](", end.split("## Epilogue")[1])

    def test_shared_monochrome_dividers(self):
        press = chapter_reader.ASSETS / "press"
        for name, motifs in (("flourish", ["#rosette", "#scroll", "#rosette", "#scroll", "#rosette"]),
                             ("divider", ["#rosette"])):
            with self.subTest(name=name):
                svg = ET.parse(press / f"{name}.svg").getroot()
                self.assertEqual([node.get("href") for node in svg.findall("{*}use")], motifs)
                self.assertEqual(svg.get("fill"), "#a44019")
                self.assertFalse(svg.findall(".//*[@fill]"))
        self.assertIn("filter: url(#ornament-ink)", (press / "reader.css").read_text())
        self.assertIn('flood-color="var(--accent)"', chapter_reader.press.PATTERNS)

    def test_reader_theme_and_illustrations(self):
        toc = json.loads(build.GLOBAL_TOC.read_text())
        chapters = build.load_chapters(toc)
        press = chapter_reader.ASSETS / "press"
        styles = (press / "reader.css").read_text()
        for chapter in chapters.values():
            with self.subTest(chapter=chapter.slug):
                page = build.render_chapter(chapter, toc)
                self.assertIn('<html lang="en" data-accent="rust">', page)
                self.assertIn('<button data-accent="rust" title="Rust"', page)
                self.assertNotIn('data-flourish', page)
                self.assertIn('href="../../static/press/reader.css"', page)
                initial = chapter.source_path.read_text().split("\n\n", 1)[1][0]
                self.assertIn(f'data-initial="{initial}"><p>{initial}', page)
                asset = f"initial-{initial.lower()}.svg"
                self.assertTrue((press / asset).is_file())
                self.assertIn(f'url({asset})', styles)
                figures = page.count('<figure class="diagram">')
                self.assertGreater(figures, 0)
                self.assertEqual(page.count('<svg class="book-diagram" role="img"'), figures)
                self.assertEqual(page.count('aria-label="Enlarge diagram"'), figures)
                self.assertEqual(page.count("<figcaption><p><strong>"), figures)
                self.assertEqual(page.count('id="active-cell"'), 1)
        sales = chapters["chapter-01-what-a-dbms-does"].body_html
        self.assertIn('data-example="sales" data-step="6"', sales)
        self.assertIn("url(#active-cell)", sales)
        self.assertIn("var(--result-fill)", sales)

    def test_glossary_keeps_each_definition_and_qualifies_its_links(self):
        docs = export_book.load_chapters([18, 20], export_book.load_toc(export_book.GLOBAL_TOC_PATH))
        web = export_book.glossary(docs, web=True)
        pdf = export_book.glossary(docs)
        name = "Log sequence number (LSN)"
        self.assertEqual(len(web["L"][name]), 2)
        for doc, text in zip(docs, web["L"][name], strict=True):
            self.assertIn(f"chapters/{doc.toc.chapter_id}/index.html#term-log-sequence-number-lsn", text)
        self.assertIn("#term-log-sequence-number-lsn", pdf["L"]["LSN"][0])
        self.assertIn("#ch18-struct-logrecord", pdf["L"][name][0])
        self.assertIn("#section-20-term-log-sequence-number-lsn", pdf["L"][name][1])
        self.assertIn("#section-20-fuzzy-vs-quiescent-checkpoints", pdf["F"]["Fuzzy checkpoint"][0])
        self.assertNotIn("Dirty page", pdf["D"])  # The cross-reference requires Chapters 5 and 19 too.

    def test_appendix_links_to_the_explanations_and_the_source(self):
        toc = export_book.load_toc(export_book.GLOBAL_TOC_PATH)
        docs = export_book.load_chapters([item.number for item in toc], toc)
        terms = export_book.glossary(docs, web=True)
        dirty = " ".join(terms["D"]["Dirty page"])
        self.assertIn("#term-dirty-page", dirty)
        self.assertIn("#ch18-buffermanager-forcelogbeforepage", dirty)
        self.assertIn("#phase-2-redo-from-the-oldest-dirty-page", dirty)
        self.assertIn("#term-two-queues-2q", terms["0-9"]["2Q"][0])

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
        self.assertIn(export_book.prologue_text(), volume.split("## Contents", 1)[0])
        self.assertIn('id="section-2-setup"', volume)
        self.assertIn("](#section-2-setup)", volume)
        self.assertIn("[main](#ch1-main-43-57)", volume)
        self.assertEqual(chunks[-1].section, "2.1 Setup")
        excerpt, _ = export_book.build_tokensmith_markdown(chapters[1:], "Test", "Book")
        self.assertNotIn("## Prologue", excerpt)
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
            prefix = f"ch{doc.toc.number}"
            [(anchor, (sid, _, *options))] = [
                (key, spec) for key, spec in chapter_reader.SIMULATORS.items()
                if key.startswith(prefix + "-")
            ]
            for tool_id in {spec[0] for spec in chapter_reader.SIMULATORS.values()}:
                self.assertEqual(page.body_html.count(f'id="{tool_id}"'), int(tool_id == sid))
            self.assertLess(page.body_html.index(f'id="{sid}"'), page.body_html.index(f'id="{anchor}"'))
            self.assertIn(f'href="#{sid}" class="explorer-link"', page.body_html)
            reader = build.render_chapter(page)
            self.assertIn(f'href="#{sid}"', reader)
            if doc.toc == toc[-1]:
                self.assertEqual(reader.count('class="next" href="../../epilogue.html"'), 2)
            self.assertNotIn("ORACLE_DATA", page.body_html)
            if options:
                group, chapter = options
                self.assertEqual(chapter, prefix)
                self.assertIn(f'data-chapter="{chapter}"', page.body_html)
                self.assertIn(f'src="../../static/{group}.js"', page.body_html)

            intro = page.body_html.split("<section", 1)[0]
            self.assertIn(build.inline_md(doc.blocks[0].text, page.source_commit), intro)
            self.assertIn("<h4>What changed in BuzzDB?</h4>", intro)
            self.assertRegex(intro, r'href="#[a-z0-9-]+"')
            self.assertEqual(page.toc[0].number, f"{doc.toc.number}.1")

    def test_in_place_checks_and_cumulative_problems(self):
        toc = export_book.load_toc(export_book.GLOBAL_TOC_PATH)
        for doc in export_book.load_chapters([item.number for item in toc], toc):
            with self.subTest(chapter=doc.toc.number):
                sections = set()
                checks = 0
                problems = []
                section = None
                for block in doc.blocks:
                    if block.kind == "heading" and block.level == 2:
                        section = block.text
                    if block.kind == "heading" and block.text.startswith("Cumulative Problem:"):
                        problems.append(section)
                    if block.kind != "quote":
                        continue
                    check = export_book.parse_quick_check(block.text)
                    if not check:
                        continue
                    checks += 1
                    self.assertNotIn(section, (None, "Key Terms", "Exercises", "Recommended Papers"))
                    sections.add(section)
                    statement, verdict, reason = check
                    rendered = build.render_blockquote(block.lines)
                    self.assertIn(f'data-answer="{verdict.lower()}"', rendered)
                    self.assertIn(build.inline_md(statement), rendered)
                    self.assertIn(f"<strong>{verdict}.</strong> {build.inline_md(reason)}", rendered)
                self.assertEqual(checks, 2)
                self.assertEqual(len(sections), 2)
                self.assertEqual(problems, ["Exercises"])

    def test_missing_verdict_is_an_editorial_error(self):
        with self.assertRaisesRegex(ValueError, "Incomplete true/false"):
            build.render_blockquote(["#### True or false?", "", "A claim."])

    def test_evolution_links_work_in_a_volume_and_a_single_chapter(self):
        toc = export_book.load_toc(export_book.GLOBAL_TOC_PATH)
        chapter, = export_book.load_chapters([5], toc)
        for included in ({3, 5}, {5}):
            intro = next(block for block in export_book.single_volume_blocks(chapter, included)
                         if block.kind == "quote")
            self.assertEqual(intro.text, "\n".join(intro.lines))
            self.assertNotIn("../chapter", intro.text)
            self.assertIn("](#ch5-buffermanager-getpage-", intro.text)
            self.assertEqual("](#ch3-storagemanager-" in intro.text, 3 in included)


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
        self.assertIn("https://github.com/jarulraj/buzzdb-book/edit/main/chapter20.md", footer)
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
