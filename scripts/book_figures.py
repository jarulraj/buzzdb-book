"""Shared vector figures for fenced diagrams in the PDF and static reader."""
from __future__ import annotations

import re
import textwrap

from reportlab.graphics.shapes import Drawing, Line, Polygon, Rect, String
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
    width = max(440, max(sum(32*len(keys)+33 for keys in level) for level in levels))
    d = Drawing(width+90, 62+88*(len(levels)-1))
    children = []
    for depth, level in reversed(list(enumerate(levels))):
        y = 31 + (len(levels)-1-depth)*88
        leaf = depth == len(levels)-1
        label(d, 5, y, ("Leaves" if leaf else "Internal" if depth else "Root"),
              14, color=TEAL, bold=True, align="start")
        if not leaf and sum(len(node)+1 for node in level) != len(children):
            return
        parents = []
        x = 85 + (width-sum(32*len(node) for node in level)-33*(len(level)-1))/2
        for i, node in enumerate(level):
            w = len(node)*32
            center = x + w/2
            parents.append(center)
            if leaf and i:
                arrow(d, x-30, x-3, y)
            if not leaf:
                for j in range(len(node)+1):
                    d.add(Line(x+j*32, y-16, children.pop(0), y-72, strokeColor=BORDER, strokeWidth=1.5))
            for key in node:
                box(d, x, y-16, 32, 32, MINT if leaf else GOLD)
                label(d, x+16, y, key.strip(), 15, bold=True, fit=28)
                x += 32
            x += 33
        children = parents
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


def diagram(lines, language):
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


def web_diagram(drawing, lines):
    import base64
    import html
    from reportlab.graphics import renderSVG

    svg = renderSVG.drawToString(drawing)
    data = base64.b64encode(svg.encode("utf-8")).decode("ascii")
    source = html.escape("\n".join(lines))
    return (f'<figure class="diagram"><button type="button" title="Enlarge diagram" '
            f'aria-label="Enlarge diagram"><img alt="Diagram" width="{round(drawing.width)}" '
            f'src="data:image/svg+xml;base64,{data}"></button>'
            f'<details><summary>Text version</summary><pre>{source}</pre></details></figure>')
