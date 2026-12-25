"""Regression checks for the two renderers. Run with python -m unittest discover -s tests."""
import base64
import re
import unittest
from xml.etree import ElementTree

from reportlab.graphics.shapes import Rect, String

from scripts.book_figures import diagram, pdf_diagram, web_diagram


class BookFigures(unittest.TestCase):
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
