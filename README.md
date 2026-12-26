<img src="site/reader/buzzdb.png" width="186" alt="BuzzDB">

# BuzzDB Book: Database Systems Through Implementation

**Joy Arulraj** · Georgia Institute of Technology · ![Version 1.0.0 (2026-12-26)](https://img.shields.io/badge/Version-1.0.0%20%282026--12--26%29-08766b)

We shall examine successive versions of [BuzzDB](https://github.com/jarulraj/buzzdb), a database system written in C++. To find out what an improvement accomplishes, it is useful to have the unimproved program at hand.

[Read online](https://jarulraj.github.io/buzzdb-book/) · [PDF](https://jarulraj.github.io/buzzdb-book/downloads/buzzdb-book.pdf) · [TokenSmith Markdown](https://jarulraj.github.io/buzzdb-book/downloads/buzzdb-book.tokensmith.md)

<details>
<summary>Contents</summary>

[Prologue](chapters/prologue.md)

### Part I: Foundations

1. [Why do we need a Database System?](chapters/chapter01/chapter.md)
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

</details>

[Build and test](BUILDING.md) · [Contribute](CONTRIBUTING.md) · [Cite](CITATION.cff) · [Credits](NOTICE)

Text and illustrations: [CC BY 4.0](LICENSE). Code: [Apache 2.0](LICENSE-CODE). AI tools assisted with drafting, illustration and editing.
