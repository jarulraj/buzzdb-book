#!/usr/bin/env python3
from __future__ import annotations

import argparse
import html
import json
import re
import shutil
import textwrap
from collections import defaultdict
from dataclasses import dataclass
from itertools import groupby
from pathlib import Path
from typing import Any

import chapter_reader
import formulas
import export_book

ROOT = Path(__file__).resolve().parents[1]
SITE = Path(__file__).resolve().parent
PUBLIC = SITE / "public"
CHAPTERS = ROOT / "chapters"
GLOBAL_TOC = ROOT / "configs" / "global_toc.json"
DEFAULT_BUZZDB_COMMIT = "17979bd7aeebeb9255bdfca8cd2d519161549743"
SOURCE_REF_RE = re.compile(r"\b([0-9]{1,3}-buzzdb(?:-[A-Za-z0-9]+)?\.cpp):(\d+)(?:-(\d+))?")

SPECIAL_LABELS = {
    "Source snippets:": "Source evidence",
    "Source excerpts:": "Source evidence",
    "Lab source snippets:": "Lab source evidence",
    "Key invariants:": "Key invariants",
    "Walkthrough:": "Walkthrough",
    "Common misconceptions:": "Common misconceptions",
    "Coverage notes:": "Coverage notes",
    "Key terms:": "Key terms",
    "Outline:": "Outline",
}

@dataclass
class TocItem:
    sid: str
    title: str
    level: int
    number: str


@dataclass
class RenderedChapter:
    chapter_id: str
    slug: str
    title: str
    body_html: str
    toc: list[TocItem]
    source_path: Path
    source_commit: str


def slugify(value: str) -> str:
    value = value.lower()
    value = re.sub(r"[`'\u2019]", "", value)
    value = re.sub(r"[^a-z0-9]+", "-", value)
    return value.strip("-") or "section"


def source_url(path: str, start_line: int | str, end_line: int | str | None = None, commit: str = DEFAULT_BUZZDB_COMMIT) -> str:
    start = int(start_line)
    url = f"https://github.com/jarulraj/buzzdb/blob/{commit}/{path}#L{start}"
    if end_line and int(end_line) != start:
        url += f"-L{int(end_line)}"
    return url


def source_link(path: str, start_line: int | str, end_line: int | str | None = None, label: str | None = None, commit: str = DEFAULT_BUZZDB_COMMIT) -> str:
    label = label or f"{path}:{start_line}" + (f"-{end_line}" if end_line and int(end_line) != int(start_line) else "")
    return (
        f'<a class="source-link" href="{source_url(path, start_line, end_line, commit)}" '
        f'target="_blank" rel="noreferrer">{html.escape(label)}</a>'
    )


def linkify_source_refs(escaped_text: str, commit: str = DEFAULT_BUZZDB_COMMIT) -> str:
    def replace(match: re.Match[str]) -> str:
        path, start, end = match.group(1), match.group(2), match.group(3)
        return source_link(path, start, end, match.group(0), commit)
    return SOURCE_REF_RE.sub(replace, escaped_text)


def inline_md(text: str, commit: str = DEFAULT_BUZZDB_COMMIT) -> str:
    code_tokens: dict[str, str] = {}

    def stash_code(match: re.Match[str]) -> str:
        token = f"@@CODE{len(code_tokens)}@@"
        if formulas.is_formula(match[1]):
            code_tokens[token] = formulas.expression(match[1])
            return token
        escaped_code = html.escape(match[1])
        code_tokens[token] = f"<code>{linkify_source_refs(escaped_code, commit)}</code>"
        return token

    text = re.sub(r"`([^`]+)`", stash_code, text)
    text = html.escape(text)
    text = formulas.prose(text)
    # Restore only paired, attribute-free math tags. Code spans are still stashed.
    text = re.sub(r"&lt;(sub|sup)&gt;([^&<>]+)&lt;/\1&gt;", r"<\1>\2</\1>", text)
    text = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", r'<a href="\2">\1</a>', text)
    text = re.sub(r"\*\*([^*\n]+?)\*\*", r"<strong>\1</strong>", text)
    text = re.sub(r"(?<!\\)(?<!\*)\*(?!\s)([^*\n]*?\S)\*(?!\*)", r"<em>\1</em>", text)
    text = text.replace(r"\*", "*")
    text = linkify_source_refs(text, commit)
    for token, code_html in code_tokens.items():
        text = text.replace(token, code_html)
    return text

def unique_id(base: str, used: set[str]) -> str:
    candidate = slugify(base)
    if candidate not in used:
        used.add(candidate)
        return candidate
    i = 2
    while f"{candidate}-{i}" in used:
        i += 1
    used.add(f"{candidate}-{i}")
    return f"{candidate}-{i}"


def looks_like_source_caption(value: str) -> bool:
    return value.startswith("`") or bool(SOURCE_REF_RE.search(value))




def split_numbered_source_line(line: str) -> tuple[str, str] | None:
    raw = line.rstrip("\n\r")
    tab_match = re.match(r"^\s*(\d+)\t(.*)$", raw)
    if tab_match:
        return tab_match.group(1), tab_match.group(2).rstrip()
    space_match = re.match(r"^\s*(\d+) {1,4}(.*)$", raw)
    if space_match:
        return space_match.group(1), space_match.group(2).rstrip()
    number_only_match = re.match(r"^\s*(\d+)\s*$", raw)
    if number_only_match:
        return number_only_match.group(1), ""
    return None


def render_code_block(code_lines: list[str], code_lang: str, *, chapter_number=None,
                      caption=None, note="", commit=DEFAULT_BUZZDB_COMMIT) -> str:
    focus = set()
    fence = re.fullmatch(r"(\w+)\s+\{(\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*)\}", code_lang)
    if fence:
        code_lang = fence[1]
        for start, end in re.findall(r"(\d+)(?:-(\d+))?", fence[2]):
            focus.update(range(int(start), int(end or start) + 1))
    if chapter_number is not None:
        url = source_url(*caption.groups()[1:4], commit=commit) if caption else ""
        return chapter_reader.listing(code_lines, code_lang, focus, fence[2] if fence else "",
                                      caption, note, url, chapter_number)
    nonempty = [line for line in code_lines if line.strip()]
    numbered = [split_numbered_source_line(line) for line in nonempty]
    numbered_count = sum(1 for line in numbered if line is not None)
    is_numbered = bool(nonempty) and numbered_count >= max(1, int(len(nonempty) * 0.65))
    lang_class = f" language-{html.escape(code_lang)}" if code_lang else ""

    if is_numbered:
        rows = []
        for line in code_lines:
            split = split_numbered_source_line(line)
            if split:
                number, source = split
            else:
                number, source = "", line.rstrip()
            row_class = "code-row focused" if number and int(number) in focus else "code-row"
            rows.append(
                f'<span class="{row_class}">'
                f'<span class="code-line-no">{html.escape(number)}</span>'
                f'<span class="code-line-src">{html.escape(source)}</span>'
                '</span>'
            )
        return f'<pre class="code-block numbered"><code class="{lang_class.strip()}">{"".join(rows)}</code></pre>'

    dedented = textwrap.dedent("\n".join(code_lines)).strip("\n")
    content = "\n".join(chapter_reader.highlight(dedented.split("\n"), code_lang))
    return f'<pre class="code-block"><code class="{lang_class.strip()}">{content}</code></pre>'


def table_cells(row: str) -> list[str]:
    # Cardinalities such as `|Outer|` must stay in a single cell in both editions.
    if "```" in row:
        return [cell.strip() for cell in row.strip().strip("|").split("|")]
    return export_book.parse_table_row(row)


def table_alignment(separator: str) -> list[str]:
    alignments: list[str] = []
    for cell in table_cells(separator):
        compact = cell.replace(" ", "")
        if not re.fullmatch(r":?-{3,}:?", compact):
            return []
        if compact.startswith(":") and compact.endswith(":"):
            alignments.append("center")
        elif compact.endswith(":"):
            alignments.append("right")
        else:
            alignments.append("left")
    return alignments


def is_table_row(line: str) -> bool:
    stripped = line.strip()
    return stripped.startswith("|") and stripped.endswith("|") and stripped.count("|") >= 2


def is_valid_table(lines: list[str]) -> bool:
    return len(lines) >= 2 and bool(table_alignment(lines[1]))


def render_table(lines: list[str], commit: str = DEFAULT_BUZZDB_COMMIT) -> str:
    header = table_cells(lines[0])
    alignments = table_alignment(lines[1])
    body_rows = [table_cells(line) for line in lines[2:]]
    width = max([len(header), len(alignments), *(len(row) for row in body_rows)] or [0])

    def normalize(row: list[str]) -> list[str]:
        return row + [""] * (width - len(row))

    header = normalize(header)
    alignments = normalize(alignments)
    body_rows = [normalize(row) for row in body_rows]

    head_cells = []
    for index, cell in enumerate(header):
        align = alignments[index] or "left"
        head_cells.append(f'<th class="align-{align}">{inline_md(cell, commit)}</th>')
    body_html = []
    for row in body_rows:
        cells = []
        for index, cell in enumerate(row):
            align = alignments[index] or "left"
            cells.append(f'<td class="align-{align}">{inline_md(cell, commit)}</td>')
        body_html.append(f'<tr>{"".join(cells)}</tr>')

    return (
        '<div class="table-wrap"><table class="markdown-table">'
        f'<thead><tr>{"".join(head_cells)}</tr></thead>'
        f'<tbody>{"".join(body_html)}</tbody>'
        '</table></div>'
    )


def render_ordered_list(items: list[str], commit: str = DEFAULT_BUZZDB_COMMIT, start: int = 1) -> str:
    tag = "<ol>" if start == 1 else f'<ol start="{start}">'
    return tag + "".join(f"<li>{inline_md(item, commit)}</li>" for item in items) + "</ol>"


def render_unordered_list(items: list[str], commit: str = DEFAULT_BUZZDB_COMMIT) -> str:
    return "<ul>" + "".join(f"<li>{inline_md(item, commit)}</li>" for item in items) + "</ul>"


def render_blockquote(lines: list[str], commit: str = DEFAULT_BUZZDB_COMMIT) -> str:
    text = "\n".join(lines).strip()
    if check := export_book.parse_quick_check(text):
        statement, verdict, explanation = check
        return (
            f'<aside class="quick-check" data-answer="{verdict.lower()}">'
            '<h4>True or false?</h4>'
            f'<p>{inline_md(statement, commit)}</p>'
            '<div class="check-choices" hidden>'
            '<button type="button" data-choice="true" aria-pressed="false">True</button>'
            '<button type="button" data-choice="false" aria-pressed="false">False</button>'
            '</div><details><summary>Answer</summary>'
            f'<p><strong>{verdict}.</strong> {inline_md(explanation, commit)}</p></details></aside>'
        )
    cleaned = text.splitlines()
    title = ""
    if cleaned:
        heading = re.fullmatch(r"#{1,6}\s+(.+)|\*\*(Check Your Understanding)\*\*", cleaned[0])
        if heading:
            title = heading[1] or heading[2]
            cleaned.pop(0)

    # An item may contain its own list, SQL example or table. Render those as
    # blocks without adding exercise headings to the chapter's navigation.
    parts = []
    index = 0
    while index < len(cleaned):
        item = re.match(r"^(\d+)\.\s+(.+)", cleaned[index])
        if not item:
            start = index
            while index < len(cleaned) and not re.match(r"^\d+\.\s+", cleaned[index]):
                index += 1
            parts.append(markdown_blocks_to_html(cleaned[start:index], commit=commit)[0])
            continue

        parts.append("<ol>")
        while item:
            content = [item[2]]
            index += 1
            while index < len(cleaned) and (not cleaned[index].strip() or cleaned[index][0].isspace()):
                content.append(cleaned[index].lstrip())
                index += 1
            html_item = markdown_blocks_to_html(content, commit=commit)[0]
            parts.append(f'<li value="{item[1]}">{html_item}</li>')
            item = re.match(r"^(\d+)\.\s+(.+)", cleaned[index]) if index < len(cleaned) else None
        parts.append("</ol>")

    title_html = f'<h4>{inline_md(title, commit)}</h4>' if title else ""
    classes = "blockquote-callout"
    if title.strip().lower() == "check your understanding":
        classes += " exercise-callout"
    return f'<aside class="{classes}">{title_html}{"".join(parts)}</aside>'


def markdown_blocks_to_html(lines: list[str], collect_toc: bool = False, commit: str = DEFAULT_BUZZDB_COMMIT,
                            *, chapter_number: int | None = None) -> tuple[str, list[TocItem]]:
    reader = chapter_number is not None
    html_parts: list[str] = []
    toc: list[TocItem] = []
    used_ids: set[str] = set()
    paragraph: list[str] = []
    list_items: list[str] = []
    ordered_items: list[str] = []
    ordered_start = 1
    blockquote_lines: list[str] = []
    table_lines: list[str] = []
    in_code = False
    code_lang = ""
    code_lines: list[str] = []
    listing_caption = None
    listing_note = ""
    tool_id = None
    in_problem = False
    section_open = False
    in_terms = False
    section_number = 0
    subsection_number = 0
    subsubsection_number = 0

    def finish_problem() -> None:
        nonlocal in_problem
        if in_problem:
            html_parts.append(
                '<details class="visual-problem" id="visual-problem" hidden>'
                '<summary>Work through a visual example</summary>'
                '<div class="pr-panel"></div></details>'
            )
            in_problem = False

    def flush_paragraph() -> None:
        nonlocal paragraph, listing_note
        if paragraph:
            text = " ".join(part.strip() for part in paragraph).strip()
            if listing_caption:
                listing_note += f"<p>{inline_md(text, commit)}</p>"
            elif in_terms and text:
                name, _ = export_book.glossary_term(text)
                anchor = "term-" + export_book.slugify(name)
                html_parts.append(f'<p id="{anchor}">{inline_md(text, commit)}</p>')
            elif text:
                # Preserve adjacent derivation steps, while reflowing ordinary prose.
                runs = []
                for equation, group in groupby(paragraph, key=formulas.display):
                    if equation:
                        runs.extend(f'<span class="equation">{inline_md(line, commit)}</span>' for line in group)
                    else:
                        runs.append(inline_md(" ".join(group), commit))
                html_parts.append("<p>" + "".join(runs) + "</p>")
            paragraph = []

    def flush_list() -> None:
        nonlocal list_items
        if list_items:
            html_parts.append(render_unordered_list(list_items, commit))
            list_items = []

    def flush_ordered_list() -> None:
        nonlocal ordered_items
        if ordered_items:
            html_parts.append(render_ordered_list(ordered_items, commit, ordered_start))
            ordered_items = []

    def flush_blockquote() -> None:
        nonlocal blockquote_lines
        if blockquote_lines:
            html_parts.append(render_blockquote(blockquote_lines, commit))
            blockquote_lines = []

    def flush_code() -> None:
        nonlocal code_lines, code_lang, listing_caption, listing_note
        html_parts.append(render_code_block(code_lines, code_lang, chapter_number=chapter_number,
                                            caption=listing_caption, note=listing_note, commit=commit))
        listing_caption = None
        listing_note = ""
        code_lines = []
        code_lang = ""

    def flush_table() -> None:
        nonlocal table_lines, paragraph
        if not table_lines:
            return
        if is_valid_table(table_lines):
            html_parts.append(render_table(table_lines, commit))
        else:
            paragraph.extend(line.strip() for line in table_lines)
        table_lines = []

    def flush_text_runs() -> None:
        flush_blockquote()
        flush_paragraph()
        flush_list()
        flush_ordered_list()

    for raw in lines:
        line = raw.rstrip("\n")
        stripped = line.strip()

        if in_code:
            if stripped.startswith("```"):
                flush_code()
                in_code = False
            else:
                code_lines.append(line)
            continue

        if stripped.startswith("```"):
            flush_table()
            flush_text_runs()
            in_code = True
            code_lang = stripped[3:].strip()
            continue

        if stripped.startswith(">"):
            flush_table()
            flush_paragraph()
            flush_list()
            flush_ordered_list()
            blockquote_lines.append(stripped[1:].removeprefix(" "))
            continue

        if not stripped:
            flush_table()
            flush_text_runs()
            continue

        flush_blockquote()

        if re.fullmatch(r"[-*_](?:\s*[-*_]){2,}", stripped):
            flush_table()
            flush_paragraph()
            flush_list()
            flush_ordered_list()
            html_parts.append('<hr class="section-break" />')
            continue

        if is_table_row(stripped):
            flush_paragraph()
            flush_list()
            flush_ordered_list()
            table_lines.append(stripped)
            continue

        flush_table()

        if stripped.startswith("#### "):
            flush_paragraph()
            flush_list()
            flush_ordered_list()
            caption = stripped[5:].strip()
            if reader and (match := chapter_reader.CAPTION.fullmatch(caption)):
                if match[5] in chapter_reader.SIMULATORS:
                    tool_id, title, *options = chapter_reader.SIMULATORS[match[5]]
                    html_parts.append(chapter_reader.simulator(tool_id, title, *options, number=chapter_number))
                    toc.append(TocItem(sid=tool_id, title=title, level=3, number=""))
                listing_caption = match
                continue
            if looks_like_source_caption(caption):
                anchor = re.search(r' <a id="([a-z][a-z0-9-]*)"></a>$', caption)
                target = ""
                if anchor:
                    target = f' id="{anchor[1]}"'
                    caption = caption[:anchor.start()]
                caption_html = inline_md(caption, commit)
                if anchor:
                    caption_html = re.sub(r"^(<code>[^<]+</code>)", rf'<a href="#{anchor[1]}">\1</a>', caption_html)
                html_parts.append(f'<p class="source-caption"{target}>{caption_html}</p>')
            else:
                subsubsection_number += 1
                if section_number and subsection_number:
                    number = f"{section_number}.{subsection_number}.{subsubsection_number}"
                elif section_number:
                    number = f"{section_number}.{subsubsection_number}"
                else:
                    number = str(subsubsection_number)
                sid = unique_id(caption, used_ids)
                if reader:
                    number = f"{chapter_number}.{number}"
                if collect_toc:
                    toc.append(TocItem(sid=sid, title=caption, level=4, number=number))
                html_parts.append(
                    f'<h4 id="{sid}"><span class="heading-number">{html.escape(number)}</span>'
                    f'<span class="heading-text">{inline_md(caption, commit)}</span></h4>'
                )
            continue

        if stripped.startswith("### "):
            flush_paragraph()
            flush_list()
            flush_ordered_list()
            finish_problem()
            title = stripped[4:].strip()
            sid = unique_id(title, used_ids)
            subsection_number += 1
            subsubsection_number = 0
            number = f"{section_number}.{subsection_number}" if section_number else str(subsection_number)
            if reader:
                number = f"{chapter_number}.{number}"
            if collect_toc:
                toc.append(TocItem(sid=sid, title=title, level=3, number=number))
            html_parts.append(
                f'<h3 id="{sid}"><span class="heading-number">{html.escape(number)}</span>'
                f'<span class="heading-text">{inline_md(title, commit)}</span></h3>'
            )
            in_problem = bool(tool_id and title.startswith("Cumulative Problem:"))
            continue

        if stripped.startswith("## "):
            flush_paragraph()
            flush_list()
            flush_ordered_list()
            finish_problem()
            if section_open:
                html_parts.append("</section>")
            title = stripped[3:].strip()
            in_terms = title == "Key Terms"
            sid = unique_id(title, used_ids)
            if reader:
                title = title.removeprefix("Introduction: ")
            section_number += 1
            subsection_number = 0
            subsubsection_number = 0
            number = str(section_number)
            if reader:
                number = f"{chapter_number}.{number}"
            if collect_toc:
                toc.append(TocItem(sid=sid, title=title, level=2, number=number))
            html_parts.append(
                f'<section class="chapter-section" id="{sid}"><h2>'
                f'<span class="heading-number">{html.escape(number)}</span>'
                f'<span class="heading-text">{inline_md(title, commit)}</span></h2>'
            )
            section_open = True
            continue

        if stripped in SPECIAL_LABELS:
            flush_paragraph()
            flush_list()
            flush_ordered_list()
            label = SPECIAL_LABELS[stripped]
            cls = "artifact-heading" if "Source" in label else "micro-heading"
            html_parts.append(f'<h3 class="{cls}">{html.escape(label)}</h3>')
            continue

        if stripped.startswith("Evidence:"):
            flush_paragraph()
            flush_list()
            flush_ordered_list()
            html_parts.append(f'<aside class="evidence-note">{inline_md(stripped, commit)}</aside>')
            continue

        if stripped.startswith("Expected observation:"):
            flush_paragraph()
            flush_list()
            flush_ordered_list()
            rest = stripped[len("Expected observation:"):].strip()
            html_parts.append(f'<p class="observation"><strong>Expected observation.</strong> {inline_md(rest, commit)}</p>')
            continue

        if stripped.startswith("Section focus:"):
            flush_paragraph()
            flush_list()
            flush_ordered_list()
            rest = stripped[len("Section focus:"):].strip()
            html_parts.append(f'<p class="section-focus">{inline_md(rest, commit)}</p>')
            continue

        ordered_match = re.match(r"^(\d+)\.\s+(.*)$", stripped)
        if ordered_match:
            flush_paragraph()
            flush_list()
            if reader and not ordered_items:
                ordered_start = int(ordered_match[1])
            ordered_items.append(ordered_match[2].strip())
            continue

        unordered_match = re.match(r"^[-*]\s+(.*)$", stripped)
        if unordered_match:
            flush_paragraph()
            flush_ordered_list()
            list_items.append(unordered_match.group(1).strip())
            continue

        if ordered_items and (line.startswith("  ") or line.startswith("\t")):
            nested_marker = re.match(r"^[-*]\s+(.*)$", stripped)
            ordered_items[-1] += " " + (nested_marker.group(1).strip() if nested_marker else stripped)
            continue

        if list_items and (line.startswith("  ") or line.startswith("\t")):
            nested_marker = re.match(r"^[-*]\s+(.*)$", stripped)
            list_items[-1] += " " + (nested_marker.group(1).strip() if nested_marker else stripped)
            continue

        flush_list()
        flush_ordered_list()
        paragraph.append(stripped)

    if in_code:
        flush_code()
    flush_table()
    flush_text_runs()
    finish_problem()
    if section_open:
        html_parts.append("</section>")
    return "\n".join(html_parts), toc



def load_chapters(toc_data: dict) -> dict[str, RenderedChapter]:
    pins = json.loads((CHAPTERS / "buzzdb_revisions.json").read_text(encoding="utf-8"))
    chapters = {}
    for entry in book_entries(toc_data["parts"]):
        chapter_id = entry["chapter_id"]
        chapter_number = entry["chapter_number"]
        directory = f"chapter{chapter_number:02d}"
        md_path = CHAPTERS / directory / "chapter.md"
        lines = md_path.read_text(encoding="utf-8").splitlines()
        commit = pins[directory]
        if not re.fullmatch(r"[0-9a-f]{40}", commit):
            raise ValueError(f"Invalid BuzzDB revision for {directory}")
        first_section = next(i for i, line in enumerate(lines) if line.startswith("## "))
        introduction, _ = markdown_blocks_to_html(lines[1:first_section], commit=commit)
        body_html, toc = markdown_blocks_to_html(
            lines[first_section:], collect_toc=True, commit=commit,
            chapter_number=chapter_number,
        )
        chapters[chapter_id] = RenderedChapter(
            chapter_id=chapter_id,
            slug=chapter_id,
            title=entry["title"],
            body_html=chapter_reader.introduction(introduction) + "\n" + body_html,
            toc=toc,
            source_path=md_path,
            source_commit=commit,
        )
    # Markdown uses chapter directories; the reader serves pages under their slugs.
    slugs = {chapter.source_path.parent.name: chapter.slug for chapter in chapters.values()}
    for chapter in chapters.values():
        chapter.body_html = re.sub(
            r'href="\.\./(chapter\d+)/chapter\.md#',
            lambda match: f'href="../{slugs[match[1]]}/index.html#' if match[1] in slugs else match[0],
            chapter.body_html,
        )
    return chapters


def chapter_row(entry: dict, chapter: RenderedChapter | None) -> str:
    number = entry["chapter_number"]
    title = html.escape(entry["title"])
    backing = html.escape(entry.get("backing", ""))
    label = (f'<span class="book-number">{number}</span><span>{title}</span>'
             f'<span class="versions">{backing}</span>')
    if not chapter:
        return f'<li><span class="book-link">{label}</span></li>'

    href = f"chapters/{chapter.slug}/index.html"
    links = []
    for item in chapter.toc:
        if item.level > 3 or item.title.strip().lower() in {"check your understanding", "benchmark questions"}:
            continue
        links.append(
            f'<li class="level-{item.level}"><a href="{href}#{item.sid}">'
            f'<span>{html.escape(item.number)}</span><span>{inline_md(item.title, chapter.source_commit)}</span></a></li>'
        )
    toggle = outline = ""
    if links:
        toggle = (f'<button aria-label="Toggle sections for chapter {number}" title="Toggle sections" '
                  f'aria-expanded="false" aria-controls="sections-{number}">{chapter_reader.icon("ChevronDown")}</button>')
        outline = f'<ol id="sections-{number}" class="book-sections" hidden>{"".join(links)}</ol>'
    return (f'<li><div class="book-row"><a class="book-link" href="{href}">{label}</a>{toggle}</div>'
            f'{outline}</li>')


def book_entries(parts):
    return [dict(entry, part=part["title"], part_id=slugify(part["title"]))
            for part in parts for entry in part["chapters"]]


def render_index(toc_data: dict, generated: dict[str, RenderedChapter]) -> str:
    parts = toc_data.get("parts") or []
    if not parts:
        by_part: dict[str, list[dict]] = defaultdict(list)
        for ch in toc_data.get("chapters", []):
            by_part[ch.get("part", "Book")].append(ch)
        parts = [{"title": part, "chapters": items} for part, items in by_part.items()]

    body = []
    for part in parts:
        anchor = slugify(part["title"])
        title = html.escape(part["title"])
        link = f'<a href="#{anchor}">{title}</a>'
        rows = [chapter_row(entry, generated.get(entry["chapter_id"])) for entry in part["chapters"]]
        controls = ""
        if not body:
            controls = (f'<button id="all-sections" title="Toggle all chapter outlines">'
                        f'{chapter_reader.icon("ListTree")}<span>Expand all</span></button>')
        body.append(
            f'<section class="book-part" id="{anchor}"><div class="part-row"><h2>{link}</h2>{controls}</div>'
            f'<ol class="book-chapters">{"".join(rows)}</ol></section>'
        )

    body.append(
        '<section class="book-part" id="epilogue-entry"><div class="part-row">'
        '<h2><a href="epilogue.html">Epilogue</a></h2></div></section>'
        '<section class="book-part" id="appendix-entry"><div class="part-row">'
        '<h2><a href="appendix.html">Appendix: Glossary and Index</a></h2></div></section>'
    )
    info = (
        f'<div class="book-info"><strong>{html.escape(toc_data["subtitle"])}</strong>'
        f'<a href="{html.escape(toc_data["author_url"])}" rel="author">{html.escape(toc_data["author"])}</a><br>'
        f'{html.escape(toc_data["affiliation"])}'
        '</div>'
    )
    prologue = (
        '<section class="book-part" id="prologue-entry"><div class="part-row">'
        '<h2><a href="prologue.html">Prologue</a></h2></div></section>'
    )
    entries = [entry for entry in book_entries(parts) if entry["chapter_id"] in generated]
    return chapter_reader.reader_page(
        page="contents", root="", title=html.escape(toc_data["title"]),
        breadcrumbs='<a href="#top" aria-current="page">Contents</a>',
        actions='<a class="next" href="prologue.html" title="Prologue" aria-label="Prologue">@icon(ArrowRight)</a>',
        search="Search contents", sections=chapter_reader.book_outline(entries), body=info + prologue + "".join(body),
        contribution=chapter_reader.contribution_footer(GLOBAL_TOC, "Table of Contents", "index.html"),
        footer='<a class="next" href="prologue.html">Prologue @icon(ArrowRight)</a>',
    )


def prologue_body() -> str:
    """Use the same numbered Markdown notes in the web reader and the printed book."""
    source = export_book.prologue_text()
    definition = re.compile(r"^\[\^(\d+)\]: (.+)$", re.M)
    prose, _ = markdown_blocks_to_html(definition.sub("", source).splitlines())
    for number, text in definition.findall(source):
        marker = f"[^{number}]"
        if prose.count(marker) != 1:
            raise ValueError(f"Expected one reference to prologue footnote {number}")
        ref = (f'<sup><a role="doc-noteref" id="ref-{number}" href="#note-{number}" '
               f'aria-label="Footnote {number}">{number}</a></sup>')
        prose = prose.replace(marker, ref)
        prose += (f'<aside class="prose-note" role="doc-footnote" id="note-{number}">'
                  f'<p><a role="doc-backlink" href="#ref-{number}" aria-label="Back to reference {number}">'
                  f'{number}</a> {inline_md(text)}</p></aside>')
    if re.search(r"\[\^\d+\]", prose):
        raise ValueError("Undefined prologue footnote")
    return chapter_reader.introduction(prose)


def render_prologue(entries: list[dict]) -> str:
    return chapter_reader.reader_page(
        page="prologue", root="", kicker=html.escape(export_book.BOOK_TITLE), title="Prologue",
        breadcrumbs=('<a href="index.html">Contents</a>@icon(ChevronRight)'
                     '<a href="#top" aria-current="page">Prologue</a>'),
        actions=('<a class="up" href="index.html" title="Contents" aria-label="Contents">@icon(ArrowUp)</a>'
                 + chapter_reader.chapter_link(entries[0], "next", base="chapters/")),
        search="Search prologue", sections=chapter_reader.book_outline(entries, page="prologue"),
        body=prologue_body(),
        art_key="contents", art_alt="An open book showing a database.",
        contribution=chapter_reader.contribution_footer(export_book.PROLOGUE, "Prologue", "prologue.html"),
        footer=chapter_reader.chapter_link(entries[0], "next", footer=True, base="chapters/"),
    )


def epilogue_body() -> str:
    prose, _ = markdown_blocks_to_html(export_book.epilogue_text(web=True).splitlines())
    return chapter_reader.introduction(prose)


def render_epilogue(entries: list[dict]) -> str:
    art = entries[0]["chapter_key"]
    return chapter_reader.reader_page(
        page="epilogue", root="", kicker=html.escape(export_book.BOOK_TITLE), title="Epilogue",
        breadcrumbs=('<a href="index.html">Contents</a>@icon(ChevronRight)'
                     '<a href="#top" aria-current="page">Epilogue</a>'),
        actions=(chapter_reader.chapter_link(entries[-1], "previous", base="chapters/")
                 + '<a class="up" href="index.html" title="Contents" aria-label="Contents">@icon(ArrowUp)</a>'
                   '<a class="next" href="appendix.html" aria-label="Appendix" title="Glossary and Index">'
                   '@icon(ArrowRight)</a>'),
        search="Search epilogue", sections=chapter_reader.book_outline(entries, page="epilogue"),
        body=epilogue_body(), art_key=art, art_alt=chapter_reader.ILLUSTRATIONS[art],
        contribution=chapter_reader.contribution_footer(export_book.EPILOGUE, "Epilogue", "epilogue.html"),
        footer='<a class="next" href="appendix.html"><small>Appendix @icon(ArrowRight)</small>Glossary and Index</a>',
    )


def render_appendix(entries: list[dict]) -> str:
    chapters = export_book.load_chapters([entry["chapter_number"] for entry in entries],
                                         export_book.load_toc(GLOBAL_TOC))
    groups = export_book.glossary(chapters, web=True)
    letters = "".join(f'<a href="#letter-{letter}">{letter}</a>' for letter in groups)
    body = [f'<nav class="alphabet" aria-label="Glossary letters">{letters}</nav>']
    for letter, terms in groups.items():
        body.append(f'<section class="letter" id="letter-{letter}"><h2>{letter}</h2>')
        for name, definitions in terms.items():
            anchor = "term-" + export_book.slugify(name)
            paragraphs = "".join(f"<p>{inline_md(text)}</p>" for text in definitions)
            body.append(f'<div class="term" id="{anchor}">'
                        f'<h3><a href="#{anchor}">{html.escape(name)}</a></h3><div>{paragraphs}</div></div>')
        body.append("</section>")
    return chapter_reader.reader_page(
        page="appendix", root="", kicker="Appendix", title="Glossary and Index",
        breadcrumbs=('<a href="index.html">Contents</a>@icon(ChevronRight)'
                     '<a href="#top" aria-current="page">Appendix</a>'),
        actions=('<a class="previous" href="epilogue.html" aria-label="Epilogue" title="Epilogue">@icon(ArrowRight)</a>'
                 '<a class="up" href="index.html" title="Contents" aria-label="Contents">@icon(ArrowUp)</a>'),
        search="Search glossary", sections=chapter_reader.book_outline(entries, page="appendix"),
        body="".join(body), art_key="contents", art_alt="An open book showing a database.",
        contribution=chapter_reader.contribution_footer(export_book.APPENDIX, "Glossary and Index", "appendix.html"),
        footer='<a href="index.html">Contents</a>',
    )


def render_chapter(chapter: RenderedChapter, toc_data: dict | None = None) -> str:
    if toc_data is None:
        toc_data = json.loads(GLOBAL_TOC.read_text(encoding="utf-8"))
    return chapter_reader.page(chapter, book_entries(toc_data["parts"]), inline_md)


def write_site(toc_data: dict, generated: dict[str, RenderedChapter]) -> None:
    downloads = PUBLIC / "downloads"
    downloads.mkdir(parents=True, exist_ok=True)
    for artifact in (export_book.PDF_OUT, export_book.TOKENSMITH_OUT, export_book.MANIFEST_OUT):
        shutil.copyfile(artifact, downloads / artifact.name)
    (PUBLIC / "static").mkdir(parents=True, exist_ok=True)
    for name in ("LICENSE", "LICENSE-CODE", "NOTICE"):
        shutil.copyfile(ROOT / name, PUBLIC / "static" / f"{name}.txt")
    for name in ("reader.css", "reader.js", "replacement.css", "replacement.js",
                 "practice.js", "practice-reader.js", "practice.css", "decisions.js", "activities.js",
                 "replay.css", "replay.js", "replay-storage.js", "replay-execution.js",
                 "replay-transactions.js", "replay-plans.js",
                 "structures.css", "structures.js", "structure-reader.js", "traces.js", "trace-reader.js",
                 "trace.css", "experiments.js", "rtree.js", "rtree-reader.js", *(f"{k}.js" for k in chapter_reader.LABS),
                 "buzzdb.png", "LUCIDE-LICENSE.txt"):
        shutil.copyfile(chapter_reader.ASSETS / name, PUBLIC / "static" / name)
    shutil.copytree(chapter_reader.ASSETS / "press", PUBLIC / "static" / "press", dirs_exist_ok=True)
    art = PUBLIC / "static" / "illustrations"
    art.mkdir(exist_ok=True)
    for key in ("contents", *chapter_reader.ILLUSTRATIONS):
        shutil.copyfile(chapter_reader.ASSETS / "illustrations" / f"{key}.webp", art / f"{key}.webp")
    (PUBLIC / "index.html").write_text(render_index(toc_data, generated), encoding="utf-8")
    entries = book_entries(toc_data["parts"])
    (PUBLIC / "prologue.html").write_text(render_prologue(entries), encoding="utf-8")
    (PUBLIC / "epilogue.html").write_text(render_epilogue(entries), encoding="utf-8")
    (PUBLIC / "appendix.html").write_text(render_appendix(entries), encoding="utf-8")
    for chapter in generated.values():
        out = PUBLIC / "chapters" / chapter.slug
        out.mkdir(parents=True, exist_ok=True)
        (out / "index.html").write_text(render_chapter(chapter, toc_data), encoding="utf-8")
    print(f"Built {len(generated)} chapter page(s) in {PUBLIC}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Build the reader and its downloads.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--preview", metavar="RUN_ID", help="Use the checked PDF from a Book run on main.")
    mode.add_argument("--reviewed", metavar="RUN_ID:PDF_SHA256", help="Require the exact reviewed PDF.")
    args = parser.parse_args()
    toc_data = json.loads(GLOBAL_TOC.read_text(encoding="utf-8"))
    generated = load_chapters(toc_data)
    if args.preview is None and args.reviewed is None:
        export_book.main([], rendered=generated)
    else:
        import book_preview
        reviewed = args.reviewed is not None
        receipt = book_preview.restore(args.reviewed if reviewed else args.preview, reviewed=reviewed)
    write_site(toc_data, generated)
    if args.preview is not None:
        book_preview.save_preview(receipt)


if __name__ == "__main__":
    main()
