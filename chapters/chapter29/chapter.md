# Chapter 29: Access Path Selection

An access path has a cost each time we use it. An index lookup that looks cheap on its own can be the most expensive operation in a plan if the join above it asks often enough.

## The Optimizer's Choice: What is an Access Path?

For a title search on *The Matrix*, a B+ tree on `title` is hard to beat. A short descent brings us to the entries for that title. Most of the file can stay on disk.

The film society's retrospective calls for the casts of every movie released since 1980. An index on release year looks promising until we follow the first few thousand entries and find ourselves fetching rows from nearly every page. We might have done better to read the file once, in order.

The **access path** is the method we choose to get rows from a table. BuzzDB gives the optimizer two names for the alternatives in this example.

#### `AccessPathKind` in `97-buzzdb.cpp:296-309` <a id="ch29-accesspathkind-296-309"></a>

Introduces the core concept of an access path with two fundamental options: TableScan and IndexScan. This enum provides the vocabulary for the optimizer's choice.

```cpp {303-306}
296	enum class AccessPathKind {
297	    TableScan,
298	    IndexScan
299	};
300	
301	std::string accessPathKindName(AccessPathKind kind) {
302	    switch (kind) {
303	        case AccessPathKind::TableScan:
304	            return "TableScan";
305	        case AccessPathKind::IndexScan:
306	            return "IndexScan";
307	    }
308	    throw std::runtime_error("Unknown access path kind.");
309	}
```

### Defining the Access Path

The [`AccessPathKind` enum (lines 296-298)](#ch29-accesspathkind-296-309) distinguishes two ways to answer the film society's request:

1.  **`TableScan`** reads the pages of `movies` in order and tests the release year of each row. The projectionist can ask for one year or forty; we'll visit the same pages.
2.  **`IndexScan`** uses an index to find entries in the requested range. If we also need the movie titles and the index stores only years and row locations, we still have to fetch the records those entries point to.

For the second path we'd like to know two numbers: how many films qualify, and how many different pages hold them. A thousand films on ten consecutive pages make a rather different reading list from a thousand films on a thousand pages.

| Access Path | Description | Best For... |
| :--- | :--- | :--- |
| **Table Scan** | Reads every page in the table sequentially, checking each row against the query's predicates. | Queries that need to access a large fraction of the table's rows (e.g., `SELECT AVG(salary) FROM employees;`). Also the only option for queries on unindexed columns. |
| **Index Scan** | Uses an index to look up the location of rows with specific values, then retrieves only those rows. | Queries that are highly selective, meaning they retrieve a small fraction of the total rows (e.g., `SELECT * FROM orders WHERE order_id = 12345;`). |

The query optimizer's job is to analyze an incoming SQL query and decide which of these access paths (or a more complex combination of them for multi-table queries) will be the most efficient way to execute it. This decision is not a guess; it is a quantitative, evidence-based conclusion derived from a cost model.

### The Role of the Cost Model

How does the optimizer choose? It doesn't simply follow a rule like "always use an index if one is available." The most efficient path depends entirely on the query and the distribution of the data. An index is a powerful tool, but like any tool, it's only effective when used for the right job. Using an index to retrieve 50% of a table's rows can be much slower than just reading the whole table sequentially, as it can lead to a large number of random, uncoordinated disk reads.

The optimizer makes its decision by estimating the "cost" of executing the query using each available access path and then choosing the path with the lowest estimated cost. A **cost model** is a set of mathematical formulas and heuristics used to predict the resources a query will consume. While "cost" can encompass CPU time, memory usage, and network bandwidth, in most database systems, the dominant factor for large datasets is **I/O**—the number of pages that must be read from disk into memory. Disk access is thousands of times slower than memory access, so minimizing page I/O is the optimizer's primary objective.

Let's illustrate this with a simple quantitative example. Consider a table `Products` with the following characteristics:

-   Total rows: 2,000,000
-   Rows per page: 100
-   Total pages: 2,000,000 rows / 100 rows/page = 20,000 pages
-   An index exists on the `category` column.

Now, let's analyze two different queries.

**Query A: A highly selective query**

```sql
SELECT product_name, price
FROM Products
WHERE product_id = 84756;
```

This query looks for a single product by its unique ID.

-   **`TableScan` Cost:** To guarantee it finds the product, the optimizer must assume the worst case: it has to read the entire table. The cost is **20,000 page reads**.
-   **`IndexScan` Cost:** Assuming a standard B-Tree index on `product_id`, finding the entry for `84756` might take 3 page reads within the index structure itself. This lookup yields a pointer to the data page containing the actual product row. The system then reads that one data page. The total cost is roughly 3 + 1 = **4 page reads**.

For Query A, the choice is obvious. The `IndexScan` is vastly cheaper, and the optimizer will choose it.

**Query B: A non-selective query**

```sql
SELECT product_name, price
FROM Products
WHERE on_sale = TRUE;
```

Suppose that half of all products are on sale at any given time. This query will retrieve 1,000,000 rows.

-   **`TableScan` Cost:** The cost is the same as before. The system must read the entire table to check the `on_sale` flag for every row. The cost is **20,000 page reads**.
-   **`IndexScan` Cost:** Let's assume we have an index on the `on_sale` column. The optimizer would use the index to find the pointers for all 1,000,000 rows where `on_sale` is `TRUE`. In the worst-case scenario, these 1,000,000 rows are scattered randomly across the table's 20,000 data pages, with each row on a different page. This would require 1,000,000 separate page reads! Even in a more realistic scenario where multiple matching rows are on the same page, the number of I/Os would be very high. Because the index lookups lead to non-sequential page access, the total cost would almost certainly exceed the 20,000 sequential page reads of the `TableScan`.

For Query B, the `TableScan` is the more efficient access path, even if an index is available. The optimizer, using its cost model and statistics about the data (like the fact that 50% of products are on sale), would correctly reject the `IndexScan` and choose the full scan.

This cost-based decision is the foundation of modern query optimization. To make these estimations, the optimizer relies on statistical information about the data stored in the database catalog, such as the number of rows in a table, the number of pages it occupies, and the number of distinct values in a column.

The rest of this chapter will deconstruct this process. We will examine how the optimizer calculates the cost for table scans and index scans in detail, how it uses database statistics to inform those calculations, and how these simple building blocks combine to create efficient plans for even the most complex queries.

---

#### Check Your Understanding

1.  A `Users` table contains 5 million rows and has an index on the `last_login_date` column. A developer runs a query to find all users who have not logged in for over two years. This query is expected to return about 4 million rows. Should the optimizer choose a `TableScan` or an `IndexScan`? Explain your reasoning in terms of I/O cost.
2.  To accurately estimate the cost of an `IndexScan` for the query `SELECT * FROM Products WHERE category = 'Electronics'`, what single piece of statistical information about the `category` column would be most valuable to the query optimizer?

## Cost-Based Selection for a Single Table

Once a database system identifies the available ways to retrieve data for a query—the access paths—it faces a critical decision: which one to choose? A query optimizer's primary goal is to select the path that will execute the fastest, minimizing the use of precious resources like CPU time, disk I/O, and memory. Simply having an index on a column is not enough to guarantee it's the best choice for every query involving that column. An index is a tool, and like any tool, it is only effective when used for the right job.

Imagine a librarian tasked with finding all books published in the year 1922. The library has a comprehensive card catalog, indexed by publication year. Using the catalog (an index scan), the librarian can quickly find the cards for 1922, which in turn point to the exact shelf locations of a handful of books. This is far more efficient than walking down every single aisle and checking the publication date of every book in the library (a table scan).

Now, consider a different request: find all books published after 1980. This query would return tens of thousands of books. The librarian could use the card catalog, but they would spend an enormous amount of time pulling thousands of cards, and then running back and forth across the library to retrieve each book from its individual location. In this scenario, it would be much simpler and faster to just walk the aisles from the "1980" section to the present day, pulling every book along the way. The sequential pass is more efficient for retrieving a large fraction of the total collection.

Source excerpts:

#### `rangeTableScanCost, rangeIndexScanCost` in `97-buzzdb.cpp:5125-5133` <a id="ch29-rangetablescancost-rangeindexsca-5125-5133"></a>

Defines the simplified cost model. These functions estimate the cost of a table scan versus an index scan, forming the quantitative basis for the optimizer's decision.

```cpp {5126-5127,5131-5132}
5125	    static double rangeTableScanCost(const TableStats& table_stats) {
5126	        return static_cast<double>(table_stats.page_count) * 5.0 +
5127	               static_cast<double>(table_stats.row_count) * 0.02;
5128	    }
5129	
5130	    static double rangeIndexScanCost(double estimated_rows) {
5131	        return 25.0 +
5132	               std::max(0.0, estimated_rows) * 0.75;
5133	    }
```

#### `QueryOptimizer::chooseRangeAccessPath` in `97-buzzdb.cpp:5670-5696` <a id="ch29-queryoptimizer-chooserangeaccess-5670-5696"></a>

The heart of the cost-based selection logic. This function uses statistics to estimate selectivity, applies the cost model to both paths, and chooses the cheaper one.

```cpp {5676,5685,5692-5694}
5670	    AccessPathChoice chooseRangeAccessPath(const TableStats& table_stats,
5671	                                           size_t column_index,
5672	                                           int lower_bound,
5673	                                           int upper_bound,
5674	                                           const RangeIndexManager& range_index_manager) const {
5675	        const auto& column_stats = table_stats.columns.at(column_index);
5676	        double estimated_rows = estimateRangeFilterRows(
5677	            column_stats,
5678	            lower_bound,
5679	            upper_bound
5680	        );
5681	
5682	        AccessPathChoice choice;
5683	        choice.index_descriptor = {table_stats.table_id, column_index};
5684	        choice.estimated_rows = estimated_rows;
5685	        choice.table_scan_cost = rangeTableScanCost(table_stats);
5686	        choice.index_available =
5687	            range_index_manager.hasRangeIndex(choice.index_descriptor);
5688	        if (choice.index_available) {
5689	            choice.index_scan_cost = rangeIndexScanCost(estimated_rows);
5690	        }
5691	        choice.kind = choice.index_available &&
5692	                      choice.index_scan_cost < choice.table_scan_cost
5693	            ? AccessPathKind::IndexScan
5694	            : AccessPathKind::TableScan;
5695	        return choice;
5696	    }
```

#### `runImdbAccessPathSelection` in `97-buzzdb.cpp:7417-7491` <a id="ch29-runimdbaccesspathselection-7417-7491"></a>

For each range, BuzzDB makes a cost-based choice, then runs both scans so we can check that choice against the timings.

```cpp {7434,7448,7456,7458}
7417	    auto index_build = db.rangeIndexes().buildRangeIndex({
7418	        "title_production_year_idx",
7419	        imdb_range_table,
7420	        imdb_range_column
7421	    });
    ...
7431	    for (const auto& range_case : range_cases) {
7432	        auto query = imdbRangeQueryText(range_case);
7433	        auto query_components = db.parseSelectStatement(query);
7434	        auto choice = db.optimizer().chooseRangeAccessPath(
7435	            table_stats,
7436	            static_cast<size_t>(query_components.whereAttributeIndex),
7437	            query_components.lowerBound,
7438	            query_components.upperBound,
7439	            db.rangeIndexes()
7440	        );
7441	
7442	        db.clearBufferPool();
7443	        auto table_scan_result = db.queryProcessor().executeRangeCount(
7444	            imdb_range_table,
7445	            imdb_range_column,
7446	            query_components.lowerBound,
7447	            query_components.upperBound,
7448	            AccessPathKind::TableScan
7449	        );
7450	        db.clearBufferPool();
7451	        auto index_scan_result = db.queryProcessor().executeRangeCount(
7452	            imdb_range_table,
7453	            imdb_range_column,
7454	            query_components.lowerBound,
7455	            query_components.upperBound,
7456	            AccessPathKind::IndexScan
7457	        );
7458	        if (table_scan_result.qualifying_rows !=
7459	            index_scan_result.qualifying_rows) {
7460	            throw std::runtime_error("TableScan and IndexScan disagree.");
7461	        }
    ...
7489	        printAccessPathExecution(table_scan_result);
7490	        printAccessPathExecution(index_scan_result);
7491	    }
```

#### `RangeIndexManager` in `97-buzzdb.cpp:2907-2982` <a id="ch29-rangeindexmanager-2907-2982"></a>

Provides a concrete B+ Tree index implementation for range queries. This manager allows the system to build and use an index, making an 'IndexScan' a tangible option.

```cpp {2952,2980}
2907	class RangeIndexManager {
2908	private:
2909	    Catalog& catalog;
2910	    PageManager& page_manager;
2911	    std::map<IndexDescriptor, BPlusTreeIndex> range_indexes;
2912	
2913	public:
2914	    RangeIndexManager(Catalog& catalog, PageManager& page_manager)
2915	        : catalog(catalog), page_manager(page_manager) {}
    ...
2940	        for (PageID page_id = table_heap.firstPage();
2941	             page_id != INVALID_PAGE_ID;
2942	             page_id = table_heap.nextPage(page_id)) {
2943	            for (size_t slot = 0; slot < MAX_SLOTS; slot++) {
2944	                auto tuple = table_heap.getTuple(page_id, slot);
2945	                if (!tuple || *column_index >= tuple->fields.size()) {
2946	                    continue;
2947	                }
2948	                const auto& field = *tuple->fields[*column_index];
2949	                if (field.getType() != INT) {
2950	                    continue;
2951	                }
2952	                index.insert(field.asInt(), {metadata.table_id, page_id, slot});
2953	            }
2954	        }
    ...
2965	    bool hasRangeIndex(const IndexDescriptor& descriptor) const {
2966	        return range_indexes.find(descriptor) != range_indexes.end();
2967	    }
2968	
2969	    const BPlusTreeIndex& rangeIndex(const IndexDescriptor& descriptor) const {
2970	        auto it = range_indexes.find(descriptor);
2971	        if (it == range_indexes.end()) {
2972	            throw std::runtime_error("Range index is not built.");
2973	        }
2974	        return it->second;
2975	    }
2976	
2977	    IndexRangeLookupResult rangeLookup(const IndexDescriptor& descriptor,
2978	                                       int lower_bound,
2979	                                       int upper_bound) const {
2980	        return rangeIndex(descriptor).rangeLookup(lower_bound, upper_bound);
2981	    }
2982	};
```

This is the fundamental trade-off a query optimizer must evaluate. An index is brilliant for finding a few specific "needles" in a very large "haystack." A full table scan is often better for retrieving a large portion of the haystack itself. To make this decision intelligently, the optimizer cannot rely on fixed rules. Instead, it employs a **cost model**: a set of mathematical formulas that estimate the "work" required for each access path. By plugging in statistics about the data, the optimizer can calculate a numerical cost for each option and choose the one with the lowest score.

### The Baseline Cost: Full Table Scan

The simplest way to find all rows that match a query's `WHERE` clause is to read every single row in the table and check if it satisfies the condition. This brute-force approach is called a **full table scan**. Its defining characteristic is that its performance is independent of the query's filter; whether you are looking for one specific movie or half the movies in your database, a table scan does the same amount of work. It reads everything.

An optimizer needs a way to quantify this work. In BuzzDB, the cost of a table scan is estimated by the `rangeTableScanCost` function. This function models the cost as a combination of two primary factors: the cost of reading data from disk (I/O) and the cost of processing that data in memory (CPU) ([lines 5125-5127](#ch29-rangetablescancost-rangeindexsca-5125-5133)).

Let's dissect this formula. It takes one argument, `table_stats`, which contains pre-computed statistics about the table, including the total number of pages it occupies (`page_count`) and the total number of rows it contains (`row_count`).

1.  **I/O Cost**: `table_stats.page_count * 5.0`
    This term represents the cost of reading all the table's pages from storage. In a disk-based database, this is typically the most expensive part of the operation. The model assigns a cost of `5.0` units for every page that must be read. This cost factor accounts for the time it takes to seek to the correct location on disk and transfer the page's data into memory. Table scans benefit from sequential I/O—reading pages one after another is much faster than jumping to random locations on disk—and this simplified model captures the total volume of that I/O.

2.  **CPU Cost**: `table_stats.row_count * 0.02`
    This term represents the cost of processing each row once it's in memory. For every row in the table, the CPU must perform some work: deserializing the tuple from its on-disk format, evaluating the `WHERE` clause against its values, and if it matches, adding it to the result set. The model assigns a small cost of `0.02` units for each row.

The total cost is the sum of these two components. We can express this with a general equation:

`Cost(TableScan) = (NumPages * PageCostFactor) + (NumRows * RowCostFactor)`

In BuzzDB's model, `PageCostFactor` is `5.0` and `RowCostFactor` is `0.02`. It's important to recognize that these numbers are not seconds or milliseconds. They are abstract units of work. Their absolute values don't matter as much as their values relative to each other and to the cost factors in other access path models. Here, the model asserts that reading one page is 250 times more expensive than processing one row (`5.0 / 0.02 = 250`), reflecting the reality that I/O is far more costly than CPU operations in most database workloads.

For a table with 50,000 pages and 2.5 million rows, the table scan cost would be constant for any query against it:

`Cost(TableScan) = (50,000 * 5.0) + (2,500,000 * 0.02) = 250,000 + 50,000 = 300,000`

This score of 300,000 serves as the baseline. Any alternative access path must have an estimated cost lower than this to even be considered.

### The Alternative Cost: Index Scan

When a suitable index exists, the optimizer has a powerful alternative to the full table scan. An **index scan** uses the index structure—in BuzzDB, a B+ Tree—to directly locate only the rows that could possibly match the query's filter. This avoids reading the entire table, but it introduces its own set of costs.

The `rangeIndexScanCost` function in BuzzDB models this alternative. Unlike the table scan cost, which depends only on the fixed size of the table, the index scan cost is highly dependent on the query itself—specifically, on the number of rows the optimizer *estimates* will match the filter ([lines 5130-5132](#ch29-rangetablescancost-rangeindexsca-5125-5133)).

This formula also has two main components:

1.  **Index Traversal Cost**: `25.0`
    This is a fixed, one-time cost incurred for using the index at all. It represents the work of navigating the B+ Tree structure to find the starting point of the desired range. This typically involves reading a few pages from disk—the root page of the tree, and one or two intermediate nodes—to reach the correct leaf page. Even if the query ends up matching zero rows, the database must perform this initial traversal. BuzzDB's model assigns this a fixed cost of `25.0` units.

2.  **Tuple Fetch Cost**: `std::max(0.0, estimated_rows) * 0.75`
    This is the variable part of the cost, and it is the most critical. It is proportional to `estimated_rows`, the optimizer's best guess for how many rows will satisfy the `WHERE` clause. For each of these qualifying rows, the database performs two steps: it reads the row's location (its `TupleID`, which contains a `PageID` and a `SlotID`) from the index's leaf page, and then it uses that location to fetch the full tuple from the table's heap file.

Notice the cost factor here: `0.75`. This is significantly higher than the per-row CPU cost of `0.02` in the table scan model. Why? This factor implicitly models the cost of **random I/O**. The rows that match an index key are not necessarily stored next to each other in the table's data pages. One matching row might be on page 100, the next on page 5, and the one after that on page 45,000. Each jump to a new, non-cached page can incur a random disk seek, which is much slower than the sequential reads of a table scan. The `0.75` cost per tuple captures the high price of this "pointer chasing" from the index to the table data.

The general equation for the index scan cost is:

`Cost(IndexScan) = IndexTraversalCost + (EstimatedRows * TupleFetchCost)`

Using BuzzDB's factors, this becomes `Cost(IndexScan) = 25.0 + (EstimatedRows * 0.75)`. This formula elegantly captures the core trade-off. The index scan avoids the massive I/O cost of reading every page, but it pays a higher price for each individual row it has to retrieve.

### The Deciding Factor: Selectivity

Comparing the two cost models reveals the pivotal role of `estimated_rows`. The table scan cost is fixed for a given table, while the index scan cost varies linearly with the number of rows it expects to fetch. The decision of which path is cheaper hinges entirely on getting an accurate estimate for this number.

This brings us to the concept of **selectivity**. The selectivity of a filter predicate is the fraction of rows in a table that it is expected to match. It is a value between 0 and 1.

`Selectivity = (Number of qualifying rows) / (Total number of rows)`

A filter like `WHERE movie_id = 12345` on a primary key is highly selective; it will match exactly one row, so its selectivity is `1 / TotalRows`, a number very close to 0. A filter like `WHERE production_year > 1980` might match 40% of the movies in the database; its selectivity is 0.4, which is considered low selectivity (a less-selective filter matches more rows).

The number of estimated rows is simply the selectivity multiplied by the total number of rows in the table:

`EstimatedRows = Selectivity * TotalRows`

The optimizer's entire challenge boils down to estimating a query's selectivity. If it can do this well, it can predict which access path will be cheaper. Let's return to our example table with 2.5 million rows and a table scan cost of 300,000.

*   **Scenario 1: High-Selectivity Query**
    Suppose we run a query `WHERE production_year = 1922`. The optimizer, perhaps by consulting a histogram of production years, estimates that only 100 movies were made in that year.
    -   `EstimatedRows` = 100
    -   `Cost(IndexScan)` = 25.0 + (100 * 0.75) = 25.0 + 75.0 = 100.0
    -   `Cost(TableScan)` = 300,000

    The choice is obvious. The index scan's estimated cost of 100 is vastly lower than the table scan's 300,000. The optimizer will choose the index scan.

*   **Scenario 2: Low-Selectivity Query**
    Now, consider the query `WHERE production_year > 1980`. The optimizer estimates this will match 1,000,000 rows.
    -   `EstimatedRows` = 1,000,000
    -   `Cost(IndexScan)` = 25.0 + (1,000,000 * 0.75) = 25.0 + 750,000 = 750,025
    -   `Cost(TableScan)` = 300,000

    Here, the situation is reversed. The high cost of fetching a million individual tuples via the index makes the index scan more than twice as expensive as simply reading the entire table sequentially. The optimizer will correctly choose the table scan.

There is a "tipping point" where the costs are equal. We can calculate it:
`300,000 = 25.0 + (EstimatedRows * 0.75)`
`299,975 = EstimatedRows * 0.75`
`EstimatedRows ≈ 399,967`

For this table, if a query is expected to return fewer than about 400,000 rows, the index scan is the predicted winner. If it's expected to return more, the table scan is cheaper. This is the quantitative heart of cost-based optimization.

### Putting It All Together: `chooseRangeAccessPath`

The concepts of cost models and selectivity come together in the BuzzDB optimizer's [`chooseRangeAccessPath` (lines 5670-5695)](#ch29-queryoptimizer-chooserangeaccess-5670-5696) method. This function orchestrates the entire decision-making process for a simple range query on a single table.

The logic follows our discussion precisely:

1.  **Estimate Cardinality**: The first action is a call to `estimateRangeFilterRows`. This function is the optimizer's "crystal ball." It takes the statistics for the relevant column (which include a data summary like a histogram) and the query's range (`lower_bound`, `upper_bound`) and returns its best guess for the number of matching rows, `estimated_rows`. This is the most important input to the entire process.

2.  **Calculate Costs**: The function then invokes the two cost models we analyzed. It calculates `table_scan_cost` using the overall table statistics. Crucially, before calculating the `index_scan_cost`, it checks if a suitable index actually exists using `range_index_manager.hasRangeIndex`. An optimizer cannot choose a path that isn't available. If an index exists, it calculates `index_scan_cost` using the `estimated_rows` from the previous step.

3.  **Choose the Winner**: The final decision is made in a single, clear expression. The chosen path (`choice.kind`) will be `AccessPathKind::IndexScan` if and only if two conditions are met: an index is available, AND its estimated cost is strictly less than the table scan's cost. In all other cases—if no index exists, or if the index is predicted to be more expensive—the optimizer defaults to the safe, reliable `AccessPathKind::TableScan`.

This function is a microcosm of how all query optimizers work. It gathers evidence (statistics), uses models to make predictions (cost formulas), and makes a rational, cost-based decision to produce what it believes is the most efficient plan.

### Putting the Prediction to the Test

A model is only useful if its predictions align with reality. Does choosing the access path with the lower estimated cost actually lead to faster query execution? The `runImdbAccessPathSelection` demonstration in BuzzDB puts the theory to the test with a real dataset of movie titles and their production years.

The experiment sets up two distinct scenarios to probe the optimizer's decision-making at both ends of the selectivity spectrum. An index is built on the `production_year` column of the `title` table.

1.  **Early films:** `production_year > 1889` and `production_year < 1940`. For integer years, that's 1890 through 1939.
2.  **Recent films:** `production_year > 1980` and `production_year < 2014`. That's 1981 through 2013.

For each scenario, the demonstration first asks the optimizer to choose an access path and records its estimated costs. Then, it bypasses the optimizer and *forces* the execution of the query using both a table scan and an index scan, measuring the actual wall-clock time for each. This allows for a direct comparison between the model's prediction and the real-world performance.

Notice anything odd? The first interval covers *more* years. If the early years contain fewer titles, a wider interval can still give us the more selective query. That's a good reason to keep a histogram instead of a calendar.

Let's work through an example with round numbers. These are hypothetical cost estimates, not the output of a timed run.

| Years included | Estimated rows | Table scan cost | Index scan cost | Cheaper path |
| :--- | ---: | ---: | ---: | :--- |
| 1890 through 1939 | 10,000 | 300,000 | 7,500 | Index scan |
| 1981 through 2013 | 1,000,000 | 300,000 | 750,000 | Table scan |

For the early films, even a fairly expensive trip to fetch each matching row looks attractive. For the recent films, we expect a hundred times as many trips. At some point it's cheaper just to walk the shelves.

How would we tell whether the optimizer got it right? In v097, BuzzDB clears its buffer pool before each scan and checks that both paths count the same rows. Compare the histogram estimate with that count first. Then compare the predicted winner with the elapsed times. Clearing the buffer pool doesn't clear the operating system's file cache, so a single race isn't the last word on performance.

Those two comparisons answer different questions. A bad row estimate can steer a perfectly sensible cost formula in the wrong direction. If the estimate is close and the slower path still wins on paper, it's time to take a closer look at the price we've put on a page fetch.

---

#### Check Your Understanding

1.  A table `products` has 20,000 pages and 4,000,000 rows. An index exists on the `category_id` column. Using BuzzDB's cost model, what is the estimated cost of a full table scan on `products`?

2.  You run a query `WHERE category_id = 10`. The optimizer uses a histogram to estimate that this query will return 500 rows. What is the estimated cost of an index scan for this query? Based on these two costs, which access path will BuzzDB choose?

3.  The cost factor for fetching a tuple in an index scan (`0.75`) is much higher than the cost factor for processing a row in a table scan (`0.02`). In terms of hardware performance, what physical reality does this large difference in cost factors represent?

4.  Imagine the statistics for the `products` table are stale. A new marketing campaign has caused `category_id = 10` to become extremely popular, and it now contains 1,500,000 rows, but the optimizer's statistics still say it only has 500. What access path will the optimizer choose, and what will the performance consequences be?

## Access Paths in Join Processing

Our exploration of access paths has so far focused on retrieving data from a single table. We've seen how an index can dramatically speed up queries that filter rows, transforming a full table scan into a surgical lookup. But most interesting database queries don't operate on a single table; they combine information from multiple tables through joins. A crucial question for any query optimizer is how access paths, particularly indexes, can be leveraged to make these multi-table operations more efficient.

Consider a common business query: retrieving the recent orders for customers in a specific city. This requires joining a `Customers` table with an `Orders` table. A straightforward, almost brute-force, way to implement this join is the simple Nested-Loop Join algorithm. This algorithm picks one table as the "outer" relation and the other as the "inner" relation. It then iterates through every single row of the outer table. For each of those rows, it performs a complete scan of the entire inner table, looking for rows that match the join condition.

Imagine our `Customers` table has 50,000 entries and the `Orders` table contains 2 million entries. If we choose `Customers` as the outer table, the system will read all 2 million `Orders` rows, not just once, but 50,000 times—once for each customer. This results in 100 billion row comparisons. Even if we first apply a filter, say, to find the 200 customers located in Boston, the inner `Orders` table must still be scanned 200 times from beginning to end. This quadratic complexity (`|Outer| * |Inner|`) is a performance disaster waiting to happen. It's the database equivalent of finding a book in a library by taking every single book from the first shelf and, for each one, comparing its title against every single book on every other shelf. There must be a better way.

Source excerpts:

#### `IndexNestedLoopJoinOperator` in `99-buzzdb.cpp:3299-3343` <a id="ch29-indexnestedloopjoinoperator-3299-3343"></a>

Implements the Index Nested-Loop Join physical operator. Unlike a simple nested-loop join, this operator relies on an index to efficiently probe the inner table, making it a new, powerful option for the optimizer.

```cpp {3305,3314-3316,3325-3327,3337}
3299	    bool next() override {
3300	        current_output.clear();
3301	        has_next = false;
3302	
3303	        while (true) {
3304	            if (!has_outer_tuple) {
3305	                if (!outer.next()) {
3306	                    return false;
3307	                }
3308	                current_outer_tuple = outer.getOutput();
3309	                if (outer_attr_index >= current_outer_tuple.size()) {
3310	                    throw std::runtime_error(
3311	                        "Index nested-loop outer attribute index out of range."
3312	                    );
3313	                }
3314	                matching_records = index.lookup(
3315	                    *current_outer_tuple[outer_attr_index]
3316	                );
3317	                matching_record_index = 0;
3318	                has_outer_tuple = true;
3319	            }
3320	
3321	            while (matching_records &&
3322	                   matching_record_index < matching_records->size()) {
3323	                const auto& record_id =
3324	                    (*matching_records)[matching_record_index++];
3325	                auto inner_tuple = inner_heap.getTuple(
3326	                    record_id.page_id,
3327	                    record_id.slot_id
3328	                );
3329	                if (!inner_tuple) {
3330	                    continue;
3331	                }
3332	                if (inner_attr_index >= inner_tuple->fields.size()) {
3333	                    throw std::runtime_error(
3334	                        "Index nested-loop inner attribute index out of range."
3335	                    );
3336	                }
3337	                if (!(*current_outer_tuple[outer_attr_index] ==
3338	                      *inner_tuple->fields[inner_attr_index])) {
3339	                    continue;
3340	                }
3341	                if (inner_predicate &&
3342	                    !inner_predicate->check(inner_tuple->fields)) {
3343	                    continue;
```

#### `indexNestedLoopJoinCost` in `99-buzzdb.cpp:5203-5210` <a id="ch29-indexnestedloopjoincost-5203-5210"></a>

The cost function for the Index Nested-Loop Join. It models the cost as the sum of scanning the outer table and performing many fast index probes on the inner table.

```cpp {5207-5208}
5203	    static double indexNestedLoopJoinCost(double outer_total_cost,
5204	                                          double outer_rows,
5205	                                          double output_rows) {
5206	        return outer_total_cost +
5207	               tupleIndexProbeCost(outer_rows) +
5208	               tupleFetchByRecordIdCost(output_rows) +
5209	               tupleMaterializationCost(output_rows);
5210	    }
```

The inefficiency stems from the repeated, uninformed scanning of the inner table. For each customer from the outer loop, we are searching for orders with a *specific* `customer_id`. This is precisely the kind of targeted lookup that indexes are designed to accelerate. If we had an index on the `customer_id` column of the `Orders` table, we could avoid the full scan entirely. Instead of rummaging through all 2 million orders, we could use the index to jump directly to the few orders placed by that specific customer. This insight gives rise to a new, more intelligent physical join operator: the Index Nested-Loop Join.

### A New Physical Operator: `IndexNestedLoopJoinOperator`

The Index Nested-Loop Join (INLJ) is a powerful alternative to the simple nested-loop join. It enhances the nested-loop pattern by replacing the costly full scan of the inner table with a highly efficient index probe. This is only possible, of course, if a suitable index exists on the inner table's join attribute.

The logic is elegant and intuitive. The operator still iterates through each row of the outer relation. But for each outer row, it extracts the value of the join key (e.g., `c.customer_id`) and uses it to perform a lookup in the index built on the inner table's corresponding join key (e.g., `o.customer_id`). The index quickly returns a list of pointers—Record IDs—to the exact locations of all matching rows in the inner table's heap file. The operator then fetches only these specific rows and produces the joined result. The full scan is gone, replaced by a series of fast, targeted lookups.

The difference in data flow between a simple Nested-Loop Join and an Index Nested-Loop Join is fundamental, as illustrated below. The simple join repeatedly scans the entire inner table, a costly and repetitive operation. The index-based join transforms this into a two-step process: a fast probe into a much smaller index structure, followed by direct fetches of only the necessary data rows.

```
      Simple Nested-Loop Join (NLJ)

      +-----------------+
      | Outer Relation  |
      | (e.g. Customers)|
      +-------+---------+
              |
              | For each outer tuple
              v
      +-------+---------+      +-----------------+
      |  Join Logic     +----->| Inner Relation  |
      | (c.id == o.id)  |      | (e.g. Orders)   |
      +-------+---------+      |   (Full Scan)   |
              |                +-----------------+
              |
              v
      +-----------------+
      |  Result Tuples  |
      +-----------------+

      Index Nested-Loop Join (INLJ)

      +-----------------+
      | Outer Relation  |
      | (e.g. Customers)|
      +-------+---------+
              |
              | For each outer tuple
              v
      +-------+---------+      +-----------------+
      |  Join Logic     +----->| Index on Inner  |
      | (Probe with c.id)|     | (on Orders.id)  |
      +-------+---------+      +--------+--------+
              |                         |
              |                         | RecordIDs
              |                         v
              |                +-----------------+
              |                | Inner Relation  |
              +--------------->| (e.g. Orders)   |
                               | (Tuple Fetch)   |
                               +-----------------+
              |
              v
      +-----------------+
      |  Result Tuples  |
      +-----------------+
```

In BuzzDB, this powerful strategy is implemented by the `IndexNestedLoopJoinOperator`. Like other operators, it follows the iterator model with `open()`, `next()`, and `close()` methods. The core of its execution logic resides within the `next()` method, which is responsible for producing one joined tuple each time it is called.

Let's trace the execution flow within `next()` to understand how it works. The operator maintains state to keep track of its position, such as the current tuple from the outer relation (`current_outer_tuple`) and the list of matching records from the inner relation (`matching_records`).

The process begins by securing a tuple from the outer data stream (see [`IndexNestedLoopJoinOperator`, lines 3304-3308](#ch29-indexnestedloopjoinoperator-3299-3343)).

If the operator doesn't have an outer tuple to work with (i.e., `!has_outer_tuple`), it calls `next()` on its child `outer` operator. If the outer operator has no more tuples, the join is complete, and the method returns `false`. Otherwise, it retrieves the next outer tuple and stores it.

The next step is the defining action of the INLJ: the index probe. The operator takes the join key value from the [`current_outer_tuple` (lines 3314-3318)](#ch29-indexnestedloopjoinoperator-3299-3343) and uses it to query the index on the inner table.

The `index.lookup()` call is the heart of the operation. It returns a pointer to a vector of `RecordId`s for all inner tuples that match the join key. The operator then resets its position (`matching_record_index`) within this list and sets the `has_outer_tuple` flag to `true`, indicating it is now processing matches for this specific outer tuple.

With a list of matching `RecordId`s in hand, the operator enters an inner loop to process them one by one (see [`IndexNestedLoopJoinOperator`, lines 3321-3328](#ch29-indexnestedloopjoinoperator-3299-3343)).

For each `RecordId` in the `matching_records` list, the operator must retrieve the full tuple from the inner table's storage, the `inner_heap`. The `getTuple()` call performs this fetch. This is a critical detail: the index itself usually only stores the key and a pointer (the `RecordId`); it does not store the entire tuple. Accessing the other columns of the inner tuple requires this secondary fetch from the main table data.

Once both the outer and inner tuples are in memory, the operator constructs the final joined output tuple and returns `true`, signaling that a new result is ready.

```cpp {3346-3347,3357-3358}
3346	                if (inner_output_first) {
3347	                    current_output = cloneFields(inner_tuple->fields);
3348	                    for (const auto& field : current_outer_tuple) {
3349	                        current_output.push_back(field->clone());
3350	                    }
3351	                } else {
3352	                    current_output = cloneFields(current_outer_tuple);
3353	                    for (const auto& field : inner_tuple->fields) {
3354	                        current_output.push_back(field->clone());
3355	                    }
3356	                }
3357	                has_next = true;
3358	                return true;
```

When the inner loop has exhausted all the `RecordId`s for the current outer tuple, the state is reset (`has_outer_tuple = false`), and the main loop repeats, fetching the next outer tuple and beginning the process anew. This continues until the outer relation is exhausted, at which point the join is complete.

### Costing the Index Nested-Loop Join

The existence of the `IndexNestedLoopJoinOperator` gives the query optimizer a new and potentially much faster way to execute a join. However, an optimizer cannot simply assume that an index-based join is always superior. It must make a quantitative, cost-based decision. To do this, it needs a model that can estimate the total work required to execute an INLJ plan.

The cost of an INLJ is not a single number but a sum of the costs of its constituent operations. We must account for the work to get the outer tuples, the work to probe the index for each of them, the work to fetch the matching inner tuples from the table heap, and finally, the work to construct the output tuples.

BuzzDB's optimizer captures this logic in the [`indexNestedLoopJoinCost` (lines 5203-5210)](#ch29-indexnestedloopjoincost-5203-5210) function. While the implementation is a single line of code, it encapsulates the entire performance model of the operator.

Let's break down this calculation into a more general formula and analyze each component:

**Cost(INLJ) = Cost(Outer) + Cost(Probes) + Cost(Fetches) + Cost(Materialization)**

1.  **Cost(Outer)**: Represented by `outer_total_cost`, this is the estimated cost of the entire plan that produces the outer relation. The outer side of a join is not always a simple table scan; it could be the result of another join, a complex filter, or an aggregation. The optimizer's cost model is recursive: the cost of the INLJ plan includes the full cost of its input plan.

2.  **Cost(Probes)**: For every single row that emerges from the outer plan, the INLJ operator must perform one lookup on the inner table's index. The total cost of these probes is therefore the number of outer rows multiplied by the average cost of a single probe. In the code, `tupleIndexProbeCost(outer_rows)` calculates this total. If we assume `outer_rows` is the estimated cardinality of the outer relation, this term is equivalent to `|Outer| * Cost(One Index Probe)`. The cost of a single probe is typically very low—for a hash index it's nearly constant, and for a B-Tree it's logarithmic with respect to the size of the inner table.

3.  **Cost(Fetches)**: The index probes yield `RecordId`s, not full tuples. For every matching inner tuple we find, we must perform an additional I/O operation to fetch it from the table heap. The total number of tuples we need to fetch is equal to the estimated number of rows in the final join result. This is represented by `tupleFetchByRecordIdCost(output_rows)`, which is equivalent to `|Result| * Cost(One Tuple Fetch)`. Fetching a tuple by its `RecordId` is generally efficient, often requiring just one page read if the page is not already in the buffer pool.

4.  **Cost(Materialization)**: This is the CPU cost associated with constructing the joined tuples by copying fields from the outer and inner tuples. This cost is directly proportional to the number of rows in the final result, modeled by `tupleMaterializationCost(output_rows)`.

To see the power of this cost-based analysis, let's return to our `Customers` and `Orders` example and compare the estimated cost of an INLJ with that of a simple Nested-Loop Join (NLJ).

**Scenario:**
-   **Query:** `SELECT ... FROM Customers c JOIN Orders o ON c.customer_id = o.customer_id WHERE c.city = 'Boston';`
-   **Customers Table:** 50,000 rows total.
-   **Orders Table:** 2,000,000 rows total, with a hash index on `customer_id`.
-   **Statistics:** The optimizer estimates that 200 customers are in Boston. It also knows that, on average, each customer has 15 orders.

**Cost Assumptions (in arbitrary units):**
-   Cost of one page I/O: 10 units
-   Cost of one CPU operation (e.g., comparison, hashing): 0.1 units
-   Tuples per page: 20

**Cost Analysis:**

| Cost Component | Simple Nested-Loop Join (NLJ) | Index Nested-Loop Join (INLJ) | Explanation |
| :--- | :--- | :--- | :--- |
| **Outer Plan** | | | Plan: Scan `Customers` and apply filter `city = 'Boston'`. |
| Outer Cardinality (`|Outer|`) | 200 | 200 | Estimated rows matching the filter. |
| Outer Cost (`Cost(Outer)`) | 25,000 | 25,000 | Cost to scan 50,000 customers (2,500 pages * 10 units/page). |
| **Inner Access** | | | The core difference between the two plans. |
| Inner Access per Outer Row | Scan all 2M `Orders` | Probe index on `o.customer_id` | NLJ re-scans; INLJ probes. |
| Cost of Inner Access | 200 * (100,000 * 10) = **200,000,000** | 200 * (1.2) = **240** | NLJ: 200 scans * (100k pages * 10 units/page). INLJ: 200 probes * (e.g., 1.2 units/probe for hash lookup). |
| **Tuple Fetches** | (Included in scan) | | INLJ has a separate fetch cost. |
| Result Cardinality (`|Result|`) | 3,000 | 3,000 | 200 customers * 15 orders/customer. |
| Fetch Cost | 0 | 3,000 * (10) = **30,000** | INLJ fetches 3,000 tuples. Assuming one page I/O per fetch in the worst case. |
| **Total Estimated Cost** | **~200,025,000** | **55,240** | Sum of Outer Cost, Inner Access Cost, and Fetch Cost. |

The difference is staggering. The INLJ plan is estimated to be over 3,600 times cheaper than the naive NLJ plan. The NLJ's cost is dominated by the repeated full scans of the inner table. The INLJ's cost is dominated by the initial scan of the outer table and the random I/Os to fetch the inner tuples, but it is orders of magnitude lower overall. This quantitative comparison demonstrates why cost-based optimization is essential. Without it, the system would have no rational basis for choosing the vastly superior plan.

### Expanding the Optimizer's Toolbox

The introduction of the `IndexNestedLoopJoinOperator` does more than just provide a substitute for the simple nested-loop join; it fundamentally expands the set of strategies available to the query optimizer. For any given join, the optimizer can now consider a richer palette of physical algorithms, each with its own performance characteristics, strengths, and weaknesses.

When faced with a join, a modern optimizer like BuzzDB's will typically evaluate the costs of several candidate plans:

1.  **Nested-Loop Join (NLJ)**: While often inefficient, it can be the best choice if the outer relation is extremely small (e.g., contains only one or two rows), as it avoids the overhead of building data structures like hash tables.
2.  **Hash Join**: This is often the workhorse for large equi-joins. It reads the entire (smaller) outer relation and builds an in-memory hash table on the join key. It then streams the inner relation, probing the hash table for each row to find matches. Its cost is roughly linear in the size of the two tables (`Cost(R) + Cost(S)`), making it excellent for bulk processing. However, it requires sufficient memory to hold the hash table.
3.  **Index Nested-Loop Join (INLJ)**: As we've seen, this operator excels when there is a selective index on the inner table's join key. It avoids scanning the inner table, making it ideal for "lookup" style joins where a smaller outer table is used to retrieve specific, indexed records from a much larger inner table.

The optimizer's decision is a trade-off. The existence of an index on the join key does not automatically make INLJ the winner. If the outer relation is very large, the cumulative cost of performing millions of individual index probes (`|Outer| * Cost(Probe)`) can exceed the cost of a single, efficient pass over both tables performed by a Hash Join.

Furthermore, the selectivity of the index is critical. If the join key in the inner table is not very unique (e.g., a `status` column where millions of orders have the status 'SHIPPED'), an index probe will return a huge list of `RecordId`s. Fetching these millions of tuples one by one can lead to a large number of random disk I/Os, which can be much slower than the sequential I/O patterns of a Hash Join or Sort-Merge Join.

Ultimately, the optimizer's role is to be the arbiter. It uses its cost models, fed by statistics about the data, to predict the performance of each valid plan. It will calculate `hashJoinCost`, `indexNestedLoopJoinCost`, and others, and select the physical plan with the lowest estimated cost. By adding INLJ to its repertoire, the system gains the intelligence to exploit indexes not just for simple filters, but for one of the most common and critical operations in a relational database: the join. This ability to choose the right tool for the job is a hallmark of a sophisticated query processing engine.

---

#### Check Your Understanding

1.  **Scenario Analysis:** Consider a join between a `Products` table (1,000 rows) and a `Sales` table (50 million rows) on `Products.id = Sales.product_id`. An index exists on `Sales.product_id`. Under what conditions might a Hash Join still be a better choice than an Index Nested-Loop Join?
2.  **Cost Calculation:** Suppose you are joining a `Departments` table (50 rows) with an `Employees` table (20,000 rows) on `dept_id`. The optimizer is considering an INLJ with `Departments` as the outer table. You are given the following cost estimates:
    -   `outer_total_cost` (to scan `Departments`): 100 units.
    -   `tupleIndexProbeCost(num_probes)`: `num_probes * 2` units.
    -   `tupleFetchByRecordIdCost(num_fetches)`: `num_fetches * 5` units.
    -   `tupleMaterializationCost(num_rows)`: `num_rows * 0.1` units.
    -   The estimated total number of employees across all departments (the join result size) is 20,000.

    Calculate the total estimated cost for this INLJ plan using the BuzzDB cost formula.
3.  **Design Choice:** In the `IndexNestedLoopJoinOperator` implementation, the `next()` method first checks for an outer tuple, then probes the index, and then iterates through the matching inner records. Why is it designed this way? What would be the problem with a design that tried to find all possible join pairs in a single call instead of iterating one result tuple at a time?

## Integrating Access Path Selection into the Join Optimizer

Our exploration of access paths has so far focused on retrieving data from a single table. We've seen how an index can dramatically speed up queries that filter rows, transforming a full table scan into a surgical lookup. But most interesting database queries don't operate on a single table; they combine information from multiple tables through joins. The true power of a database optimizer lies in its ability to synthesize these two concepts: choosing an efficient join order *and* leveraging available indexes within that join plan.

Imagine a query joining a small `orders` table with 1,000 fresh orders against a massive, historical `lineitems` table containing billions of rows. A naive plan might be to build a hash table on the join key from the smaller `orders` table and then stream all billion `lineitems` past it. This is a standard Hash Join, and it's often a good choice. But what if there's an index on the `lineitems` table's join key? A different, potentially much faster, strategy emerges. We could iterate through our 1,000 orders and, for each one, use the index to directly look up the matching `lineitems`. Instead of scanning a billion rows, we would perform 1,000 fast, targeted index probes.

This second strategy is called an Index Nested-Loop Join (INLJ). It is not a new logical operator; it's a *physical implementation* of the join operator. The decision to use it is not trivial. It depends on the existence of a suitable index, the size of the outer table (the one we iterate over), and the cost of an index probe versus the cost of a full scan. A query optimizer cannot simply decide on a join order (e.g., `orders ⋈ lineitems`) in isolation. It must simultaneously consider the physical algorithm used to execute that join. This section delves into how the BuzzDB query optimizer integrates this complex decision-making directly into its dynamic programming algorithm for join enumeration, producing a complete physical plan that seamlessly combines join ordering with intelligent access path selection.

Source excerpts:

#### `considerIndexJoin` in `99-buzzdb.cpp:5627-5667` <a id="ch29-considerindexjoin-5627-5667"></a>

This lambda function within the join cost estimation logic explicitly checks if an Index Nested-Loop Join is possible and cheaper than a Hash Join or Nested-Loop Join, adding it to the set of considered physical plans.

```cpp {5635,5643,5648-5652}
5627	        auto considerIndexJoin =
5628	                [&](const PhysicalPlanNode* indexed_plan,
5629	                    const ColumnRef& indexed_column,
5630	                    double outer_rows,
5631	                    double outer_cost) {
5632	            if (!components || !indexed_plan || !indexed_plan->isTableScan()) {
5633	                return;
5634	            }
5635	            if (!indexDescriptorForColumn(
5636	                    *components,
5637	                    indexed_column,
5638	                    index_manager
5639	                )) {
5640	                return;
5641	            }
5642	
5643	            double index_cost = indexNestedLoopJoinCost(
5644	                outer_cost,
5645	                outer_rows,
5646	                output_rows
5647	            );
5648	            if (index_cost < chosen_cost) {
5649	                chosen_join_kind = PhysicalJoinKind::IndexNestedLoopJoin;
5650	                chosen_cost = index_cost;
5651	                has_index_lookup = true;
5652	                index_lookup_column = indexed_column;
5653	            }
5654	        };
5655	
5656	        considerIndexJoin(
5657	            right_plan,
5658	            columns.second,
5659	            left_relation.rows,
5660	            left_cost
5661	        );
5662	        considerIndexJoin(
5663	            left_plan,
5664	            columns.first,
5665	            right_relation.rows,
5666	            right_cost
5667	        );
```

#### `PhysicalPlanNode` in `99-buzzdb.cpp:4369-4388` <a id="ch29-physicalplannode-4369-4388"></a>

Represents a node in the physical query plan tree. Its `op` field now includes `IndexNestedLoopJoin`, showing that the optimizer's output is a tree of concrete physical operators, not just logical ones.

```cpp {4377-4379}
4369	struct PhysicalPlanNode {
4370	    PhysicalOpKind op = PhysicalOpKind::TableScan;
4371	    TableRefId table_ref_id = INVALID_TABLE_REF_ID;
4372	    std::shared_ptr<PhysicalPlanNode> left;
4373	    std::shared_ptr<PhysicalPlanNode> right;
4374	    JoinClause join;
4375	    std::set<TableRefId> table_refs;
4376	    RelationStats relation;
4377	    bool has_index_lookup = false;
4378	    ColumnRef index_lookup_column;
4379	    double cost = 0.0;
4380	
4381	    bool isTableScan() const {
4382	        return op == PhysicalOpKind::TableScan;
4383	    }
4384	
4385	    PhysicalJoinKind joinKind() const {
4386	        return joinKindFromPhysicalOp(op);
4387	    }
4388	};
```

#### `QueryProcessor::explain` in `99-buzzdb.cpp:6886-6902` <a id="ch29-queryprocessor-explain-6886-6902"></a>

The `EXPLAIN` command implementation, which invokes the bushy join optimizer and then prints the resulting physical plan tree, making the optimizer's final decision visible to the user.

```cpp {6892,6897}
6886	    void explain(const QueryComponents& components) {
6887	        if (!components.isJoinQuery()) {
6888	            throw std::runtime_error("EXPLAIN currently supports join queries.");
6889	        }
6890	
6891	        auto stats = query_optimizer.analyzeQueryTables(components);
6892	        auto search = query_optimizer.chooseBushyJoinOrder(
6893	            components,
6894	            stats,
6895	            &transactional_storage_manager.index_manager
6896	        );
6897	        query_optimizer.printPhysicalPlanTree(
6898	            "EXPLAIN physical plan",
6899	            search.components,
6900	            search.plan_root
6901	        );
6902	    }
```

### A More Sophisticated Cost Estimation

At the heart of any modern query optimizer is a cost model. As the optimizer explores the vast search space of possible query plans, it assigns a numerical cost to each one, representing the estimated resources required to execute it. The dynamic programming algorithm we've studied builds optimal plans for progressively larger sets of tables. When considering a new join—for instance, joining the result of `{A ⋈ B}` with table `{C}`—the optimizer must estimate the cost of this new, larger plan.

In a simpler system, this estimation might only consider one or two join algorithms. For example, it might calculate the cost of `({A ⋈ B}) ⋈ {C}` using a Hash Join and a standard Nested-Loop Join, and then simply choose the cheaper of the two. The final plan would be a tree of tables, but the choice of *how* to join them would be implicit or deferred.

BuzzDB's optimizer is more sophisticated. It understands that the choice of physical join algorithm is a primary factor in the cost of a plan. As it builds up solutions, it explicitly considers a menu of physical operators for each join, including the Index Nested-Loop Join. The decision is made right then and there, based on the properties of the sub-plans being joined and the availability of indexes.

This logic is encapsulated within the optimizer's core dynamic programming step. Let's examine how BuzzDB considers using an index during the costing of a potential join between two sub-plans, `left_plan` and `right_plan`. The key is a helper function, [`considerIndexJoin` (lines 5627-5654)](#ch29-considerindexjoin-5627-5667), which is invoked to check if an INLJ is a viable and efficient option.

This code block is a concise summary of the optimizer's reasoning. Let's break it down:

1.  **Check for Viability**: The first `if` statement on line 5632 imposes a crucial limitation in BuzzDB's current implementation: `if (!indexed_plan->isTableScan())`. This means the optimizer will only consider an INLJ if the inner relation (the one being probed via the index) is a base table, not the result of a previous join or other complex operation. While more advanced systems might be able to use an index on an intermediate result, this simplification is common and keeps the search space manageable.

2.  **Check for an Index**: The second `if` statement on line 5635 is the most direct check. It calls `indexDescriptorForColumn` to query the system's `IndexManager`. Does an index actually exist on the join column of the potential inner table? If not, an INLJ is impossible, and the function returns immediately.

3.  **Calculate the Cost**: If an index exists, the optimizer proceeds to line 5643 and calculates the cost using `indexNestedLoopJoinCost`. The cost of an INLJ is fundamentally different from that of a Hash Join. A simplified version of the cost formula is:

    *Cost<sub>INLJ</sub> = Cost<sub>Outer</sub> + (|Outer| × Cost<sub>IndexProbe</sub>)*

    Here, *Cost<sub>Outer</sub>* is the cost of acquiring the rows from the outer relation (which could be a table scan or a more complex sub-plan). *|Outer|* is the number of rows produced by the outer plan. For each of these outer rows, the database must perform one lookup on the inner table's index, which has an associated cost, *Cost<sub>IndexProbe</sub>*. In BuzzDB, this probe cost is a small, constant value for the `HashIndex`. The `indexNestedLoopJoinCost` function formalizes this calculation based on the optimizer's internal cost parameters.

4.  **Compare and Choose**: Finally, on line 5648, the calculated `index_cost` is compared against `chosen_cost`, which holds the cost of the best physical plan found so far for this join (which might be a Hash Join). If the INLJ is cheaper, the optimizer updates its choice. It records `PhysicalJoinKind::IndexNestedLoopJoin` as the new best algorithm and updates `chosen_cost` to this new, lower value.

The optimizer doesn't just try one configuration. It is symmetric in its evaluation. After checking if the right plan can serve as the indexed inner table, it checks the reverse (see [`considerIndexJoin`, lines 5656-5667](#ch29-considerindexjoin-5627-5667)).

The first call considers `right_plan` as the inner table, and the second call considers `left_plan`. This ensures the optimizer doesn't miss an opportunity just because the tables appeared in a certain order in the query's `FROM` clause.

#### A Worked Example

Let's trace this logic with a concrete scenario. Consider a join between `Customers` and `Orders` on `c_custkey = o_custkey`.

-   **`Customers`**: 10,000 rows. Cost to scan is 100 units.
-   **`Orders`**: 15,000,000 rows. Cost to scan is 150,000 units.
-   An index exists on `Orders.o_custkey`.
-   The cost of a single index probe is estimated at 2 units.
-   The cost to build a hash table is proportional to the number of rows. Let's say it's 1 unit per row.

The optimizer considers joining these two tables. It will evaluate several physical plan options:

**Option 1: Hash Join (`Customers` ⋈ `Orders`)**
-   Build Phase: Scan `Customers` (the smaller table) and build a hash table.
    -   Cost = Cost(Scan `Customers`) + Cost(Build Hash) = 100 + (10,000 rows * 1 unit/row) = 10,100.
-   Probe Phase: Scan `Orders` and probe the hash table for each row.
    -   Cost = Cost(Scan `Orders`) = 150,000.
-   **Total Hash Join Cost**: 10,100 + 150,000 = **160,100 units**.

**Option 2: Index Nested-Loop Join (`Customers` as outer, `Orders` as inner)**
-   This is a candidate for `considerIndexJoin(right_plan, ...)`, where `right_plan` is `Orders`.
-   The optimizer confirms an index exists on `Orders.o_custkey`.
-   Outer Loop: Scan `Customers`.
    -   Cost = Cost(Scan `Customers`) = 100.
-   Inner Probes: For each of the 10,000 customer rows, perform an index probe into `Orders`.
    -   Cost = |`Customers`| × Cost(Index Probe) = 10,000 × 2 = 20,000.
-   **Total INLJ Cost**: 100 + 20,000 = **20,100 units**.

The optimizer compares the costs in its `if (index_cost < chosen_cost)` check. Since 20,100 is far less than 160,100, it will select the Index Nested-Loop Join as the superior plan for this join step. This decision, made deep inside the dynamic programming loop, is recorded and becomes part of the final plan.

| Join Strategy | Outer Table | Inner Table | Cost Calculation | Estimated Cost |
| :--- | :--- | :--- | :--- | :--- |
| Hash Join | Customers | Orders | Cost(Scan C) + Cost(Build C) + Cost(Scan O) | 100 + 10,000 + 150,000 |
| INLJ | Customers | Orders | Cost(Scan C) + \|C\| × Cost(Probe O) | 100 + 10,000 × 2 |
| **Winner** | **Customers** | **Orders** | **INLJ is dramatically cheaper** | **20,100** |

This integration of physical operator selection into the costing phase is what allows the optimizer to make intelligent tradeoffs and find truly efficient plans that a simpler system would miss.

### Building the Physical Plan

The cost estimation logic makes a choice, but where is that choice stored? The output of the BuzzDB join optimizer is not just a sequence of tables to join; it is a detailed, executable recipe called a physical plan tree. Each node in this tree represents a specific physical operation to be performed by the query execution engine.

The structure that represents these nodes, [`PhysicalPlanNode` (lines 4369-4388)](#ch29-physicalplannode-4369-4388), reveals how the optimizer's decisions are materialized.

The most important field here is `op`, which is of type `PhysicalOpKind`. This is an enumeration that includes values like `TableScan`, `HashJoin`, `NestedLoopJoin`, and, crucially, `IndexNestedLoopJoin`. When the costing logic in the previous section decides that an INLJ is the cheapest option, it doesn't just save the cost; it constructs a `PhysicalPlanNode` with its `op` field set to `PhysicalOpKind::IndexNestedLoopJoin`.

Furthermore, specific information required by the executor for this operation is also stored. The `has_index_lookup` flag is set to `true`, and `index_lookup_column` records exactly which column on the inner table will be used for the probes. The `left` and `right` pointers link to the child nodes that produce the inputs for the join.

The dynamic programming algorithm maintains a table of optimal plans. For each subset of relations (e.g., `{Customers, Orders}`), it stores not just the minimum cost found to join them, but a shared pointer to the root `PhysicalPlanNode` of the sub-plan that *achieves* that minimum cost.

For our `Customers ⋈ Orders` example, the entry for the set `{Customers, Orders}` in the optimizer's memoization table would point to a `PhysicalPlanNode` that looks like this conceptually:

```
PhysicalPlanNode {
    op = PhysicalOpKind::IndexNestedLoopJoin,
    cost = 20100.0,
    has_index_lookup = true,
    index_lookup_column = "Orders.o_custkey",
    left = ptr to node for TableScan(Customers),
    right = ptr to node for TableScan(Orders)
}
```

This node becomes a building block for the next stage of the algorithm. If the query also involved a `Nation` table, the optimizer would then consider joining `{Nation}` with the optimal plan for `{Customers, Orders}`, using this fully-formed INLJ sub-plan as one of its inputs. When the algorithm terminates, the entry for the set of all tables in the query contains a pointer to the root of the complete, optimal physical plan for the entire query.

This tree structure is the final output of the optimizer and the direct input to the query executor. It is an unambiguous set of instructions: "Execute an Index Nested-Loop Join. Get the outer rows from your left child's plan. For each row, use the value from the join column to probe the index specified by `index_lookup_column` on the table from your right child's plan."

### Visualizing the Final Choice

The intricate logic of cost-based optimization would be opaque and difficult to trust if its decisions remained locked inside the database's memory. A critical feature for developers and database administrators is the ability to inspect the physical plan chosen by the optimizer. This is universally provided by the `EXPLAIN` command.

In BuzzDB, typing `EXPLAIN` before a `SELECT` query bypasses the execution of the query itself. Instead, it invokes the optimizer, gets the final physical plan, and then prints a user-friendly representation of that plan to the console. The implementation is straightforward (see [`explain`, lines 6886-6902](#ch29-queryprocessor-explain-6886-6902)).

The flow is clear: `explain` calls `chooseBushyJoinOrder` (line 6892), which runs the entire dynamic programming algorithm we've discussed. The result, `search`, contains the root of the optimal plan tree in `search.plan_root`. This plan is then passed to `printPhysicalPlanTree` (line 6897), which generates the output.

Let's consider a slightly more complex three-table join to see how `EXPLAIN` reveals the optimizer's intelligence.

**Query**:
```sql
EXPLAIN SELECT c.c_name, o.o_orderdate, l.l_quantity
FROM customer c, orders o, lineitem l
WHERE c.c_custkey = o.o_custkey
  AND o.o_orderkey = l.l_orderkey
  AND c.c_mktsegment = 'BUILDING';
```

**Assumptions**:
-   `customer`: 150,000 rows. The filter `c_mktsegment = 'BUILDING'` is highly selective, returning only about 300 customers.
-   `orders`: 1,500,000 rows.
-   `lineitem`: 6,000,000 rows.
-   An index exists on `orders.o_custkey`.
-   An index exists on `lineitem.l_orderkey`.

Under these assumptions a scan of `customer` leaves about 300 rows. That gives us a way to reach the other tables without starting with all 1.5 million orders.

Here's an illustrative `EXPLAIN` plan:

```
EXPLAIN physical plan
└── IndexNestedLoopJoin (cost=34152.78) on (o.o_orderkey=l.l_orderkey)
    ├── IndexNestedLoopJoin (cost=1651.39) on (c.c_custkey=o.o_custkey)
    │   ├── Filter (cost=150.00) on (c.mktsegment='BUILDING')
    │   │   └── TableScan: customer
    │   └── TableScan: orders (indexed on o.o_custkey)
    └── TableScan: lineitem (indexed on l.l_orderkey)
```

Read the plan from the bottom of the tree, paying attention to the two uses of the word `indexed`. The scan and filter on `customer` supply the customer keys. Each of those keys gives us a probe into `orders` on `o_custkey`. Each order we get back supplies a probe into `lineitem` on `l_orderkey`.

If our 300 customers account for most of the orders, we'll do a great many more probes than their number suggests.

The useful thing about this plan is how the pieces fit. The filter makes the first index attractive; the orders it finds give us the keys for the second. A price tag on an index alone would tell us very little.

---

#### Check Your Understanding

-   **System Design**: The current `considerIndexJoin` function in BuzzDB is designed to work with equality predicates (e.g., `R.a = S.b`), which are a perfect fit for the `HashIndex`. Imagine you are tasked with extending BuzzDB to support B+ Tree indexes, which can efficiently handle range predicates (e.g., `R.a > S.b`). How would you modify the `considerIndexJoin` logic and related components to correctly cost and choose an Index Nested-Loop Join for a range-based join condition? What new information would the cost model need?

## Key Terms

### Alternative ways to read one table

**Table scan.** Visiting the table's pages and testing the rows they contain. [BuzzDB's scan model](#ch29-rangetablescancost-rangeindexsca-5125-5133) charges for pages and rows even when the result is empty.

**Range index scan.** Seeking the first candidate key, then following entries through the requested interval. A matching key may still require a visit to the heap.

**Residual predicate.** A condition the chosen lookup hasn't settled. An index on movie ID alone cannot tell us whether a credit is for a director.

**Crossover point.** The estimated cardinality at which two cost formulas agree. The [chooser](#ch29-queryoptimizer-chooserangeaccess-5670-5696) must also specify what happens at equality.

### Using a path inside a join

**Outer row.** A row that supplies the search key for an [index nested-loop join](#ch29-indexnestedloopjoinoperator-3299-3343). Two outer rows with the same key can trigger two probes.

**Fanout of a lookup.** The number of entries reached by a particular probe. A probe that returns no final rows may still have fetched several candidates.

**Plan explanation.** A description of the chosen operators and their inputs. [`explain`](#ch29-queryprocessor-explain-6886-6902) shows a decision, not a measurement of elapsed execution time.

## Exercises

### A tie at the ticket office

A table has 50 pages and 5,250 rows. Its range index is available. Use [the cost formulas](#ch29-rangetablescancost-rangeindexsca-5125-5133): a scan costs 5 per page plus 0.02 per row; the index costs 25 plus 0.75 per estimated match. The index must be strictly cheaper to replace the scan.

1. Find the largest whole number of estimated matches for which the index wins. Which path wins at equality?
2. The estimate is 400, but 700 qualify. Reprice both paths using the actual count. How much excess cost did the original decision incur under this model?

### A probe with nothing to show

Outer movie IDs arrive as `[3, 4, 3, 8]`. The inner index points to two credits for 3, one director and one actor, and two actors for 4. There is no entry for 8. Fetch every candidate, retain only directors, and do not cache repeated probes.

1. Count probes, fetched records, and output rows. Which probes return nothing for different reasons?
2. Which input to [the cost function](#ch29-indexnestedloopjoincost-5203-5210) stands in for the number of fetches? Explain the risk if an additional filter is applied after fetching.

### The reassuring row count

Two access paths return pairs of (movie, role). A produces `(1, 4), (1, 4), (2, 7)`. B produces `(2, 7), (1, 4), (1, 8)`. The request specifies neither ordering nor duplicate removal.

1. Which checks pass: equal lengths, equal movie ID frequencies, equal frequencies of complete pairs?
2. Design a comparison that catches the defect while accepting a mere reordering. Why could comparing only distinct movie IDs miss two different kinds of error?

## Recommended Papers

### The path that helps the next join

[Access Path Selection in a Relational Database Management System](https://doi.org/10.1145/582095.582099)

Patricia G. Selinger et al. *SIGMOD*, 1979.

Find an example of an ordering that makes a more expensive scan worthwhile. What fact about the next operator would you have to carry through the search?

### Choosing the indexes themselves

[An Efficient, Cost-Driven Index Selection Tool for Microsoft SQL Server](https://www.vldb.org/conf/1997/P146.PDF)

Surajit Chaudhuri and Vivek R. Narasayya. *VLDB*, 1997.

How would a workload with many inserts and occasional narrow reads change the case for building a second index? Distinguish the cost of having it from the cost of using it.
