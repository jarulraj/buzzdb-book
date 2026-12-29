"""Typeset the mathematical notation in the book's Markdown, without running TeX."""
from __future__ import annotations

import html
import re
import unicodedata


# Only these named variables use an underscore as a mathematical subscript.
# Identifiers such as page_id, read_ts and PAGE_SIZE keep their spelling.
_INDEXED = (
    r"(?:log_[A-Za-z]|(?:T|TS|P|LSN|CLR|G|A|V|t|N|K|Ptr|F|Space|h|mean|[σγπ])_"
    r"(?:\{[^{}]+\}|[A-Za-z0-9]+))"
)
_SCRIPT = re.compile(
    r"(?P<sub>[₀-₉ᵢⱼ]+)|(?P<sup>[⁰¹²³⁴⁵⁶⁷⁸⁹ᴺ]+)"
    r"|(?P<base>\b(?:[A-Za-z]+|[σγπ]))_(?:\{(?P<braced>[^{}]+)\}|(?P<index>[A-Za-z0-9]+)\b)"
    r"|(?<=[\w)])\^(?:\{(?P<power>[^{}]+)\}|\((?P<exponent>[^()]+)\)|(?P<atom>\d+|[A-Za-z]\b))"
)
_PROSE = re.compile(
    rf"\b{_INDEXED}(?!\w)|\b(?:[A-Za-z]+|\d+)[₀-₉ᵢⱼ⁰¹²³⁴⁵⁶⁷⁸⁹ᴺ]+"
    r"|\b(?:[A-Za-z]|\d+)\^(?:\w+|\([^)]+\)|\{[^}]+\})"
)
_MATH = re.compile(
    rf"\b{_INDEXED}(?!\w)|[σγπ]_\{{|min_\{{|[₀-₉ᵢⱼ⁰¹²³⁴⁵⁶⁷⁸⁹ᴺ≈≤×⋈⨝∪∩≡]"
    r"|[\w)]\^(?:\d+|[A-Za-z]\b|[({])|\b(?:ceil|floor|sqrt|O)\("
    r"|\b(?:AMAT|Selectivity|Cardinality|EstimatedRows|OptimalPlan|Cost|Recall@k)\b"
    r"|^(?:[RW]?TS|hash\d*|position|area|fib|p|C|max)\("
    r"|^(?:Number of Tuples|Used Space|Wasted Space|Tuple Size|Size\(|log )"
    r"|^(?:actual - estimate|load_factor = |position = |primary \+ i \* )"
    r"|^[\d,\s.()+*/=!%-]+[+*/%=][\d,\s.()+*/=!%-]+$"
    r"|^(?:\|?[A-Za-z]\|?|[\d,]+) [*/+=<>-] (?:\(?[A-Za-z0-9|])"
    r"|^(?:[a-zA-Z][+-]\d+|[a-zA-Z]/[a-zA-Z]|\|Outer\| \* Cost\(.+\))$"
)
_LITERAL = re.compile(
    r"\b(?:SELECT|WHERE|INSERT|DELETE|UPDATE|JOIN|FROM|return|void|int|bool)\b"
    r"|::|->|;|==|\+\+|&&|\w\.[a-z]|\[|^candidate:|^tryAcquire|^OptimizeGroup"
)


def is_formula(text: str) -> bool:
    """The manuscript uses backticks for both inline expressions and source."""
    return bool(_MATH.search(text) and not _LITERAL.search(text))


def _script(m: re.Match[str]) -> str:
    if m["sub"] or m["sup"]:
        tag = "sub" if m["sub"] else "sup"
        return f"<{tag}>{unicodedata.normalize('NFKC', m[0])}</{tag}>"
    if m["base"]:
        if m["braced"] is None and not re.fullmatch(_INDEXED, m[0]):
            return m[0]
        content = m["braced"] or m["index"]
        content = re.sub(r"(?<=[A-Za-z])-(?=\d)", "−", content.replace(" - ", " − "))
        return m["base"] + "<sub>" + content + "</sub>"
    content = m["power"] or m["exponent"] or m["atom"]
    return "<sup>" + content.replace("-", "−") + "</sup>"


def expression(value: str) -> str:
    """Return safe inline HTML for a recognized expression, including nested powers."""
    text = _SCRIPT.sub(_script, html.escape(value))

    # A single inner pair of parentheses covers the nested sums in the book.
    def round_brackets(m: re.Match[str]) -> str:
        left, right = ("⌊", "⌋") if m[1] == "floor" else ("⌈", "⌉")
        return left + m[2].strip() + right

    text = re.sub(r"\b(floor|ceil)\(((?:[^()]|\([^()]*\))*)\)", round_brackets, text)
    text = re.sub(r"\bsqrt\((\w+)\)", r"√\1", text)
    text = text.replace(" != ", " ≠ ")
    text = text.replace(" * ", " × ").replace(" - ", " − ").replace(" % ", " mod ")
    text = text.replace(" &gt;= ", " ≥ ").replace(" &lt;= ", " ≤ ")
    text = re.sub(r"(?<=[a-zA-Z])-(?=[0-9])", "−", text)
    css = "math short" if len(value) <= 24 else "math"
    return f'<span class="{css}">{text}</span>'


def prose(escaped: str) -> str:
    """Handle notation outside backticks, leaving Markdown link targets alone."""
    parts = re.split(r"(\]\([^)]+\)|https?://\S+)", escaped)
    for i in range(0, len(parts), 2):
        text = _PROSE.sub(lambda m: _SCRIPT.sub(_script, m[0]), parts[i])
        # Multiplication must survive the Markdown emphasis pass.
        text = re.sub(r"(?<!SELECT)(?<=\S) +\* +(?=\S)", " × ", text)
        text = re.sub(r"(?<=\d) x (?=10<sup>)", " × ", text)
        parts[i] = text
    return "".join(parts)


def display(line: str) -> bool:
    """Recognize individual derivation steps before Markdown folds line breaks."""
    value = line.strip()
    exact = re.fullmatch(r"`([^`]+)`\.?", value)
    if exact:
        return is_formula(exact[1])
    return bool(re.match(r"\**(?:Cost(?:<sub>|\()|T<sub>|C<sub>|Cardinality\(|Selectivity\()", value)
                and re.search(r" [=≈] ", value))
