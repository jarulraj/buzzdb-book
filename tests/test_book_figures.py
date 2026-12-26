"""Regression checks for the two renderers. Run with python -m unittest discover -s tests."""
import base64
import re
import unittest
from xml.etree import ElementTree

from reportlab.graphics.shapes import Rect, String

from scripts.book_figures import diagram, pdf_diagram, web_diagram
from scripts.export_book import pdf_safe


class BookFigures(unittest.TestCase):
    def test_math_in_printed_examples(self):
        self.assertEqual(pdf_safe("A \u22c8 B \u2a1d C"), "A JOIN B JOIN C")
        self.assertEqual(pdf_safe("log\u2082\u2085\u2086(10\u00b9\u2078) \u2248 7.47"),
                         "log_256(10^18) ~= 7.47")
        self.assertEqual(pdf_safe("T\u1d62 \u2192 T\u2c7c"), "T_i -> T_j")

    def test_explorer_destinations_and_zero_step(self):
        examples = [
            ("slotted worked 0", ["Directory: 10 slots, 60 bytes", "Free tail: 964 bytes"], "slotted-page-editor"),
            ("replacement clock 6", ["Hand: F2", "F1: page 5, R=1", "F2: page 2, R=0",
                                     "F3: page 3, R=1", "F4: page 4, R=0"], "replacement-simulator"),
            ("bplus copy 3", ["Leaves: [10, 20, 30]"], "bplus-tree-explorer"),
        ]
        for language, lines, destination in examples:
            with self.subTest(language=language):
                _, example, step = language.split()
                drawing = diagram(lines, language)
                html = web_diagram(drawing, lines, language)
                self.assertIn(f'href="#{destination}"', html)
                self.assertIn(f'data-example="{example}" data-step="{step}"', html)
                self.assertLessEqual(pdf_diagram(drawing, 440).width, 440.001)

    def test_reject_tree_with_a_missing_separator(self):
        with self.assertRaisesRegex(ValueError, "number of children"):
            diagram(["Root: [100]", "Leaves: [1] -> [100] -> [200]"], "bplus")

    def test_internal_promotion_keeps_all_five_children(self):
        lines = ["Root: [50]", "Internal: [20, 40] [60]", "Children: [C0] [C1] [C2] [C3] [C4]"]
        drawing = diagram(lines, "bplus promotion 10")
        labels = [s.text for s in drawing.contents if isinstance(s, String)]
        self.assertEqual(labels, ["Root", "50", "Internal", "20", "40", "60",
                                  "Children", "C0", "C1", "C2", "C3", "C4"])
        self.assertEqual(sum(isinstance(s, Rect) for s in drawing.contents), 9)

    def test_page_layout_preserves_fields_and_pointers(self):
        lines = [
            "Page layout",
            "+----------------------+",
            "| Header: free_space_ptr |",
            "+----------------------+<-- Start",
            "|                      |",
            "| Free space           |",
            "+----------------------+",
            "| Slot 1  | Slot 2     |",
            "+----------------------+<-- End",
        ]
        drawing = diagram(lines, "text")
        labels = [s.text for s in drawing.contents if isinstance(s, String)]
        self.assertEqual(labels, ["Page layout", "Header: free_space_ptr", "Start",
                                  "Free space", "Slot 1", "Slot 2", "End"])
        markup = web_diagram(drawing, lines)
        data = re.search(r'base64,([^"]+)', markup)[1]
        svg = ElementTree.fromstring(base64.b64decode(data))
        self.assertIn("Header: free_space_ptr", "".join(svg.itertext()))
        self.assertIn("Text version", markup)
        self.assertLessEqual(pdf_diagram(drawing, 440).width, 440.001)

    def test_tree_inside_a_list(self):
        from scripts.export_book import parse_markdown_blocks

        blocks = parse_markdown_blocks(
            "- Result:\n    ```\n"
            "    Root (Internal): [2]\n"
            "          /   \\\n"
            "    Leaf: [1] -> [2, 3]\n    ```"
        )
        self.assertEqual([b.kind for b in blocks], ["list", "code"])
        drawing = diagram(blocks[1].lines, "")
        self.assertEqual(sum(isinstance(s, Rect) for s in drawing.contents), 4)

    def test_chart_uses_center_of_ragged_columns(self):
        lines = ["Orders", "Rows |        ####", "     |        ####",
                 "     | ####  ####", "     +------------>", "       Jan   Feb  Time"]
        bars = [s.height for s in diagram(lines, "").contents if isinstance(s, Rect)]
        self.assertAlmostEqual(3 * bars[0], bars[1])

    def test_leave_code_and_plain_output_alone(self):
        for lang in ("cpp", "python", "sql", "diff"):
            self.assertIsNone(diagram(["+----+", "| id |", "+----+"], lang))
        self.assertIsNone(diagram(["key: 1, sum: 300", "key: 2, sum: 150"], ""))
