"""Shared vector figures for fenced diagrams in the PDF and static reader."""
from __future__ import annotations

import re
import textwrap

from reportlab.graphics.shapes import Circle, Drawing, Line, Polygon, Rect, String
from reportlab.lib.colors import HexColor
from reportlab.pdfbase.pdfmetrics import stringWidth

INK = HexColor("#18353d")
TEAL = HexColor("#106c67")
MINT = HexColor("#ddf2ed")
PALE = HexColor("#f4f8f7")
GOLD = HexColor("#fff0cf")
RUST = HexColor("#a7491b")
BORDER = HexColor("#6a9894")
WHITE = HexColor("#ffffff")


def label(d, x, y, text, size=15, *, color=INK, bold=False, align="middle", fit=None):
    font = "Helvetica-Bold" if bold else "Helvetica"
    if fit:
        size = min(size, fit / stringWidth(text, font, 1))
    d.add(String(x, y - size * .33, text, fontName=font, fontSize=size,
                 fillColor=color, textAnchor=align))


def box(d, x, y, width, height, fill):
    d.add(Rect(x, y, width, height, strokeColor=BORDER, strokeWidth=1.1, fillColor=fill))


def arrow(d, x, end, y, color=TEAL):
    tip = end - (7 if x < end else -7)
    d.add(Line(x, y, tip, y, strokeColor=color, strokeWidth=1.5))
    d.add(Polygon([end, y, tip, y-4, tip, y+4], fillColor=color, strokeColor=None))


def boxed_rows(lines):
    # Derive widths from the real labels: ASCII borders often miss by a column.
    rule = re.compile(r"^\s*\+[-=+]{3,}\+\s*(?:<[-=]+\s*(.+))?$")
    edges = [(i, match[1]) for i, line in enumerate(lines) if (match := rule.fullmatch(line))]
    if len(edges) < 3 or edges[0][0] > 1 or edges[-1][0] != len(lines)-1:
        return
    rows = []
    for (top, _), (bottom, note) in zip(edges, edges[1:]):
        body = [s.strip() for s in lines[top+1:bottom] if s.strip().strip("| ")]
        if not body or any(not line.startswith("|") or "<--" in line for line in body):
            return
        for i, line in enumerate(body):
            cells = [cell.strip() for cell in line.removeprefix("|").removesuffix("|").split("|")]
            height = min(110, 44 + 30 * (bottom-top-1-len(body)))
            rows.append((cells, note if i == len(body)-1 else None, height))
    if edges[0][1]:
        return
    widths = {}
    for cells, _, _ in rows:
        group = widths.setdefault(len(cells), [0] * len(cells))
        for i, text in enumerate(cells):
            group[i] = max(group[i], 26 + stringWidth(text, "Helvetica-Bold", 15))
    width = max(390, max(sum(values) for values in widths.values()))
    notes = max((stringWidth(note, "Helvetica", 14) + 54 for _, note, _ in rows if note), default=0)
    title = lines[0].strip() if edges[0][0] else ""
    y = 14 + sum(height for _, _, height in rows)
    d = Drawing(width + notes + 24, y + (46 if title else 14))
    if title:
        label(d, 12, y+25, title, 18, align="start", bold=True, fit=width)
    for j, (cells, note, height) in enumerate(rows):
        fill = (MINT, WHITE, GOLD, PALE)[min(j, 3)] if notes else (MINT if not j else PALE if j % 2 else WHITE)
        y -= height
        x = 12
        for text, w in zip(cells, widths[len(cells)]):
            w *= width / sum(widths[len(cells)])
            box(d, x, y, w, height, fill)
            if text:
                label(d, x+w/2, y+height/2, text, bold=not j, color=TEAL if not j else INK, fit=w-12)
            x += w
        if note:
            arrow(d, x+29, x+3, y, RUST)
            label(d, x+36, y, note, 14, color=RUST, align="start")
    return d


def bit_vectors(lines):
    vectors = []
    for s in lines:
        match = re.fullmatch(r"\s*(\w+:)?\s*\[([01](?:,\s*[01]){7,})\]\s*", s)
        if match:
            vectors.append((match[1] or "", re.findall("[01]", match[2])))
        elif s.strip() and not re.fullmatch(r"\s*(?:Indices:\s*[\d ]+|[↑ ]+)", s):
            return
    if not vectors or len({len(bits) for _, bits in vectors}) != 1:
        return
    # Center each index over its own cell, regardless of spacing in the source.
    left = 76 if vectors[0][0] else 6
    d = Drawing(left + 32*len(vectors[0][1]) + 6, 38 + 42*len(vectors))
    if vectors[0][0]:
        label(d, 6, d.height-15, "Indices", 13, color=TEAL, align="start")
    for j, (name, bits) in enumerate(vectors):
        y = d.height - 68 - 42*j
        if name:
            label(d, 6, y+17, name, align="start")
        for i, bit in enumerate(bits):
            x = left+i*32
            if not j:
                label(d, x+16, d.height-15, str(i), 13, color=TEAL)
            box(d, x, y, 32, 34, GOLD if bit=="1" else PALE)
            label(d, x+16, y+17, bit, bold=bit=="1")
    return d


def node_strip(line):
    # A single leaf or a linked version chain, not a list of query results.
    leaf = re.fullmatch(r"(Root \(Leaf\)|Leaf Node|Temporary State):\s+\[([\d, ]+)\](.*)", line)
    if leaf:
        keys = [k.strip() for k in leaf[2].split(",")]
        title = (leaf[1] + " " + leaf[3].strip()).strip()
        d = Drawing(max(330, 42*len(keys)+20, stringWidth(title, "Helvetica-Bold", 16)+30), 84)
        label(d, d.width/2, 65, title, 16, bold=True)
        for i, key in enumerate(keys):
            x = (d.width-42*len(keys))/2 + 42*i
            box(d, x, 8, 42, 36, MINT)
            label(d, x+21, 26, key, 16, bold=True)
        return d
    nodes = re.split(r"\s*<--+\s*", line)
    if len(nodes) < 2 or not all(re.fullmatch(r"\[\s*[^][]+\s*\]", s) for s in nodes):
        return
    d = Drawing(232*len(nodes)-16, 82)
    for i, node in enumerate(nodes):
        x = 10 + i*232
        box(d, x, 10, 196, 62, MINT if not i else PALE)
        top, _, rest = node[1:-1].strip().partition(" ")
        label(d, x+98, 53 if rest else 41, top, 16, bold=True, fit=180)
        if rest:
            label(d, x+98, 28, rest, 14, fit=182)
        if i:
            arrow(d, x-3, x-33, 41)
    return d


def index_tree(lines):
    if not re.fullmatch(r"\s*Root \(Internal\): \[[\d, ]+\]\s*", lines[0]):
        return
    levels = []
    for line in lines[::2]:
        nodes = re.findall(r"\[([\d, ]+)\]", line)
        if not nodes or re.sub(r"Root \(Internal\):|Internal:|Leaf:|\[[\d, ]+\]|[ /\\|>\-]", "", line):
            return
        levels.append([node.split(",") for node in nodes])
    if len(levels) < 2 or len(lines) % 2 != 1 or any(re.search(r"\w", s) for s in lines[1::2]):
        return
    names = ["Root"] + ["Internal"] * (len(levels) - 2) + ["Leaves"]
    return draw_tree(names, levels)


def bplus_snapshot(lines, language):
    """Read the level-order text shared by the reader, print and accessible fallback."""
    names, levels = [], []
    lookup = None
    for raw in lines:
        name, _, row = raw.strip().partition(": ")
        if name == "Lookup":
            lookup = int(row)
            continue
        if name not in {"Root", "Internal", "Leaf", "Leaves", "Children", "Overflowing leaf"}:
            raise ValueError(f"Unknown B+ tree row: {raw}")
        groups = re.findall(r"\[((?:C?\d+)(?:, C?\d+)*)\]", row)
        if not groups:
            raise ValueError(f"Missing nodes: {raw}")
        names.append(name)
        levels.append([group.split(", ") for group in groups])
    if not levels or len(levels[0]) != 1:
        raise ValueError("A B+ tree must start with a single node")
    for parents, children in zip(levels, levels[1:]):
        if sum(len(node) + 1 for node in parents) != len(children):
            raise ValueError(f"Wrong number of children under {parents}")
    return draw_tree(names, levels, lookup, language.startswith(("bplus promotion", "bplus copy")))


def draw_tree(names, levels, lookup=None, emphasize_root=False):
    # Place leaves in key order, then center each parent over its own child span.
    bottom = levels[-1]
    cell = 36 if len(bottom) > 5 else 46
    gap = 22 if len(bottom) > 5 else 34
    if names[-1] == "Children":
        cell, gap = 48, 46
    margin = max(82, max(stringWidth(n, "Helvetica-Bold", 16) for n in names) + 21)
    span = sum(len(group)*cell for group in bottom) + gap*(len(bottom)-1)
    d = Drawing(margin + max(225, span) + 16, 68 + 88*(len(levels)-1))
    centers = []
    x = margin + (d.width - margin - 16 - span) / 2
    for group in bottom:
        centers.append(x + len(group)*cell/2)
        x += len(group)*cell + gap
    positions = [centers]
    for level in reversed(levels[:-1]):
        centers = []
        first = 0
        for node in level:
            last = first + len(node)
            centers.append((positions[0][first] + positions[0][last])/2)
            first = last + 1
        positions.insert(0, centers)

    sky, blue = HexColor("#e5eff8"), HexColor("#315875")
    edge = HexColor("#90a7a9")
    target = 0 if lookup is not None else None
    for depth, (name, level) in enumerate(zip(names, levels)):
        y = d.height - 34 - depth*88
        label(d, 5, y, name, 16, color=INK, bold=True, align="start")
        leaf = name in {"Leaves", "Leaf", "Overflowing leaf"}
        first, next_target = 0, None
        for index, keys in enumerate(level):
            x = positions[depth][index] - len(keys)*cell/2
            if leaf and index:
                arrow(d, x-gap+3, x-3, y)
            if depth+1 < len(levels):
                if index == target:
                    next_target = first + sum(int(k) <= lookup for k in keys)
                for j in range(len(keys)+1):
                    active = first+j == next_target
                    d.add(Line(x+j*cell, y-20, positions[depth+1][first+j], y-68,
                               strokeColor=RUST if active else edge, strokeWidth=3 if active else 1.7))
                first += len(keys)+1
            for key in keys:
                fill, ink, border = (MINT, TEAL, TEAL) if leaf else (sky, blue, BORDER)
                if name == "Children":
                    fill, ink, border = PALE, INK, edge
                elif emphasize_root and name == "Root":
                    fill, ink, border = HexColor("#ffe3c6"), RUST, RUST
                elif leaf and key == str(lookup):
                    fill, ink = TEAL, WHITE
                d.add(Rect(x, y-20, cell, 40, strokeColor=border, strokeWidth=1.3, fillColor=fill))
                label(d, x+cell/2, y, key.strip(), 17, bold=True, color=ink, fit=cell-5)
                x += cell
        target = next_target
    return d


def histogram(lines):
    rows = [s for s in lines if "###" in s]
    if not rows or "|" not in rows[-1] or not lines[-1].endswith("Time"):
        return
    labels = lines[-1].split()[:-1]
    bars = list(re.finditer(r"#+", rows[-1]))
    if len(labels) != len(bars):
        return
    d = Drawing(590, 260)
    label(d, 295, 242, lines[0].strip(), 17, bold=True, fit=560)
    label(d, 10, 201, "Rows", 14, align="start")
    label(d, 580, 17, "Time", 14, align="end")
    for a,b,c,e in [(58,38,58,210), (58,38,570,38)]:
        d.add(Line(a,b,c,e,strokeColor=BORDER,strokeWidth=1.4))
    for i, (bar, text) in enumerate(zip(bars, labels)):
        center = (bar.start()+bar.end())//2
        h = sum(s[center:center+1] == "#" for s in rows)*160/len(rows)
        w = 490/len(bars)
        x = 64+i*w
        d.add(Rect(x+8, 39, w-16, h, fillColor=TEAL, strokeColor=None))
        label(d, x+w/2, 17, text, 14, fit=w-4)
    return d


# Only match structural runs; punctuation inside field names and SQL stays text.
STRUCTURE = re.compile(
    r"\+[-=]{2,}|[-=]{2,}[+>]|<[-=]{2,}|[┌┐└┘│]|^\s*[|\\/^v][ |\\/^v]*$|"
    r"\|-{4,}\||\^---|^\s*Index:\s*\|.*\||/\s+\|[ |]+\\", re.M)
CONNECTOR = re.compile(
    r"[|]|(?<=[|+=-])\+|\+(?=[-=])|<?[-=]{2,}>?|->|<-|(?<!\w)[\\/^v](?!\w)")
GLYPHS = str.maketrans("┌┐└┘├┬┴─│▼►↑", "+++++++-|v>^")


def cell_rows(lines):
    # Hash buckets, column pages and vector lanes have explicit cell boundaries.
    row = re.compile(r"^\s*(?P<name>[^|\[\]]*?:)?\s*(?:\[(.+)\]|\|(.+)\|)\s*$")
    rows = [row.fullmatch(s) for s in lines]
    if sum(m is not None for m in rows) < 2 or not any(":" in s for s in lines):
        return
    if not any(re.match(r"^\s*(?:Index:\s*\||(?:Vector )?Register |Page from )", s) for s in lines):
        return
    labels = [m["name"] or "" for m in rows if m]
    left = max((stringWidth(s, "Helvetica", 14) for s in labels), default=0)
    left = left + 15 if left else 0
    d = Drawing(660, 14 + sum(33 if s.strip() else 10 for s in lines))
    y = d.height - 7
    for i, (s, match) in enumerate(zip(lines, rows)):
        y -= 33 if s.strip() else 10
        if not match:
            if s.strip():
                label(d, 8, y+16, s.strip(), 16 if not i else 14, bold=not i, align="start", fit=638)
            continue
        name = match["name"] or ""
        if name:
            label(d, 8, y+16, name, 14, align="start")
        cells = (match[2] or match[3]).split("|")
        width = (640-left)/len(cells)
        for j, cell in enumerate(cells):
            x = 8+left+j*width
            fill = GOLD if name.startswith(("Value", "Result")) else MINT
            box(d, x, y+1, width, 30, fill if cell.strip() else PALE)
            if cell.strip():
                label(d, x+width/2, y+16, cell.strip(), 14, fit=width-6)
    return d


def align_frames(lines):
    # Snap slightly uneven frame edges without moving any text through a border.
    frame = re.compile(r"\+[-=]{3,}\+")
    for i, line in enumerate(lines):
        for top in frame.finditer(line):
            left, right = top.span()
            for j in range(i+1, min(i+12, len(lines))):
                base = next((m for m in frame.finditer(lines[j])
                             if abs(m.start()-left) <= 3 and abs(m.end()-right) <= 3), None)
                if not base:
                    continue
                fixed = []
                for content in lines[i+1:j]:
                    edges = [k for k,c in enumerate(content) if c == "|"]
                    if len(edges) < 2:
                        break
                    a, b = (min(edges, key=lambda k: abs(k-target)) for target in (left, right-1))
                    if abs(left-a) > 3 or abs(right-1-b) > 3 or a >= b:
                        break
                    inside = content[a+1:b]
                    if len(inside.strip()) > right-left-2:
                        break
                    before, after = content[:a], content[b+1:]
                    if len(before.rstrip()) > left or after[:max(0, right-b-1)].strip():
                        break
                    middle = inside if len(inside)==right-left-2 else inside.strip().center(right-left-2)
                    fixed.append(before[:left].ljust(left)+"|"+middle+"|"+
                                 " "*max(0,b+1-right)+after[max(0,right-b-1):])
                else:
                    prefix = lines[j][:base.start()].rstrip()
                    if len(prefix) > left:
                        prefix = re.sub(r"(?<=\+) +(?=\([^)]*\)$)", "", prefix)
                    if not lines[j][base.end():].strip() and len(prefix) <= left:
                        lines[i+1:j] = fixed
                        lines[j] = prefix.ljust(left)+top[0]
                break


def grid(lines):
    from aafigure import process
    from aafigure.pdf import PDFOutputVisitor

    # Keep labels out of aafigure's shape detector: e.g. free_space_ptr
    # otherwise turns into three labels separated by horizontal rules.
    align_frames(lines)
    cells = []
    labels = []
    for row, original in enumerate(lines):
        line = re.sub(r"'(?=---)", "+", original.translate(GLYPHS))
        wire = [" "] * len(line)
        text = list(line)
        for match in CONNECTOR.finditer(line):
            wire[match.start():match.end()] = match[0]
            text[match.start():match.end()] = "\0" * len(match[0])
        cells.append("".join(wire))
        for match in re.finditer(r"[^ \x00]+(?: [^ \x00]+)*", "".join(text)):
            labels.append((row, match.start(), match[0]))

    dx, dy = 10, 20
    geometry = process("\n".join(cells), PDFOutputVisitor, {
        "scale": dy/8, "aspect_ratio": dx/dy, "textual_strict": True,
        "foreground": "#207972", "line_width": 4,
    }).drawing
    if not geometry.contents:
        return
    d = Drawing(dx * max(map(len, lines)) + 20, dy * len(lines) + 16)
    d.translate(10, 8)
    for shape in geometry.contents:
        if not isinstance(shape, String):
            d.add(shape)
            continue
        # The parser leaves isolated diagonal branches and arrowheads as glyphs.
        for i, char in enumerate(shape.text):
            x, y = shape.x + i*dx, shape.y - dy*.2
            if char in "/\\":
                low, high = (y, y+dy) if char == "/" else (y+dy, y)
                d.add(Line(x, low, x+dx, high, strokeWidth=1.6, strokeColor=TEAL))
            elif char in "^v":
                low, high = (y+3, y+dy-3) if char == "^" else (y+dy-3, y+3)
                d.add(Polygon([x,low,x+dx,low,x+dx/2,high], fillColor=TEAL, strokeColor=None))
            elif char != " ":
                label(d, x+dx/2, y+dy/2, char, 16, color=TEAL)
    for row, col, text in labels:
        x, y = (col + len(text)/2)*dx, (len(lines)-row-.5)*dy
        # Draw the relational join symbol explicitly; standard PDF fonts lack it.
        if "⋈" in text or "⨝" in text:
            for token in re.finditer(r"[⋈⨝]|[^⋈⨝]+", text):
                middle = (col + (token.start()+token.end())/2)*dx
                if token[0] in ("⋈", "⨝"):
                    d.add(Polygon([middle-5,y-5,middle+5,y+5,middle+5,y-5,middle-5,y+5],
                                  fillColor=None, strokeColor=INK, strokeWidth=1.5))
                else:
                    label(d, middle, y, token[0], 16, fit=dx*len(token[0]))
        else:
            label(d, x, y, text, 16, bold=row == 0, fit=dx*len(text)+3)
    return d


EXPLORERS = {"bplus": "bplus-tree-explorer", "slotted": "slotted-page-editor",
             "replacement": "replacement-simulator", "hash": "hash-explorer",
             "buffer": "buffer-explorer", "special": "index-explorer",
             "storage": "storage-explorer", "access": "access-explorer", "columns": "columns-explorer",
             "lab": "chapter-explorer"}


def layout_snapshot(lines, kind):
    """Memory layouts outside the scope of the v014 slot editor."""
    columns = list(zip(*([cell.strip() for cell in row.split("|")] for row in lines), strict=True))
    widths = {"record": [136, 136, 136, 238], "file": [140, 140, 140, 54, 172],
              "page": [104, 186, 170, 186], "vector": [125] * len(columns)}[kind]
    d = Drawing(sum(widths) + 16, 142 if kind == "record" else 108)
    x = 8
    for i, (width, parts) in enumerate(zip(widths, columns, strict=True)):
        center = x + width / 2
        if kind == "vector":
            index, value, action = parts
            deleted = action == "Delete"
            label(d, center, 91, index, color=TEAL)
            box(d, x, 34, width, 40, GOLD if deleted else PALE if not i else MINT)
            label(d, center, 54, value, 19, bold=True)
            label(d, center, 15, action, color=RUST if deleted else INK)
        elif kind == "record":
            byte_range, field, value = parts
            label(d, center, 123, byte_range, color=TEAL)
            box(d, x, 42, width, 63, GOLD if not i else MINT if i == 3 else PALE)
            label(d, center, 87, field)
            label(d, center, 61, value, 18, bold=True)
        elif kind == "page":
            name, direction = parts
            box(d, x, 38, width, 42, [GOLD, MINT, WHITE, MINT][i])
            label(d, center, 59, name, 17, bold=True)
            label(d, center, 17, direction, color=TEAL)
            if i == 1:
                arrow(d, x + 14, x + width + 32, 93)
            if i == 3:
                arrow(d, x + width - 14, x - 32, 93)
        elif kind == "file":
            name, offset = parts
            if offset:
                box(d, x, 49, width, 44, MINT if i == 2 else PALE)
                d.add(Line(x, 49, x, 35, strokeColor=TEAL))
                label(d, x, 19, offset, color=TEAL, align="start")
            label(d, center, 71, name, 18, bold=True)
        x += width
    if kind == "record":
        # The offset is relative to the record start, not the page.
        d.add(Line(76, 42, 76, 15, strokeColor=TEAL, strokeWidth=1.5))
        d.add(Line(76, 15, 416, 15, strokeColor=TEAL, strokeWidth=1.5))
        d.add(Line(416, 15, 416, 34, strokeColor=TEAL, strokeWidth=1.5))
        d.add(Polygon([412, 34, 420, 34, 416, 41], fillColor=TEAL, strokeColor=None))
    return d


def slotted_snapshot(lines):
    header = re.fullmatch(r"Directory: (\d+) slots, (\d+) bytes", lines[0])
    footer = re.fullmatch(r"Free tail: (\d+) bytes", lines[-1])
    if not header or not footer:
        raise ValueError("Missing slotted page directory or free tail")
    count, directory = map(int, header.groups())
    tail = int(footer[1])
    slots = []
    cursor = directory
    for line in lines[1:-1]:
        match = re.fullmatch(r"Slot (\d+): (T\d+) (live|deleted), offset (\d+), length (\d+)", line)
        if not match or int(match[1]) != len(slots) or int(match[4]) != cursor:
            raise ValueError(f"Invalid slotted page entry: {line}")
        slots.append((match[2], match[3] == "deleted", cursor, int(match[5])))
        cursor += int(match[5])
    if directory != count * 6 or cursor + tail != 1024 or len(slots) > count:
        raise ValueError("Inconsistent v014 directory or page size")

    d = Drawing(672, 146 + 30 * max(2, len(slots)))
    y = d.height - 70

    def x(offset):
        return 16 + offset * 640 / 1024

    label(d, 16, y + 53, f"Directory: {count} slots / {directory} bytes", 17, bold=True, color=TEAL, align="start")
    label(d, 656, y + 53, "1,024-byte page", 16, align="end")
    box(d, 16, y, x(directory) - 16, 34, TEAL)
    label(d, x(directory/2), y + 17, "Slot directory" if directory > 100 else "Dir.", 14, color=WHITE, bold=True)
    for name, deleted, offset, length in slots:
        box(d, x(offset), y, x(length) - 16, 34, GOLD if deleted else MINT)
        label(d, x(offset + length/2), y + 17, name, 14, bold=True, color=RUST if deleted else TEAL)
    box(d, x(cursor), y, 656 - x(cursor), 34, PALE)
    label(d, x(cursor + tail/2), y + 17, f"Free tail: {tail} bytes", 16, bold=True)
    label(d, x(0), y - 13, "0", 14)
    label(d, x(1024), y - 13, "1024", 14, align="end")
    for i, boundary in enumerate([*(slot[2] for slot in slots), cursor]):
        # Spread the labels below adjacent 38-byte records, keeping the bar to scale.
        tick = x(boundary) + (i - len(slots)/2) * 10
        d.add(Line(x(boundary), y, tick, y - 7, strokeColor=BORDER))
        label(d, tick, y - 16, str(boundary), 14)
    centers = [52, 208, 358, 485, 610]
    for center, title in zip(centers, ["Slot", "Contents", "empty", "Offset", "Length"]):
        label(d, center, y - 44, title, 15, bold=True, color=TEAL)
    for i in range(max(2, len(slots))):
        cy = y - 73 - i * 30
        name, deleted, offset, length = slots[i] if i < len(slots) else ("Unused", True, "INV", "INV")
        hole = deleted and i < len(slots)
        if hole:
            name += " (deleted)"
        d.add(Rect(16, cy-14, 640, 28, fillColor=GOLD if hole else PALE if deleted else MINT, strokeColor=None))
        for center, value in zip(centers, [i, name, str(deleted).lower(), offset, length]):
            label(d, center, cy, str(value), 16, bold=value == name, color=RUST if hole else INK)
    return d


def clock_snapshot(lines):
    hand = lines[0].removeprefix("Hand: ")
    d = Drawing(596, 264)
    positions = [(298, 225), (478, 132), (298, 39), (118, 132)]
    for (x, y), line in zip(positions, lines[1:], strict=True):
        frame, values = line.split(": ")
        page, bit = values.split(", ")
        active = frame == hand
        box(d, x - 77, y - 32, 154, 64, GOLD if active else MINT if bit == "R=1" else PALE)
        label(d, x, y + 12, f"{frame}   /   {page}", 17, bold=True)
        label(d, x, y - 14, bit, 16, bold=True, color=RUST if active else TEAL)
    for x, y, dx, dy in [(383, 225, 95, -55), (478, 94, -95, -55),
                         (213, 39, -95, 55), (118, 170, 95, 55)]:
        d.add(Line(x, y, x+dx, y+dy, strokeColor=BORDER, strokeWidth=1.7))
        tip_x, tip_y = x + dx, y + dy
        d.add(Polygon([tip_x, tip_y, tip_x - .09*dx - .04*dy, tip_y - .09*dy + .04*dx,
                       tip_x - .09*dx + .04*dy, tip_y - .09*dy - .04*dx], fillColor=TEAL, strokeColor=None))
    label(d, 298, 146, "Clock hand", 17, bold=True, color=RUST)
    x, y = positions[int(hand[1:]) - 1]
    if y == 132:
        arrow(d, 298, x + (84 if x < 298 else -84), 124, RUST)
    else:
        label(d, 298, 119, f"Next: {hand}", color=RUST)
    return d


def replacement_snapshot(lines, position):
    if lines[0].startswith("Hand: "):
        return clock_snapshot(lines)
    headings, *rows = [[field.strip() for field in line.split("|")] for line in lines]
    widths = {4: [68, 78, 308, 162], 5: [58, 62, 191, 164, 175],
              7: [48, 48, 146, 100, 114, 128, 100]}[len(headings)]
    if not any(row[0] == position for row in rows):
        raise ValueError("Explorer step is missing from the trace")
    d = Drawing(sum(widths) + 12, 48 + len(rows) * 36)
    x = 6
    for heading, w in zip(headings, widths, strict=True):
        label(d, x+w/2, d.height-19, heading, 16, color=TEAL, bold=True, fit=w-6)
        x += w
    for i, row in enumerate(rows):
        y = d.height - 56 - i*36
        x = 6
        selected = row[0] == position
        d.add(Rect(x, y-18, sum(widths), 36, strokeColor=None,
                   fillColor=MINT if selected else WHITE if i % 2 else PALE))
        if selected:
            d.add(Rect(x, y-18, 4, 36, strokeColor=None, fillColor=TEAL))
        for j, (cell, w) in enumerate(zip(row, widths, strict=True)):
            if cell.startswith("[") and cell.endswith("]"):
                pages = cell[1:-1].split()
                if not pages:
                    label(d, x + w/2, y, "empty", 14, color=TEAL)
                dx = min(40 if len(widths) < 7 else 28, (w - 6) / max(len(pages), 1))
                for k, page in enumerate(pages):
                    cx = x + w/2 + (k - (len(pages)-1)/2)*dx
                    active = page == row[1]
                    box(d, cx - dx/2 + 1, y - 13, dx - 2, 26, TEAL if active else WHITE)
                    label(d, cx, y, page, 16, bold=active, color=WHITE if active else INK, fit=dx-5)
            else:
                ink = RUST if cell.startswith(("Miss", "Evict")) else TEAL if cell.startswith(("Hit", "Promote")) else INK
                label(d, x + w/2, y, cell, 16, color=ink, bold=j == 1 or selected, fit=w-6)
            x += w
    return d


def route_diagram(lines, scheme):
    """Diagrams that describe an organization, not a particular execution."""
    if scheme == "tree":
        # Parent indices refer to the previous level, from left to right.
        levels = [row.split(" | ") for row in lines]
        d = Drawing(672, 68*len(levels))
        parents = []
        for depth, level in enumerate(levels):
            width = 660 / len(level)
            y = d.height-34-depth*68
            current = []
            for i, entry in enumerate(level):
                x = 6+width*(i+.5)
                parent, text = entry.split(": ", 1)
                if depth and parent != "-":
                    d.add(Line(parents[int(parent)], y+49, x, y+19, strokeColor=TEAL, strokeWidth=1.5))
                w = min(width-10, 286)
                box(d, x-w/2, y-19, w, 38, MINT if depth == 0 else PALE)
                label(d, x, y, text, 17, bold=depth == 0, fit=w-10)
                current.append(x)
            parents = current
        return d
    if scheme == "star":
        fact, *dimensions = [row.split(" | ") for row in lines]
        d = Drawing(672, 245)
        for i, dim in enumerate(dimensions):
            x = 116 + 220*i
            d.add(Line(336, 172, x, 121, strokeColor=TEAL, strokeWidth=1.5))
            box(d, x-104, 9, 208, 112, PALE)
            for j, field in enumerate(dim):
                label(d, x, 103-20*j, field, 16 if not j else 15, bold=not j,
                      color=TEAL if j == 1 else INK, fit=195)
        box(d, 126, 172, 420, 65, MINT)
        label(d, 336, 218, fact[0], 18, bold=True)
        label(d, 336, 191, ", ".join(fact[1:]), 15, fit=404)
        return d
    if scheme == "route":
        headings, notes = (line.split(" | ") for line in lines)
        d = Drawing(672, 96)
        spacing = 680 / len(headings)
        for i, (title, note) in enumerate(zip(headings, notes, strict=True)):
            cx = spacing * (i + .5) - 4
            box(d, cx-spacing/2+17, 14, spacing-34, 68, MINT if i == 1 else PALE)
            label(d, cx, 61, title, 17, bold=True, fit=spacing-44)
            label(d, cx, 35, note, 15, color=TEAL, fit=spacing-44)
            if i:
                arrow(d, cx-spacing/2-14, cx-spacing/2+14, 48)
        return d

    if scheme == "directory":
        d = Drawing(558, 222)
        label(d, 92, 201, lines[0], 17, bold=True)
        label(d, 408, 201, "Bucket and local depth", 17, bold=True)
        entries = [s.split(" | ") for s in lines[1:]]
        for i, (prefix, name, depth) in enumerate(entries):
            y = 161 - i*42
            shared = sum(row[1] == name for row in entries) > 1
            target = 56 if shared else y
            box(d, 29, y-21, 126, 42, MINT if shared else PALE)
            label(d, 92, y, prefix, 18, bold=True)
            d.add(Line(155, y, 273, target, strokeColor=TEAL, strokeWidth=1.5))
            if i and entries[i-1][1] == name:
                continue
            arrow(d, 272, 306, target)
            box(d, 308, target-18, 200, 36, MINT if shared else PALE)
            label(d, 408, target, f"{name}     /     depth {depth}", 17, bold=True)
        return d

    if scheme == "split":
        d = Drawing(668, 158)
        label(d, 14, 136, lines[0], 17, bold=True, align="start")
        label(d, 650, 136, "Bucket 0 splits", 16, color=TEAL, align="end")
        for i, (number, rule) in enumerate(zip(*(line.split(" | ") for line in lines[1:]), strict=True)):
            x = 14 + i*128
            box(d, x, 48, 128, 62, MINT if i in (0, 4) else GOLD if i == 1 else PALE)
            label(d, x+64, 92, number, 18, bold=True)
            label(d, x+64, 65, rule)
        label(d, 206, 25, "Next split", 16, color=RUST, bold=True)
        return d

    if scheme == "layers":
        d = Drawing(654, 230)
        path = lines[-1].split(": ")[1].split()
        for row, line in enumerate(lines[:-1]):
            title, nodes = line.split(": ")
            y = 195-82*row
            label(d, 45, y, title, 17, bold=True)
            previous = None
            for node in nodes.split():
                x = 111 + (ord(node) - ord("A")) * 84
                active = (row == 0 or node == path[1] or row == 2 and node in path[2:])
                if previous:
                    d.add(Line(previous+21, y, x-21, y, strokeColor=BORDER, strokeWidth=1.6))
                    if row == 0 or row == 2 and node in path[2:]:
                        arrow(d, previous+21, x-21, y, RUST)
                if row < 2:
                    d.add(Line(x, y-17, x, y-65, strokeColor=RUST if node == path[1] else BORDER,
                               strokeWidth=1.6, strokeDashArray=[4,3]))
                box(d, x-21, y-17, 42, 34, GOLD if active else PALE)
                label(d, x, y, node, 17, bold=True, color=RUST if active else INK)
                previous = x
        return d
    raise ValueError(f"Unknown schematic: {scheme}")


def trace_grid(lines):
    """Probe paths and buffer histories. The selected step is the last row."""
    slots = lines[0].startswith("Slots:")
    header, *rows = (line.split(" | ") for line in lines[int(slots):])
    widths = [125, 76, 250, 193] if slots else [98, 209, 98, 87, 76, 76]
    d = Drawing(668, 56 + 35*len(rows) + (86 if slots else 0))
    if slots:
        keys = lines[0].split()[1:]
        dx = sum(widths)/len(keys)
        path = [int(n) for n in rows[-1][2].split(" > ")]
        for i, key in enumerate(keys):
            x = 12 + i * dx
            label(d, x+dx/2, d.height-17, str(i), 15, color=TEAL)
            fill = GOLD if key == "x" or i == path[-1] else MINT if i in path else PALE
            box(d, x, d.height-72, dx, 40, fill)
            label(d, x+dx/2, d.height-52, key, 18, bold=key != "-")
    y = d.height - (108 if slots else 22)
    x = 12
    for w, title in zip(widths, header, strict=True):
        label(d, x+w/2, y, title, 16, color=TEAL, bold=True, fit=w-6)
        x += w
    for i, row in enumerate(rows):
        y -= 35
        selected = i == len(rows)-1
        d.add(Rect(12, y-17, sum(widths), 34, strokeColor=None,
                   fillColor=MINT if selected else PALE if not i%2 else WHITE))
        x = 12
        for j, (w, cell) in enumerate(zip(widths, row, strict=True)):
            if not slots and j == 1:
                pages = cell.split()
                dx = min(69 if ":" in cell else 38, (w-6)/len(pages))
                for k, page in enumerate(pages):
                    cx = x+w/2+(k-(len(pages)-1)/2)*dx
                    box(d, cx-dx/2+2, y-13, dx-4, 26, GOLD if "*" in page else WHITE)
                    label(d, cx, y, page, 16, bold=selected, fit=dx-8)
            else:
                ink = RUST if cell in ("Not found", "All pinned", "Miss") else INK
                label(d, x+w/2, y, cell, 16, color=ink, bold=selected or not j, fit=w-7)
            x += w
    return d


def trie_snapshot(lines):
    edges = {}
    terminal = set()
    for line in lines[1:]:
        match = re.fullmatch(r"(\d+) -> (\d+): ([a-z]+)( \(word\))?", line)
        if not match:
            raise ValueError(f"Invalid trie edge: {line}")
        edges.setdefault(match[1], []).append((match[2], match[3]))
        if match[4]:
            terminal.add(match[2])
    # One column per compressed edge. Branches occupy disjoint rows.
    pos = {}
    leaf = 0

    def place(node, depth, prefix):
        nonlocal leaf
        children = [place(child, depth+1, prefix+word) for child, word in edges.get(node, [])]
        if children:
            row = sum(children)/len(children)
        else:
            row = leaf
            leaf += 1
        pos[node] = (depth, row, prefix)
        return row

    place("0", 0, "")
    d = Drawing(630, 84*leaf+10)
    depth = max(p[0] for p in pos.values())
    coords = {n: (56 + 518*k/max(1, depth), d.height - 47 - j*84) for n, (k,j,_) in pos.items()}
    for parent, children in edges.items():
        x, y = coords[parent]
        for child, word in children:
            cx, cy = coords[child]
            d.add(Line(x+42, y, x+60, cy, strokeColor=TEAL, strokeWidth=1.5))
            arrow(d, x+59, cx-43, cy)
            label(d, (x+cx)/2+9, cy+15, word, 17, color=TEAL, bold=True)
    for node, (x, y) in coords.items():
        end = node in terminal
        box(d, x-42, y-24, 84, 48, MINT if end else PALE)
        label(d, x, y+9 if end else y, "Root" if node=="0" else f"Node {node}", 15, bold=True)
        if end:
            label(d, x, y-11, pos[node][2], 16, color=TEAL)
    return d


def window_snapshot(lines):
    fields = dict(line.split(": ", 1) for line in lines)
    branches = re.findall(r"(\w+) \(([^)]+)\)", fields["R1"])
    query = "Window" in fields
    hit_leaves = fields["Leaves"].split(", ") if query else []
    hits = fields["Matches"].split(", ") if query else []
    d = Drawing(670, 326)
    label(d, 335, 305, "Root R1", 17, bold=True)
    for i, (branch, children) in enumerate(branches):
        cx = 169+i*332
        active = not query or branch in fields["Branch"].split(", ")
        box(d, cx-155, 250, 310, 34, MINT if active else PALE)
        title = f"{branch}    /    {children}"
        label(d, cx, 267, title if active else title+"    (pruned)", 16, color=TEAL if active else INK, bold=True)
    def point(x, y):
        return 20 + 30*int(x), 40 + 23*int(y)

    if query:
        l, b, r, t = fields["Window"].split(", ")
        x, y = point(l,b)
        right, top = point(r,t)
        d.add(Rect(x, y, right-x, top-y, fillColor=GOLD, strokeColor=None))
    for name, value in fields.items():
        if not re.fullmatch(r"L\d+", name):
            continue
        group = re.findall(r"([a-z])\((\d+),(\d+)\)", value)
        coords = [point(a,b) for _,a,b in group]
        x0, y0 = map(min, zip(*coords))
        x1, y1 = map(max, zip(*coords))
        active = not query or name in hit_leaves
        if len(coords) > 1:
            d.add(Rect(x0,y0,x1-x0,y1-y0,fillColor=None,strokeWidth=1.8,strokeColor=TEAL if active else BORDER))
        label(d, (x0+x1)/2, y1+17, name, 16, bold=True, color=TEAL if active else BORDER)
        for (name_point, _, _), (cx,cy) in zip(group,coords):
            ink = RUST if name_point in hits else TEAL if active else BORDER
            d.add(Circle(cx, cy, 5, fillColor=ink, strokeColor=WHITE))
            label(d, cx+13, cy-11 if cy == y1 else cy+12, name_point, 17, bold=True, color=ink)
    if query:
        d.add(Rect(x,y,right-x,top-y,fillColor=None,strokeColor=RUST,strokeWidth=2,strokeDashArray=[5,3]))
        label(d, (x+right)/2, top+14, "Q", 17, bold=True, color=RUST)
    label(d, 335, 19, "Q contains "+ " and ".join(hits) if query else "Leaf rectangles and their points", 16, bold=True)
    return d


def learned_snapshot(lines):
    d = Drawing(660, 195)
    for i, field in enumerate(lines[0].split(" | ")):
        label(d, 86+162*i, 173, field, 17, bold=True, color=TEAL)
    positions, keys, buzz, inclusive = [line.split(":")[1].split() for line in lines[1:]]
    dx = 528/len(positions)
    for j, title in enumerate(["Position", "Key", "BuzzDB", "Inclusive"]):
        label(d, 14, 133-33*j, title, 16, align="start", bold=True)
    for i, (pos, key) in enumerate(zip(positions, keys, strict=True)):
        x = 116+dx*i
        target = key == lines[0].split()[1]
        for j, text in enumerate((pos, key, "yes" if pos in buzz else "-", "yes" if pos in inclusive else "-")):
            fill = GOLD if target else MINT if text == "yes" else PALE
            box(d, x, 117-33*j, dx, 33, fill)
            label(d, x+dx/2, 133-33*j, text, 16, bold=target, fit=dx-6)
    return d


def experiment_snapshot(lines):
    """Read the same bands and relative costs as the reader's experiments.js."""
    title, *rows = lines
    cells, bars = [], []
    for row in rows:
        if " | " in row:
            cells.append(row.split(" | "))
        else:
            name, amount = row.split(": ")
            value, unit = amount.split()
            bars.append((name, float(value), value + " " + unit))
    d = Drawing(672, 58 + 38 * len(rows))
    label(d, 336, d.height-21, title, 18, bold=True, fit=640)
    y = d.height-62
    for name, *entries in cells:
        label(d, 10, y, name, 16, color=TEAL, align="start", fit=134)
        width = 514 / len(entries)
        for i, entry in enumerate(entries):
            x = 148+i*width
            target, seen = entry.startswith("["), entry.startswith("+")
            value = entry[1:-1] if target else entry[1:] if seen else entry
            box(d, x+2, y-16, width-4, 32, GOLD if target else MINT if seen else PALE)
            label(d, x+width/2, y, value, 16, bold=target or seen,
                  color=RUST if target else INK, fit=width-11)
        y -= 38
    scale = max([1] + [b[1] for b in bars])
    for name, value, amount in bars:
        label(d, 10, y, name, 16, color=TEAL, align="start", fit=134)
        d.add(Rect(150, y-8, 388, 16, fillColor=PALE, strokeColor=None))
        d.add(Rect(150, y-8, 388*value/scale, 16, fillColor=TEAL, strokeColor=None))
        label(d, 603, y, amount, 16, fit=115, bold=True)
        y -= 38
    return d


def diagram(lines, language):
    kind, _, options = language.partition(" ")
    if kind in ("storage", "access", "columns", "lab"):
        return experiment_snapshot(lines)
    if kind == "scheme":
        return route_diagram(lines, options)
    if kind in ("buffer", "hash"):
        return trace_grid(lines)
    if kind == "special":
        return {"trie": trie_snapshot, "window": window_snapshot,
                "learned": learned_snapshot, "endpoint": learned_snapshot}[options.split()[0]](lines)
    if kind == "layout":
        return layout_snapshot(lines, options)
    if kind == "slotted":
        return slotted_snapshot(lines)
    if kind == "replacement":
        return replacement_snapshot(lines, options.split()[-1])
    if kind == "bplus":
        return bplus_snapshot(lines, language)
    if language not in ("", "ascii", "text") or not lines:
        return
    source = textwrap.dedent("\n".join(lines).expandtabs(4)).strip("\n")
    rows = source.splitlines()
    if "[0," in source or "[1," in source:
        bits = bit_vectors(rows)
        if bits:
            return bits
    if len(rows) < 2:
        return node_strip(source.strip())
    if all(re.fullmatch(r"Bytes \d+-\d+:\s+\[.+", s) for s in rows):
        d = Drawing(626, 44*len(rows)+20)
        for i, s in enumerate(rows):
            y = d.height-54-44*i
            address, content = s.split(":", 1)
            box(d, 8, y, 148, 44, MINT)
            box(d, 156, y, 462, 44, GOLD if not i else PALE)
            label(d, 82, y+22, address, bold=True, fit=138)
            label(d, 387, y+22, content.strip(), fit=440)
        return d
    table = cell_rows(rows)
    if table:
        return table
    if not STRUCTURE.search(source):
        return
    return boxed_rows(rows) or index_tree(rows) or histogram(rows) or grid(rows)


def pdf_diagram(drawing, width):
    scale = min(width / drawing.width, 580 / drawing.height, .85)
    drawing.scale(scale, scale)
    drawing.width *= scale
    drawing.height *= scale
    drawing.hAlign = "CENTER"
    return drawing


def web_diagram(drawing, lines, language="", *, artwork=None, caption=None):
    import base64
    import html
    from reportlab.graphics import renderSVG

    source = html.escape("\n".join(lines))
    replay = ""
    kind = language.split(" ", 1)[0]
    if kind in EXPLORERS and (match := re.fullmatch(r"\w+ ([a-z]+) (\d+)", language)):
        replay = (f'<a href="#{EXPLORERS[kind]}" class="explorer-link" '
                  f'data-example="{match[1]}" data-step="{match[2]}">'
                  '@icon(Play) Open in explorer</a>')
    structured = kind in EXPLORERS or kind in ("layout", "scheme")
    if artwork is None:
        svg = renderSVG.drawToString(drawing)
        data = base64.b64encode(svg.encode("utf-8")).decode("ascii")
        alt = source if structured else "Diagram"
        artwork = (f'<img alt="{alt}" width="{round(drawing.width)}" '
                   f'src="data:image/svg+xml;base64,{data}">')
    title = "" if structured else 'title="Enlarge diagram" '
    caption_html = ""
    if caption:
        heading, note = caption
        caption_html = f'<figcaption><p><strong>{html.escape(heading)}</strong> {html.escape(note)}</p></figcaption>'
    return (f'<figure class="diagram"><button type="button" {title}'
            f'aria-label="Enlarge diagram">{artwork}</button>'
            f'{caption_html}{replay}'
            f'<details><summary>Text version</summary><pre>{source}</pre></details></figure>')
