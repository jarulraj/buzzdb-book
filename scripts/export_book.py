#!/usr/bin/env python3
from __future__ import annotations

import argparse
import hashlib
import html
import json
import re
import textwrap
import unicodedata
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

ROOT = Path(__file__).resolve().parents[1]
CHAPTERS = ROOT / "chapters"
PROLOGUE = CHAPTERS / "prologue.md"
APPENDIX = CHAPTERS / "appendix.md"
OUTPUT_ROOT = ROOT / "output"
GLOBAL_TOC_PATH = ROOT / "configs" / "global_toc.json"
PDF_OUT = OUTPUT_ROOT / "pdf" / "buzzdb-book.pdf"
TOKENSMITH_OUT = OUTPUT_ROOT / "tokensmith" / "buzzdb-book.tokensmith.md"
MANIFEST_OUT = OUTPUT_ROOT / "tokensmith" / "buzzdb-book.manifest.json"

BOOK = json.loads(GLOBAL_TOC_PATH.read_text(encoding="utf-8"))
BOOK_TITLE = BOOK["title"]
BOOK_SUBTITLE = BOOK["subtitle"]
BOOK_VERSION = f'Version {BOOK["version"]} ({BOOK["version_date"]})'
CREDITS = (
    "Original text and illustrations: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).",
    "Code: [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0). "
    "[BuzzDB](https://github.com/jarulraj/buzzdb) excerpts are abridged and annotated.",
)
MARKER_VERSION = "buzzdb-book-markers-v1"
MARKER_SAFETY_MAX_CHARS = 3600


def ensure_reportlab() -> None:
    global colors, TA_CENTER, TA_LEFT, TA_RIGHT, letter, ParagraphStyle, getSampleStyleSheet, inch
    global stringWidth, HRFlowable, KeepTogether, PageBreak, Paragraph, Preformatted
    global SimpleDocTemplate, Spacer, Table, TableStyle
    try:
        from reportlab.lib import colors as reportlab_colors
        from reportlab.lib.enums import TA_CENTER as reportlab_TA_CENTER
        from reportlab.lib.enums import TA_LEFT as reportlab_TA_LEFT
        from reportlab.lib.enums import TA_RIGHT as reportlab_TA_RIGHT
        from reportlab.lib.pagesizes import letter as reportlab_letter
        from reportlab.lib.styles import ParagraphStyle as reportlab_ParagraphStyle
        from reportlab.lib.styles import getSampleStyleSheet as reportlab_getSampleStyleSheet
        from reportlab.lib.units import inch as reportlab_inch
        from reportlab.pdfbase.pdfmetrics import stringWidth as reportlab_stringWidth
        from reportlab.platypus import HRFlowable as reportlab_HRFlowable
        from reportlab.platypus import KeepTogether as reportlab_KeepTogether
        from reportlab.platypus import PageBreak as reportlab_PageBreak
        from reportlab.platypus import Paragraph as reportlab_Paragraph
        from reportlab.platypus import Preformatted as reportlab_Preformatted
        from reportlab.platypus import SimpleDocTemplate as reportlab_SimpleDocTemplate
        from reportlab.platypus import Spacer as reportlab_Spacer
        from reportlab.platypus import Table as reportlab_Table
        from reportlab.platypus import TableStyle as reportlab_TableStyle
    except ModuleNotFoundError as exc:
        raise RuntimeError(
            "PDF export requires reportlab. Install project requirements or rerun with --skip-pdf "
            "to produce only the TokenSmith marker Markdown."
        ) from exc

    colors = reportlab_colors
    TA_CENTER = reportlab_TA_CENTER
    TA_LEFT = reportlab_TA_LEFT
    TA_RIGHT = reportlab_TA_RIGHT
    letter = reportlab_letter
    ParagraphStyle = reportlab_ParagraphStyle
    getSampleStyleSheet = reportlab_getSampleStyleSheet
    inch = reportlab_inch
    stringWidth = reportlab_stringWidth
    HRFlowable = reportlab_HRFlowable
    KeepTogether = reportlab_KeepTogether
    PageBreak = reportlab_PageBreak
    Paragraph = reportlab_Paragraph
    Preformatted = reportlab_Preformatted
    SimpleDocTemplate = reportlab_SimpleDocTemplate
    Spacer = reportlab_Spacer
    Table = reportlab_Table
    TableStyle = reportlab_TableStyle

BLOCK_START_RE = re.compile(
    r"^(#{1,6})\s+|^```|^\s*(?:[-*+]\s+|\d+\.\s+)|^>\s?|^\s*\|.*\|\s*$|^\s*-{3,}\s*$"
)
SOURCE_HEADING_RE = re.compile(r"^`([^`]+)`\s+in\s+`([^`]+)`")
SOURCE_LABELS = ("Source excerpts:", "Source snippets:", "Lab source snippets:")
CHAPTER_LINK_RE = re.compile(r"\[([^\]]+)\]\(\.\./chapter(\d+)/chapter\.md#([a-z][a-z0-9-]*)\)")
CHAPTER_TITLE_RE = re.compile(r"^#\s*Chapter\s+(\d+)\s*[:.-]\s*(.+?)\s*$", re.IGNORECASE)
URL_RE = re.compile(r"https?://[^\s)>]+")

UNICODE_REPLACEMENTS = {
    "\u2018": "'",
    "\u2019": "'",
    "\u201c": '"',
    "\u201d": '"',
    "\u2013": "-",
    "\u2014": "--",
    "\u2212": "-",
    "\u2026": "...",
    "\u00a0": " ",
    "\u202f": " ",
    "\u2192": "->",
    "\u2190": "<-",
    "\u2713": "Yes",
    "\u2717": "No",
    "\u21d2": "=>",
    "\u2264": "<=",
    "\u2265": ">=",
    "\u2260": "!=",
    "\u00d7": "x",
    "\u221e": "infinity",
    "\u03a3": "Sum",
    "\u03c3": "sigma",
    "\u03b8": "theta",
    "\u03bb": "lambda",
}


@dataclass
class TocChapter:
    number: int
    title: str
    chapter_id: str
    part: str
    backing: str = ""


@dataclass
class Block:
    kind: str
    text: str = ""
    level: int = 0
    lang: str = ""
    lines: list[str] = field(default_factory=list)
    rows: list[list[str]] = field(default_factory=list)
    focus: tuple[range, ...] = ()


@dataclass
class ChapterDoc:
    toc: TocChapter
    path: Path
    blocks: list[Block]


@dataclass
class ChunkRecord:
    chunk_id: str
    chapter_number: int
    chapter_title: str
    section: str
    kind: str
    block_count: int
    char_count: int
    sha256: str


def normalize_ascii(value: str) -> str:
    for src, dst in UNICODE_REPLACEMENTS.items():
        value = value.replace(src, dst)
    return value


# The built-in PDF fonts cannot print these operators. Keep the substitutions
# out of normalize_ascii: that function also determines public section IDs.
PDF_MATH = str.maketrans({
    "\u22c8": "JOIN", "\u2a1d": "JOIN", "\u2248": "~=", "\u2261": "==",
    "\u2308": "ceil(", "\u2309": ")", "\u03bc": "micro", "\u03b3": "gamma",
    "\u03c0": "pi", "\u222a": "union", "\u2229": "intersection",
    "\u2208": "in", "\u2282": "subset of", "\u2193": "down",
})


def pdf_safe(value: str) -> str:
    value = normalize_ascii(value)
    if not value.isascii():
        value = value.replace("\u03bcs", "us").translate(PDF_MATH)
        # A run of superscripts is one exponent, e.g. 10^18, not 10^1^8.
        value = re.sub(r"[\u2070\u00b9\u00b2\u00b3\u2074-\u2079\u1d3a]+",
                       lambda m: "^" + unicodedata.normalize("NFKC", m[0]), value)
        value = re.sub(r"[\u2080-\u2089\u1d62\u2c7c]+",
                       lambda m: "_" + unicodedata.normalize("NFKC", m[0]), value)
    return value.encode("latin-1", "replace").decode("latin-1")


def slugify(value: str) -> str:
    value = normalize_ascii(value).lower()
    value = re.sub(r"[`'\"]", "", value)
    value = re.sub(r"[^a-z0-9]+", "-", value)
    return value.strip("-") or "chunk"


def parse_chapter_selector(value: str, available: set[int]) -> list[int]:
    if not value or value.lower() == "all":
        return sorted(available)
    selected: set[int] = set()
    for piece in value.split(","):
        piece = piece.strip()
        if not piece:
            continue
        if "-" in piece:
            left, right = piece.split("-", 1)
            start = int(left)
            end = int(right)
            if end < start:
                raise ValueError(f"Invalid chapter range: {piece}")
            selected.update(range(start, end + 1))
        else:
            selected.add(int(piece))
    missing = sorted(selected - available)
    if missing:
        raise ValueError(f"Selected chapters have no ToC entry: {missing}")
    return sorted(selected)


def load_toc(path: Path) -> list[TocChapter]:
    data = json.loads(path.read_text())
    chapters = []
    for item in data.get("chapters", []):
        chapters.append(
            TocChapter(
                number=int(item["chapter_number"]),
                title=str(item["title"]),
                chapter_id=str(item.get("chapter_id") or f"chapter-{int(item['chapter_number']):02d}"),
                part=str(item.get("part") or ""),
                backing=str(item.get("backing") or ""),
            )
        )
    return chapters



def repair_malformed_fences(markdown: str) -> str:
    lines = markdown.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    repaired: list[str] = []
    in_code = False
    discard_next_empty_fence = False

    for line in lines:
        stripped = line.strip()
        fence = re.match(r"^```\s*([^`]*)\s*$", stripped)
        starts_book_block = (
            stripped.startswith(SOURCE_LABELS)
            or stripped.startswith("#### ")
            or stripped.startswith("### ")
            or stripped.startswith("## ")
        )

        if in_code and starts_book_block:
            repaired.append("```")
            in_code = False
            discard_next_empty_fence = True

        if fence:
            fence_lang = fence.group(1).strip()
            if not in_code and discard_next_empty_fence and not fence_lang:
                discard_next_empty_fence = False
                continue
            in_code = not in_code
            repaired.append(line)
            continue

        if discard_next_empty_fence and not in_code:
            looks_like_orphan_tail = line.startswith("    ") or stripped in {"}", "};"}
            if looks_like_orphan_tail:
                continue

        repaired.append(line)

    if in_code:
        repaired.append("```")
    return "\n".join(repaired)

def prologue_text() -> str:
    return PROLOGUE.read_text(encoding="utf-8").removeprefix("# Prologue\n").strip()


def strip_chapter_title(markdown: str) -> str:
    lines = markdown.splitlines()
    if lines and CHAPTER_TITLE_RE.match(lines[0].strip()):
        return "\n".join(lines[1:]).lstrip("\n")
    return markdown


def is_table_start(lines: list[str], index: int) -> bool:
    if index + 1 >= len(lines):
        return False
    first = lines[index].strip()
    second = lines[index + 1].strip()
    return first.startswith("|") and first.endswith("|") and bool(re.match(r"^\|?\s*:?-{3,}:?", second))


def parse_table_row(line: str) -> list[str]:
    line = line.strip()
    if line.startswith("|"):
        line = line[1:]
    if line.endswith("|"):
        line = line[:-1]
    # A pipe inside inline code or an escaped cardinality like \|R\| is not a delimiter.
    cells = [""]
    for token in re.findall(r"`[^`]*`|\\\||[^|`\\]+|.", line):
        if token == "|":
            cells.append("")
        else:
            cells[-1] += token.replace(r"\|", "|")
    return [cell.strip() for cell in cells]


def parse_code_fence(info: str) -> tuple[str, tuple[range, ...]]:
    # A fence like "cpp {48,55-58}" refers to source line numbers, not row offsets.
    match = re.fullmatch(r"(\w+)\s+\{(\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*)\}", info)
    if not match:
        return info, ()
    ranges = []
    for item in match[2].split(","):
        first, _, last = item.partition("-")
        ranges.append(range(int(first), int(last or first) + 1))
    return match[1], tuple(ranges)


def parse_quick_check(text: str) -> tuple[str, str, str] | None:
    """Read a question, verdict and explanation from one Markdown callout."""
    if not text.startswith("#### True or false?"):
        return None
    match = re.fullmatch(r"#### True or false\?\n\n(.+)\n\n\*\*(True|False)\.\*\* (.+)", text)
    if not match:
        raise ValueError(f"Incomplete true/false question: {text}")
    return match.groups()


def parse_markdown_blocks(markdown: str) -> list[Block]:
    lines = markdown.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    blocks: list[Block] = []
    paragraph: list[str] = []
    i = 0

    def flush_paragraph() -> None:
        nonlocal paragraph
        if paragraph:
            text = " ".join(line.strip() for line in paragraph if line.strip())
            text = re.sub(r"\s+", " ", text).strip()
            if text:
                blocks.append(Block(kind="paragraph", text=text))
            paragraph = []

    while i < len(lines):
        line = lines[i]
        stripped = line.strip()

        if not stripped:
            flush_paragraph()
            i += 1
            continue

        fence = re.match(r"^```\s*([^`]*)\s*$", stripped)
        if fence:
            flush_paragraph()
            lang, focus = parse_code_fence(fence.group(1).strip())
            i += 1
            code_lines: list[str] = []
            while i < len(lines) and not lines[i].strip().startswith("```"):
                code_lines.append(lines[i].rstrip("\n"))
                i += 1
            if i < len(lines):
                i += 1
            blocks.append(Block(kind="code", lang=lang, text="\n".join(code_lines), lines=code_lines, focus=focus))
            continue

        heading = re.match(r"^(#{1,6})\s+(.+?)\s*$", stripped)
        if heading:
            flush_paragraph()
            heading_text = heading.group(2).strip()
            kind = "source_heading" if len(heading.group(1)) >= 4 and SOURCE_HEADING_RE.match(heading_text) else "heading"
            blocks.append(Block(kind=kind, level=len(heading.group(1)), text=heading_text))
            i += 1
            continue

        if re.match(r"^-{3,}\s*$", stripped):
            flush_paragraph()
            blocks.append(Block(kind="hr"))
            i += 1
            continue

        if stripped.startswith(">"):
            flush_paragraph()
            quote_lines: list[str] = []
            while i < len(lines) and lines[i].strip().startswith(">"):
                quote_lines.append(re.sub(r"^>\s?", "", lines[i].strip()))
                i += 1
            text = "\n".join(quote_lines).strip()
            blocks.append(Block(kind="quote", text=text, lines=quote_lines))
            continue

        if is_table_start(lines, i):
            flush_paragraph()
            table_lines: list[str] = []
            while i < len(lines) and lines[i].strip().startswith("|") and lines[i].strip().endswith("|"):
                table_lines.append(lines[i])
                i += 1
            rows = [parse_table_row(row) for row in table_lines]
            blocks.append(Block(kind="table", lines=table_lines, rows=rows))
            continue

        if re.match(r"^\s*(?:[-*+]\s+|\d+\.\s+)", line):
            flush_paragraph()
            list_lines: list[str] = []
            while i < len(lines):
                current = lines[i]
                current_stripped = current.strip()
                if not current_stripped or current_stripped.startswith("```"):
                    break
                if BLOCK_START_RE.match(current) and not re.match(r"^\s*(?:[-*+]\s+|\d+\.\s+)", current):
                    break
                if re.match(r"^\s*(?:[-*+]\s+|\d+\.\s+)", current) or current.startswith("    "):
                    list_lines.append(current.rstrip())
                    i += 1
                    continue
                break
            blocks.append(Block(kind="list", text="\n".join(list_lines), lines=list_lines))
            continue

        paragraph.append(line)
        i += 1

    flush_paragraph()
    return blocks



def split_text_safely(text: str, max_chars: int) -> list[str]:
    text = text.strip()
    if len(text) <= max_chars:
        return [text] if text else []
    if text.count("|") >= 8:
        raw_parts = [part.strip() for part in re.split(r"\s+\|\s+", text) if part.strip()]
        pieces: list[str] = []
        current = ""
        for part in raw_parts:
            if len(part) > max_chars:
                if current.strip():
                    pieces.append(current.strip())
                    current = ""
                pieces.extend(textwrap.wrap(part, max_chars, break_long_words=True, break_on_hyphens=False) or [part])
                continue
            candidate = f"{current} | {part}" if current else part
            if current and len(candidate) > max_chars:
                pieces.append(current.strip())
                current = part
            else:
                current = candidate
        if current.strip():
            pieces.append(current.strip())
        return pieces

    sentences = re.findall(r"[^.!?]+[.!?]+[\"')\]]?|[^.!?]+$", text) or [text]
    pieces = []
    current = ""
    for sentence in sentences:
        sentence = sentence.strip()
        if not sentence:
            continue
        candidate = f"{current} {sentence}".strip() if current else sentence
        if current and len(candidate) > max_chars:
            pieces.append(current.strip())
            current = sentence
        elif len(sentence) > max_chars:
            if current:
                pieces.append(current.strip())
                current = ""
            pieces.extend(textwrap.wrap(sentence, max_chars, break_long_words=False, break_on_hyphens=False) or [sentence])
        else:
            current = candidate
    if current.strip():
        pieces.append(current.strip())
    return pieces


def split_lines_safely(lines: list[str], max_chars: int) -> list[list[str]]:
    groups: list[list[str]] = []
    current: list[str] = []
    current_len = 0
    for line in lines:
        line_len = len(line) + 1
        if current and current_len + line_len > max_chars:
            groups.append(current)
            current = [line]
            current_len = line_len
        else:
            current.append(line)
            current_len += line_len
    if current:
        groups.append(current)
    return groups



def is_noise_separator(text: str) -> bool:
    compact = re.sub(r"[\s|:\-.]+", "", text)
    return not compact and len(text) > 80

def split_oversized_blocks(blocks: list[Block]) -> list[Block]:
    normalized: list[Block] = []
    for block in blocks:
        if block.kind == "paragraph" and is_noise_separator(block.text):
            continue
        if block.kind == "paragraph" and len(block.text) > 2600:
            for piece in split_text_safely(block.text, 2200):
                if not is_noise_separator(piece):
                    normalized.append(Block(kind="paragraph", text=piece))
            continue
        if block.kind == "code" and len(block.text) > 3600:
            for group in split_lines_safely(block.lines, 3200):
                normalized.append(Block(kind="code", lang=block.lang, text="\n".join(group), lines=group, focus=block.focus))
            continue
        if block.kind in {"list", "quote"} and len(block.text) > 3600:
            for group in split_lines_safely(block.lines, 3200):
                normalized.append(Block(kind=block.kind, text="\n".join(group), lines=group))
            continue
        if block.kind == "table" and len("\n".join(block.lines)) > 3600:
            for group in split_lines_safely(block.lines, 3200):
                normalized.append(Block(kind="code", lang="text", text="\n".join(group), lines=group))
            continue
        normalized.append(block)
    return normalized

def normalize_heading_for_export(chapter_number: int, title: str, level: int, counters: dict[int, int]) -> str:
    clean = re.sub(r"^#+\s*", "", title).strip()
    clean = re.sub(r"^Chapter\s+\d+\s*[:.-]\s*", "", clean, flags=re.IGNORECASE)
    clean = re.sub(r"^\d+(?:\.\d+)*\s+", "", clean).strip()
    if level <= 1:
        return f"Chapter {chapter_number}. {clean}"
    logical_level = max(1, level - 1)
    counters[logical_level] = counters.get(logical_level, 0) + 1
    for deeper in list(counters):
        if deeper > logical_level:
            counters.pop(deeper, None)
    number_parts = [str(chapter_number)] + [str(counters.get(i, 0)) for i in range(1, logical_level + 1)]
    number = ".".join(number_parts)
    return f"{number} {clean}"


def block_plain_text(block: Block) -> str:
    if block.kind in {"heading", "source_heading"}:
        return block.text
    if block.kind == "code":
        return block.text
    if block.kind == "table":
        return "\n".join(block.lines)
    if block.kind in {"paragraph", "quote", "list"}:
        return block.text
    return ""


def block_to_markdown(block: Block) -> str:
    if block.kind in {"heading", "source_heading"}:
        level = max(1, min(6, block.level))
        return f"{'#' * level} {block.text}".strip()
    if block.kind == "paragraph":
        return block.text.strip()
    if block.kind == "code":
        lang = block.lang.strip()
        return f"```{lang}\n{block.text.rstrip()}\n```"
    if block.kind == "quote":
        return "\n".join(f"> {line}" if line else ">" for line in block.lines)
    if block.kind == "table":
        return "\n".join(block.lines)
    if block.kind == "list":
        return "\n".join(block.lines)
    if block.kind == "hr":
        return "---"
    return block.text


def marker_attrs(attrs: dict[str, Any]) -> str:
    pieces = []
    for key, value in attrs.items():
        text = str(value).replace('"', "&quot;")
        pieces.append(f'{key}="{text}"')
    return " ".join(pieces)


def classify_chunk(blocks: list[Block]) -> str:
    kinds = {block.kind for block in blocks}
    if "code" in kinds:
        return "code"
    if "table" in kinds:
        return "table"
    if "quote" in kinds:
        return "callout"
    if "list" in kinds:
        return "list"
    return "prose"


def build_tokensmith_markdown(chapters: list[ChapterDoc], title: str, subtitle: str) -> tuple[str, list[ChunkRecord]]:
    out: list[str] = []
    chunks: list[ChunkRecord] = []
    generated_at = datetime.now(timezone.utc).isoformat()
    out.append(f"# {title}")
    out.append("")
    out.append(f"<!-- tokensmith:document version=\"{MARKER_VERSION}\" title=\"{title}\" generated_at=\"{generated_at}\" -->")
    out.append("")
    out.append(subtitle)
    out.append("")
    out.extend([f'{BOOK["author"]}, {BOOK["affiliation"]}. {BOOK_VERSION}.', "", *CREDITS, ""])
    # Keep the terms with standalone copies without creating a searchable chapter.
    out.extend(["<!--", (ROOT / "LICENSE-CODE").read_text().strip(), "-->", ""])
    if chapters and chapters[0].toc.number == 1:
        out.extend(["## Prologue", "", prologue_text(), ""])
    out.append("## Contents")
    out.append("")

    current_part = None
    for chapter in chapters:
        if chapter.toc.part != current_part:
            current_part = chapter.toc.part
            out.append(f"### {current_part}")
            out.append("")
        out.append(f"- Chapter {chapter.toc.number}. {chapter.toc.title}")
    out.append("")

    included = {chapter.toc.number for chapter in chapters}
    for chapter in chapters:
        counters: dict[int, int] = {}
        current_section = f"Chapter {chapter.toc.number}. {chapter.toc.title}"
        pending: list[Block] = []
        chunk_index = 1

        def pending_chars(extra: Block | None = None) -> int:
            blocks = [*pending, *([extra] if extra else [])]
            return sum(len(block_to_markdown(block)) + 2 for block in blocks)

        def flush(kind_hint: str = "") -> None:
            nonlocal pending, chunk_index
            meaningful = [block for block in pending if block.kind != "hr"]
            if not meaningful:
                pending = []
                return
            chunk_text = "\n\n".join(block_to_markdown(block) for block in meaningful).strip()
            if not chunk_text:
                pending = []
                return
            chunk_id = f"ch{chapter.toc.number:02d}.{chunk_index:03d}"
            chunk_index += 1
            kind = kind_hint or classify_chunk(meaningful)
            attrs = marker_attrs(
                {
                    "id": chunk_id,
                    "chapter": chapter.toc.number,
                    "section": current_section,
                    "kind": kind,
                }
            )
            out.append(f"<!-- tokensmith:chunk {attrs} -->")
            out.append("")
            out.append(chunk_text)
            out.append("")
            chunks.append(
                ChunkRecord(
                    chunk_id=chunk_id,
                    chapter_number=chapter.toc.number,
                    chapter_title=chapter.toc.title,
                    section=current_section,
                    kind=kind,
                    block_count=len(meaningful),
                    char_count=len(chunk_text),
                    sha256=hashlib.sha256(chunk_text.encode("utf-8")).hexdigest(),
                )
            )
            pending = []

        title_block = Block(kind="heading", level=1, text=f"Chapter {chapter.toc.number}. {chapter.toc.title}")
        pending.append(title_block)
        intro_paragraphs = 0

        for block in single_volume_blocks(chapter, included):
            if block.kind == "heading":
                flush()
                exported = normalize_heading_for_export(chapter.toc.number, block.text, block.level, counters)
                current_section = exported.partition(' <a id="')[0]
                pending.append(Block(kind="heading", level=block.level, text=exported))
                intro_paragraphs = 0
                continue

            if block.kind == "source_heading":
                pending.append(block)
                continue

            if block.kind == "hr":
                flush()
                continue

            if block.kind in {"code", "table", "quote"}:
                if pending and pending_chars(block) > MARKER_SAFETY_MAX_CHARS:
                    flush()
                pending.append(block)
                flush(block.kind)
                intro_paragraphs = 0
                continue

            if block.kind == "list":
                if pending and pending_chars(block) > MARKER_SAFETY_MAX_CHARS:
                    flush()
                pending.append(block)
                flush("list")
                intro_paragraphs = 0
                continue

            if block.kind == "paragraph":
                if pending and pending_chars(block) > MARKER_SAFETY_MAX_CHARS:
                    flush("prose")
                    intro_paragraphs = 0
                pending.append(block)
                intro_paragraphs += 1
                if intro_paragraphs >= 4:
                    flush("prose")
                    intro_paragraphs = 0
                continue

            pending.append(block)

        flush()

    return "\n".join(out).rstrip() + "\n", chunks


def rl_text(value: str) -> str:
    return html.escape(pdf_safe(value), quote=False)


def rl_inline(value: str, *, code_size: float | None = None) -> str:
    value = pdf_safe(value)
    code_tokens: dict[str, str] = {}

    def stash_code(match: re.Match[str]) -> str:
        token = f"@@CODE{len(code_tokens)}@@"
        size = f' size="{code_size}"' if code_size else ""
        code_tokens[token] = f'<font face="Courier"{size}>{html.escape(match.group(1), quote=False)}</font>'
        return token

    value = re.sub(r"`([^`]+)`", stash_code, value)
    value = html.escape(value, quote=False)
    value = re.sub(r'^(.*?) &lt;a id="([a-z][a-z0-9-]*)"&gt;&lt;/a&gt;$', r'<a name="\2"/>\1', value)
    value = re.sub(r"\[([^\]]+)\]\(#([a-z][a-z0-9-]*)\)",
                   r'<link href="#\2" color="#873912"><u>\1</u></link>', value)
    value = re.sub(r'\[([^\]]+)\]\((https?://[^\s")]+)\)',
                   r'<link href="\2" color="#873912"><u>\1</u></link>', value)
    value = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", r"<u>\1</u>", value)
    value = re.sub(r"\*\*([^*\n]+?)\*\*", r"<b>\1</b>", value)
    value = re.sub(r"(?<![\\*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\*)", r"<i>\1</i>", value)
    value = value.replace(r"\*", "*")
    for token, replacement in code_tokens.items():
        value = value.replace(token, replacement)
    return value


def wrap_code(text: str, width: int = 94) -> str:
    dedented = textwrap.dedent(pdf_safe(text).expandtabs(4)).strip("\n")
    wrapped: list[str] = []
    for line in dedented.splitlines():
        if len(line) <= width:
            wrapped.append(line)
            continue
        indent = re.match(r"^\s*", line).group(0)
        pieces = textwrap.wrap(
            line,
            width=width,
            subsequent_indent=indent + "    ",
            break_long_words=False,
            break_on_hyphens=False,
            replace_whitespace=False,
            drop_whitespace=False,
        )
        wrapped.extend(pieces or [line])
    return "\n".join(wrapped)


def make_styles() -> dict[str, ParagraphStyle]:
    base = getSampleStyleSheet()
    styles = {
        "title": ParagraphStyle(
            "BookTitle",
            parent=base["Title"],
            fontName="Times-Bold",
            fontSize=34,
            leading=38,
            alignment=TA_CENTER,
            spaceAfter=18,
            textColor=colors.HexColor("#14110f"),
        ),
        "subtitle": ParagraphStyle(
            "BookSubtitle",
            parent=base["BodyText"],
            fontName="Times-Roman",
            fontSize=13,
            leading=18,
            alignment=TA_CENTER,
            textColor=colors.HexColor("#5d554d"),
        ),
        "part": ParagraphStyle(
            "Part",
            parent=base["Heading1"],
            fontName="Helvetica-Bold",
            fontSize=11,
            leading=14,
            alignment=TA_LEFT,
            textColor=colors.HexColor("#8a3d17"),
            spaceBefore=18,
            spaceAfter=8,
            uppercase=True,
        ),
        "chapter": ParagraphStyle(
            "Chapter",
            parent=base["Heading1"],
            fontName="Times-Bold",
            fontSize=25,
            leading=30,
            textColor=colors.HexColor("#14110f"),
            spaceBefore=10,
            spaceAfter=16,
            keepWithNext=True,
        ),
        "h2": ParagraphStyle(
            "H2",
            parent=base["Heading2"],
            fontName="Times-Bold",
            fontSize=16,
            leading=20,
            textColor=colors.HexColor("#14110f"),
            spaceBefore=18,
            spaceAfter=8,
            keepWithNext=True,
        ),
        "h3": ParagraphStyle(
            "H3",
            parent=base["Heading3"],
            fontName="Times-BoldItalic",
            fontSize=13,
            leading=16,
            textColor=colors.HexColor("#2d2823"),
            spaceBefore=13,
            spaceAfter=6,
            keepWithNext=True,
        ),
        "body": ParagraphStyle(
            "BookBody",
            parent=base["BodyText"],
            fontName="Times-Roman",
            fontSize=10.8,
            leading=15.2,
            firstLineIndent=0,
            spaceAfter=7,
            textColor=colors.HexColor("#1b1815"),
        ),
        "small": ParagraphStyle(
            "Small",
            parent=base["BodyText"],
            fontName="Times-Roman",
            fontSize=8.7,
            leading=11.5,
            spaceAfter=5,
            textColor=colors.HexColor("#4a423b"),
        ),
        "table_header": ParagraphStyle(
            "TableHeader", fontName="Helvetica-Bold", fontSize=10.2, leading=12.5,
            textColor=colors.white,
        ),
        "table_body": ParagraphStyle(
            "TableBody", fontName="Times-Roman", fontSize=10, leading=12.5,
            textColor=colors.HexColor("#211d19"),
        ),
        "code": ParagraphStyle(
            "Code",
            parent=base["Code"],
            fontName="Courier",
            fontSize=7.1,
            leading=8.6,
            leftIndent=8,
            rightIndent=6,
            firstLineIndent=0,
            spaceBefore=5,
            spaceAfter=8,
            backColor=colors.HexColor("#f3eee6"),
            borderColor=colors.HexColor("#d3c7b8"),
            borderWidth=0.4,
            borderPadding=5,
        ),
        "quote": ParagraphStyle(
            "Quote",
            parent=base["BodyText"],
            fontName="Times-Italic",
            fontSize=10,
            leading=14,
            leftIndent=8,
            rightIndent=8,
            spaceBefore=6,
            spaceAfter=8,
            textColor=colors.HexColor("#312a24"),
        ),
        "callout_title": ParagraphStyle(
            "CalloutTitle", fontName="Helvetica-Bold", fontSize=11, leading=14,
            textColor=colors.HexColor("#873912"), leftIndent=6, spaceAfter=6,
        ),
        "callout_body": ParagraphStyle(
            "CalloutBody", fontName="Times-Roman", fontSize=10.5, leading=14,
            textColor=colors.HexColor("#312a24"), leftIndent=6, rightIndent=6, spaceAfter=6,
        ),
        "toc": ParagraphStyle(
            "Toc",
            parent=base["BodyText"],
            fontName="Times-Roman",
            fontSize=10.5,
            leading=14,
            leftIndent=12,
            spaceAfter=3,
        ),
        "toc_part": ParagraphStyle(
            "TocPart",
            parent=base["BodyText"],
            fontName="Helvetica-Bold",
            fontSize=9,
            leading=12,
            textColor=colors.HexColor("#8a3d17"),
            spaceBefore=8,
            spaceAfter=4,
        ),
    }
    return styles


def parse_list_items(lines: list[str]) -> tuple[bool, list[str]]:
    ordered = False
    items: list[str] = []
    current = ""
    for raw in lines:
        match = re.match(r"^\s*(?:(\d+)\.\s+|[-*+]\s+)(.*)$", raw)
        if match:
            if current:
                items.append(current.strip())
            ordered = ordered or bool(match.group(1))
            current = match.group(2).strip()
        else:
            current += " " + raw.strip()
    if current:
        items.append(current.strip())
    return ordered, items


def make_table_flowable(block: Block, styles: dict[str, ParagraphStyle], doc_width: float) -> Table | Paragraph:
    if len(block.rows) < 2:
        return Paragraph(rl_inline(block.text), styles["body"])
    rows = block.rows
    header = rows[0]
    body_rows = rows[2:] if len(rows) >= 2 else []
    column_count = max(len(row) for row in [header, *body_rows]) if rows else 1
    width = doc_width - 12
    padding = 6 if column_count <= 4 else 4
    data = []
    preferred = [40.0] * column_count
    for row_index, row in enumerate([header, *body_rows]):
        normalized = row + [""] * (column_count - len(row))
        style = styles["table_header" if row_index == 0 else "table_body"]
        data.append([Paragraph(rl_inline(cell, code_size=9.2), style) for cell in normalized])
        for col, cell in enumerate(normalized):
            plain = pdf_safe(cell).replace("`", "").replace("**", "")
            preferred[col] = max(preferred[col], stringWidth(plain, style.fontName, style.fontSize) + 2 * padding + 3)

    # Fit the longest identifier in each column before sharing space among prose cells.
    minimum = [max(40, max(cell.minWidth() for cell in col) + 2 * padding + 1) for col in zip(*data)]
    widths = [width / column_count] * column_count
    if sum(minimum) <= width:
        remaining = width - sum(minimum)
        widths = minimum.copy()
        demand = [max(0, want - need) for want, need in zip(preferred, minimum)]
        for rank, col in enumerate(sorted(range(column_count), key=demand.__getitem__)):
            extra = min(demand[col], remaining / (column_count - rank))
            widths[col] += extra
            remaining -= extra
        widths = [size + remaining / column_count for size in widths]
    table = Table(data, colWidths=widths, repeatRows=1, hAlign="LEFT")
    table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#63351f")),
                ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f8f5ef")]),
                ("GRID", (0, 1), (-1, -1), 0.4, colors.HexColor("#d9d0c3")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("VALIGN", (0, 0), (-1, 0), "MIDDLE"),
                ("LEFTPADDING", (0, 0), (-1, -1), padding),
                ("RIGHTPADDING", (0, 0), (-1, -1), padding),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                ("TOPPADDING", (0, 0), (-1, 0), 7),
                ("BOTTOMPADDING", (0, 0), (-1, 0), 7),
            ]
        )
    )
    return table


def syntax_lines(lines: list[str], lang: str, columns: int, style: ParagraphStyle) -> list[Any]:
    from itertools import groupby

    from pygments.lexers import get_lexer_by_name
    from pygments.token import Comment, Keyword, Name, Number, String
    from reportlab.platypus import XPreformatted

    palette = {
        Comment: "#54655d", Keyword: "#773976", String: "#086046",
        Number: "#963a16", Name.Function: "#174f87", Name.Class: "#174f87",
    }
    # Lex before wrapping: a long SQL string or comment keeps its color on the next line.
    ink = []
    # A trailing newline terminates a final // comment for the C++ lexer.
    source = "\n".join(lines) + "\n"
    for start, kind, value in get_lexer_by_name(lang).get_tokens_unprocessed(source):
        if kind in Name and source.startswith("(", start + len(value)):
            kind = Name.Function
        color = next((color for category, color in palette.items() if kind in category), None)
        ink.extend([color] * len(value))

    offset = 0
    result = []
    for line in lines:
        continuation = " " * min(len(line) - len(line.lstrip()) + 4, columns // 3)
        pieces = textwrap.wrap(line, columns, subsequent_indent=continuation,
                               break_on_hyphens=False, replace_whitespace=False)
        rendered = []
        pos = 0
        for index, piece in enumerate(pieces):
            indent = continuation if index else ""
            content = piece[len(indent):]
            start = line.index(content, pos)
            pos = start + len(content)
            rendered.append(indent)
            chars = zip(ink[offset + start:offset + pos], content, strict=True)
            for color, run in groupby(chars, key=lambda pair: pair[0]):
                text = html.escape("".join(char for _, char in run), quote=False)
                rendered.append(f'<font color="{color}">{text}</font>' if color else text)
            rendered.append("\n")
        offset += len(line) + 1
        result.append(XPreformatted("".join(rendered).rstrip("\n"), style) if line else "")
    return result


def code_listing(block: Block, doc_width: float) -> Table:
    # Only the first tab separates the gutter. Everything after it belongs to C++.
    rows = []
    highlights = []
    for index, line in enumerate(block.lines):
        prefix, tab, source = line.partition("\t")
        number = prefix.strip() if block.focus and tab and prefix.strip().isdigit() else ""
        if number and any(int(number) in span for span in block.focus):
            highlights.append(index)
        rows.append((number, pdf_safe(source if number else line).expandtabs(4).rstrip()))

    width = doc_width - 12  # Default frame padding on both sides.
    gutter = max(30, 14 + 5 * max(len(number) for number, _ in rows)) if block.focus else 0
    font_size = 8.5 if block.focus else 9
    # Leave room for the caption and its explanation on a full-page listing.
    leading = 10 if block.focus and len(rows) >= 50 else 11
    columns = int((width - gutter - 16) / stringWidth("M", "Courier", font_size))
    source_style = ParagraphStyle("Source", fontName="Courier", fontSize=font_size, leading=leading,
                                  textColor=colors.HexColor("#272521"))
    rendered = syntax_lines([line for _, line in rows], block.lang, columns, source_style)
    data = [[number, code] if gutter else [code] for (number, _), code in zip(rows, rendered)]

    style = TableStyle([
        ("FONT", (0, 0), (-1, -1), "Courier", font_size, leading),
        ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#faf9f6")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (-1, 0), (-1, -1), 10),
        ("TOPPADDING", (0, 0), (-1, -1), 0.5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 0.5),
        ("TOPPADDING", (0, 0), (-1, 0), 6),
        ("BOTTOMPADDING", (0, -1), (-1, -1), 6),
    ])
    if gutter:
        style.add("TEXTCOLOR", (0, 0), (0, -1), colors.HexColor("#79736a"))
        style.add("ALIGN", (0, 0), (0, -1), "RIGHT")
        style.add("LINEAFTER", (0, 0), (0, -1), 0.5, colors.HexColor("#ded9cf"))
    else:
        style.add("LINEBEFORE", (0, 0), (0, -1), 1.5, colors.HexColor("#ba8a67"))
    accent = colors.HexColor("#903d16")
    for i in highlights:
        style.add("BACKGROUND", (0, i), (-1, i), colors.HexColor("#ffedca"))
        style.add("LINEAFTER", (0, i), (0, i), 2, accent)
        style.add("TEXTCOLOR", (0, i), (0, i), accent)
        style.add("FONTNAME", (0, i), (0, i), "Courier-Bold")
    return Table(data, colWidths=[gutter, width - gutter] if gutter else [width], style=style,
                 hAlign="LEFT", spaceBefore=3, spaceAfter=9)


def callout_contents(block: Block, styles: dict[str, ParagraphStyle], width: float) -> list[Any]:
    # Parse the inside separately: a boxed heading is not a numbered book section.
    parts = parse_markdown_blocks(block.text)
    inner = []
    body = styles["quote"]
    for part in parts:
        if part.kind == "heading" or part.text == "**Check Your Understanding**":
            inner.append(Paragraph(rl_inline(part.text.strip("*")), styles["callout_title"]))
            body = styles["callout_body"]
        elif part.kind == "list":
            for line in part.lines:
                item = re.match(r"^(\s*)(\d+\.|[-*+])\s+(.+)", line)
                if not item:
                    inner.append(Paragraph(rl_inline(line), body))
                    continue
                indent = 6 + (17 if item[1] else 0)
                style = ParagraphStyle(
                    "Question", parent=styles["callout_body"], leftIndent=indent + 17,
                    bulletIndent=indent, bulletFontName="Helvetica-Bold", bulletFontSize=9,
                    bulletColor=colors.HexColor("#873912"),
                )
                inner.append(Paragraph(rl_inline(item[3], code_size=9.5), style,
                                       bulletText=item[2] if item[2].endswith(".") else "-"))
        elif part.kind == "table":
            inner.append(make_table_flowable(part, styles, width))
        elif part.kind == "code" and part.lines:
            inner.append(code_listing(part, width))
        else:
            inner.append(Paragraph(rl_inline(part.text, code_size=9.5), body))
    return inner


def block_to_flowables(block: Block, styles: dict[str, ParagraphStyle], doc_width: float) -> list[Any]:
    if block.kind == "source_heading":
        return [Paragraph(rl_inline(block.text), styles["small"])]
    if block.kind == "heading":
        if block.level <= 1:
            return [Paragraph(rl_inline(block.text), styles["chapter"])]
        if block.level == 2:
            return [Paragraph(rl_inline(block.text), styles["h2"])]
        return [Paragraph(rl_inline(block.text), styles["h3"])]
    if block.kind == "paragraph":
        text = block.text.strip()
        source_match = SOURCE_HEADING_RE.match(text)
        if text in SOURCE_LABELS:
            return [Paragraph("Source Evidence", styles["h3"])]
        if source_match:
            return [Paragraph(rl_inline(text), styles["small"])]
        return [Paragraph(rl_inline(text), styles["body"])]
    if block.kind == "code":
        if block.lang.split(" ", 1)[0] in {"", "text", "ascii", "bplus", "layout", "slotted",
                                           "replacement", "scheme", "hash", "buffer", "special",
                                           "storage", "access", "columns", "lab"}:
            if __package__:
                from .book_figures import diagram, pdf_diagram
            else:
                from book_figures import diagram, pdf_diagram
            drawing = diagram(block.lines, block.lang)
            if drawing is not None:
                return [Spacer(1, 7), pdf_diagram(drawing, doc_width - 16), Spacer(1, 9)]
        if block.lines and block.lang in {"cpp", "sql", "python"}:
            listing = code_listing(block, doc_width)
            return [listing if block.focus else KeepTogether([listing])]
        return [Preformatted(wrap_code(block.text), styles["code"])]
    if block.kind == "quote":
        inner = callout_contents(block, styles, doc_width - 16)
        if not inner:
            return []
        table = Table([[inner]], colWidths=[doc_width - 12], hAlign="LEFT")
        table.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#f7f1e8")),
                    ("LINEBEFORE", (0, 0), (-1, -1), 2.2, colors.HexColor("#8a3d17")),
                    ("LEFTPADDING", (0, 0), (-1, -1), 8),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 8),
                    ("TOPPADDING", (0, 0), (-1, -1), 10),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 9),
                ]
            )
        )
        return [table, Spacer(1, 6)]
    if block.kind == "table":
        return [make_table_flowable(block, styles, doc_width), Spacer(1, 8)]
    if block.kind == "list":
        ordered, items = parse_list_items(block.lines)
        flows: list[Any] = []
        first = re.match(r"\s*(\d+)\.", block.lines[0]) if ordered else None
        start = int(first[1]) if first else 1
        for index, item in enumerate(items, start=start):
            prefix = f"{index}." if ordered else "-"
            flows.append(Paragraph(f"{rl_text(prefix)} {rl_inline(item)}", styles["body"]))
        flows.append(Spacer(1, 4))
        return flows
    if block.kind == "hr":
        return [Spacer(1, 8), HRFlowable(width="100%", thickness=0.5, color=colors.HexColor("#d4cabd")), Spacer(1, 8)]
    return []


class FooterCanvas:
    def __init__(self, title: str):
        self.title = title

    def __call__(self, canvas, doc):
        canvas.saveState()
        width, height = letter
        canvas.setStrokeColor(colors.HexColor("#d4cabd"))
        canvas.setLineWidth(0.4)
        canvas.line(doc.leftMargin, height - 0.55 * inch, width - doc.rightMargin, height - 0.55 * inch)
        canvas.setFont("Helvetica", 7.5)
        canvas.setFillColor(colors.HexColor("#6b625a"))
        canvas.drawString(doc.leftMargin, height - 0.42 * inch, pdf_safe(self.title))
        canvas.drawRightString(width - doc.rightMargin, 0.42 * inch, str(doc.page))
        canvas.restoreState()


def single_volume_blocks(chapter: ChapterDoc, included: set[int]) -> Iterable[Block]:
    # HTML fragments are page-local. In a single volume, two chapters can both
    # have a heading called "Exercises". Listing IDs are already book-wide.
    anchors = {}
    headings = {}
    for index, block in enumerate(chapter.blocks):
        if block.kind != "heading" or block.level not in (2, 3):
            continue
        title = re.sub(r"[`'\u2019]", "", block.text.lower())
        base = re.sub(r"[^a-z0-9]+", "-", title).strip("-") or "section"
        slug = base
        suffix = 2
        while slug in anchors:
            slug = f"{base}-{suffix}"
            suffix += 1
        anchors[slug] = headings[index] = f"section-{chapter.toc.number}-{slug}"

    def chapter_link(match: re.Match[str]) -> str:
        label, number, anchor = match.groups()
        return f"[{label}](#{anchor})" if int(number) in included else label

    def qualify(text: str) -> str:
        text = CHAPTER_LINK_RE.sub(chapter_link, text)
        return re.sub(r"\]\(#([a-z0-9-]+)\)", lambda m: f"](#{anchors.get(m[1], m[1])})", text)

    for index, block in enumerate(chapter.blocks):
        if index in headings:
            yield replace(block, text=f'{block.text} <a id="{headings[index]}"></a>')
        elif block.kind == "paragraph":
            yield replace(block, text=qualify(block.text))
        elif block.kind == "quote":
            # The PDF reparses the callout text. The Markdown edition uses lines.
            text = qualify(block.text)
            yield replace(block, text=text, lines=text.splitlines())
        elif block.kind in {"list", "table"}:
            yield replace(block, lines=[qualify(line) for line in block.lines])
        else:
            yield block


def glossary_term(text: str) -> tuple[str, str]:
    # A definition may be a sentence, e.g. "A **log sequence number (LSN)** identifies ...".
    match = re.fullmatch(r"(?:(?:A|An|The) )?\*\*([^*]+)\*\*\s+(.+)", text)
    if not match:
        raise ValueError(f"Expected a bold glossary term: {text[:80]}")
    name, definition = match.groups()
    if not text.startswith("**"):
        name = name[0].upper() + name[1:]
        definition = definition[0].upper() + definition[1:]
    return name.removesuffix("."), definition


def glossary(chapters: list[ChapterDoc], *, web: bool = False) -> dict[str, dict[str, list[str]]]:
    """Collect once per edition. Chapter-local links must resolve outside their original page."""
    entries: dict[str, list[str]] = {}
    slugs = {doc.toc.number: doc.toc.chapter_id for doc in chapters}

    def destination(number: int, anchor: str) -> str:
        if web:
            return f"chapters/{slugs[number]}/index.html#{anchor}"
        return "#" + anchor if re.match(r"ch\d+-", anchor) else f"#section-{number}-{anchor}"

    for doc in chapters:
        number = doc.toc.number
        in_terms = False
        for block in doc.blocks:
            if block.kind == "heading" and block.level == 2:
                in_terms = block.text == "Key Terms"
            elif in_terms and block.kind == "paragraph":
                name, definition = glossary_term(block.text)
                target = destination(number, "term-" + slugify(name))
                definition = re.sub(r"\]\(#([\w-]+)\)", lambda m: f"]({destination(number, m[1])})", definition)
                entries.setdefault(name, []).append(f"{definition} [Ch. {number}]({target})")

    # The hand-written index adds connections, not another copy of the chapter definitions.
    links = re.compile(r"\]\(chapter(\d+)/chapter\.md#([\w-]+)\)")
    for block in parse_markdown_blocks(strip_chapter_title(APPENDIX.read_text(encoding="utf-8"))):
        if block.kind != "paragraph" or not block.text.startswith("**"):
            continue
        name, text = glossary_term(block.text)
        if any(int(m[1]) not in slugs for m in links.finditer(text)):
            continue  # Do not send readers of a partial export to chapters outside it.
        text = links.sub(lambda m: f"]({destination(int(m[1]), m[2])})", text)
        entries.setdefault(name, []).append(text)

    for name in list(entries):
        abbreviation = re.search(r"\(([A-Z0-9][A-Za-z0-9]+)\)$", name)
        if abbreviation:
            entries.setdefault(abbreviation[1], [f"See [{name}](#term-{slugify(name)})."])
    groups: dict[str, dict[str, list[str]]] = {}
    for name in sorted(entries, key=str.casefold):
        initial = "0-9" if name[0].isdigit() else name[0].upper()
        groups.setdefault(initial, {})[name] = entries[name]
    return groups


def appendix_flowables(chapters: list[ChapterDoc], styles: dict) -> Iterable[Any]:
    groups = glossary(chapters)
    yield PageBreak()
    yield Paragraph('<a name="appendix"/>Appendix. Glossary and Index', styles["chapter"])
    alphabet = " &nbsp; ".join(f'<link href="#letter-{letter}" color="#873912">{letter}</link>'
                              for letter in groups)
    yield Paragraph(alphabet, styles["body"])
    for letter, entries in groups.items():
        for i, (name, definitions) in enumerate(entries.items()):
            parts = []
            if not i:
                parts.append(Paragraph(f'<a name="letter-{letter}"/>{letter}', styles["h2"]))
            label = f'<a name="term-{slugify(name)}"/><b>{rl_text(name)}.</b> '
            body = "<br/>".join(rl_inline(text, code_size=9.5).replace("Ch. ", "Ch.&#160;")
                                for text in definitions)
            parts.append(Paragraph(label + body, styles["body"]))
            yield KeepTogether(parts)


def build_pdf(chapters: list[ChapterDoc], pdf_path: Path, title: str, subtitle: str) -> None:
    ensure_reportlab()
    included = {chapter.toc.number for chapter in chapters}

    pdf_path.parent.mkdir(parents=True, exist_ok=True)
    styles = make_styles()
    doc = SimpleDocTemplate(
        str(pdf_path),
        pagesize=letter,
        leftMargin=0.82 * inch,
        rightMargin=0.82 * inch,
        topMargin=0.78 * inch,
        bottomMargin=0.72 * inch,
        title=title,
        author=BOOK["author"],
        subject=subtitle,
    )
    story: list[Any] = []
    story.append(Spacer(1, 1.45 * inch))
    story.append(Paragraph(rl_inline(title), styles["title"]))
    story.append(Paragraph(rl_inline(subtitle), styles["subtitle"]))
    story.append(Spacer(1, 0.25 * inch))
    story.append(HRFlowable(width="45%", thickness=0.7, color=colors.HexColor("#8a3d17"), hAlign="CENTER"))
    story.append(Spacer(1, 0.25 * inch))
    for line in (BOOK["author"], BOOK["affiliation"], BOOK_VERSION):
        story.append(Paragraph(rl_inline(line), styles["subtitle"]))
    story.append(Spacer(1, 1.0 * inch))
    for credit in CREDITS:
        story.append(Paragraph(rl_inline(credit), styles["subtitle"]))
    story.append(PageBreak())

    story.append(Paragraph("Contents", styles["chapter"]))
    if 1 in included:
        story.append(Paragraph('<link href="#prologue">Prologue</link>', styles["toc_part"]))
    current_part = None
    for chapter in chapters:
        if chapter.toc.part != current_part:
            current_part = chapter.toc.part
            story.append(Paragraph(rl_inline(current_part), styles["toc_part"]))
        label = rl_inline(f"Chapter {chapter.toc.number}. {chapter.toc.title}")
        story.append(Paragraph(f'<link href="#chapter-{chapter.toc.number}">{label}</link>', styles["toc"]))
    story.append(Paragraph('<link href="#appendix">Appendix. Glossary and Index</link>', styles["toc_part"]))
    story.append(PageBreak())

    if 1 in included:
        story.append(Paragraph('<a name="prologue"/>Prologue', styles["chapter"]))
        for block in parse_markdown_blocks(prologue_text()):
            story.extend(block_to_flowables(block, styles, doc.width))
        story.append(PageBreak())

    current_part = None
    for chapter_index, chapter in enumerate(chapters):
        if chapter_index:
            story.append(PageBreak())
        if chapter.toc.part != current_part:
            current_part = chapter.toc.part
            story.append(Paragraph(rl_inline(current_part.upper()), styles["part"]))
        label = rl_inline(f"Chapter {chapter.toc.number}. {chapter.toc.title}")
        story.append(Paragraph(f'<a name="chapter-{chapter.toc.number}"/>{label}', styles["chapter"]))
        if chapter.toc.backing:
            story.append(Paragraph(rl_inline(f"Source backing: {chapter.toc.backing}"), styles["small"]))
            story.append(Spacer(1, 5))

        counters: dict[int, int] = {}
        group_start = None
        group_entries = False
        in_terms = False
        answers = []
        for index, block in enumerate(single_volume_blocks(chapter, included)):
            # Keep each short exercise or paper together with its questions.
            if block.kind == "heading" and block.level in (2, 3):
                if group_start is not None:
                    story[group_start:] = [KeepTogether(story[group_start:])]
                    group_start = None
                if block.level == 2:
                    in_terms = chapter.blocks[index].text == "Key Terms"
                    group_entries = chapter.blocks[index].text in {"Exercises", "Recommended Papers"}
                    if answers and chapter.blocks[index].text == "Recommended Papers":
                        heading = Paragraph("Answers to the in-text questions", styles["h3"])
                        story.append(KeepTogether([heading, *answers]))
                        answers = []
                elif group_entries:
                    # Include the section title in the first entry. A separate
                    # keepWithNext heading can be stranded by KeepTogether.
                    first = index > 0 and chapter.blocks[index - 1].level == 2
                    group_start = len(story) - int(first)
            export_block = block
            if block.kind == "quote" and (check := parse_quick_check(block.text)):
                statement, verdict, explanation = check
                label = f"{chapter.toc.number}.{len(answers) + 1}"
                target = f"check-{chapter.toc.number}-{len(answers) + 1}"
                question = (f'#### True or false? {label} <a id="{target}"></a>\n\n'
                            f'{statement} [Answer](#{target}-answer)')
                export_block = replace(block, text=question, lines=question.splitlines())
                answer = (f'[{label}](#{target}) **{verdict}.** {explanation} '
                          f'<a id="{target}-answer"></a>')
                answers.append(Paragraph(rl_inline(answer), styles["body"]))
            if in_terms and block.kind == "paragraph":
                name, _ = glossary_term(block.text)
                anchor = f"section-{chapter.toc.number}-term-{slugify(name)}"
                export_block = replace(block, text=f'{block.text} <a id="{anchor}"></a>')
            if block.kind == "heading":
                heading = normalize_heading_for_export(chapter.toc.number, block.text, block.level, counters)
                export_block = Block(kind="heading", level=block.level, text=heading)
            flowables = block_to_flowables(export_block, styles, doc.width)
            if block.kind == "table":
                if index and chapter.blocks[index - 1].kind == "paragraph" and len(chapter.blocks[index - 1].text) < 420:
                    flowables.insert(0, story.pop())
                    if index >= 2 and chapter.blocks[index - 2].kind == "heading":
                        flowables.insert(0, story.pop())
                flowables = [KeepTogether(flowables)]
            elif block.focus:
                # Keep the lead-in and optional source reference on the listing's page.
                if index and chapter.blocks[index - 1].kind == "paragraph":
                    flowables.insert(0, story.pop())
                    if index >= 2 and chapter.blocks[index - 2].kind == "source_heading":
                        flowables.insert(0, story.pop())
                        if index >= 3 and chapter.blocks[index - 3].text in SOURCE_LABELS:
                            flowables.insert(0, story.pop())
                flowables = [KeepTogether(flowables)]
            story.extend(flowables)
        if group_start is not None:
            story[group_start:] = [KeepTogether(story[group_start:])]

    story.extend(appendix_flowables(chapters, styles))
    story.extend([
        PageBreak(), Paragraph("Code license", styles["chapter"]),
        Preformatted((ROOT / "LICENSE-CODE").read_text(),
                     ParagraphStyle("License", fontName="Courier", fontSize=8.5, leading=11)),
    ])
    footer = FooterCanvas(title)
    doc.build(story, onFirstPage=footer, onLaterPages=footer)


def load_chapters(selected: list[int], toc: list[TocChapter]) -> list[ChapterDoc]:
    by_number = {chapter.number: chapter for chapter in toc}
    chapters: list[ChapterDoc] = []
    missing: list[str] = []
    for number in selected:
        chapter_toc = by_number[number]
        path = CHAPTERS / f"chapter{number:02d}" / "chapter.md"
        if not path.exists():
            missing.append(str(path.relative_to(ROOT)))
            continue
        markdown = strip_chapter_title(repair_malformed_fences(path.read_text()))
        chapters.append(ChapterDoc(toc=chapter_toc, path=path, blocks=split_oversized_blocks(parse_markdown_blocks(markdown))))
    if missing:
        raise FileNotFoundError("Missing chapter Markdown: " + ", ".join(missing))
    return chapters


def write_manifest(
    manifest_path: Path,
    chapters: list[ChapterDoc],
    chunks: list[ChunkRecord],
    pdf_path: Path | None,
    tokensmith_path: Path,
    title: str,
    subtitle: str,
) -> None:
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    data = {
        "schema_version": "0.1.0",
        "title": title,
        "subtitle": subtitle,
        "author": BOOK["author"],
        "version": BOOK["version"],
        "version_date": BOOK["version_date"],
        "marker_version": MARKER_VERSION,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "outputs": {
            "pdf": pdf_path.name if pdf_path else None,
            "tokensmith_markdown": tokensmith_path.name,
        },
        "sha256": {
            "pdf": file_sha256(pdf_path) if pdf_path else None,
            "tokensmith_markdown": file_sha256(tokensmith_path),
        },
        "chapters": [
            {
                "chapter_number": chapter.toc.number,
                "chapter_id": chapter.toc.chapter_id,
                "title": chapter.toc.title,
                "part": chapter.toc.part,
                "backing": chapter.toc.backing,
                "source_markdown": str(chapter.path.relative_to(ROOT)),
                "source_sha256": file_sha256(chapter.path),
                "block_count": len(chapter.blocks),
            }
            for chapter in chapters
        ],
        "chunking": {
            "strategy": "explicit HTML comment markers at semantic Markdown block boundaries",
            "marker_example": '<!-- tokensmith:chunk id="ch07.003" chapter="7" section="7.2 Example" kind="prose" -->',
            "notes": [
                "TokenSmith can strip these marker comments and use them as hard chunk boundaries.",
                "Markers are placed by section and block structure rather than by byte or character size.",
                "Pathological single-block output is split at sentence, row-like, or code-line boundaries as a safety guard.",
                "Markdown separator-only debris from malformed generated tables is discarded.",
                "The PDF is intentionally marker-free; use the Markdown sidecar for marker-aware ingestion.",
            ],
            "chunk_count": len(chunks),
            "chunks_by_chapter": {
                str(number): sum(1 for chunk in chunks if chunk.chapter_number == number)
                for number in sorted({chunk.chapter_number for chunk in chunks})
            },
            "largest_chunk_chars": max((chunk.char_count for chunk in chunks), default=0),
            "average_chunk_chars": round(sum(chunk.char_count for chunk in chunks) / len(chunks), 1) if chunks else 0,
        },
        "chunk_samples": [
            {
                "id": chunk.chunk_id,
                "chapter_number": chunk.chapter_number,
                "section": chunk.section,
                "kind": chunk.kind,
                "char_count": chunk.char_count,
            }
            for chunk in chunks[:8]
        ],
        "largest_chunks": [
            {
                "id": chunk.chunk_id,
                "chapter_number": chunk.chapter_number,
                "section": chunk.section,
                "kind": chunk.kind,
                "char_count": chunk.char_count,
            }
            for chunk in sorted(chunks, key=lambda item: item.char_count, reverse=True)[:12]
        ],
    }
    manifest_path.write_text(json.dumps(data, indent=2) + "\n")


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export BuzzDB Book as a PDF and TokenSmith marker Markdown.")
    parser.add_argument("--chapters", default="all", help="Chapter selector: all, 1-15, or comma-separated numbers/ranges.")
    parser.add_argument("--title", default=BOOK_TITLE)
    parser.add_argument("--subtitle", default=BOOK_SUBTITLE)
    parser.add_argument("--pdf", type=Path, default=PDF_OUT)
    parser.add_argument("--tokensmith-md", type=Path, default=TOKENSMITH_OUT)
    parser.add_argument("--manifest", type=Path, default=MANIFEST_OUT)
    parser.add_argument("--skip-pdf", action="store_true")
    args = parser.parse_args(argv)

    toc = load_toc(GLOBAL_TOC_PATH)
    selected = parse_chapter_selector(args.chapters, {chapter.number for chapter in toc})
    chapters = load_chapters(selected, toc)

    args.tokensmith_md.parent.mkdir(parents=True, exist_ok=True)
    tokensmith_markdown, chunks = build_tokensmith_markdown(chapters, args.title, args.subtitle)
    args.tokensmith_md.write_text(tokensmith_markdown)
    print(f"Wrote TokenSmith Markdown: {args.tokensmith_md}")
    print(f"TokenSmith chunks: {len(chunks)}")

    if not args.skip_pdf:
        build_pdf(chapters, args.pdf, args.title, args.subtitle)
        print(f"Wrote PDF: {args.pdf}")
        print(f"PDF SHA256: {file_sha256(args.pdf)}")

    write_manifest(args.manifest, chapters, chunks, None if args.skip_pdf else args.pdf,
                   args.tokensmith_md, args.title, args.subtitle)
    print(f"Wrote manifest: {args.manifest}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
