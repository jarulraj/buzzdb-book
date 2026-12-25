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

ASSETS = Path(__file__).with_name("reader")
ROOT = ASSETS.parents[1]
BOOK = json.loads((ROOT / "configs" / "global_toc.json").read_text(encoding="utf-8"))
BOOK_REPO = BOOK["repository"]
ILLUSTRATIONS = json.loads((ASSETS / "illustrations.json").read_text(encoding="utf-8"))
CAPTION = re.compile(r'^`([^`]+)` in `([^:]+):(\d+)-(\d+)` <a id="([a-z][a-z0-9-]*)"></a>$')


def icon(name):
    return f'<svg class="icon" aria-hidden="true"><use href="#i-{name}"/></svg>'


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


def listing(lines, language, focus, focus_label, caption, note, source_url):
    drawing = diagram(lines, language)
    if drawing is not None:
        return web_diagram(drawing, lines)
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
        stamp = (f'Last updated <time datetime="{day}">{day:%b} {day.day}, {day.year}</time>'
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


def reader_page(**fields):
    template = Template((ASSETS / "chapter.html").read_text())
    title = (html.escape(BOOK["title"] + ": " + BOOK["subtitle"]) if fields["page"] == "contents"
             else fields["title"] + " &#183; " + html.escape(BOOK["title"]))
    document = template.substitute(icons=(ASSETS / "icons.svg").read_text(),
                                   page_title=title, author=html.escape(BOOK["author"]), **fields)
    return re.sub(r"@icon\((\w+)\)", lambda m: icon(m[1]), document)


def outline_group(link, children, target, label, opened, branch="subsections"):
    return (
        f'<div class="group"><div class="topic">{link}'
        f'<button aria-label="{label}" aria-controls="{target}" aria-expanded="{str(opened).lower()}">'
        f'{icon("ChevronDown")}</button></div>'
        f'<div id="{target}" class="{branch}"{"" if opened else " hidden"}>{"".join(children)}</div></div>'
    )


def book_outline(entries, current=None, sections=()):
    index = "../../index.html" if current else ""
    base = "../" if current else "chapters/"
    parts = []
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
    return "".join(parts)


def page(chapter, entries, inline_md):
    i = next(i for i, entry in enumerate(entries) if entry["chapter_id"] == chapter.chapter_id)
    entry = entries[i]
    previous = entries[i - 1] if i else None
    following = entries[i + 1] if i + 1 < len(entries) else None
    groups = []
    for item in chapter.toc:
        title = inline_md(item.title, chapter.source_commit)
        number = item.number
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
        actions=(section_nav + chapter_link(previous, "previous")
                 + f'<a class="up" href="{up}" title="Up to {part}" aria-label="Up to {part}">{icon("ArrowUp")}</a>'
                 + chapter_link(following, "next")),
        search="Search this chapter", sections=book_outline(entries, chapter.chapter_id, sections),
        body=chapter.body_html,
        art_key=html.escape(entry["chapter_key"]), art_alt=html.escape(ILLUSTRATIONS[entry["chapter_key"]]),
        contribution=contribution_footer(chapter.source_path, f"Chapter {number}: {chapter.title}",
                                         f"chapters/{chapter.slug}/index.html"),
        footer=chapter_link(following, "next", footer=True) or '<a href="../../index.html">Contents</a>',
    )
