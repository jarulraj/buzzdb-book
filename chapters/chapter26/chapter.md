# Chapter 26: Physical Join Algorithms

Nested loops, hashing, and merging can produce the same pairs of rows. They differ in the preparation they need, the memory they use, and how soon we can see the first pair.

## The Join: A Foundational and Expensive Operation

In our bookstore, a typical review might read: "I missed my stop twice reading this book." The reviewer is customer 317. The book is number 8042.

The customer would probably prefer a byline, and most of us would like to know the title. Both are missing from `Reviews` for a good reason. The title lives in `Books` and the reviewer's name in `Customers`. If the customer changes her name, we can correct every byline by editing one row. That's one of the benefits of **normalization**.

To display the review we match its `book_id` to a row in `Books` and its `customer_id` to a row in `Customers`. Each match calls for a **join**. Finding one pair by hand is easy enough. The bookstore has a million reviews.

#### `parseJoinQuery` in `85-buzzdb.cpp:3669-3819` <a id="ch26-parsejoinquery-3669-3819"></a>

The regex-based parser that translates a custom SQL-like join syntax into a structured `QueryComponents` object. This represents the transition from a declarative query to a logical plan.

```cpp {3679,3743,3749,3811}
3669	QueryComponents parseJoinQuery(const std::string& query, Catalog& catalog) {
3670	    QueryComponents components;
3671	
3672	    std::regex fromRegex(
3673	        "^\\s*(?:(?:SELECT|PROJECT)\\s+)?(.+?)\\s+FROM\\s+"
3674	        "([A-Za-z_][A-Za-z0-9_]*)(?:\\s+(?:AS\\s+)?((?!JOIN\\b|WHERE\\b)[A-Za-z_][A-Za-z0-9_]*))?"
3675	        "\\s+(.*)\\s*;?\\s*$",
3676	        std::regex_constants::icase
3677	    );
3678	    std::smatch matches;
3679	    if (!std::regex_match(query, matches, fromRegex)) {
3680	        throw std::runtime_error("Unsupported join query: " + query);
3681	    }
    ...
3743	    while (std::regex_match(rest, matches, joinClauseRegex)) {
3744	        const std::string table_name = matches[1];
3745	        const std::string alias = matches[2].matched
3746	            ? static_cast<std::string>(matches[2])
3747	            : table_name;
3748	        TableRefId input_table_ref_id = addTableAlias(table_name, alias);
3749	        components.joins.push_back({
3750	            input_table_ref_id,
3751	            resolveColumn(matches[3], matches[4]),
3752	            resolveColumn(matches[5], matches[6])
3753	        });
3754	        rest = TextUtil::trim(matches[7]);
3755	    }
    ...
3804	    for (std::sregex_iterator it(projection_list.begin(),
3805	                                 projection_list.end(),
3806	                                 projectionRegex);
3807	         it != std::sregex_iterator();
3808	         ++it) {
3809	        const std::string alias = (*it)[1];
3810	        const std::string column_name = (*it)[2];
3811	        components.select_columns.push_back(resolveColumn(alias, column_name));
3812	        components.output_names.push_back(joinOutputName((*it)[0]));
3813	    }
    ...
3818	    return components;
3819	}
```

#### `runImdbPhysicalJoin` in `85-buzzdb.cpp:5612-5638` <a id="ch26-runimdbphysicaljoin-5612-5638"></a>

The main driver code that executes the same logical IMDB join query using different physical join algorithms and measures the elapsed time, demonstrating the performance implications of algorithm choice.

```cpp {5617,5631}
5612	void runImdbPhysicalJoin(PhysicalJoinKind join_kind) {
5613	    std::cout << "\nIMDB Query: title joined with rating metadata using "
5614	              << joinKindName(join_kind) << std::endl;
5615	
5616	    BuzzDB db;
5617	    db.useJoinKind(join_kind);
5618	    auto import_start = std::chrono::high_resolution_clock::now();
5619	    auto import_result = ensureImdbDatasetLoaded(db);
5620	    auto import_end = std::chrono::high_resolution_clock::now();
5621	    printImportResult(import_result);
5622	    if (import_result.loaded) {
5623	        std::chrono::duration<double> import_elapsed =
5624	            import_end - import_start;
5625	        std::cout << "Elapsed database importing time: "
5626	                  << import_elapsed.count() << " seconds" << std::endl;
5627	    }
5628	
5629	    auto join_reader = db.beginTransaction();
5630	    auto query_start = std::chrono::high_resolution_clock::now();
5631	    db.execute(join_reader, imdb_physical_join_query);
5632	    auto query_end = std::chrono::high_resolution_clock::now();
5633	    db.commit(join_reader);
5634	    std::chrono::duration<double> query_elapsed = query_end - query_start;
5635	    std::cout << "Elapsed " << joinKindName(join_kind)
5636	              << " query processing time: "
5637	              << query_elapsed.count() << " seconds" << std::endl;
5638	}
```

### What is a Join?

A join is an operation that combines rows from two or more tables to create a new, temporary table. The combination is not random; it's based on a specific condition, typically the equality of values in a common column. For example, we join the `Books` and `Reviews` tables where the `book_id` in `Books` matches the `book_id` in `Reviews`.

Let's consider a simpler university database with two tables: `Students` and `Departments`.

**`Students`**
| StudentID | Name | DeptID |
|---|---|---|
| 101 | Alice | 10 |
| 102 | Bob | 20 |
| 103 | Charlie | 10 |
| 104 | Diana | 30 |

**`Departments`**
| DeptID | DeptName |
|---|---|
| 10 | Computer Science |
| 20 | Physics |

The `DeptID` column acts as a link between the two tables. It's a *foreign key* in the `Students` table that refers to the *primary key* in the `Departments` table. To produce a list of students and their corresponding department names, we would write a declarative query in a language like SQL:

```sql
SELECT S.Name, D.DeptName
FROM Students S JOIN Departments D
ON S.DeptID = D.DeptID;
```

This query instructs the database to find all pairs of rows—one from `Students` and one from `Departments`—that share the same `DeptID`. For each successful match, it should produce a new row containing the student's name and the department's name. The result would be:

| Name | DeptName |
|---|---|
| Alice | Computer Science |
| Bob | Physics |
| Charlie | Computer Science |

Notice that Diana, with a `DeptID` of 30, does not appear in the result because there is no matching department in the `Departments` table. This is the essence of an inner join: only matching pairs are included.

The beauty of a declarative query is that we only specify *what* we want, not *how* the database should compute it. When BuzzDB receives such a query, its first task is to parse and understand this request. The `parseJoinQuery` function is responsible for this initial step. It uses a series of regular expressions to deconstruct the query string into a structured representation. For instance, a pattern like this one is used to find the core components of a `JOIN` clause:

```cpp
std::regex joinClauseRegex(
    "^\\s*JOIN\\s+([A-Za-z_][A-Za-z0-9_]*)"
    // ...
    "\\s+ON\\s+\\{([A-Za-z_][A-Za-z0-9_]*)\\.([A-Za-z_][A-Za-z0-9_]*)\\}"
    "\\s*=\\s*\\{([A-Za-z_][A-Za-z0-9_]*)\\.([A-Za-z_][A-Za-z0-9_]*)\\}"
    // ...
);
```

This code looks for the `JOIN` keyword, the name of the table to join, the `ON` keyword, and the two columns being compared. The result of this parsing is a `QueryComponents` object, which is a logical plan—a precise, internal description of the user's goal. The database now knows which tables to combine and the condition for combining them. The next, much harder question is: what is the most efficient *physical algorithm* to execute this plan?

### The Problem with the Cross-Product

How can a database system execute the join we requested? The most direct and conceptually simplest method is a two-step process:

1.  **Generate all possible pairs:** Create a massive intermediate table that contains every possible combination of a row from the first table with a row from the second. This operation is known as the **Cartesian product** (or cross-product). If table R has |R| rows and table S has |S| rows, their Cartesian product, denoted R × S, will have |R| × |S| rows.
2.  **Filter the result:** Go through this enormous intermediate table and keep only the rows that satisfy the join condition (e.g., `S.DeptID = D.DeptID`).

Let's trace this with our small university example. The `Students` table has 4 rows and the `Departments` table has 2 rows. Their cross-product would contain 4 × 2 = 8 rows:

**`Students` × `Departments` (Intermediate Cross-Product)**
| S.Name | S.DeptID | D.DeptID | D.DeptName |
|---|---|---|---|
| Alice | 10 | 10 | Computer Science |
| Alice | 10 | 20 | Physics |
| Bob | 20 | 10 | Computer Science |
| Bob | 20 | 20 | Physics |
| Charlie | 10 | 10 | Computer Science |
| Charlie | 10 | 20 | Physics |
| Diana | 30 | 10 | Computer Science |
| Diana | 30 | 20 | Physics |

In the second step, the system applies the filter `S.DeptID = D.DeptID`. This check discards most of the rows, leaving only the three correct ones. For tiny tables, this approach works. For any realistic database, it is a computational catastrophe.

To understand the scale of the problem, consider a more realistic e-commerce scenario. You have a `Users` table with 1 million users and a `Purchases` table with 100 million purchase records.

-   |`Users`| = 1,000,000 (10⁶)
-   |`Purchases`| = 100,000,000 (10⁸)

The size of the cross-product would be:

|`Users` × `Purchases`| = 10⁶ × 10⁸ = 10¹⁴

That's one hundred trillion rows. If each row in this intermediate table takes just 100 bytes to store, materializing the full cross-product would require 10¹⁶ bytes, or 10 petabytes of disk space. Simply generating this table, let alone filtering it, would take an impossibly long time. This naive "cross-product then filter" approach is computationally infeasible for all but the most trivial datasets.

This is precisely why databases need a suite of sophisticated physical join algorithms. The existence of the [`runImdbPhysicalJoin` (lines 5612-5632)](#ch26-runimdbphysicaljoin-5612-5638) function in BuzzDB's test suite is a testament to this reality.

This function executes the *same logical join query* using different physical strategies (`PhysicalJoinKind`) and times the result. The fact that this is a meaningful experiment implies that the choice of algorithm has a dramatic impact on performance. The goal of a query optimizer is to choose an algorithm that avoids the computational explosion of the cross-product, producing the correct result in seconds or minutes, not millennia. To make that choice, it needs a way to estimate and compare the cost of different strategies.

### A Simple Cost Model for External Algorithms

To compare different join algorithms, we need a consistent way to measure their performance. In a database system that handles datasets far too large to fit in main memory, the most significant performance bottleneck is not the speed of the CPU, but the time it takes to move data between fast, volatile RAM and slow, persistent disk storage. An algorithm that can minimize these data transfers will almost always be the fastest.

Therefore, we will adopt a simple but effective cost model: the cost of an algorithm is equal to the number of **disk I/Os** it performs. A disk I/O is the action of reading or writing a single **page** (also called a block) of data. We will make the simplifying assumption that CPU costs—for tasks like comparing keys or copying data within memory—are negligible in comparison. Our goal is to design algorithms that can answer a query while touching the fewest disk pages possible.

To analyze algorithms within this model, we will use the following standard notation:

| Notation | Description | Example |
|---|---|---|
| R, S | The two relations (tables) being joined. R is often called the "outer" relation and S the "inner" relation. | `Students`, `Departments` |
| \|R\|, \|S\| | The number of tuples (rows) in R and S. | \|`Students`\| = 4 |
| Pages(R), M | The number of pages (blocks) R occupies on disk. | If a page holds 2 `Students` tuples, M = 2. |
| Pages(S), N | The number of pages S occupies on disk. | If a page holds 1 `Departments` tuple, N = 2. |
| B | The number of buffer pages available in main memory for the join operation. | B = 3 (one for input from R, one for S, one for output) |

The number of pages a table occupies, `M` or `N`, is a function of the number of tuples and how many tuples fit on a single page. For example, if a page is 8 KB and each `User` tuple is 200 bytes, a single page can hold `8192 / 200 ≈ 40` tuples. Our `Users` table with 1 million rows would therefore occupy `M = 1,000,000 / 40 = 25,000` pages on disk.

The variable `B` is our most critical resource. It represents the amount of workspace we have in memory. A clever algorithm will use these `B` buffer pages to hold parts of the tables in memory, minimizing the number of times it has to re-read the same data from disk.

Let's apply this cost model to the naive cross-product algorithm. The simplest implementation would use a nested loop:

```
For each tuple r in R:
  For each tuple s in S:
    If r and s match the join condition:
      Add the combined tuple to the result
```

In terms of page I/Os, this translates to:

1.  Scan the outer relation, R. This requires reading all `M` pages of R. Cost: `M`.
2.  For *each tuple* in R, we must scan the entire inner relation, S, to find potential matches. This means we read all `N` pages of S for every tuple of R. Cost: `|R| * N`.

The total cost is `M + |R| * N`. This is even worse than it looks, because `|R|` can be much larger than `M`. A slightly better approach is to iterate on a page-by-page basis:

1.  Read each page of R into an input buffer. Cost: `M`.
2.  For each page of R, read every page of S into another input buffer to compare all tuple combinations. This means we must read the entire S relation for each page of R. Cost: `M * N`.

The total I/O cost for this **Page-Oriented Nested-Loop Join** is `M + M * N`. For our e-commerce example, with `M = 25,000` pages for `Users` and (let's assume) `N = 1,000,000` pages for `Purchases`, the cost would be `25,000 + (25,000 * 1,000,000) = 25,000,025,000` disk I/Os. This is an astronomical number that confirms our intuition: this algorithm is simply not viable.

With this cost model established, our path forward is clear. We must find algorithms that can leverage our `B` buffer pages to avoid the devastating `M * N` term. The rest of this chapter will explore a series of increasingly sophisticated algorithms that do exactly that, turning a computationally impossible problem into a routine and efficient operation.

---

#### Check Your Understanding

1.  **Conceptual:** A colleague suggests that to simplify the database, you should "denormalize" the university schema by adding the `DeptName` column directly to the `Students` table, eliminating the `Departments` table and the need for joins. What are two potential problems with this approach?

2.  **Calculation:** An airline database has two tables: `Flights` (10 million rows) and `Airports` (5,000 rows).
    -   A `Flights` tuple is 400 bytes.
    -   An `Airports` tuple is 200 bytes.
    -   The disk page size is 4 KB (4096 bytes).
    -   The database has `B = 102` buffer pages available for a join.

    Calculate `M` (pages for `Flights`) and `N` (pages for `Airports`). Then, calculate the total I/O cost of joining them using the naive page-oriented nested-loop join algorithm, assuming `Flights` is the outer relation.

## Nested-Loop Joins: The Brute-Force Family

Imagine you are tasked with finding all book reviews written by customers from California. Your database has a `Customers` table and a `Reviews` table. The most direct, almost childlike, way to solve this is to pick the first customer, check all of their reviews, then pick the second customer, check all of their reviews, and so on. If you flip the logic, you could pick the first review, look up the customer who wrote it, check their state, then move to the second review, and repeat. This simple, exhaustive, looping approach is the core idea behind the entire family of nested-loop join algorithms.

This brute-force method is the most fundamental join algorithm. It requires no special data structures like indexes, no pre-sorted data, and no complex in-memory hash tables. Its logic is so straightforward that it can be implemented with just two nested loops, hence the name. This simplicity makes it the ultimate fallback algorithm; it can always produce the correct result, regardless of the data's shape or size.

However, its simplicity comes at a great cost. As we will see, this brute-force approach can be astonishingly slow, often performing orders of magnitude more work than necessary. It serves as a crucial baseline for performance analysis. By understanding its limitations and the pressures that make it inefficient, we can appreciate the clever optimizations that lead to more advanced algorithms. The evolution from a naive nested-loop join to a more practical, memory-aware version is our first step in mastering the art of physical query execution.

Source excerpts:

#### `NestedLoopJoinOperator` in `85-buzzdb.cpp:2982-3035` <a id="ch26-nestedloopjoinoperator-2982-3035"></a>

The nested-loop join materializes the right input in `open()`. Each new left tuple in `next()` starts another scan of those saved rows.

```cpp {2986-2987,3004,3012,3020-3021}
2982	    void open() override {
2983	        input_left->open();
2984	        input_right->open();
2985	        rightTuples.clear();
2986	        while (input_right->next()) {
2987	            rightTuples.push_back(input_right->getOutput());
2988	        }
2989	        input_right->close();
2990	
2991	        currentLeftTuple.clear();
    ...
2998	    bool next() override {
2999	        currentOutput.clear();
3000	        has_next = false;
3001	
3002	        while (true) {
3003	            if (!has_left_tuple) {
3004	                if (!input_left->next()) {
3005	                    return false;
3006	                }
3007	                currentLeftTuple = input_left->getOutput();
3008	                rightTupleIndex = 0;
3009	                has_left_tuple = true;
3010	            }
3011	
3012	            while (rightTupleIndex < rightTuples.size()) {
3013	                const auto& right_tuple = rightTuples[rightTupleIndex++];
    ...
3020	                if (!(*currentLeftTuple[left_attr_index] ==
3021	                      *right_tuple[right_attr_index])) {
3022	                    continue;
3023	                }
3024	
3025	                currentOutput = cloneFields(currentLeftTuple);
3026	                for (const auto& field : right_tuple) {
3027	                    currentOutput.push_back(field->clone());
3028	                }
3029	                has_next = true;
3030	                return true;
3031	            }
3032	
3033	            has_left_tuple = false;
3034	        }
3035	    }
```

#### `executeJoinQuery` in `85-buzzdb.cpp:4057-4087` <a id="ch26-executejoinquery-4057-4087"></a>

Before any join can compare two rows, it needs two inputs. Here `addScan` builds a scan for the base table, then another for each table being joined.

```cpp {4077-4078,4082,4087}
4057	QueryResult executeJoinQuery(const QueryComponents& components,
4058	                             Catalog& catalog,
4059	                             PageManager& page_manager,
4060	                             PhysicalJoinKind join_kind,
4061	                             size_t sample_limit = 5) {
4062	    if (components.base_table_ref_id == INVALID_TABLE_REF_ID) {
4063	        throw std::runtime_error("Join query is missing a base table.");
4064	    }
4065	
4066	    std::map<TableRefId, size_t> table_offsets;
4067	    std::map<TableRefId, size_t> table_widths;
4068	    std::vector<std::unique_ptr<TableHeap>> heaps;
4069	    std::vector<std::unique_ptr<ScanOperator>> scans;
4070	    std::vector<std::unique_ptr<HashJoinOperator>> hash_join_buffers;
4071	    std::vector<std::unique_ptr<SortMergeJoinOperator>> sort_merge_join_buffers;
4072	
4073	    auto addScan = [&](TableRefId table_ref_id) -> ScanOperator& {
4074	        const auto& table_ref = tableRefForId(components, table_ref_id);
4075	        auto& metadata = catalog.getTable(table_ref.table_id);
4076	        table_widths[table_ref_id] = metadata.schema.columns.size();
4077	        heaps.push_back(std::make_unique<TableHeap>(metadata, page_manager));
4078	        scans.push_back(std::make_unique<ScanOperator>(*heaps.back()));
4079	        return *scans.back();
4080	    };
4081	
4082	    Operator* rootOp = &addScan(components.base_table_ref_id);
4083	    table_offsets[components.base_table_ref_id] = 0;
4084	    size_t output_width = table_widths[components.base_table_ref_id];
4085	
4086	    for (const auto& join : components.joins) {
4087	        auto& right_scan = addScan(join.input_table_ref_id);
```

### Simple Page-Oriented Nested-Loop Join

Databases don't operate on individual records one by one from disk; that would be far too slow. Instead, they read data in fixed-size blocks called pages. The most basic nested-loop join, therefore, operates at the page level. Let's call the two relations we want to join `R` (the outer relation) and `S` (the inner relation). The algorithm proceeds as follows: for every single page of `R`, it scans every single page of `S`.

The process looks like this:

```
For each page p_r in relation R:
  Load p_r into an input buffer in memory
  For each page p_s in relation S:
    Load p_s into a second input buffer in memory
    For each tuple t_r in the buffer for p_r:
      For each tuple t_s in the buffer for p_s:
        If t_r and t_s satisfy the join condition:
          Add the combined tuple to the output buffer
```

This logic is simple but punishingly inefficient. To understand why, let's analyze its cost in terms of I/O operations, which are the most expensive part of any disk-based database operation. Let `M` be the number of pages in the outer relation `R`, and `N` be the number of pages in the inner relation `S`.

1.  **Outer Loop:** The algorithm must read every page of the outer relation `R` exactly once. This costs `M` page reads.
2.  **Inner Loop:** For *each* of the `M` pages of `R`, the algorithm must read the *entire* inner relation `S`. This means the inner loop performs `N` page reads, and it does so `M` times. This costs `M * N` page reads.

Combining these, the total I/O cost for a simple page-oriented nested-loop join is:

> **Cost<sub>SNLJ</sub> = M + (M × N)**

Let's plug in some realistic numbers. Suppose `R` is a `Departments` table with 1,000 pages (`M = 1,000`) and `S` is an `Employees` table with 50,000 pages (`N = 50,000`). The total I/O cost would be `1,000 + (1,000 * 50,000) = 50,001,000` disk I/Os. If each I/O takes just 1 millisecond, this join would take over 13 hours to complete. This is clearly unacceptable for all but the smallest tables. The algorithm spends the vast majority of its time repeatedly re-reading the inner table `S` from disk, an incredibly wasteful process.

### The Block Nested-Loop Join Improvement

The glaring weakness of the simple nested-loop join is its inefficient use of memory. It only uses two small buffers: one for a single page of `R` and one for a single page of `S`. In any modern system, we have far more memory available. The first major optimization, the Block Nested-Loop Join (BNLJ), leverages this available memory to drastically reduce the number of times we must scan the inner relation.

Instead of reading the outer relation one page at a time, BNLJ reads a "block" of pages from `R` into memory. It then scans the inner relation `S` once against this entire in-memory block. By processing multiple pages of `R` for each scan of `S`, we cut down on the most expensive part of the algorithm.

Let's assume the database has `B` pages of memory available for the join. We can use one page as an input buffer for the inner relation `S`, one page as an output buffer for the results, and the remaining `B-2` pages to hold a block of the outer relation `R`.

The improved algorithm is:

1.  Read a block of `B-2` pages from `R` into memory.
2.  Scan the entire inner relation `S`, page by page.
3.  For each page of `S`, compare all its tuples against all the tuples from the `R`-block currently in memory. Write any matching pairs to the output buffer.
4.  Repeat until all pages of `R` have been processed.

Now, let's re-evaluate the I/O cost. The cost of reading `R` is still `M`, since we must scan it once. The crucial difference is the cost of reading `S`. We no longer read `S` once for every page of `R`, but once for every *block* of `R`. The number of blocks in `R` is `ceil(M / (B-2))`. Therefore, the total I/O cost is:

> **Cost<sub>BNLJ</sub> = M + (⌈M / (B - 2)⌉ × N)**

This seemingly small change has a dramatic effect. Let's revisit our example with `M = 1,000` pages for relation `R` and `N = 50,000` pages for relation `S`. Assume we have a modest `B = 102` pages of memory available. This gives us `B-2 = 100` pages for our block of the outer relation.

**Case 1: `R` is the outer relation**

*   Number of blocks of `R` = `ceil(1,000 / 100)` = 10 blocks.
*   We will scan `R` once and `S` a total of 10 times.
*   Cost = `M + (10 * N)` = `1,000 + (10 * 50,000)` = `501,000` I/Os.

This is a 100-fold improvement over the simple nested-loop join! The query that would have taken 13 hours now might take less than 10 minutes.

This formula also reveals a critical heuristic for query optimization: the choice of the outer relation matters immensely. What happens if we mistakenly choose the larger relation, `S`, as the outer one?

**Case 2: `S` is the outer relation**

*   Here, `M = 50,000` and `N = 1,000`.
*   Number of blocks of `S` = `ceil(50,000 / 100)` = 500 blocks.
*   We will scan `S` once and `R` a total of 500 times.
*   Cost = `M + (500 * N)` = `50,000 + (500 * 1,000)` = `550,000` I/Os.

| Scenario | Outer Relation | Inner Relation | I/O Cost |
| :--- | :--- | :--- | :--- |
| Case 1 | `R` (1,000 pages) | `S` (50,000 pages) | 501,000 |
| Case 2 | `S` (50,000 pages) | `R` (1,000 pages) | 550,000 |

While both are vast improvements over the naive algorithm, choosing the smaller relation as the outer one results in fewer I/Os. The cost of the initial scan of the outer relation (`M`) is dwarfed by the repeated scans of the inner relation. Therefore, the primary goal is to minimize the number of times the inner relation is read, which is achieved by making the outer relation the smaller of the two.

### BuzzDB's Implementation: A Memory-Sized Block

The Block Nested-Loop Join is a general algorithm that works with any amount of available buffer memory `B`. BuzzDB implements a common and highly effective variant of this algorithm in its `NestedLoopJoinOperator`. This implementation operates under an optimistic but powerful assumption: that we have enough memory to read the *entire* inner relation into a single, memory-sized block.

Let's examine the `open()` method of [`NestedLoopJoinOperator` (lines 2982-2989)](#ch26-nestedloopjoinoperator-2982-3035), which is called once to initialize the join process.

The logic here is direct and revealing. The operator first opens its two children in the query plan (`input_left` and `input_right`). Then, in the `while` loop from lines 2986-2988, it fully consumes the right input. It calls `input_right->next()` repeatedly until the inner relation is exhausted, copying each tuple into the `rightTuples` member variable, which is a `std::vector`. This step is called **materialization**—the operator creates a complete, in-memory copy of the inner relation before it even looks at the first tuple of the outer relation.

This approach is equivalent to a Block Nested-Loop Join where the block size (`B-2`) is large enough to hold all `N` pages of the inner relation. In this best-case scenario, the cost formula simplifies dramatically.

1.  **Materialize Inner Relation:** Read all `N` pages of the inner relation `S` into memory. Cost: `N` I/Os.
2.  **Scan Outer Relation:** Read all `M` pages of the outer relation `R` once. For each tuple from `R`, probe the in-memory `rightTuples` vector to find matches. This requires no further disk I/O. Cost: `M` I/Os.

The total I/O cost for BuzzDB's implementation is simply:

> **Cost<sub>BuzzDB-NLJ</sub> = M + N**

This is the theoretical minimum I/O cost for any join algorithm that doesn't use an index, as the database must, at a minimum, read both tables completely once.

The [`next()` (lines 2998-3033)](#ch26-nestedloopjoinoperator-2982-3035) method shows how the join is processed after the inner table is materialized.

The logic follows the nested-loop pattern perfectly. The outer loop (managed by the `has_left_tuple` flag) fetches one tuple from the left (outer) input. For each outer tuple, the inner `while` loop iterates through the *entire* `rightTuples` vector from beginning to end (`rightTupleIndex = 0` to `rightTuples.size()`), performing the join comparison.

This implementation is simple and fast, provided its core assumption holds. If the inner relation is too large to fit in available RAM, this code would lead to excessive memory usage and poor performance. A production-grade database would fall back to the more general on-disk BNLJ algorithm, spilling blocks to disk if memory is exhausted. For BuzzDB, this implementation provides a clear and efficient baseline join operator.

| Feature | Conceptual Block NLJ | BuzzDB's `NestedLoopJoinOperator` |
| :--- | :--- | :--- |
| **Outer Relation Handling** | Read in blocks of `B-2` pages from disk. | Read one tuple at a time from the child operator. |
| **Inner Relation Handling** | Scanned from disk once per outer block. | Materialized entirely into an in-memory vector once. |
| **Memory Requirement** | `B` pages (a configurable, limited amount). | Enough RAM to hold the entire inner relation. |
| **I/O Cost** | `M + (⌈M / (B - 2)⌉ × N)` | `M + N` (if inner relation fits in memory) |

### Conceptual Variant: Indexed Nested-Loop Join

The Block Nested-Loop Join is a powerful improvement over the naive version, but it still relies on full scans of the inner relation. Even in BuzzDB's optimized case, for each outer tuple, we perform a linear scan over the in-memory `rightTuples` vector. If we could avoid this full scan and instead jump directly to the matching inner tuples, we could achieve even better performance. This is exactly what the Indexed Nested-Loop Join (INLJ) does.

This algorithm is not yet implemented in BuzzDB's join logic, but it is a standard and essential technique in most database systems. INLJ requires that an index—typically a B+ Tree—exists on the join attribute of the inner relation `S`.

The algorithm is elegantly simple:

1.  For each tuple `t_r` in the outer relation `R`:
2.  Take the value of the join attribute from `t_r`.
3.  Use this value to perform a lookup in the index on `S`.
4.  For each matching tuple `t_s` found via the index, combine it with `t_r` and add it to the result.

This approach replaces a full, expensive scan of `S` with a series of very fast, targeted index probes. The I/O cost changes accordingly.

-   We still need to scan the outer relation `R` once. Cost: `M` I/Os.
-   For each tuple in `R`, we perform an index probe. Let `|R|` be the total number of tuples in `R`, and let `C` be the average I/O cost of a single index probe (typically 2-4 I/Os for a B+ tree). The total cost for all probes is `|R| * C`.

The total I/O cost for an Indexed Nested-Loop Join is:

> **Cost<sub>INLJ</sub> = M + (|R| × C)**

This can be a phenomenal improvement. If `R` has 10,000 tuples and an index probe costs 3 I/Os, the second term is only 30,000 I/Os. Compare this to scanning an inner table `S` of 50,000 pages in a BNLJ. The INLJ would likely be much faster. The query optimizer's job is to estimate these costs and choose the most efficient algorithm.

---

#### Check Your Understanding

1.  **Scenario Analysis:** When would an Indexed Nested-Loop Join (INLJ) likely be a better choice than a Block Nested-Loop Join (BNLJ)? Conversely, describe a scenario where BNLJ, especially a memory-based one like BuzzDB's, might outperform INLJ.
2.  **Design Question:** Consider the cost formula for INLJ: `M + (|R| × C)`. The cost `C` for an index probe can vary significantly if the index is *clustered* (where the data is stored in the order of the index key) versus *unclustered* (where the index points to data scattered across the heap). How would this difference affect the performance of an INLJ, and when might it push the optimizer to choose a different join algorithm?

---

The nested-loop family provides a robust, if sometimes slow, foundation for executing joins. Its performance hinges entirely on minimizing I/O by using memory effectively, either by blocking or by leveraging indexes. However, when tables are large and no suitable indexes are available, even the best BNLJ can be too slow. This pressure forces us to consider entirely different strategies that avoid repeated scans, leading us to the more advanced sort-based and hash-based join algorithms.

## Hash Join: Partitioning for Speed

The brute-force approach of the nested-loop join feels unsatisfying. Comparing every single tuple from one table with every tuple from another is thorough, but it's also profoundly inefficient, especially as tables grow. If we are joining a table of one million book reviews with a table of one hundred thousand authors, the block nested-loop join might perform billions of comparisons. Surely, we can do better. The key insight is that for an equi-join, where we are matching `R.A = S.B`, we are only interested in tuples that could *possibly* match. A review written by author #57 can never join with a tuple for author #101. If we could somehow pre-process the tables and group all the tuples by their join key value, we could limit our comparisons to just the tuples within each group.

This is the classic "divide and conquer" strategy. Instead of tackling the entire join at once, we break the problem into smaller, independent subproblems. If we can partition the `Reviews` table into buckets based on `author_id` and do the same for the `Authors` table, then the problem of joining the two giant tables is reduced to joining many small pairs of buckets—a much more manageable task. The most effective tool in a database system's arsenal for this kind of partitioning is hashing. A hash function can take a join key as input and deterministically produce a bucket number. By applying the same hash function to the join keys from both tables, we can guarantee that all tuples with the same key value will land in the same bucket. This simple, powerful idea is the foundation of the hash join algorithm.

Source excerpts:

#### `HashJoinOperator` in `85-buzzdb.cpp:3130-3191` <a id="ch26-hashjoinoperator-3130-3191"></a>

The implementation of a classic in-memory hash join. The `open` method performs the build phase by reading the entire inner (right) relation and building an in-memory hash table. The `next` method performs the probe phase, reading the outer (left) relation and probing the hash table for matches.

```cpp {3135,3140-3141,3169-3170,3178,3182-3183}
3130	    void open() override {
3131	        input_left->open();
3132	        input_right->open();
3133	        hash_table.clear();
3134	
3135	        while (input_right->next()) {
3136	            auto right_tuple = input_right->getOutput();
    ...
3140	            hash_table[HashJoinKey(*right_tuple[right_attr_index])].push_back(
3141	                std::move(right_tuple)
3142	            );
3143	        }
3144	        input_right->close();
    ...
3153	    bool next() override {
3154	        current_output.clear();
3155	        has_next = false;
3156	
3157	        while (true) {
3158	            while (matching_right_tuples == nullptr ||
3159	                   matching_right_tuple_index >= matching_right_tuples->size()) {
3160	                if (!input_left->next()) {
3161	                    return false;
3162	                }
3163	
3164	                current_left_tuple = input_left->getOutput();
    ...
3169	                auto matches = hash_table.find(
3170	                    HashJoinKey(*current_left_tuple[left_attr_index])
3171	                );
3172	                if (matches == hash_table.end()) {
3173	                    matching_right_tuples = nullptr;
3174	                    matching_right_tuple_index = 0;
3175	                    continue;
3176	                }
3177	
3178	                matching_right_tuples = &matches->second;
3179	                matching_right_tuple_index = 0;
3180	            }
3181	
3182	            const auto& right_tuple =
3183	                (*matching_right_tuples)[matching_right_tuple_index++];
3184	            current_output = cloneFields(current_left_tuple);
3185	            for (const auto& field : right_tuple) {
3186	                current_output.push_back(field->clone());
3187	            }
3188	            has_next = true;
3189	            return true;
3190	        }
3191	    }
```

#### `executeJoinQuery` in `85-buzzdb.cpp:4086-4124` <a id="ch26-executejoinquery-4086-4124"></a>

In the hash join branch, `*rootOp` and `right_scan` become the two inputs. The new operator takes over as the root of the plan.

```cpp {4114-4116,4120}
4086	    for (const auto& join : components.joins) {
4087	        auto& right_scan = addScan(join.input_table_ref_id);
    ...
4105	        if (join_kind == PhysicalJoinKind::SortMergeJoin) {
4106	            sort_merge_join_buffers.push_back(std::make_unique<SortMergeJoinOperator>(
4107	                *rootOp,
4108	                right_scan,
4109	                left_attr_index,
4110	                right_attr_index
4111	            ));
4112	            rootOp = sort_merge_join_buffers.back().get();
4113	        } else {
4114	            hash_join_buffers.push_back(std::make_unique<HashJoinOperator>(
4115	                *rootOp,
4116	                right_scan,
4117	                left_attr_index,
4118	                right_attr_index
4119	            ));
4120	            rootOp = hash_join_buffers.back().get();
4121	        }
4122	        table_offsets[join.input_table_ref_id] = output_width;
4123	        output_width += table_widths[join.input_table_ref_id];
4124	    }
```

See [`runImdbPhysicalJoin` (lines 5612-5638)](#ch26-runimdbphysicaljoin-5612-5638).

### The Core Idea: Divide and Conquer with Hashing

The hash join algorithm operates in two distinct phases. First, in the **build** or **partitioning** phase, the system scans one of the tables (ideally the smaller one) and uses a hash function `h(key)` on the join attribute to build an in-memory hash table. This hash table acts as our set of partitions. Second, in the **probe** phase, the system scans the second table. For each tuple, it applies the same hash function `h(key)` to its join attribute and probes the hash table to find the corresponding bucket. It then only needs to compare the tuple against the (much smaller) set of tuples found in that bucket.

Imagine we are joining a `Sales (order_id, customer_id, amount)` table with a `Customers (customer_id, name, state)` table on `customer_id`. The hash join process would look something like this:

```
             +--------------------+
Sales(R) --> |                    | -- h(S.customer_id) --> Partition S0 (cust_id: 101, 404)
             |   Hash Function    |
Customers(S)>|     h(key)         | -- h(S.customer_id) --> Partition S1 (cust_id: 202)
             |                    |
             +--------------------+ -- h(S.customer_id) --> Partition S2 (cust_id: 303)
                                  |
                                  ...
                                  |
             +--------------------+ -- h(R.customer_id) --> Partition R0 (cust_id: 101, 404)
Sales(R) --> |                    |
             |   Hash Function    | -- h(R.customer_id) --> Partition R1 (cust_id: 202)
Customers(S)>|     h(key)         |
             |                    | -- h(R.customer_id) --> Partition R2 (cust_id: 303)
             +--------------------+
```

Once partitioned, the problem is simplified. We only need to perform joins on corresponding partitions: join `R0` with `S0`, `R1` with `S1`, and so on. We have successfully avoided comparing any tuple in `R0` with a tuple in `S1` or `S2`, because we know from the hash function that their join keys cannot possibly match.

This partitioning strategy is the heart of the algorithm's efficiency. In BuzzDB, the `executeJoinQuery` function can be configured to use different physical join algorithms. When `PhysicalJoinKind::HashJoin` is selected, it constructs a `HashJoinOperator` to execute the query. This operator implements a classic in-memory version of the two-phase hash join, providing a concrete example of how this powerful algorithm works in practice.

### Phase 1: The Build Phase

The first phase of a hash join is dedicated to preparation. The goal is to process one of the input relations—the "build" input—and organize its tuples into a structure that allows for fast lookups. In an in-memory hash join, this structure is a hash table. The entire build phase must complete before the join can produce its first output tuple, making it a "blocking" operation.

In BuzzDB, the `HashJoinOperator` performs this work entirely within its `open()` method. This method is called once at the beginning of query execution, before any calls to [`next()` (lines 3130-3144)](#ch26-hashjoinoperator-3130-3191). Let's examine its structure.

The logic is direct and purposeful. After initializing its child operators (lines 3131-3132), the operator enters a loop at line 3135 that consumes the *entire* right-hand input. By convention, the right input is chosen as the build input. For each tuple retrieved from `input_right`, the following happens:

1.  **Key Extraction**: A `HashJoinKey` is constructed from the join attribute of the right tuple. This `HashJoinKey` is a small wrapper struct that can hold an integer, float, or string value, and it defines equality (`==`) and hashing behavior, which are essential for its use in a C++ `unordered_map`.
2.  **Hash Table Insertion**: The `hash_table` is accessed using the newly created key. The `[]` operator on `std::unordered_map` finds the bucket corresponding to the key or creates a new one if it doesn't exist. The entire right tuple is then moved into the vector of tuples associated with that key (lines 3140-3141).

The [`hash_table` (lines 3110-3114)](#ch26-hashjoinoperator-3110-3114) itself is the central data structure for the operator.

This declaration reveals a crucial detail: the value associated with each key is not a single tuple, but a `std::vector` of tuples. This is because the join key is not guaranteed to be unique. Multiple tuples in the build relation might have the same join key value (e.g., many sales orders for the same customer). The hash table must be able to store all of them.

After the `while` loop finishes, the `input_right` operator is closed (line 3144), and the `hash_table` in memory contains every single tuple from the right relation, perfectly partitioned by the join key. The build phase is complete. The operator is now primed and ready for the probe phase. The main constraint, and the reason this is an "in-memory" implementation, is that this entire hash table must fit within the system's available RAM. If the right relation is too large, this approach will fail.

### Phase 2: The Probe Phase

With the hash table fully built, the operator is ready to produce results. The probe phase begins when the query executor starts calling the `next()` method on the `HashJoinOperator`. This phase scans the second relation—the "probe" input—one tuple at a time and uses the hash table to find matching tuples from the build input.

The logic in BuzzDB's `next()` method orchestrates this process. It's designed as a state machine that can resume where it left off with each call, emitting one joined tuple at a time (see [`HashJoinOperator`, lines 3153-3191](#ch26-hashjoinoperator-3130-3191)).

Let's trace the execution flow. The outer `while(true)` loop runs until a joined tuple is produced or the inputs are exhausted. The inner `while` loop (lines 3158-3180) is responsible for finding the next batch of matches for a given left-side tuple.

1.  **Get a Probe Tuple**: The loop first checks if it has finished processing the matches for the current left tuple (`current_left_tuple`). If so, it calls `input_left->next()` (line 3160) to fetch the next tuple from the probe relation. If there are no more left tuples, the join is complete, and the method returns `false`.

2.  **Probe the Hash Table**: Once a new left tuple is available, its join key is extracted and used to probe the hash table with `hash_table.find()` (line 3169). This is the critical step. Thanks to the hash table's near-constant-time lookup, this operation is extremely fast.

3.  **Handle the Result**:
    *   **No Match**: If `find()` returns an iterator to the end of the map (`matches == hash_table.end()`), it means no tuples in the build relation have this key. The operator simply `continue`s to the top of the loop to fetch the next left tuple.
    *   **Match Found**: If a match is found, `matching_right_tuples` is updated to point to the vector of matching tuples from the build side (line 3178), and `matching_right_tuple_index` is reset to `0`. The inner loop now terminates.

4.  **Produce Output**: The code now has a `current_left_tuple` and a non-empty list of `matching_right_tuples`. It takes the next available right tuple from the list (line 3183), combines it with the left tuple to form the `current_output`, sets `has_next` to `true`, and returns `true`.

The next time `next()` is called, the inner loop condition at line 3158 will be false, as there are still more matching right tuples to process. The operator will simply proceed to line 3182, emit the next joined pair, and return. This continues until all tuples in `matching_right_tuples` have been paired with `current_left_tuple`. Only then will the operator fetch a new tuple from the left input, restarting the probe cycle. This elegant state management allows the operator to correctly handle many-to-many relationships within the iterator model.

### Cost and Memory Analysis

The performance of hash join is what makes it a favorite of query optimizers. Its I/O cost is typically linear with the size of the input tables, a dramatic improvement over the quadratic complexity of a simple nested-loop join.

For the **in-memory hash join** implemented in BuzzDB, the cost analysis is straightforward. Let `M` be the number of pages in the build relation (R) and `N` be the number of pages in the probe relation (S).

*   **Build Phase**: We must read the entire relation R to build the hash table. This costs `M` page I/Os.
*   **Probe Phase**: We must read the entire relation S to probe the hash table. This costs `N` page I/Os.

The total I/O cost is simply **M + N**. This is typically the lowest possible cost for a join, as we have to read both tables at least once. The main constraint is memory: the hash table for relation R, including overhead, must fit entirely in the available buffer pool. A smart query optimizer will always choose the smaller of the two relations as the build input to minimize this memory footprint.

What if even the smaller relation is too large to fit in memory? Production database systems use an **external hash join** algorithm. BuzzDB does not implement this, but understanding it is key to appreciating the trade-offs.

The external algorithm adds a preliminary partitioning step.
1.  **Partitioning Phase**: In this first pass, the system reads both relations, R and S, and uses a hash function `h1` to split them into `k` pairs of partition files on disk: `(R0, S0), (R1, S1), ..., (Rk-1, Sk-1)`. This requires reading `M+N` pages and writing `M+N` pages, for a total cost of `2 * (M + N)` I/Os.
2.  **Joining Phase**: In the second pass, the system processes each pair of partitions `(Ri, Si)` independently. For each pair, it reads `Ri` into memory to build an in-memory hash table (using a second hash function, `h2 != h1`), and then reads `Si` to probe it. This is just an in-memory hash join on the smaller partition files. The cost to read all partitions is `M + N` I/Os.

The total I/O cost for a one-pass external hash join is the sum of these two phases: `2 * (M + N) + (M + N) = 3 * (M + N)`. While three times the cost of an in-memory join, this is still linear and vastly superior to other algorithms for large inputs.

The critical requirement for this to work in a single pass is that each partition `Ri` of the smaller relation must be small enough to fit in memory during the second phase. Let `B` be the number of available buffer pages. We need `k` output buffers for the partitioning phase, so we can create at most `k = B-1` partitions (reserving one page for input). The size of each partition of R will be roughly `M/k`. For the joining phase to succeed, we need this partition to fit in memory:

`Size(Ri) ≈ M / (B - 1) < B`

This simplifies to `M < B * (B - 1)`, or approximately `M < B^2`. This gives us a simple rule of thumb for when a one-pass hash join is feasible: the number of available buffer pages `B` must be greater than the square root of the number of pages `M` in the smaller relation.

`B > sqrt(M)`

If this condition is not met, the algorithm must be applied recursively, partitioning the oversized partitions again, which significantly increases the I/O cost.

> #### Check Your Understanding
>
> **Problem**: A query needs to join a `Sales` table (50,000 pages) with a `Products` table (5,000 pages). The database has `B = 100` buffer pages available for the join operation. Is a one-pass external hash join feasible? Why or why not?
>
> **Solution**:
>
> 1.  Identify the smaller relation. The `Products` table is the smaller relation, so it will be our build input. `M = 5,000` pages.
> 2.  Apply the memory requirement formula: `B > sqrt(M)`.
> 3.  Calculate the square root of `M`: `sqrt(5000) ≈ 70.71`.
> 4.  Compare `B` to the result: We have `B = 100`. Since `100 > 70.71`, the condition is met.
>
> **Conclusion**: Yes, a one-pass external hash join is feasible. The system has enough memory to create a sufficient number of partitions such that each individual partition of the `Products` table will be small enough to fit in memory for the joining phase.

### Weaknesses: Data Skew and Non-Equi-Joins

Despite its exceptional average-case performance, hash join is not without its weaknesses. Its effectiveness hinges on two key assumptions: that the hash function distributes keys evenly and that the join predicate is an equality comparison.

The most significant practical problem is **data skew**. The cost analysis assumes that the hash function `h1` will distribute tuples evenly across the `k` partitions. However, if the data itself is highly skewed—meaning many tuples share the same join key value—then all of those tuples will be hashed to the same bucket. For example, if we join `Sales` and `Customers` on `country_code` and 90% of customers are from the 'USA', the partition for 'USA' will be enormous, while others will be tiny.

This creates a "hot" partition that may be too large to fit in memory, even if the `B > sqrt(M)` condition holds for the table as a whole. When this happens, the database must resort to a fallback strategy for that single oversized partition pair. It might apply the hash join algorithm recursively, or it might switch to a more robust but slower algorithm like a block nested-loop join. In either case, the performance benefits of the hash join are severely diminished.

The second major limitation is that hash join is fundamentally designed for **equi-joins** only. The entire mechanism of partitioning relies on the property that if `R.A = S.B`, then `h(R.A) = h(S.B)`. This property does not hold for other comparison types. There is no way to use hashing to efficiently find all tuples where `R.A > S.B`. For such non-equi-joins, the query optimizer must choose a different algorithm, often falling back to a variation of the nested-loop join.

These limitations highlight that no single join algorithm is perfect for all situations. A mature database system needs a portfolio of algorithms, and its query optimizer must be sophisticated enough to choose the right tool for the job based on table statistics, available memory, and the nature of the query predicate. The hash join is a powerful and often optimal choice, but its effectiveness depends on the characteristics of the data and the query itself.

## Sort-Merge Join: Leveraging Order

The hash join algorithm attacks the inefficiency of nested loops by partitioning its inputs. By hashing rows from both tables on the join key, it ensures that matching rows are guaranteed to land in the same pair of partitions. This "divide and conquer" strategy dramatically reduces the number of comparisons needed. But partitioning is not the only way to bring order to chaos. An alternative, and in some ways more intuitive, approach is to literally put the data in order.

Imagine you have two large, unsorted phone books, one for City A and one for City B, and your task is to find all the people who are listed in both. The nested-loop approach would be to take the first name in Book A and scan all of Book B for a match, then take the second name in Book A and scan all of Book B again, and so on. This is painfully slow. The hash join approach would be to create a hash table of everyone in Book A, and then look up each person from Book B in that table. This is much faster, but requires a large table in your workspace.

There is a third way. You could give each phone book to an assistant and ask them to sort it alphabetically by name. When they return the two sorted books, your job becomes remarkably simple. You can open both to the first page, put one finger from each hand on the first name in each book, and then scan through them together. If the names match, you've found someone in both cities. If the name in Book A comes alphabetically before the name in Book B, you advance your finger in Book A. If the name in Book B comes first, you advance your finger in Book B. You never have to look back. This single, synchronized scan through the sorted books will find all matches efficiently.

Source excerpts:

#### `SortMergeJoinOperator` in `85-buzzdb.cpp:3274-3330` <a id="ch26-sortmergejoinoperator-3274-3330"></a>

The implementation of a sort-merge join. The `open` method is a blocking operation that reads both input relations entirely, sorts them in memory using `std::sort`, and then performs the merge-match logic to produce all joined rows, which are buffered for the `next` method.

```cpp {3274,3278,3287-3289,3291,3295}
3274	        std::sort(left_rows.begin(), left_rows.end(),
3275	                  [&](const Row& left, const Row& right) {
3276	                      return rowLess(left, right, left_attr_index, left_attr_index);
3277	                  });
3278	        std::sort(right_rows.begin(), right_rows.end(),
3279	                  [&](const Row& left, const Row& right) {
3280	                      return rowLess(left, right, right_attr_index, right_attr_index);
3281	                  });
3282	
3283	        joined_rows.clear();
3284	        size_t left_index = 0;
3285	        size_t right_index = 0;
3286	        while (left_index < left_rows.size() && right_index < right_rows.size()) {
3287	            int comparison = compareFields(
3288	                *left_rows[left_index][left_attr_index],
3289	                *right_rows[right_index][right_attr_index]
3290	            );
3291	            if (comparison < 0) {
3292	                left_index++;
3293	                continue;
3294	            }
3295	            if (comparison > 0) {
3296	                right_index++;
3297	                continue;
3298	            }
3299	
3300	            size_t left_group_end = left_index + 1;
    ...
3314	            for (size_t left_group_index = left_index;
3315	                 left_group_index < left_group_end;
3316	                 left_group_index++) {
3317	                for (size_t right_group_index = right_index;
3318	                     right_group_index < right_group_end;
3319	                     right_group_index++) {
3320	                    Row output = cloneFields(left_rows[left_group_index]);
3321	                    for (const auto& field : right_rows[right_group_index]) {
3322	                        output.push_back(field->clone());
3323	                    }
3324	                    joined_rows.push_back(std::move(output));
3325	                }
3326	            }
3327	
3328	            left_index = left_group_end;
3329	            right_index = right_group_end;
3330	        }
```

#### `compareFields` in `85-buzzdb.cpp:151-174` <a id="ch26-comparefields-151-174"></a>

A helper function required by the Sort-Merge Join operator to compare two fields. This is the basis for the sorting step.

```cpp {160,165,170}
151	int compareFields(const Field& lhs, const Field& rhs) {
152	    if (lhs.type != rhs.type) {
153	        throw std::runtime_error("Cannot compare fields with different types.");
154	    }
155	
156	    switch (lhs.type) {
157	        case INT: {
158	            int left = lhs.asInt();
159	            int right = rhs.asInt();
160	            return (left > right) - (left < right);
161	        }
162	        case FLOAT: {
163	            float left = lhs.asFloat();
164	            float right = rhs.asFloat();
165	            return (left > right) - (left < right);
166	        }
167	        case STRING: {
168	            const auto left = lhs.asString();
169	            const auto right = rhs.asString();
170	            return (left > right) - (left < right);
171	        }
172	    }
173	    throw std::runtime_error("Unsupported field type for comparison.");
174	}
```

See [`executeJoinQuery` (lines 4105-4124)](#ch26-executejoinquery-4086-4124) and [`runImdbPhysicalJoin` (lines 5612-5638)](#ch26-runimdbphysicaljoin-5612-5638).

This is the core intuition behind the **sort-merge join**. It's a two-phase algorithm that first imposes order on its inputs and then leverages that order to perform the join with a simple, linear-time merge.

### Phase 1: The Sort Phase

Before we can merge, we must sort. The first phase of a sort-merge join is to sort both input relations, which we'll call R and S, independently on their join attributes. If the relations are small enough to fit entirely in memory, this is a straightforward task that can be handled by a standard in-memory sorting algorithm like Quicksort or Timsort.

However, database tables are often far too large to fit in memory. In these cases, the system must use an **external sorting algorithm**, most commonly an external merge sort. This process is itself a multi-pass operation designed to minimize costly disk I/O.

1.  **Creating Sorted Runs:** The algorithm first reads a chunk of the relation from disk that can fit into the available memory buffers. It sorts this chunk in memory and writes the sorted data back to a temporary file on disk. This sorted chunk is called a "run." This process is repeated until the entire relation has been read and written out as a series of sorted runs. For a relation with `P` pages and `B` available buffer pages, this step creates approximately `ceil(P/B)` initial sorted runs.

2.  **Merging the Runs:** After the initial runs are created, the algorithm begins merging them. In each merge pass, it reads the first page from several runs (up to `B-1` runs at a time) into memory. It then repeatedly finds the tuple with the smallest key among all the runs, writes that tuple to an output buffer, and replaces it with the next tuple from the run it came from. When the output buffer is full, it's written to a new, larger sorted run on disk. This continues until all the initial runs have been merged into a single, fully sorted relation. If there are too many runs to merge in one pass, the process is repeated, merging the larger runs from the previous pass until only one remains.

The I/O cost of external sorting is dominated by the number of times each page of the relation must be read from and written to disk. A good approximation for the cost of sorting a relation with `P` pages using `B` buffer pages is:

*Cost<sub>External Sort</sub>* ≈ 2 * *P* * log<sub>B</sub>(*P*)

Each pass involves reading and writing every page, accounting for the `2 * P` term. The logarithmic term, `log_B(P)`, represents the number of merge passes required. This cost is incurred for *both* relations being joined. While this initial sorting phase is expensive, it is an investment that enables the second phase to be exceptionally efficient.

### Phase 2: The Merge Phase

With both relations, R' and S', now sorted on the join key, the actual join can be performed. This phase is a single, synchronized scan over the two sorted inputs, much like the merge step of a classic merge-sort algorithm. We use two pointers, or cursors, let's call them `ptr_R` and `ptr_S`, which start at the first tuple of R' and S', respectively.

The logic proceeds by comparing the join key values at the current pointers:

1.  **If `ptr_R.key < ptr_S.key`:** The tuple at `ptr_R` has a smaller key value. Since S' is sorted, we know that no subsequent tuple in S' can possibly match the current tuple from R'. Therefore, we can discard the tuple at `ptr_R` and advance `ptr_R` to the next tuple in R'.

2.  **If `ptr_R.key > ptr_S.key`:** The logic is symmetric. The tuple at `ptr_S` has the smaller key. We can safely discard it and advance `ptr_S` to the next tuple in S'.

3.  **If `ptr_R.key == ptr_S.key`:** A match is found! We combine the tuples to form a result tuple and add it to the output.

This simple three-way logic forms the basis of the merge. The real world is complicated by duplicate key values. If multiple tuples in R' have the same key value, and multiple tuples in S' also have that same key value, the join must produce the cross-product of these matching groups.

To handle this, when a match is found (e.g., at key value `k`), the algorithm must identify the entire group of consecutive tuples in R' with key `k` and the entire group in S' with key `k`. It then iterates through both groups, pairing each tuple from the R' group with every tuple from the S' group. After the cross-product is generated, both pointers are advanced to the first tuple *after* their respective groups.

Let's trace a small example. Suppose we are joining `Orders(OrderID, CustID)` with `Customers(CustID, Name)` on `CustID`. After the sort phase, our relations look like this:

```
   Orders' (sorted on CustID)      Customers' (sorted on CustID)
   +---------+--------+            +--------+-----------+
   | OrderID | CustID |            | CustID | Name      |
   +---------+--------+            +--------+-----------+
ptr_O -> | 1001    | 10     |      ptr_C -> | 10     | Alice     |
         | 1002    | 10     |               | 12     | Bob       |
         | 1003    | 12     |               | 15     | Charlie   |
         | 1004    | 13     |               | 16     | David     |
         | 1005    | 15     |               +--------+-----------+
         | 1006    | 15     |
         +---------+--------+
```

1.  **Initial State:** `ptr_O` points to `(..., 10)`. `ptr_C` points to `(10, ...)`.
2.  **Match:** `ptr_O.CustID == ptr_C.CustID` (10 == 10). We have a match. The algorithm identifies the group of all orders for `CustID` 10 (orders 1001, 1002) and the group of all customers with `CustID` 10 (just Alice). It produces the cross-product: `(1001, 10, Alice)` and `(1002, 10, Alice)`. Both pointers are then advanced past the '10' group. `ptr_O` now points to `(..., 12)` and `ptr_C` points to `(12, ...)`.
3.  **Match:** `ptr_O.CustID == ptr_C.CustID` (12 == 12). Another match. The group in `Orders'` is just order 1003; the group in `Customers'` is just Bob. The result `(1003, 12, Bob)` is produced. Pointers advance. `ptr_O` is at `(..., 13)` and `ptr_C` is at `(15, ...)`.
4.  **Advance `ptr_O`:** `ptr_O.CustID < ptr_C.CustID` (13 < 15). The order for customer 13 has no matching customer in the rest of the `Customers'` table. We advance `ptr_O` to `(..., 15)`.
5.  **Match:** `ptr_O.CustID == ptr_C.CustID` (15 == 15). A match is found. The group for `CustID` 15 in `Orders'` is orders 1005 and 1006. The group in `Customers'` is just Charlie. The cross-product `(1005, 15, Charlie)` and `(1006, 15, Charlie)` is produced. Pointers advance. `ptr_O` is past the end, and `ptr_C` is at `(16, ...)`.
6.  **Termination:** The loop terminates because `ptr_O` has reached the end of `Orders'`.

The beauty of this phase is its efficiency. Because the pointers only ever move forward, each tuple in R' and S' is examined at most once. The I/O cost of the merge phase is simply the cost of one full scan of each sorted relation: `P_R + P_S`.

### BuzzDB's Implementation

BuzzDB provides a concrete implementation of the sort-merge join algorithm in its `SortMergeJoinOperator`. However, it implements an **in-memory** version of the algorithm, which simplifies the logic by assuming both input relations can fit entirely in memory. This is a common approach for systems where main memory is plentiful or for processing intermediate results that are expected to be small.

Let's examine the `SortMergeJoinOperator::open()` method, which contains the entire logic for the join. This method is a **blocking** operation: it consumes all of its input and computes the full join result before its `next()` method can return even a single row.

The process begins by materializing both inputs. The `while` loops from lines 3257 to 3270 pull every row from the left and right child operators and store them in two `std::vector` containers, `left_rows` and [`right_rows` (lines 3255-3265)](#ch26-sortmergejoinoperator-3251-3348).

Once both relations are in memory, the **Sort Phase** begins. BuzzDB leverages the C++ standard library's highly optimized [`std::sort` (lines 3274-3280)](#ch26-sortmergejoinoperator-3274-3330) function.

The sorting is guided by a custom comparison function provided as a lambda. This lambda calls the `rowLess` helper, which in turn uses `compareFields` to perform a type-aware comparison of the join key attributes. The `compareFields` function is the foundation of ordering in BuzzDB, correctly handling integers, floats, and strings.

With `left_rows` and `right_rows` now sorted, the **Merge Phase** commences. The implementation closely follows the two-pointer logic described earlier, using `left_index` and [`right_index` (lines 3284-3297)](#ch26-sortmergejoinoperator-3274-3330) as the pointers.

The `if (comparison < 0)` and `if (comparison > 0)` blocks handle the cases where keys do not match, advancing the appropriate pointer.

When `comparison == 0`, the keys are equal, and the code must handle potential duplicates. It does this by scanning ahead from the current position to find the end of the group of rows with the same key in both the left and right relations.

```cpp
// Find the end of the current matching group on the left
size_t left_group_end = left_index + 1;
while (left_group_end < left_rows.size() &&
       rowKeyEquals(left_rows[left_index], left_rows[left_group_end], ...)) {
    left_group_end++;
}

// Find the end of the current matching group on the right
size_t right_group_end = right_index + 1;
// ... similar loop for right_rows ...
```

Once the boundaries of both matching groups are found (`[left_index, left_group_end)` and `[right_index, right_group_end)`), a pair of nested [`for` (lines 3314-3324)](#ch26-sortmergejoinoperator-3274-3330) loops computes their cross-product, generating all valid joined rows.

Finally, the main pointers are updated to skip past the groups that were just processed: `left_index = left_group_end;` and `right_index = right_group_end;`. The entire result is stored in the `joined_rows` vector. The `next()` method then acts as a simple iterator over this pre-computed result set.

### Cost Analysis and Properties

The total cost of a disk-based sort-merge join is the sum of its two phases: sorting both relations and then merging them.

*Total Cost* ≈ *Cost<sub>Sort</sub>(R)* + *Cost<sub>Sort</sub>(S)* + *Cost<sub>Scan</sub>(R)* + *Cost<sub>Scan</sub>(S)*

Using our earlier formula for external sort, this becomes:

*Total Cost* ≈ (2 * *P<sub>R</sub>* * log<sub>B</sub>(*P<sub>R</sub>*)) + (2 * *P<sub>S</sub>* * log<sub>B</sub>(*P<sub>S</sub>*)) + *P<sub>R</sub>* + *P<sub>S</sub>*

where *P<sub>R</sub>* and *P<sub>S</sub>* are the number of pages in relations R and S. A common rule of thumb for a well-optimized external sort-merge join is that it costs roughly 3 * (*P<sub>R</sub>* + *P<sub>S</sub>*) page I/Os, as optimizations can sometimes combine the final merge pass of the sort with the join's merge phase. For BuzzDB's in-memory version, the I/O cost is simply *P<sub>R</sub>* + *P<sub>S</sub>* to read the tables, and the dominant cost is the `O(N log N)` CPU time for sorting.

Sort-merge join has several important properties that distinguish it from hash join, making it a valuable alternative for a query optimizer.

| Property             | Hash Join                               | Sort-Merge Join                               |
| -------------------- | --------------------------------------- | --------------------------------------------- |
| **Primary Cost**     | CPU (hashing), I/O (partitioning)       | I/O (sorting), CPU (sorting/merging)          |
| **Output Order**     | Unordered (depends on hash function)    | Sorted on the join key                        |
| **Memory Usage**     | Needs memory for one relation's hash table | Needs memory for sorting buffers              |
| **Skew Sensitivity** | High (one bucket can overflow memory)   | Low (duplicates handled gracefully in merge)  |
| **Join Types**       | Equi-joins only (`=`)                   | Equi-joins and non-equi-joins (`<`, `>`, etc.) |

The most significant advantage is that the **output of a sort-merge join is sorted on the join key**. This is an extremely powerful property. If a query includes an `ORDER BY` clause on the same attribute used for the join, the optimizer can choose a sort-merge join and get the sorting for free, avoiding a separate, expensive sort operation on the final result.

What happens when one key is wildly popular? A hash join gets a crowded bucket. A sort-merge join gets two long runs of equal keys. If one run has 1,000 rows and the other has 2,000, how far do the two cursors move? Just 3,000 rows. How many pairs must we produce? **Two million.** In v085, `open()` puts every one of them into `joined_rows` before the first call to `next()`. Sorting has made the matches easy to find, but it hasn't made them cheap to keep.

Finally, the sort-merge framework can be extended to handle **non-equi-joins**, such as those with conditions like `R.A < S.B`. While hash join is fundamentally limited to equality, a modified merge-phase logic can efficiently process inequality conditions on sorted inputs.

The choice between hash join and sort-merge join is a classic query optimization problem. Hash join is often faster when the join is a simple equi-join and memory is sufficient, but sort-merge join's favorable properties—especially its sorted output—make it a critical and often superior algorithm in many practical scenarios.

> #### Check Your Understanding
>
> A query optimizer is given the following SQL query:
>
> ```sql
> SELECT
>   c.name,
>   o.order_date
> FROM
>   Customers c
> JOIN
>   Orders o ON c.id = o.customer_id
> ORDER BY
>   c.id;
> ```
>
> Assuming no pre-existing indexes are available, why might the optimizer strongly prefer to use a Sort-Merge Join algorithm over a Hash Join to execute this query?

## Algorithm Choice and Execution Context

Throughout this chapter, we have explored three distinct strategies for joining two tables: the simple but often slow nested-loop join, the clever and fast hash join, and the order-based sort-merge join. Each algorithm represents a different trade-off between processing time, memory usage, and applicability to different kinds of data and query predicates. A database system must not only have these algorithms in its toolbox but must also possess a mechanism for choosing the right tool for the job and integrating it into a larger query execution plan.

Imagine you are a librarian tasked with finding all the books written by authors from a specific country. You have two large card catalogs: one for books, sorted by title, and one for authors, sorted by name. How would you fulfill this request? You could take the first book card, look up its author, find that author in the author catalog to check their country, and then repeat for every single book. This is a nested-loop join. Alternatively, you could first re-sort the entire book catalog by author name. Now, you can walk through both the book and author catalogs in lockstep, efficiently matching books to authors. This is a sort-merge join. Or, you could read through the entire author catalog, creating a quick-lookup index on your desk (a hash table) mapping author names to countries. Then, you would only need to walk through the book catalog once, using your index to instantly find the country for each book's author. This is a hash join.

Your choice of strategy depends on the resources available (how big is your desk?), the initial state of the data (are the catalogs already sorted?), and the specifics of the request. A database system faces the exact same dilemma. The user's SQL query is the high-level request, like "find books by French authors." The database's query execution engine is the librarian who must choose the most efficient physical strategy—the sequence of concrete steps—to find the answer. This section bridges the gap between the theory of individual join algorithms and their practical application within a database system, focusing on how they are selected and how their intrinsic properties affect the flow of data during query execution.

Source excerpts:

#### `executeJoinQuery` in `85-buzzdb.cpp:4154-4168` <a id="ch26-executejoinquery-4154-4168"></a>

Once the plan is assembled, the same loop pulls rows from the root regardless of which physical join produced them.

```cpp {4155,4158-4159,4164}
4154	    projectionOpBuffer.emplace(*rootOp, std::move(projected_attrs));
4155	    rootOp = &*projectionOpBuffer;
4156	
4157	    QueryResult result;
4158	    rootOp->open();
4159	    while (rootOp->next()) {
4160	        auto output = rootOp->getOutput();
4161	        if (result.sample_rows.size() < sample_limit) {
4162	            result.sample_rows.push_back(std::move(output));
4163	        }
4164	        result.row_count++;
4165	    }
4166	    rootOp->close();
4167	    return result;
4168	}
```

See [`runImdbPhysicalJoin` (lines 5612-5638)](#ch26-runimdbphysicaljoin-5612-5638).

#### `NestedLoopJoinOperator` in `85-buzzdb.cpp:3012-3041` <a id="ch26-nestedloopjoinoperator-3012-3041"></a>

The nested loop checks the join columns before comparing tuples. The materialized right input stays in memory until `close()`.

```cpp {3014-3015,3039}
3012	            while (rightTupleIndex < rightTuples.size()) {
3013	                const auto& right_tuple = rightTuples[rightTupleIndex++];
3014	                if (left_attr_index >= currentLeftTuple.size() ||
3015	                    right_attr_index >= right_tuple.size()) {
3016	                    throw std::runtime_error(
3017	                        "Nested-loop join attribute index out of range."
3018	                    );
3019	                }
    ...
3037	    void close() override {
3038	        input_left->close();
3039	        rightTuples.clear();
3040	        currentLeftTuple.clear();
3041	        currentOutput.clear();
```

#### `HashJoinOperator` in `85-buzzdb.cpp:3110-3114` <a id="ch26-hashjoinoperator-3110-3114"></a>

The value stored under each hash key is a collection of rows. A single match can produce several output tuples.

```cpp {3111-3112}
3110	    std::unordered_map<
3111	        HashJoinKey,
3112	        std::vector<std::vector<std::unique_ptr<Field>>>,
3113	        HashJoinKeyHasher
3114	    > hash_table;
```

#### `SortMergeJoinOperator` in `85-buzzdb.cpp:3251-3348` <a id="ch26-sortmergejoinoperator-3251-3348"></a>

The sort-merge join reads both inputs in `open()`. Later, `next()` walks the rows already held in `joined_rows`.

```cpp {3257,3264,3340,3344}
3251	    void open() override {
3252	        input_left->open();
3253	        input_right->open();
3254	
3255	        std::vector<Row> left_rows;
3256	        std::vector<Row> right_rows;
3257	        while (input_left->next()) {
3258	            auto row = input_left->getOutput();
3259	            if (left_attr_index >= row.size()) {
3260	                throw std::runtime_error("Sort-merge join left attribute index out of range.");
3261	            }
3262	            left_rows.push_back(std::move(row));
3263	        }
3264	        while (input_right->next()) {
3265	            auto row = input_right->getOutput();
3266	            if (right_attr_index >= row.size()) {
3267	                throw std::runtime_error("Sort-merge join right attribute index out of range.");
3268	            }
3269	            right_rows.push_back(std::move(row));
3270	        }
    ...
3337	    bool next() override {
3338	        current_output.clear();
3339	        has_next = false;
3340	        if (output_index >= joined_rows.size()) {
3341	            return false;
3342	        }
3343	
3344	        current_output = cloneFields(joined_rows[output_index]);
3345	        output_index++;
3346	        has_next = true;
3347	        return true;
3348	    }
```

### Comparing the Algorithms

Before we can intelligently choose an algorithm, we must have a clear picture of its strengths and weaknesses. The nested-loop, hash, and sort-merge join algorithms each shine in different scenarios. Their performance and resource consumption are not fixed but depend heavily on factors like the size of the input tables, the amount of available memory, the distribution of join key values, and whether the input data is already sorted.

The nested loop is our workhorse. It asks about every pair, which makes it wonderfully flexible and potentially very expensive. A hash join pays to build a table so that a probe can go straight to the likely matches. A sort-merge join pays to bring matching keys together. Once the inputs are sorted, its merge takes time proportional to the input *plus the output*. If we can use an existing ordering we may save the sort, although v085 sorts both inputs itself.

Let's put the three v085 operators side by side, with R on the left and S on the right. Suppose both fit in memory.

| Feature | Nested Loop | Hash Join | Sort-Merge Join |
| :--- | :--- | :--- | :--- |
| Input scans | Once per input | Once per input | Once per input |
| Main work | Compare each R row with all of S | Build on S, probe with R | Sort both inputs, merge equal runs |
| What we keep | Rows of S | Hash table of S | Both inputs and the joined rows during the merge |
| Many equal keys | Still checks every pair | Long lists of matches | Large runs and potentially enormous output |
| Output order | Follows the outer scan | Follows the probe scan | By join key |

Where did the repeated disk reads go? The nested loop still visits S once per row of R, but those visits are to a vector in memory. The page-read formula from earlier was for a different situation, where the inner input has to be read again for each outer block. Likewise, a general nested loop can test all sorts of predicates, but the three operators we're comparing here test equality.

### Logical vs. Physical Operators in BuzzDB

When a user writes an SQL query, they are operating at a logical level. The `JOIN` keyword specifies a desired result—a new relation formed by combining rows from two tables based on a condition—but it does not specify *how* to compute that result. The `JOIN` in the query is a **logical operator**. It's a declaration of *what* to do. The database's job is to translate this logical plan into a **physical plan**, which is a tree of **physical operators**, each corresponding to a specific algorithm for carrying out a logical operation.

For the single logical `JOIN` operator, the database might choose a `NestedLoopJoinOperator`, a `HashJoinOperator`, or a `SortMergeJoinOperator` as the physical implementation. This distinction is the foundation of query optimization. By separating the logical request from the physical execution strategy, the database gains the freedom to choose the most efficient algorithm based on statistics about the data, available system resources, and the structure of the query.

BuzzDB makes this concept tangible. The `executeJoinQuery` function is the heart of the query execution engine. It takes the parsed components of a query and constructs a tree of physical operator objects to execute it. Crucially, it accepts a parameter, `join_kind`, which dictates which physical join algorithm to use.

```cpp
QueryResult executeJoinQuery(const QueryComponents& components,
                             // ...
                             PhysicalJoinKind join_kind,
                             // ...
) {
    // ...
    Operator* rootOp = &addScan(components.base_table_ref_id);
    // ...
    for (const auto& join : components.joins) {
        auto& right_scan = addScan(join.input_table_ref_id);
        // ...
        if (join_kind == PhysicalJoinKind::SortMergeJoin) {
            sort_merge_join_buffers.push_back(std::make_unique<SortMergeJoinOperator>(
                *rootOp, right_scan, left_attr_index, right_attr_index
            ));
            rootOp = sort_merge_join_buffers.back().get();
        } else {
            hash_join_buffers.push_back(std::make_unique<HashJoinOperator>(
                *rootOp, right_scan, left_attr_index, right_attr_index
            ));
            rootOp = hash_join_buffers.back().get();
        }
        // ...
    }
    // ...
}
```

This code snippet is a direct demonstration of the logical-to-physical translation. The `for` loop iterates through the logical `JOIN` operations requested by the query. Inside the loop, the `if-else` block acts as a simple, manually controlled query optimizer. Based on the value of `join_kind`, it instantiates either a `SortMergeJoinOperator` or a `HashJoinOperator`. The logical request is the same in both branches of the `if` statement; what differs is the physical operator object created to satisfy it. The `rootOp` pointer is then updated to point to the newly created join operator, wiring it into the query plan.

To see the impact of this choice, we can look at the `runImdbPhysicalJoin` test driver in BuzzDB. This function executes the exact same logical query against an IMDB dataset but does so with different physical join algorithms ([lines 5612-5637](#ch26-runimdbphysicaljoin-5612-5638)).

A master function (not shown) calls `runImdbPhysicalJoin` multiple times, once for each `PhysicalJoinKind`. The output clearly shows that changing the physical operator, while keeping the logical query `imdb_physical_join_query` identical, has a significant impact on performance. This is the "why" of query optimization: the choice of physical algorithm matters, and separating the logical request from the physical plan is what empowers the system to make that choice.

### Blocking Operators and Pipeline Breakers

Query plans are often visualized as trees, with data flowing upwards from the leaf nodes (scans) to the root. In an ideal scenario, this flow is a smooth, continuous pipeline. A `ScanOperator` reads a tuple from disk, passes it to its parent operator, which processes it and passes it up to its parent, and so on, until a result tuple emerges from the root of the plan. This model, called pipelined execution, is highly efficient because it minimizes the amount of intermediate data that needs to be stored. An operator that can process tuples this way—producing its first output tuple soon after receiving its first input tuple—is called a **non-blocking** or **pipelining** operator. A simple filter (`WHERE` clause) is a classic example; it can evaluate its predicate on each tuple as it arrives and immediately pass matching tuples up the tree.

However, some algorithms simply cannot operate this way. Their internal logic requires them to consume their entire input stream before they can produce even a single row of output. These are known as **blocking operators**, and they act as "pipeline breakers" in a query plan. They force the materialization of intermediate results, which can increase memory pressure and latency.

All three of BuzzDB's join implementations are blocking operators, a fact made clear by examining their `open()` methods within the iterator model. The `open()` call initializes the operator, and for a blocking operator, this is where the intensive, input-consuming work happens.

Consider the `HashJoinOperator`. Its job is to build a hash table on one input (the "build" relation, typically the smaller one) and then probe it with tuples from the other (the "probe" relation). The entire build relation must be read and processed before the first probe tuple can be meaningfully checked for a match ([lines 3130-3144](#ch26-hashjoinoperator-3130-3191)).

The `while (input_right->next())` loop completely drains the right-hand child operator. Only after this loop finishes and the `hash_table` is fully populated does the `open()` method return. At this point, not a single output tuple has been generated. The operator is now ready for the `next()` method to be called, which will begin the probe phase, but the pipeline has been broken. The system had to wait for the entire build phase to complete.

The `NestedLoopJoinOperator` in BuzzDB exhibits the same behavior, though for a simpler reason. It materializes its entire inner (right) relation into an in-memory vector to avoid repeatedly scanning it from disk ([lines 2982-2989](#ch26-nestedloopjoinoperator-2982-3035)).

Like the hash join, this operator's `open()` method reads all tuples from its right child and stores them in the `rightTuples` vector. The execution flow is blocked until this materialization is complete.

The `SortMergeJoinOperator` is the most extreme example of a blocking operator in BuzzDB. It must not only read both of its inputs in their entirety but also sort them, and in BuzzDB's implementation, it then proceeds to compute the *entire join result* and store it in an internal buffer.

```cpp
// SortMergeJoinOperator::open()
void open() override {
    input_left->open();
    input_right->open();

    std::vector<Row> left_rows;
    std::vector<Row> right_rows;
    // Consume left input
    while (input_left->next()) {
        left_rows.push_back(std::move(row));
    }
    // Consume right input
    while (input_right->next()) {
        right_rows.push_back(std::move(row));
    }
    // ...
    // Sort both complete inputs
    std::sort(left_rows.begin(), left_rows.end(), ...);
    std::sort(right_rows.begin(), right_rows.end(), ...);

    // Merge and compute the entire result set
    joined_rows.clear();
    // ... logic to populate joined_rows ...
}
```
By the time `open()` returns, `joined_rows` holds every matching pair. A customer who reads the first review and closes the page has paid for the entire result. That's a consequence of this implementation. Once two sorted inputs are available, a merge join can also be written to return matches as it finds them.

For a report that needs every row, we might be quite content to wait. We'd be less content to discover halfway through `open()` that `joined_rows` is going to be ten times the size of memory. It would be useful to put a figure on the number of matches before allocating space for them.

---

#### Check Your Understanding

1.  **Algorithm Trade-offs:** The comparison table shows that the nested-loop join has a much higher worst-case I/O cost than the hash join. Under what circumstances might a query optimizer still choose a nested-loop join? (Consider both the properties of the input data and the types of join predicates.)
2.  **Logical vs. Physical Plans:** Suppose you implemented a new `GraceHashJoinOperator` that could spill to disk if the hash table exceeds available memory. To integrate it into BuzzDB, you would need to add a new `PhysicalJoinKind`. What other changes would be necessary in the `executeJoinQuery` function to allow the system to choose your new operator?
3.  **Blocking Operators:** Is a projection operator (which implements the `SELECT column_list` part of a query) a blocking or a non-blocking operator? Justify your answer by describing how its `open()` and `next()` methods would likely behave.

## Key Terms

### Finding matching pairs

**Equijoin.** A join that matches equal keys. If a key has two occurrences on one side and three on the other, it accounts for six pairs.

**Nested-loop join.** For each outer row, a [nested loop](#ch26-nestedloopjoinoperator-2982-3035) examines inner candidates. A materialized inner input can be revisited many times without rereading its file.

**Index nested-loop join.** Using an index to find inner candidates for each outer row. A cheap lookup can still lead to many record fetches for a popular key.

### Reusing work

**Build side.** The input stored in a hash table before probing begins. The [BuzzDB hash join](#ch26-hashjoinoperator-3130-3191) builds on the right and keeps a list for each key.

**Probe side.** The input whose keys search the completed hash table. A single probe can supply several successive output rows.

**Sort-merge join.** Advancing through two ordered inputs by key. The [merge step](#ch26-sortmergejoinoperator-3274-3330) must account for an entire run of equal keys on both sides.

## Exercises

### Six credits for one film

The left input contains movie IDs `[7, 2, 7, 4]` and the right input `[7, 7, 4, 7]`. Number each input's rows from zero. Retain duplicates.

1. List all matching pairs of row positions. How many comparisons does a complete plain nested loop make? Count one hash probe per left row for the [hash join](#ch26-hashjoinoperator-3130-3191).
2. Why would a hash table storing just the last row for each key pass a test with unique right keys and fail this one?

### The first credit on screen

Left keys arrive as `[9, 5, 8]` and right keys as `[2, 5, 5, 9]`. The client stops after two output rows. A nested loop restarts the right scan for each left row; a hash join builds on the right and visits each bucket in insertion order.

1. Count key comparisons for the nested loop through the second result. For the hash join, count build rows and probes separately.
2. A sort-merge plan emits in ascending key order. Which two keys does it show first? Has the query changed if no output order was requested?

### Which side fits?

A hash table needs 8 bytes per distinct key and 4 bytes of overhead per row in addition to the stored row itself. One input has 12 rows of 22 bytes and three keys. Its partner has 20 rows of 8 bytes and ten keys. The budget is 324 bytes.

1. Calculate each possible build size. Can choosing the smaller row count force a spill?
2. If only the 22-byte rows can be projected down to 12 bytes before the join, repeat the calculation. Which fields must projection preserve?

## Recommended Papers

### Handling a run of equal keys

[Join Processing in Relational Databases](https://doi.org/10.1145/128762.128764)

Priti Mishra and Margaret H. Eich. *ACM Computing Surveys*, 1992.

Trace the repeated movie ID through two of the survey's algorithms. What state does each keep so it can return the next pair without losing a match?

### When the build side grows

[Hash Joins and Hash Teams in Microsoft SQL Server](https://www.vldb.org/conf/1998/p086.pdf)

Goetz Graefe, Ross Bunker, and Shaun Cooper. *VLDB*, 1998.

Find a case in which a hash join has to partition its input. What happens if nearly all the build rows share one key?
