"""Typeset the reader's HTML, fonts and vector artwork as a single offline volume."""
from __future__ import annotations

import sys
from html import escape
from itertools import groupby
from pathlib import Path
from tempfile import TemporaryDirectory

import pikepdf
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "site"))
import build
import chapter_reader
import export_book as source
import press

ASSETS = chapter_reader.ASSETS
PRINT = HERE / "print"
BOOK = source.BOOK


def print_fonts(work: Path) -> str:
    """Freeze the reader's variable fonts so Chromium embeds searchable TrueType subsets."""
    rules = []
    for family, style, weights in (
        ("Alegreya", "normal", [440, 600, 700]),
        ("Alegreya", "italic", [440]),
        ("Inconsolata", "normal", [460, 550, 600, 700]),
    ):
        path = ASSETS / "press" / "fonts" / f"{family.lower()}-latin-wght-{style}.woff2"
        for weight in weights:
            font = instantiateVariableFont(TTFont(path), {"wght": weight}, inplace=True)
            font.flavor = None
            name = f"{family}-{weight}" + ("Italic" if style == "italic" else "")
            for record in font["name"].names:
                if record.nameID in (3, 4, 6):
                    record.string = name.encode(record.getEncoding())
            font.save(work / f"{name}.ttf")
            rules.append(f'@font-face {{font-family:"Print {family}";src:url("{name}.ttf");'
                         f'font-style:{style};font-weight:{weight};}}')
    return "\n".join(rules)


def contents(chapters):
    def row(label, target, number=""):
        return (f'<a class="entry" href="#{target}"><span>{number}</span>'
                f'<span>{escape(label)}</span><i></i><b></b></a>')

    if chapters[0].toc.number == 1:
        yield row("Prologue", "prologue")
    for part, group in groupby(chapters, lambda c: c.toc.part):
        rows = "".join(row(c.toc.title, c.toc.chapter_id, str(c.toc.number)) for c in group)
        yield f'<div class="part"><h2>{escape(part)}</h2>{rows}</div>'
    if source.includes_epilogue(chapters):
        yield row("Epilogue", "epilogue")
    yield row("Glossary and Index", "appendix")


def appendix(chapters):
    terms = source.glossary(chapters, web=True)
    letters = "".join(f'<a href="#letter-{key}">{key}</a>' for key in terms)
    yield f'<nav class="alphabet">{letters}</nav>'
    for letter, group in terms.items():
        yield f'<h2 id="letter-{letter}">{letter}</h2>'
        for name, definitions in group.items():
            paragraphs = "".join(f'<p>{build.inline_md(d)}</p>' for d in definitions)
            yield (f'<div class="definition" id="term-{source.slugify(name)}">'
                   f'<h3>{escape(name)}</h3><div>{paragraphs}</div></div>')


def manuscript(chapters, rendered, title, subtitle):
    author = f'<a href="{escape(BOOK["author_url"])}">{escape(BOOK["author"])}</a>'
    credits = "<br>".join(build.inline_md(line) for line in (source.TEXT_CREDIT, source.EXCERPT_CREDIT))
    yield f'''<template data-key="cover" data-title="{escape(title)}">
      <div class="cover">
        <img class="flourish" alt="" src="{ASSETS.as_uri()}/press/flourish.svg">
        <h1>{escape(title)}</h1><p>{escape(subtitle)}</p>
        <img class="seal" alt="" src="{ASSETS.as_uri()}/press/divider.svg">
        <div class="byline">{author}</div>{escape(BOOK["affiliation"])}
        <div class="version">{escape(source.BOOK_VERSION)}</div>
        <div class="imprint">{credits}</div>
      </div></template>'''
    yield '<template data-key="contents" data-title="Contents">' + "".join(contents(chapters)) + '</template>'
    if chapters[0].toc.number == 1:
        prose, _ = build.markdown_blocks_to_html(source.prologue_text().splitlines())
        yield ('<template data-key="prologue" data-art="contents" data-title="Prologue">'
               + chapter_reader.introduction(prose) + '</template>')
    entries = {e["chapter_id"]: e for e in build.book_entries(BOOK["parts"])}
    for doc in chapters:
        c = doc.toc
        key = entries[c.chapter_id]["chapter_key"]
        body = rendered[c.chapter_id].body_html
        yield (f'<template data-key="{c.chapter_id}" data-number="{c.number}" '
               f'data-backing="{escape(c.backing)}" data-art="{key}" data-part="{escape(c.part)}" '
               f'data-title="{escape(c.title)}">{body}</template>')
    if source.includes_epilogue(chapters):
        art = BOOK["parts"][0]["chapters"][0]["chapter_key"]
        yield (f'<template data-key="epilogue" data-art="{art}" data-title="Epilogue">'
               + build.epilogue_body() + '</template>')
    yield ('<template data-key="appendix" data-title="Glossary and Index">'
           + "".join(appendix(chapters)) + '</template>')


def compose(work, chapters, rendered, title, subtitle):
    styles = "".join(f'<link rel="stylesheet" href="{path.as_uri()}">'
                     for path in (ASSETS / "reader.css", ASSETS / "press/reader.css", PRINT / "book.css"))
    # A template is inert. Only print content is moved out of it, never scripts or lab controls.
    document = (f'<!DOCTYPE html><html lang="en" data-accent="rust"><meta charset="utf-8">'
                f'<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; '
                f'style-src file: \'unsafe-inline\'; img-src file: data:; font-src file:">'
                f'<title>{escape(title)}</title>{styles}<style>{print_fonts(work)}</style>'
                f'<body>{press.PATTERNS}<main></main>'
                + "".join(manuscript(chapters, rendered, title, subtitle)) + '</body></html>')
    path = work / "volume.html"
    path.write_text(document, encoding="utf-8")
    with sync_playwright() as engine, engine.chromium.launch() as browser:
        page = browser.new_page(viewport={"width": 816, "height": 1056}, offline=True)
        page.emulate_media(media="print")
        page.goto(path.as_uri())
        result = page.evaluate((PRINT / "paginate.js").read_text(encoding="utf-8"), {
            "assets": ASSETS.as_uri(), "book": BOOK["title"], "author": BOOK["author"],
            "url": BOOK["author_url"], "affiliation": BOOK["affiliation"],
            "web": "https://jarulraj.github.io/buzzdb-book/chapters/",
        })
        if result["warnings"]:
            raise ValueError(f"Invalid links or overflowing PDF content: {result['warnings'][:8]}")
        print(f"Typeset {result['pageCount']} pages", flush=True)
        page.pdf(path=work / "volume.pdf", prefer_css_page_size=True, print_background=True, tagged=True)
        return result


def build_pdf(chapters, pdf_path, title, subtitle, rendered=None):
    pdf_path.parent.mkdir(parents=True, exist_ok=True)
    if rendered is None:
        rendered = build.load_chapters(BOOK)
    with TemporaryDirectory(dir=pdf_path.parent) as temporary:
        work = Path(temporary)
        result = compose(work, chapters, rendered, title, subtitle)
        finish(work, result, title, subtitle, work / "finished.pdf")
        (work / "finished.pdf").replace(pdf_path)


def finish(work, result, title, subtitle, output):
    """Keep Chromium's tagged content and turn cross-references into direct page links."""
    with pikepdf.open(work / "volume.pdf") as pdf:
        if len(pdf.pages) != result["pageCount"]:
            raise ValueError("Paginated sheet count disagrees with the printed page count")
        pdf.docinfo["/Title"] = title
        pdf.docinfo["/Author"] = BOOK["author"]
        pdf.docinfo["/Subject"] = subtitle
        pdf.docinfo["/Creator"] = BOOK["title"]
        for page in pdf.pages:
            for annotation in page.get("/Annots", []):
                dest = annotation.get("/Dest")
                if isinstance(dest, pikepdf.Name):
                    annotation.Dest = pdf.Root.Dests[dest]

        # Group chapters under their part, with sections collapsed by default.
        with pdf.open_outline() as outline:
            parents = {}
            current = None
            for level, label, page, y, *extra in result["bookmarks"]:
                if level == 1:
                    part = extra[0]
                    if part and part != current:
                        parents[0] = pikepdf.OutlineItem(part, page - 1)
                        outline.root.append(parents[0])
                    current = part
                item = pikepdf.OutlineItem(label, page - 1, "FitH", top=792 - y)
                item.is_closed = True
                siblings = outline.root if level == 1 and not current else parents[level-1].children
                siblings.append(item)
                parents[level] = item
        pdf.save(output, object_stream_mode=pikepdf.ObjectStreamMode.generate)
