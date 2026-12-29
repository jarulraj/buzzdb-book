"""Render the book's vector drawings with the web reader's fonts and palette."""
import html
import json
from pathlib import Path

from reportlab.graphics.shapes import Circle, Line, Polygon, Rect, String
from reportlab.lib.colors import HexColor

from book_figures import BORDER, GOLD, INK, MINT, PALE, RUST, TEAL, WHITE

# Shared SVG definitions for the reader and its zoom dialog.
PATTERNS = """<svg width="0" height="0" aria-hidden="true" style="position:absolute">
  <defs>
    <pattern id="active-cell" patternUnits="userSpaceOnUse" width="7" height="7">
      <rect width="7" height="7" fill="var(--focus-fill)"/>
      <path d="M-1 1L1 -1M0 7L7 0M6 8L8 6" stroke="var(--focus-hue)" opacity=".22"/>
    </pattern>
    <filter id="ornament-ink" color-interpolation-filters="sRGB">
      <feFlood flood-color="var(--accent)"/>
      <feComposite in2="SourceAlpha" operator="in"/>
    </filter>
  </defs>
</svg>"""
CAPTIONS = json.loads((Path(__file__).parent / "reader/figure-captions.json").read_text(encoding="utf-8"))


def figure_caption(chapter, language, lines):
    """Match repeated fences by their contents so reordering figures keeps their notes."""
    entries = CAPTIONS.get(str(chapter), {})
    entry = entries.get(language)
    if isinstance(entry, dict):
        return entry.get("\n".join(lines))
    return entry


# Keep the roles of the print palette, including transparent spatial windows,
# selected keys with reversed text, and the second level of a B+ tree.
COLORS = {
    None: "none", WHITE: "white", INK: "var(--ink)", PALE: "var(--rail)",
    TEAL: "var(--accent)", MINT: "var(--result-fill)", RUST: "var(--focus-ink)",
    GOLD: "url(#active-cell) var(--focus-fill)", BORDER: "var(--muted)",
    HexColor("#ffe3c6"): "var(--focus-fill)", HexColor("#90a7a9"): "var(--result-line)",
    HexColor("#e5eff8"): "var(--level-fill)", HexColor("#315875"): "var(--level-ink)",
}


def paint(color):
    if color in COLORS:
        return COLORS[color]
    return "#" + color.hexval()[2:]


def diagram_svg(drawing, lines):
    """Share the geometry with the PDF and allow live theme changes, even when zoomed."""
    w, h = drawing.width, drawing.height
    label = html.escape(" ".join(lines))
    parts = [f'<svg class="book-diagram" role="img" aria-label="{label}" '
             f'viewBox="0 0 {w} {h}" width="{w}">']
    for item in drawing.contents:
        fill = paint(getattr(item, "fillColor", None))
        if isinstance(item, String):
            weight = 700 if item.fontName.endswith("Bold") else 440
            ink = "var(--result-ink)" if item.fillColor == TEAL else fill
            size = item.fontSize * 1.075
            parts.append(f'<text x="{item.x}" y="{h-item.y}" text-anchor="{item.textAnchor}" '
                         f'font-weight="{weight}" font-size="{size:g}" fill="{ink}">'
                         f'{html.escape(item.text)}</text>')
            continue
        stroke = paint(item.strokeColor)
        width = item.strokeWidth
        if isinstance(item, Rect) and item.strokeColor == BORDER:
            if item.fillColor == GOLD:
                stroke, width = "var(--focus-hue)", 2
            elif item.fillColor in (TEAL, MINT):
                stroke = "var(--accent)"
        style = f'fill="{fill}" stroke="{stroke}" stroke-width="{width:g}"'
        if item.strokeDashArray:
            style += ' stroke-dasharray="' + " ".join(map(str, item.strokeDashArray)) + '"'
        if isinstance(item, Rect):
            shape = (f'rect x="{item.x}" y="{h-item.y-item.height}" '
                     f'width="{item.width}" height="{item.height}"')
        elif isinstance(item, Line):
            shape = f'line x1="{item.x1}" y1="{h-item.y1}" x2="{item.x2}" y2="{h-item.y2}"'
        elif isinstance(item, Polygon):
            points = " ".join(f"{x},{h-y}" for x, y in zip(item.points[::2], item.points[1::2]))
            shape = f'polygon points="{points}"'
        elif isinstance(item, Circle):
            shape = f'circle cx="{item.cx}" cy="{h-item.cy}" r="{item.r}"'
        else:
            raise ValueError(f"Unsupported web drawing shape: {type(item).__name__}")
        parts.append(f'<{shape} {style}/>')
    return "".join(parts) + "</svg>"
