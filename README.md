<img src="site/reader/buzzdb.png" width="186" alt="BuzzDB">

# BuzzBook: Database Systems Through Implementation

**Joy Arulraj** · Georgia Institute of Technology · First edition

BuzzDB starts with a C++ program that adds up seven sales. Why put those records on pages? What happens when two transactions update the same page? Which changes survive a crash? BuzzBook follows those questions through the source of [BuzzDB](https://github.com/jarulraj/buzzdb), a teaching database that grows one implementation at a time.

[Start with Chapter 1](chapters/chapter01/chapter.md) · [Build the reader and PDF](#build-the-book) · [Contribute](CONTRIBUTING.md)

## Contents

### Part I: Foundations

1. [What a Database System Does](chapters/chapter01/chapter.md)
2. [Data Models and Physical Representation](chapters/chapter02/chapter.md)

### Part II: Storage Management

3. [Storage Hierarchy, Blocks, and I/O Cost](chapters/chapter03/chapter.md)
4. [Pages, Records, and File Organization](chapters/chapter04/chapter.md)
5. [Buffer Management](chapters/chapter05/chapter.md)
6. [Replacement Policies and Working Sets](chapters/chapter06/chapter.md)

### Part III: Indexing

7. [Indexing Basics and Access Paths](chapters/chapter07/chapter.md)
8. [Hash Indexes](chapters/chapter08/chapter.md)
9. [B+ Trees](chapters/chapter09/chapter.md)
10. [Index Cost and Specialized Access Paths](chapters/chapter10/chapter.md)

### Part IV: Query Execution

11. [Iterator Model and Operator Interfaces](chapters/chapter11/chapter.md)
12. [Selection and Predicate Evaluation](chapters/chapter12/chapter.md)
13. [Aggregation and Set-Oriented Execution](chapters/chapter13/chapter.md)
14. [From Logical Operators to Physical Execution](chapters/chapter14/chapter.md)
15. [Column Stores and Analytical Execution](chapters/chapter15/chapter.md)

### Part V: Logging and Recovery

16. [Mutable Tables and Transaction Boundaries](chapters/chapter16/chapter.md)
17. [Shadow Paging](chapters/chapter17/chapter.md)
18. [Write-Ahead Logging: Log Records, LSNs, and PageLSN](chapters/chapter18/chapter.md)
19. [ARIES Recovery: Analysis, Redo, and Undo](chapters/chapter19/chapter.md)
20. [Checkpointing and Restart Recovery](chapters/chapter20/chapter.md)

### Part VI: Concurrency Control

21. [Lock Tables and Lock Modes](chapters/chapter21/chapter.md)
22. [Deadlocks and Multiple-Granularity Locking](chapters/chapter22/chapter.md)
23. [Isolation Levels and Two-Phase Locking](chapters/chapter23/chapter.md)
24. [Timestamp Ordering and Optimistic Concurrency Control](chapters/chapter24/chapter.md)
25. [MVCC and Snapshot Isolation](chapters/chapter25/chapter.md)

### Part VII: Query Optimization

26. [Physical Join Algorithms](chapters/chapter26/chapter.md)
27. [Cardinality Estimation and Cost-Based Optimization](chapters/chapter27/chapter.md)
28. [Left-Deep and Bushy Join Enumeration](chapters/chapter28/chapter.md)
29. [Access Path Selection](chapters/chapter29/chapter.md)
30. [Cascades Optimizer](chapters/chapter30/chapter.md)
31. [Adaptive Query Processing and UDF-Aware Optimization](chapters/chapter31/chapter.md)

## Build the book

Use a full Git checkout for page history, Python 3.12 and an isolated environment. From the repository root on macOS or Linux:

```sh
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python site/build.py
python scripts/check_book.py
python -m unittest discover -s tests
```

Open `site/public/index.html` directly in a browser. The reader, diagrams and downloads work offline. Source links and papers lead to external sites. The build uses the checked-in Markdown and artwork; it needs no model, API key or adjacent checkout.

| Edition | Local file |
| --- | --- |
| Web reader | `site/public/index.html` |
| PDF with linked contents | `output/pdf/buzzbook.pdf` |
| Markdown with section-aware search markers | `output/tokensmith/buzzbook.tokensmith.md` |
| Chapter list, source hashes, download hashes and chunk counts | `output/tokensmith/buzzbook.manifest.json` |

The reader's downloads are copies of the same exports. For semantic search, use the marked Markdown rather than extracting text from the PDF. Treat marker IDs as local to that edition and record the manifest with the index.

## Sources and corrections

The [chapter files](chapters/) are the source for every edition. [The contents](configs/global_toc.json) define the reading order. Each annotated listing points to the [BuzzDB revision](chapters/buzzdb_revisions.json) used in that chapter. AI tools assisted with drafting, illustration and editing. Corrections to an explanation, calculation or code example are welcome. See [Contributing](CONTRIBUTING.md).

## Citation and reuse

Joy Arulraj. *BuzzBook: Database Systems Through Implementation*. First edition. Cite the chapter and revision where relevant. See [CITATION.cff](CITATION.cff).

Original text and illustrations: [CC BY 4.0](LICENSE). Software and code examples: [Apache 2.0](LICENSE-CODE). See [credits and exceptions](NOTICE) and the [icon licenses](site/reader/LUCIDE-LICENSE.txt).
