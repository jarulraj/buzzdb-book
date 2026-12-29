from __future__ import annotations

import html
import json
import re
import subprocess
import sys
from datetime import date
from functools import lru_cache
from itertools import groupby
from pathlib import Path
from string import Template
from urllib.parse import urlencode

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from book_figures import diagram, web_diagram
import press

ASSETS = Path(__file__).with_name("reader")
ROOT = ASSETS.parents[1]
BOOK = json.loads((ROOT / "configs" / "global_toc.json").read_text(encoding="utf-8"))
BOOK_REPO = BOOK["repository"]
ILLUSTRATIONS = json.loads((ASSETS / "illustrations.json").read_text(encoding="utf-8"))
CAPTION = re.compile(r'^`([^`]+)` in `([^:]+):(\d+)-(\d+)` <a id="([a-z][a-z0-9-]*)"></a>$')


def icon(name):
    return f'<svg class="icon" aria-hidden="true"><use href="#i-{name}"/></svg>'


LABS = {
    "optimization": {
        "ch27-queryoptimizer-estimateequalityf-5252-5284": "Cardinality explorer",
        "ch28-queryoptimizer-chooseselingerlef-5565-5636": "Join order explorer",
        "ch29-rangetablescancost-rangeindexsca-5125-5133": "Access cost explorer",
        "ch30-memo-memogroup-memoexpression-4416-4454": "Memo explorer",
        "ch31-bloomfilter-4595-4624": "Runtime filter explorer",
    },
    "concurrency": {
        "ch21-lockmanager-compatible-2963-2965": "Lock explorer",
        "ch22-directedgraph-2908-2964": "Deadlock explorer",
        "ch23-twophaselockingpolicy-4250-4298": "Isolation explorer",
        "ch24-timestamporderingpolicy-4524-4587": "Validation explorer",
        "ch25-versionmanager-visibletupleforke-4260-4283": "Version explorer",
    },
    "recovery": {
        "ch16-checkbookinginvariant-2080-2129": "Transaction explorer",
        "ch17-recoverymanager-commit-789-810": "Shadow page explorer",
        "ch18-buffermanager-forcelogbeforepage-1061-1093": "Write-ahead log explorer",
        "ch19-recoverymanager-redopass-1615-1662": "Restart explorer",
        "ch20-recoverymanager-checkpoint-1589-1629": "Checkpoint explorer",
    },
    "execution": {
        "ch11-scanoperator-642-695": "Iterator explorer",
        "ch12-complexpredicate-820-856": "Predicate explorer",
        "ch13-hashaggregationoperator-open-986-1031": "Aggregation explorer",
        "ch14-executequery-1206-1270": "Query plan explorer",
        "ch26-sortmergejoinoperator-3274-3330": "Join explorer",
    },
    "foundations": {
        "ch1-buzzdb-18-44": "Sales explorer",
        "ch2-page-147-171": "Tuple explorer",
    },
}
SIMULATORS = {
    **{anchor: ("chapter-explorer", title, group, anchor.split("-")[0])
       for group, models in LABS.items() for anchor, title in models.items()},
    "ch3-storagemanager-load-storagemanag-332-354": ("storage-explorer", "Page I/O explorer"),
    "ch4-slottedpage-166-186": ("slotted-page-editor", "Slotted page editor"),
    "ch5-buffermanager-getpage-396-416": ("buffer-explorer", "Buffer pool explorer"),
    "ch6-main-671-701": ("replacement-simulator", "Replacement simulator"),
    "ch7-hashindex-488-515": ("access-explorer", "Access path explorer"),
    "ch8-hashindex-insertorupdate-515-536": ("hash-explorer", "Hash table explorer"),
    "ch9-bplustree-getvalue-602-619": ("bplus-tree-explorer", "B+ tree explorer"),
    "ch10-rtree-windowquery-rtree-knearest-110-147": ("index-explorer", "Index explorer"),
    "ch15-querycolumnarstorage-177-206": ("columns-explorer", "Column store explorer"),
}


def simulator(sid, title, group="", chapter="", *, number):
    icons = (ASSETS / "simulator-icons.svg").read_text(encoding="utf-8")
    scripts = ["practice", "practice-reader"]
    if number != 9:
        topic = ("storage" if number < 9 else "execution" if number <= 15
                 else "transactions" if number <= 25 else "plans")
        scripts.extend(["replay", f"replay-{topic}"])
    if number not in {6, 9, 19}:
        scripts.extend(["decisions", "activities"])
    if number == 7:
        scripts.append("traces")  # The monthly report also runs the v015 buffer model.
    assets = '<link rel="stylesheet" href="../../static/practice.css">'
    if number != 9:
        assets += '<link rel="stylesheet" href="../../static/replay.css">'
    assets += "".join(
        f'<script defer src="../../static/{name}.js"></script>' for name in scripts
    )
    if sid == "replacement-simulator":
        template = (ASSETS / "replacement.html").read_text(encoding="utf-8")
        data = (ASSETS / "replacement-oracle.json").read_text(encoding="utf-8")
        return icons + assets + template.replace("ORACLE_DATA", data.replace("<", "\\u003c"))
    template = Template((ASSETS / "structures.html").read_text(encoding="utf-8"))
    experiment = sid in {"columns-explorer", "access-explorer", "storage-explorer", "chapter-explorer"}
    trace = experiment or sid in {"buffer-explorer", "hash-explorer", "index-explorer"}
    extensions = ["rtree", "rtree-reader"] if sid == "index-explorer" else ([group] if group else [])
    controls = (ASSETS / ("trace.html" if trace else f"{sid}.html")).read_text(encoding="utf-8")
    return icons + assets + template.substitute(
        sid=sid, title=title, controls=controls, chapter=chapter, number=number,
        extension="".join(f'<script defer src="../../static/{name}.js"></script>' for name in extensions),
        model="experiments" if experiment else "traces" if trace else "structures",
        reader="trace" if trace else "structure",
        symbol="Database" if sid in {"slotted-page-editor", "buffer-explorer", "storage-explorer", "columns-explorer"} else "Network")


def highlight(lines, language):
    from pygments.lexers import get_lexer_by_name
    from pygments.token import Comment, Keyword, Name, Number, String

    # Tokenize the whole listing so multi-line comments and strings retain their color.
    source = "\n".join(lines) + "\n"
    output = []
    colors = {Comment: "comment", Keyword: "keyword", String: "string", Number: "number",
              Name.Class: "type", Name.Function: "function"}
    for pos, kind, value in get_lexer_by_name(language).get_tokens_unprocessed(source):
        if kind in Name and source.startswith("(", pos + len(value)):
            kind = Name.Function
        cls = next((cls for token, cls in colors.items() if kind in token), None)
        for i, part in enumerate(value.split("\n")):
            if i:
                output.append("\n")
            text = html.escape(part)
            output.append(f'<span class="{cls}">{text}</span>' if text and cls else text)
    return "".join(output).removesuffix("\n").split("\n")


def listing(lines, language, focus, focus_label, caption, note, source_url, chapter_number):
    drawing = diagram(lines, language)
    if drawing is not None:
        return web_diagram(drawing, lines, language, artwork=press.diagram_svg(drawing, lines),
                           caption=press.figure_caption(chapter_number, language, lines))
    label = {"cpp": "C++", "sql": "SQL"}.get(language, "")
    anchor = ""
    side = ""
    numbers = []
    head = ""
    if focus:
        pairs = [line.partition("\t") for line in lines]
        numbers = [n if tab and n.isdigit() else "" for n, tab, _ in pairs]
        lines = [src if number else line for number, line, (_, _, src) in zip(numbers, lines, pairs)]
    if caption:
        symbol, filename, _, _, slug = caption.groups()
        anchor = f' id="{slug}"'
        label = (f'<a class="file" href="{html.escape(source_url)}" target="_blank" rel="noreferrer">'
                 f'{icon("FileCode2")}{html.escape(filename)}{icon("ArrowUpRight")}</a>')
        head = (f'<a class="symbol" href="#{slug}">{html.escape(symbol)}</a>'
                f'<button data-action="link" aria-label="Copy link to listing" title="Copy link to listing">{icon("Link2")}</button>')
        start = next(i for i, number in enumerate(numbers) if number and int(number) in focus)
        ranges = focus_label.replace("-", "&ndash;").replace(",", ", ")
        side = (f'<figcaption style="--line:{start}"><a href="#{slug}">Lines {ranges}</a>'
                f'{note}</figcaption>')

    lines = [line.rstrip() for line in lines]
    if language in ("cpp", "sql", "python"):
        code = highlight(lines, language)
    else:
        code = [html.escape(line) for line in lines]
    if numbers:
        rows = []
        for number, text in zip(numbers, code, strict=True):
            cls = "line focus" if number and int(number) in focus else "line"
            rows.append(f'<span class="{cls}" data-line="{number}">{text}</span>')
        content = "".join(rows)
    else:
        content = "\n".join(code)
    copy = f'<button data-action="copy" aria-label="Copy code" title="Copy code">{icon("Copy")}</button>'
    bar = f'<div class="code-head">{label}{head}{copy}</div>' if label else ""
    return (f'<figure{anchor}><div class="listing">{bar}'
            f'<pre tabindex="0"><code>{content}</code></pre></div>{side}</figure>')


def chapter_link(entry, direction, footer=False, base="../"):
    if not entry:
        return ""
    title = html.escape(entry["title"])
    slug = entry["chapter_id"]
    label = f'{direction.capitalize()} chapter'
    if footer:
        content = f'<small>Chapter {entry["chapter_number"]} {icon("ArrowRight")}</small>{title}'
    else:
        content = f'<span>{label}</span>{icon("ArrowRight")}'
    return (f'<a class="{direction}" href="{base}{slug}/index.html" title="{title}" '
            f'aria-label="{label}: {title}">{content}</a>')


def git(*args):
    return subprocess.run(
        ["git", *args], cwd=ROOT, text=True, capture_output=True, check=True
    ).stdout.strip()


@lru_cache
def has_history():
    if not (ROOT / ".git").exists():
        return False
    return git("rev-parse", "--is-shallow-repository") == "false"


def page_revision(path):
    # A shallow checkout attributes unchanged chapters to the checkout boundary.
    if not has_history() or git("status", "--porcelain", "--", path):
        return None
    record = git("log", "-1", "--format=%H %cs", "--", path)
    if not record:
        return None
    sha, day = record.split()
    return sha, date.fromisoformat(day)


@lru_cache
def on_main(sha):
    return bool(git("branch", "--remotes", "--contains", sha, "--list", "origin/main"))


def contribution_footer(source, label, web_path):
    path = source.relative_to(ROOT).as_posix()
    revision = page_revision(path)
    links = [
        ("Pencil", "Edit this page", f"{BOOK_REPO}/edit/main/{path}"),
        ("History", "View history", f"{BOOK_REPO}/commits/main/{path}"),
    ]
    if revision:
        sha, day = revision
        stamp = (f'Last updated <time datetime="{day}">{day}</time>'
                 f'<span class="revision" title="{sha}">{icon("GitCommitHorizontal")}'
                 f'Revision <code>{sha[:7]}</code></span>')
    else:
        stamp = "Uncommitted changes" if has_history() else "Revision unavailable"
    local = ' data-local' if not revision or not on_main(sha) else ''
    issue = urlencode({
        "title": f"{label}: ",
        "body": (f"Page: {web_path}\nSource: {path}\n"
                 f"Revision: {revision[0] if revision else stamp}\n\n"
                 "What needs correcting?\n\nSuggested change:\n"),
    })
    links.append(("CircleAlert", "Report an issue", f"{BOOK_REPO}/issues/new?{issue}"))
    if revision:
        links.append(("Link2", "Permanent link", f"{BOOK_REPO}/blob/{sha}/{path}"))
    actions = "".join(
        f'<a href="{html.escape(url)}" target="_blank" rel="noopener noreferrer">{icon(symbol)}{title}</a>'
        for symbol, title, url in links
    )
    return (
        f'<section id="contribute" aria-label="Page contributions" data-source="{html.escape(path)}"{local}>'
        f'<div class="page-credit"><strong>{html.escape(label)}</strong><span>{stamp}</span></div>'
        f'<nav aria-label="Contribute on GitHub">{actions}</nav></section>'
    )


def introduction(prose):
    """Leave the opening letter in the searchable text, even with decorative initials."""
    match = re.match(r"<p>([A-Z])", prose)
    initial = f' data-initial="{match[1]}"' if match else ""
    return f'<div class="chapter-intro" id="overview"{initial}>{prose}</div>'


def reader_page(*, kicker="", art_key=None, art_alt="", **fields):
    template = Template((ASSETS / "chapter.html").read_text())
    kicker_html = f'<a class="kicker" href="#top">{kicker}</a>' if kicker else ""
    title = (html.escape(BOOK["title"] + ": " + BOOK["subtitle"]) if fields["page"] == "contents"
             else fields["title"] + " &#183; " + html.escape(BOOK["title"]))
    illustration = ""
    if art_key:
        illustration = (f'<img src="{fields["root"]}static/illustrations/{html.escape(art_key)}.webp" '
                        f'alt="{html.escape(art_alt)}" width="768" height="512">')
    document = template.substitute(
        icons=(ASSETS / "icons.svg").read_text() + press.PATTERNS,
        kicker=kicker_html, page_title=title, illustration=illustration,
        author=html.escape(BOOK["author"]),
        **fields,
    )
    return re.sub(r"@icon\((\w+)\)", lambda m: icon(m[1]), document)


def outline_group(link, children, target, label, opened, branch="subsections"):
    return (
        f'<div class="group"><div class="topic">{link}'
        f'<button aria-label="{label}" aria-controls="{target}" aria-expanded="{str(opened).lower()}">'
        f'{icon("ChevronDown")}</button></div>'
        f'<div id="{target}" class="{branch}"{"" if opened else " hidden"}>{"".join(children)}</div></div>'
    )


def book_outline(entries, current=None, sections=(), *, page="contents"):
    index = "../../index.html" if current else "index.html" if page != "contents" else ""
    base = "../" if current else "chapters/"
    root = "../../" if current else ""

    def standalone(slug, label):
        target = 'href="#top" aria-current="page"' if not current and page == slug else f'href="{root}{slug}.html"'
        return f'<a class="appendix-link" {target}>{label}</a>'

    parts = [standalone("prologue", "Prologue")]
    for (anchor, part), items in groupby(entries, key=lambda e: (e["part_id"], e["part"])):
        title = html.escape(part)
        link = f'<a href="{index}#{anchor}">{title}</a>'
        chapters = []
        for entry in items:
            number = entry["chapter_number"]
            slug = entry["chapter_id"]
            label = f'<span>{number}</span><span>{html.escape(entry["title"])}</span>'
            if slug == current:
                chapters.append(outline_group(
                    f'<a class="toc-chapter" href="#top" aria-current="page">{label}</a>',
                    [*sections, '<details id="examples" hidden><summary>Code listings</summary></details>'],
                    "chapter-sections", f"Toggle sections for chapter {number}", True, "chapter-sections",
                ))
            else:
                chapters.append(f'<a class="toc-chapter" href="{base}{slug}/index.html">{label}</a>')
        parts.append(outline_group(link, chapters, f"nav-{anchor}", f"Toggle chapters in {title}", True, "chapters"))
    parts.append(standalone("appendix", "Glossary and Index"))
    parts.append(standalone("epilogue", "Epilogue"))
    return "".join(parts)


def page(chapter, entries, inline_md):
    i = next(i for i, entry in enumerate(entries) if entry["chapter_id"] == chapter.chapter_id)
    entry = entries[i]
    previous = entries[i - 1] if i else None
    following = entries[i + 1] if i + 1 < len(entries) else None
    groups = []
    for item in chapter.toc:
        title = inline_md(item.title, chapter.source_commit)
        number = item.number or icon("Play")
        link = (f'<a href="#{item.sid}" class="level-{item.level}">'
                f'<span>{number}</span><span>{title}</span></a>')
        if item.level == 2:
            groups.append([link])
        else:
            groups[-1].append(link)
    number = entry["chapter_number"]
    sections = [
        outline_group(link, children, f"sub-{i}", f"Toggle subsections for {number}.{i+1}", i == 0)
        for i, (link, *children) in enumerate(groups)
    ]
    part = html.escape(entry["part"])
    up = f'../../index.html#{entry["part_id"]}'
    section_nav = (
        '<nav id="section-nav" aria-label="Section navigation">'
        '<a id="previous-section" aria-label="Previous section">@icon(ChevronRight)</a>'
        '<span class="section-label"><span class="section-number"></span><span class="section-name"></span></span>'
        '<a id="next-section" aria-label="Next section">@icon(ChevronRight)</a>'
        '</nav>'
    ) if sections else ""
    return reader_page(
        page="chapter", root="../../", kicker=f"Chapter {number}", title=html.escape(chapter.title),
        breadcrumbs=(f'<a href="../../index.html">Contents</a>{icon("ChevronRight")}'
                     f'<a class="part-link" href="{up}"><span>{part}</span></a>{icon("ChevronRight")}'
                     f'<a href="#top" aria-current="page">Chapter {number}</a>'),
        actions=(section_nav + (chapter_link(previous, "previous") if previous else
                 '<a class="previous" href="../../prologue.html" aria-label="Prologue" title="Prologue">'
                 '@icon(ArrowRight)</a>')
                 + f'<a class="up" href="{up}" title="Up to {part}" aria-label="Up to {part}">{icon("ArrowUp")}</a>'
                 + (chapter_link(following, "next") if following else
                    '<a class="next" href="../../appendix.html" aria-label="Appendix" title="Glossary and Index">'
                    '@icon(ArrowRight)</a>')),
        search="Search this chapter", sections=book_outline(entries, chapter.chapter_id, sections),
        body=chapter.body_html,
        art_key=entry["chapter_key"], art_alt=ILLUSTRATIONS[entry["chapter_key"]],
        contribution=contribution_footer(chapter.source_path, f"Chapter {number}: {chapter.title}",
                                         f"chapters/{chapter.slug}/index.html"),
        footer=chapter_link(following, "next", footer=True) or (
            '<a class="next" href="../../appendix.html"><small>Appendix @icon(ArrowRight)</small>Glossary and Index</a>'
        ),
    )
