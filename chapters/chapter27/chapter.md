# Chapter 27: Cardinality Estimation and Cost-Based Optimization

An optimizer can choose the cheaper of two plans without estimating either cost correctly. Conversely, a small error can reverse the choice between two plans of nearly equal cost.

The quantities we most often need are the sizes of tables that do not yet exist. From statistics on the original tables we shall estimate the number of rows a selection or a join will produce. Once we have used the estimates to choose a plan, we can run it and find out where we were mistaken.

> #### What changed in BuzzDB?
>
> In [v085](../chapter26/chapter.md#ch26-runimdbphysicaljoin-5612-5638) we could run several joins and report which took least time. In v090 [`analyzeTable`](#ch27-queryoptimizer-analyzetable-4767-4819) counts rows and collects facts about columns. The [optimizer](#ch27-queryoptimizer-choosegreedyjoino-5532-5646) uses those facts to choose a join before performing it.

## The number of possible plans

A film catalog can tell us exactly how many movies it holds. It may also know the size of the cast list. Neither number tells us how many names we'll get back for action movies released after 2010 with a rating above 8.0.

Even a count of qualifying films would leave some uncertainty. A handful of those films could account for an unusually large share of the speaking parts.

This is the job of **cardinality estimation**. To price a join the optimizer needs an estimate of the sizes of its inputs. To price the *next* join it needs an estimate of the result it just proposed to build.

See [`runImdbPhysicalJoin` (Chapter 26, lines 5612-5638)](../chapter26/chapter.md#ch26-runimdbphysicaljoin-5612-5638).

#### `runImdbJoinOrdering` in `90-buzzdb.cpp:7112-7150` <a id="ch27-runimdbjoinordering-7112-7150"></a>

BuzzDB starts both searches with statistics from the same tables. What changes is how the optimizer estimates the next join.

```cpp {7126,7129,7141}
7112	void runImdbJoinOrdering() {
7113	    BuzzDB db;
7114	    auto import_start = std::chrono::high_resolution_clock::now();
7115	    auto import_result = ensureImdbDatasetLoaded(db);
7116	    auto import_end = std::chrono::high_resolution_clock::now();
    ...
7126	    auto stats = db.optimizer().analyzeQueryTables(components);
7127	
7128	    std::vector<std::string> basic_trace;
7129	    auto basic_plan = db.optimizer().chooseBasicMcvGreedyJoinOrder(
7130	        components,
7131	        stats,
7132	        &basic_trace
7133	    );
7134	    std::cout << "\nGreedy decisions with base-table MCV estimates:"
7135	              << std::endl;
7136	    for (const auto& line : basic_trace) {
7137	        std::cout << line << std::endl;
7138	    }
7139	
7140	    std::vector<std::string> propagated_trace;
7141	    auto propagated_plan = db.optimizer().chooseGreedyJoinOrder(
7142	        components,
7143	        stats,
7144	        &propagated_trace
7145	    );
7146	    std::cout << "\nGreedy decisions with propagated estimated RelationStats:"
7147	              << std::endl;
7148	    for (const auto& line : propagated_trace) {
7149	        std::cout << line << std::endl;
7150	    }
```

### Counting alternatives

The challenge facing the optimizer is that the number of possible execution plans is astronomically large. For a query that joins multiple tables, the most significant choice the optimizer makes is the **join order**. Consider a simple join between two tables, `A` and `B`. The optimizer can choose to read `A` and probe `B`, or read `B` and probe `A`. Now, add a third table, `C`. The optimizer could join `A` and `B` first, then join the result with `C`. Or it could join `B` and `C` first, then join the result with `A`.

As the number of tables grows, the number of possible join orders explodes. For a query joining *N* tables, the number of possible sequential, or "left-deep," join orders is given by *N* factorial (*N*!).

> Number of left-deep join orders = *N*!

A left-deep join tree is one where the right-hand input to every join is a base table, never the result of a previous join. While other, "bushy" tree shapes are possible, many optimizers restrict their search to left-deep plans to make the problem more tractable. Even with this restriction, the numbers grow with terrifying speed.

| Tables (N) | Left-Deep Join Orders (N!) |
| :--------- | :------------------------- |
| 3          | 6                          |
| 5          | 120                        |
| 7          | 5,040                      |
| 9          | 362,880                    |
| 12         | 479,001,600                |

The IMDB dataset used in BuzzDB's test suite features a query that joins nine tables to connect movies with their cast, ratings, and other metadata. For this single query, there are 9! = 362,880 possible left-deep join orders. If the optimizer spent just one millisecond evaluating the potential cost of each plan, it would spend over six minutes *planning* the query before execution even began. For a 12-table join, the same process would take over 133 hours.

This combinatorial explosion makes an exhaustive search of all possible plans completely infeasible for all but the simplest queries. The optimizer cannot afford to analyze every option. It must use a strategy to find a good plan without getting lost in a sea of possibilities.

### The cost of a poor join order

The sheer number of plans would not be a problem if they all performed equally well. Unfortunately, the performance gap between a good plan and a bad plan can be the difference between a query that returns in milliseconds and one that runs for hours, or even fails to complete by exhausting the system's memory.

The primary factor that distinguishes a good plan from a bad one is the size of the intermediate results it generates. A smart plan performs the most selective operations first—that is, the filters and joins that produce the smallest outputs. By keeping intermediate results small at each step, the plan minimizes the amount of data that needs to be processed, stored in memory, and passed to the next operator.

Suppose a simplified university database with three tables:
- `Students`: 100,000 rows (student_id, name, major)
- `Courses`: 2,000 rows (course_id, title, department)
- `Enrollments`: 2,500,000 rows (student_id, course_id, grade)

Consider a query to find the names of all students who received an 'A' in 'Advanced Databases'.

**Plan A: The Naive Plan**
1. Join `Students` and `Enrollments` on `student_id`.
    - This is a catastrophic first step. The intermediate result will contain every single enrollment record matched with student details. Its size will be 2,500,000 rows.
2. Join the massive intermediate result with `Courses` on `course_id`.
    - The system must now process those 2.5 million rows, joining them with the `Courses` table.
3. Filter the result for `title = 'Advanced Databases'` and `grade = 'A'`.
    - Only after building a gigantic intermediate table does the plan finally apply the highly selective filters, throwing away almost all of the data it worked so hard to generate.

**Plan B: The Optimized Plan**
1. Scan `Courses` and filter for `title = 'Advanced Databases'`.
    - This is highly selective. The intermediate result is just a single row representing the `course_id` for this class.
2. Join this single-row result with `Enrollments` on `course_id`.
    - The system now looks for enrollments matching this one course. Suppose 50 students are in the class. The intermediate result has at most 50 rows.
3. Filter the 50-row result for `grade = 'A'`.
    - Perhaps 10 students received an 'A'. The intermediate result shrinks to 10 rows.
4. Join these 10 rows with the `Students` table on `student_id` to retrieve their names.
    - This final join is trivial, involving only 10 lookups into the `Students` table.

Plan B is more efficient because it uses the filters to shrink the problem size at the earliest possible opportunity. The choice of join order is not merely a theoretical exercise; it is the central challenge in query execution.

This need to make smart procedural choices has always been part of database implementation. In an earlier version of BuzzDB, even the choice of which physical join *algorithm* to use was a manual decision made by the developer calling the execution function (see [`runImdbPhysicalJoin`, Chapter 26, lines 5612-5631](../chapter26/chapter.md#ch26-runimdbphysicaljoin-5612-5638)).

The `db.useJoinKind(join_kind)` call forces the database to use a specific algorithm, such as a Hash Join or a Sort-Merge Join, for the query. This approach is brittle and inflexible. It requires the programmer to have deep, expert knowledge of the data's size and distribution. A modern optimizer's goal is to automate not only this choice but the far more complex and impactful decision of join ordering.

### Comparison by estimated cost

Faced with a combinatorial explosion of choices and the severe performance penalty of a bad decision, the optimizer adopts a pragmatic, three-step strategy known as **cost-based optimization**. Instead of exhaustively checking every plan, it uses statistics and mathematical models to *estimate* the cost of various plans and then uses a search algorithm to find a low-cost plan without exploring the entire search space.

The entire process, from parsing a query to executing an optimized plan, is orchestrated in BuzzDB's `runImdbJoinOrdering` function. This function serves as a roadmap for the optimizer's strategy.

1. **Gather Statistics:** The optimizer cannot make intelligent decisions in a vacuum. It needs data about the data. The process begins by analyzing the tables involved in the query to collect vital statistics. This is triggered by the call to `db.optimizer().analyzeQueryTables(components)`. This step computes properties like the number of rows in each table, the number of distinct values in each column, and the most common values. These statistics are the raw ingredients for all subsequent estimates.

2. **Estimate Costs and Cardinalities:** With statistics in hand, the optimizer can begin to predict the consequences of any given operation. How many rows are likely to pass a filter like `year > 2010`? How many rows will result from joining `Movies` and `Ratings`? This process, called **cardinality estimation**, is the heart of the optimizer. It uses the base-table statistics and a set of mathematical models to estimate the size of intermediate results for each step of a potential plan. The total estimated cost of a plan is a function of these estimated cardinalities and a cost model for each physical operator (e.g., the I/O and CPU cost of a hash join versus a nested-loop join).

3. **Search for a Good Plan:** Finally, the optimizer must search through the vast space of possible plans. It uses the cost estimation function as its guide. Rather than enumerating all 362,880 plans for the IMDB query, it employs a search algorithm to build a plan incrementally. BuzzDB demonstrates a greedy search algorithm in its call to `chooseGreedyJoinOrder`. A greedy algorithm makes a series of locally optimal choices: at each step of building the join order, it picks the next join that appears to produce the smallest intermediate result, hoping this leads to a globally good plan. While not guaranteed to find the absolute best plan, this heuristic approach is effective at avoiding the disastrously bad ones and finding a good one in milliseconds.

The `runImdbJoinOrdering` function in BuzzDB even compares two different optimization strategies—one with basic estimates and one with more advanced, propagated estimates—to see which one produces a better plan. It then executes both plans and measures their actual runtime, demonstrating the tangible impact of better estimation on query performance.

This framework—analyze, estimate, and search—transforms an intractable problem into a solvable one. It allows the database to automatically and efficiently translate a user's declarative query into a high-performance execution plan. The following sections will deconstruct this process, examining how statistics are collected, how cardinalities are estimated, and how the search for a good plan is conducted.

---
#### Check Your Understanding
1. A query joins 6 tables. How many left-deep join orders are possible? At 100 microseconds (0.1 ms) per plan evaluation, how long would an exhaustive search take to find the best plan?
2. A query needs to find all products in the 'Electronics' category that were sold in 'California' in the last 24 hours. The tables are `Products` (500,000 rows), `Sales` (5 billion rows), and `Stores` (300 rows). Which table would you expect an optimizer to read and filter first? Why?
3. Explain the term "combinatorial explosion" in the context of query optimization. Why does it make an exhaustive search for the best plan impossible for most real-world queries?

## Table and column statistics

If we knew how often every possible key occurred in each of two tables, we could compute the size of their equality join without forming a single joined row. Multiply the two frequencies of each key and add the products.

For a column with a million distinct keys this proposal may take a million entries merely to describe one table. We would like to answer many such questions from a much shorter description. The statistics collected by `ANALYZE` are a compromise between what we would like to know and what we are willing to count and retain.

#### `TableStats, ColumnStats, RelationStats` in `90-buzzdb.cpp:3892-3918` <a id="ch27-tablestats-columnstats-relations-3892-3918"></a>

Defines the core data structures for storing database statistics: TableStats and ColumnStats for base tables, and RelationStats for propagating estimates through a query plan.

```cpp {3894-3897,3903-3904,3916}
3892	struct ColumnStats {
3893	    FieldType type = INT;
3894	    size_t distinct_count = 0;
3895	    std::map<std::string, size_t> mcv_counts;
3896	    std::optional<Field> min_value;
3897	    std::optional<Field> max_value;
3898	};
3899	
3900	struct TableStats {
3901	    TableId table_id = INVALID_TABLE_ID;
3902	    std::string table_name;
3903	    size_t row_count = 0;
3904	    size_t page_count = 0;
3905	    std::map<size_t, ColumnStats> columns;
3906	};
3907	
3908	struct ColumnRelationStats {
3909	    FieldType type = INT;
3910	    double distinct_count = 0.0;
3911	    bool unique = false;
3912	    std::map<std::string, double> mcv_counts;
3913	};
3914	
3915	struct RelationStats {
3916	    double rows = 0.0;
3917	    std::map<TableRefId, std::map<size_t, ColumnRelationStats>> columns;
3918	};
```

#### `QueryOptimizer::analyzeTable` in `90-buzzdb.cpp:4767-4819` <a id="ch27-queryoptimizer-analyzetable-4767-4819"></a>

The implementation of statistics gathering. This function scans a table to compute row counts, distinct value counts (NDV), min/max values, and Most Common Values (MCVs).

```cpp {4791,4796,4812}
4767	    TableStats analyzeTable(TableMetadata& metadata) {
4768	        TableStats stats;
4769	        stats.table_id = metadata.table_id;
4770	        stats.table_name = metadata.name;
4771	
4772	        std::vector<std::set<std::string>> distinct_values(
4773	            metadata.schema.columns.size());
    ...
4781	        for (PageID page_id = table_heap.firstPage();
4782	             page_id != INVALID_PAGE_ID;
4783	             page_id = table_heap.nextPage(page_id)) {
4784	            stats.page_count++;
4785	            for (size_t slot = 0; slot < MAX_SLOTS; slot++) {
4786	                auto tuple = table_heap.getTuple(page_id, slot);
4787	                if (!tuple) {
4788	                    continue;
4789	                }
4790	
4791	                stats.row_count++;
4792	                for (size_t column = 0; column < tuple->fields.size(); column++) {
4793	                    const auto& value = *tuple->fields[column];
4794	                    auto& column_stats = stats.columns[column];
4795	                    auto value_string = fieldToString(value);
4796	                    distinct_values[column].insert(value_string);
4797	                    value_counts[column][value_string]++;
    ...
4811	        for (size_t column = 0; column < distinct_values.size(); column++) {
4812	            stats.columns[column].distinct_count = distinct_values[column].size();
4813	            stats.columns[column].mcv_counts = topKValueCounts(
4814	                value_counts[column],
4815	                MCV_LIMIT
4816	            );
4817	        }
4818	        return stats;
4819	    }
```

### The `ANALYZE` command

This intelligence-gathering process is typically initiated by a command like `ANALYZE` or `UPDATE STATISTICS`. When a database administrator (or an automated maintenance job) executes `ANALYZE movies`, the database performs a dedicated, full scan of the `movies` table. It reads every single row on every single page, not to return data to a user, but to compute a statistical summary. This summary is then stored in a special set of internal tables known as the **system catalog** or data dictionary. The query optimizer consults this catalog during query planning to retrieve the pre-computed statistics for any table involved in the query.

The `ANALYZE` command represents a trade-off between accuracy and performance. Because it requires a full table scan, it can be a resource-intensive operation, especially on large tables. Running it too frequently would impose a significant performance burden on the system. However, not running it frequently enough means the optimizer is working with outdated information. If a table has doubled in size since `ANALYZE` was last run, the optimizer's cost estimates could be wildly inaccurate, leading it to choose inefficient plans. We say the statistics have become **stale**. A key responsibility of a database administrator is to establish a policy for when and how often to update statistics to keep the optimizer well-informed without disrupting the system's primary workload.

### The `analyzeTable` procedure

BuzzDB implements this statistical analysis within the `QueryOptimizer::analyzeTable` method. This function is the engine that populates the data structures the optimizer will later use to estimate costs. Consider its operation to see how these vital statistics are collected from raw table data.

The process begins by initializing a [`TableStats` (lines 4767-4770)](#ch27-queryoptimizer-analyzetable-4767-4819) object, which will serve as the container for all the information we gather about a specific table.

Before scanning the table, the method sets up temporary data structures to help with the accounting. For each column in the table, it creates a `std::set` to track the unique values encountered and a `std::map` to count the frequency of each value. The `std::set` is a choice here; because sets only store unique elements, we can simply `insert` every value we see, and the final `size()` of the set will give us the number of distinct values.

The core of the work happens in a nested loop. The outer loop iterates through the table's data pages using a `TableHeap`, a utility class that understands how to navigate the linked list of pages that make up a table.

```cpp
    TableHeap table_heap(metadata, page_manager);
    for (PageID page_id = table_heap.firstPage();
         page_id != INVALID_PAGE_ID;
         page_id = table_heap.nextPage(page_id)) {
        stats.page_count++;
        // ... inner loop over tuples in the page ...
    }
```

For each page it visits, it increments `stats.page_count`, a piece of information for estimating the I/O cost of a full table scan. The inner loop then iterates through every potential tuple slot on that page. If a tuple exists at a given slot, the real work begins.

First, the overall `stats.row_count` for the table is incremented. Then, the method loops through each field (column) within that tuple. For each field, it performs several actions:

1. **Count Distinct Values:** The value is converted to a string and inserted into the corresponding `std::set` in the `distinct_values` vector.
2. **Count Frequencies:** The same string representation is used as a key in the `value_counts` map, and its associated count is incremented. This map tracks how many times every single value appears in the column.
3. **Track Min/Max:** The field's value is compared with the current minimum and maximum values seen so far for that column. If the new value is smaller than the current min or larger than the current max, the stored values are updated.

```cpp
    if (!tuple) {
        continue;
    }

    stats.row_count++;
    for (size_t column = 0; column < tuple->fields.size(); column++) {
        const auto& value = *tuple->fields[column];
        auto& column_stats = stats.columns[column];
        auto value_string = fieldToString(value);
        distinct_values[column].insert(value_string);
        value_counts[column][value_string]++;

        if (!column_stats.min_value ||
            compareFields(value, *column_stats.min_value) < 0) {
            replaceOptionalField(column_stats.min_value, value);
        }
        // ... similar logic for max_value ...
    }
```

After the loops complete and every tuple in the table has been processed, the method performs a final consolidation step. It iterates through the per-column helper structures and populates the final `ColumnStats` objects. The number of distinct values is the size of the `std::set`, and the min/max values have already been determined. The detailed frequency map is passed to a helper function, `topKValueCounts`, to extract a summary of the most common values, a topic we will explore shortly. Finally, the fully populated `TableStats` object is returned, ready to be stored in the system catalog and used by the optimizer.

### Rows and distinct values

The `analyzeTable` method diligently collects a handful of key metrics. These are stored in two primary structures, `TableStats` and [`ColumnStats` (lines 3892-3905)](#ch27-tablestats-columnstats-relations-3892-3918), which provide a multi-level summary of the data.

Consider the purpose of each of these fundamental statistics.

- **`row_count` (Table Cardinality):** This is the total number of rows in the table. It is the single most important statistic and the starting point for nearly all cardinality estimates. A query plan's cost is heavily influenced by the number of rows it must process at each step.
- **`page_count`:** This is the total number of disk pages the table occupies. This statistic is the primary input for estimating I/O costs. A sequential scan of the table will require reading approximately `page_count` pages from disk.
- **`distinct_count` (Number of Distinct Values, or NDV):** For each column, this tracks how many unique values it contains. NDV is a powerful measure of a column's data diversity. For a primary key column like `movies.id`, the NDV will be equal to the `row_count`, indicating every value is unique. For a column like `movies.genre`, the NDV might be small (e.g., 20-30). This value is crucial for estimating the effectiveness of filters. A predicate on a high-NDV column is likely to be very *selective* (return few rows), while a predicate on a low-NDV column will be less selective.
- **`min_value` and `max_value`:** These record the smallest and largest values present in a column. This is essential for estimating the selectivity of range predicates. For a query like `WHERE movies.release_year BETWEEN 1990 AND 2000`, the optimizer can use the min/max values (e.g., 1888 and 2024) to determine what fraction of the total data range the query's range represents.

To make this concrete, imagine we run `ANALYZE` on a few tables from a movie database. The resulting statistics stored in the catalog might look like this:

| Table | Statistic | Value | Column | Statistic | Value |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`movies`** | `row_count` | 895,214 | | | |
| | `page_count` | 22,381 | | | |
| | | | `id` | `distinct_count` | 895,214 |
| | | | | `min_value` | 1 |
| | | | | `max_value` | 895214 |
| | | | `title` | `distinct_count` | 810,544 |
| | | | `release_year` | `distinct_count` | 147 |
| | | | | `min_value` | 1874 |
| | | | | `max_value` | 2021 |
| **`roles`** | `row_count` | 3,456,789 | | | |
| | `page_count` | 57,614 | | | |
| | | | `actor_id` | `distinct_count` | 1,234,567 |
| | | | `movie_id` | `distinct_count` | 789,012 |
| | | | `role` | `distinct_count` | 987,654 |

From this table, the optimizer learns that a query for a specific `movies.id` will return exactly one row. It learns that the `roles` table is much larger than the `movies` table, both in rows and pages. It can also infer that while most movie titles are unique, some are not (`distinct_count` < `row_count`). This rich, quantitative view of the data is the foundation of cost-based optimization.

### Frequencies of common values

The core statistics provide a powerful summary, but they have a hidden weakness: they implicitly encourage the optimizer to assume that data is uniformly distributed. For example, if the `movies` table has 895,214 rows and the `release_year` column has 147 distinct values, a simple estimation model might assume that each year has roughly `895,214 / 147 ≈ 6,090` movies.

This assumption of uniformity is often dramatically wrong. In reality, data is almost always **skewed**. Some values appear far more frequently than others. In our movie database, it's likely that far more movies were released in 1995 than in 1895. If the optimizer assumes every year is average, its estimates for queries on common or very rare years will be highly inaccurate, potentially leading it to choose a disastrously slow query plan.

Consider a `users` table for a large e-commerce site with 100 million users spread across 200 countries.
- **Table Cardinality:** 100,000,000
- **`country_code` NDV:** 200

If the optimizer assumes a uniform distribution, it would estimate the selectivity of a query like `WHERE country_code = 'US'` as `1 / NDV`. The estimated number of matching rows would be:

`Cardinality * (1 / NDV) = 100,000,000 * (1 / 200) = 500,000` rows.

Consider the reality. The company is based in the United States, and 75% of its users are located there. The true number of matching rows is 75,000,000. The optimizer's estimate is off by a factor of 150! This is not a minor error; it's the kind of miscalculation that could lead the optimizer to choose a full table scan (costing millions of I/Os) when a fast index lookup was possible, or vice-versa.

To combat this problem, modern optimizers do not rely solely on averages. They identify the "heavy hitters"—the most frequent values—and store their exact counts separately. This list is known as the **Most Common Values (MCVs)**.

BuzzDB implements this strategy. During the `analyzeTable` scan, the [`value_counts` (lines 4813-4815)](#ch27-queryoptimizer-analyzetable-4767-4819) map tracks the exact frequency of every value in a column. At the end of the scan, this map is processed to find the most frequent entries.

The `ColumnStats` struct contains a map called `mcv_counts` to store this list. When the optimizer needs to estimate the cardinality for a predicate like `WHERE country_code = 'US'`, it first checks if `'US'` exists as a key in the `mcv_counts` map.
- **If it exists**, the optimizer uses the stored count directly (e.g., 75,000,000). The estimate is perfectly accurate.
- **If it does not exist**, the optimizer knows the value is not one of the most common. It then falls back to a more traditional estimation formula, but one that is now more accurate because it can subtract the MCVs from the total counts.

This simple technique improves estimation accuracy for the skewed data distributions that are ubiquitous in real-world systems.

### Histograms

Most Common Values are excellent for handling skew in equality predicates (`=`). But what about range predicates (`>`, `<`, `BETWEEN`) on skewed data? Consider an `orders` table where an `order_date` column stores the date of each transaction. The distribution of orders is not uniform throughout the year; there is likely a massive spike in volume during the holiday shopping season in November and December.

The `min_value` and `max_value` statistics are blind to this seasonality. If the optimizer estimates the number of rows for `WHERE order_date BETWEEN '2023-12-01' AND '2023-12-24'`, a uniform distribution assumption would treat this 24-day period just like any other, leading to a severe underestimate of the actual number of orders.

To address this, most production database systems extend the idea of MCVs by using **histograms**. A histogram is a more detailed data structure that divides a column's entire range of values into a series of contiguous buckets and stores statistics about the data falling into each bucket.

The most common type is an **equi-depth** (or equi-height) histogram. The goal is to create buckets that all contain roughly the same number of rows. This means that for ranges with many values (like the holiday shopping season), the buckets will be very narrow. For ranges with sparse data, the buckets will be much wider.

Suppose we count orders by quarter. We get the following four counts.

```lab quarters 4
Orders by calendar quarter
Q1: 200 orders
Q2: 200 orders
Q3: 200 orders
Q4: 800 orders
Counted | 1400 | of | 1400
```

These buckets cover equal numbers of months. They do not have equal depth. An equal-depth histogram would put about 350 orders in each bucket and would have to divide the last quarter. With the calendar boundaries we know the number of orders in October through December exactly. We cannot tell whether most of them came in December.

BuzzDB uses the simpler and effective MCV approach to handle the most common form of data skew. Histograms represent the next level of statistical sophistication, providing the optimizer with an even more detailed map of the data landscape, which is essential for high-performance query processing on complex, real-world datasets. With this foundation of collected statistics, we can now turn to how the optimizer uses this intelligence to calculate its estimates.

---

#### Check Your Understanding

1. Why can database statistics become "stale"? What is the potential consequence of an optimizer using stale statistics for query planning?
2. A table `products` has 10 million rows. The `category` column has 20 distinct values. A query is run: `SELECT * FROM products WHERE category = 'Books'`.
    - If the optimizer assumes a uniform distribution, how many rows will it estimate for this query?
    - If 'Books' is actually in the table's MCV list with a recorded count of 3,000,000, what is the new, more accurate estimate?
3. Explain in one or two sentences the primary limitation of using only `min_value` and `max_value` to estimate the selectivity of a range predicate like `WHERE price BETWEEN 10.00 AND 20.00`.

## Cardinality estimation

A table has 10,000 rows and 100 distinct values in a non-null column. How many rows contain a particular one of the values? A hundred is the average frequency. It is quite possible that no value occurs exactly a hundred times.

An estimator that answers 100 has made an assumption about the value we asked for. For a value whose frequency we have recorded separately there is no need to make this assumption. We shall distinguish what follows from the counts from what we supply for lack of further information.

#### `QueryOptimizer::estimateEqualityFilterRowsWithMcv` in `90-buzzdb.cpp:5252-5284` <a id="ch27-queryoptimizer-estimateequalityf-5252-5284"></a>

A concrete implementation of cardinality estimation for an equality predicate (e.g., `WHERE col = val`). It demonstrates using MCVs for frequent values and assuming uniform distribution for others.

```cpp {5260-5261,5280-5281}
5252	    double estimateEqualityFilterRowsWithMcv(double input_rows,
5253	                                             const ColumnStats& column_stats,
5254	                                             const Field& value) {
5255	        if (input_rows <= 0.0 || column_stats.distinct_count == 0) {
5256	            return 0.0;
5257	        }
5258	
5259	        auto value_it = column_stats.mcv_counts.find(fieldToString(value));
5260	        if (value_it != column_stats.mcv_counts.end()) {
5261	            return static_cast<double>(value_it->second);
5262	        }
5263	
5264	        size_t mcv_rows = 0;
5265	        for (const auto& mcv : column_stats.mcv_counts) {
5266	            mcv_rows += mcv.second;
5267	        }
5268	        size_t remaining_distinct =
5269	            column_stats.distinct_count > column_stats.mcv_counts.size()
5270	                ? column_stats.distinct_count - column_stats.mcv_counts.size()
5271	                : 0;
5272	        if (remaining_distinct == 0) {
5273	            return 1.0;
5274	        }
5275	
5276	        double remaining_rows = std::max(
5277	            0.0,
5278	            input_rows - static_cast<double>(mcv_rows)
5279	        );
5280	        return clampEstimate(
5281	            remaining_rows / static_cast<double>(remaining_distinct),
5282	            input_rows
5283	        );
5284	    }
```

#### `QueryOptimizer::estimateJoinRows` in `90-buzzdb.cpp:4966-4984` <a id="ch27-queryoptimizer-estimatejoinrows-4966-4984"></a>

The classic formula for estimating the output cardinality of a join, based on the input cardinalities and the number of distinct values in the join columns.

```cpp {4974-4976,4982}
4966	    static double estimateJoinRows(double left_rows,
4967	                                   double right_rows,
4968	                                   const ColumnRelationStats& left_stats,
4969	                                   const ColumnRelationStats& right_stats) {
4970	        if (left_rows <= 0.0 || right_rows <= 0.0) {
4971	            return 0.0;
4972	        }
4973	
4974	        double denominator = std::max(
4975	            left_stats.distinct_count,
4976	            right_stats.distinct_count
4977	        );
4978	        if (denominator <= 0.0) {
4979	            return 0.0;
4980	        }
4981	
4982	        return clampEstimate(left_rows * right_rows / denominator,
4983	                             left_rows * right_rows);
4984	    }
```

#### `QueryOptimizer::estimateJoinedRelationStats` in `90-buzzdb.cpp:4998-5043` <a id="ch27-queryoptimizer-estimatejoinedrel-4998-5043"></a>

Shows how the optimizer estimates the statistical properties (like NDV and MCVs) of an intermediate join result. This is key to improving estimates for subsequent joins in the plan.

```cpp {5001-5003,5023-5026,5030,5033,5037,5040}
4998	            for (const auto& table_columns : side.columns) {
4999	                for (const auto& column_entry : table_columns.second) {
5000	                    ColumnRelationStats column_stats = column_entry.second;
5001	                    column_stats.distinct_count = std::min(
5002	                        column_stats.distinct_count,
5003	                        output_rows
5004	                    );
5005	                    column_stats.unique = column_stats.unique &&
5006	                                          (rows_preserved || output_rows <= 1.0);
5007	                    column_stats.mcv_counts = scaledMcvCounts(
5008	                        column_stats.mcv_counts,
5009	                        scale,
5010	                        output_rows
5011	                    );
5012	                    output.columns[table_columns.first][column_entry.first] =
5013	                        std::move(column_stats);
5014	                }
5015	            }
5016	        };
5017	
5018	        add_side(left);
5019	        add_side(right);
5020	
5021	        const auto& left_stats = relationColumnStatsFor(left, left_column);
5022	        const auto& right_stats = relationColumnStatsFor(right, right_column);
5023	        double join_distinct = std::min({
5024	            left_stats.distinct_count,
5025	            right_stats.distinct_count,
5026	            output_rows
5027	        });
5028	        output.columns.at(left_column.table_ref_id)
5029	                      .at(left_column.column_index)
5030	                      .distinct_count = join_distinct;
5031	        output.columns.at(right_column.table_ref_id)
5032	                      .at(right_column.column_index)
5033	                      .distinct_count = join_distinct;
5034	        if (output_rows <= 1.0) {
5035	            output.columns.at(left_column.table_ref_id)
5036	                          .at(left_column.column_index)
5037	                          .unique = true;
5038	            output.columns.at(right_column.table_ref_id)
5039	                          .at(right_column.column_index)
5040	                          .unique = true;
5041	        }
5042	        return output;
5043	    }
```

### Selectivity of a condition

Consider a query that filters a massive `users` table for people living in a specific city: `SELECT * FROM users WHERE city = 'San Francisco'`. The first question the optimizer must answer is, "Out of millions of users, how many are actually in San Francisco?" The answer determines the cost of every subsequent operation in the query.

The concept that bridges raw statistics and cardinality estimates is **selectivity**. A predicate's selectivity is the fraction of rows from the input that are expected to satisfy the predicate's condition. It's a value between 0 and 1. A highly selective predicate (selectivity close to 0) is very picky and filters out most rows. A non-selective predicate (selectivity close to 1) lets almost everything through.

Once we estimate a predicate's selectivity, the formula for the output cardinality is straightforward:

> Cardinality(σ<sub>p</sub>(R)) = Cardinality(R) × Selectivity(p)

Here, σ<sub>p</sub>(R) represents the selection operation on relation R with predicate p. The challenge, of course, is calculating `Selectivity(p)`.

BuzzDB's approach, like that of many database systems, depends on the type of predicate. For a simple equality check like `column = value`, the best source of information is the list of Most Common Values (MCVs) we gathered with `ANALYZE`. If the value we're searching for is one of the most frequent values in the column, we have a highly accurate count of its occurrences.

Consider how BuzzDB's [`estimateEqualityFilterRowsWithMcv` (lines 5259-5261)](#ch27-queryoptimizer-estimateequalityf-5252-5284) function implements this logic.

The code first checks if the filter value exists in the `mcv_counts` map. If it does, the function immediately returns the pre-computed count for that value. This is the ideal scenario. The estimate isn't really an estimate at all; it's a known fact recorded during the last `ANALYZE` run.

But what if the value is not in the MCV list? For example, we might be searching for a city that isn't one of the top 10 most populous in our `users` table. In this case, the optimizer must fall back on an assumption: the **uniform distribution assumption**. It assumes that all the *other* distinct values—the ones not popular enough to make the MCV list—are spread evenly among the remaining rows.

The logic for this fallback is more involved (see [`estimateEqualityFilterRowsWithMcv`, lines 5264-5282](#ch27-queryoptimizer-estimateequalityf-5252-5284)).

The function performs a few calculations:
1. It sums the counts of all MCVs to find out how many rows they account for (`mcv_rows`).
2. It subtracts this from the total number of input rows to find the number of rows that have non-MCV values (`remaining_rows`).
3. It subtracts the number of MCVs from the total distinct count to find the number of distinct values that are not in the MCV list (`remaining_distinct`).
4. Finally, it divides the remaining rows by the remaining distinct values. This gives the average number of occurrences for any single non-MCV value.

#### Selection by company name

Put this into practice. Suppose we have a table `company_name` (aliased as `cn`) and we've run `ANALYZE` on it. The optimizer has the following statistics for the `country_code` column:

| Statistic | Value |
| :--- | :--- |
| Total rows in `cn` | 1,500,000 |
| `distinct_count` for `country_code` | 200 |
| `mcv_counts` for `country_code` | `{'[us]': 600000, '[gb]': 150000, '[de]': 100000}` |

Now, consider two different queries.

**Query 1: `WHERE cn.country_code = '[us]'`**

The optimizer calls `estimateEqualityFilterRowsWithMcv` with the value `'[us]'`.
1. It checks the `mcv_counts` map.
2. It finds an entry for `'[us]'`.
3. It returns the associated count directly: **600,000 rows**.

The selectivity for this predicate is `600,000 / 1,500,000 = 0.4`.

**Query 2: `WHERE cn.country_code = '[fr]'`**

The optimizer calls the same function, but this time with `'[fr]'`.
1. It checks the `mcv_counts` map and does not find an entry for `'[fr]'`.
2. It proceeds to the uniform distribution logic:
    * `input_rows` = 1,500,000
    * `mcv_rows` = 600,000 (`[us]`) + 150,000 (`[gb]`) + 100,000 (`[de]`) = 850,000
    * `remaining_rows` = 1,500,000 - 850,000 = 650,000
    * `distinct_count` = 200
    * `mcv_counts.size()` = 3
    * `remaining_distinct` = 200 - 3 = 197
* Estimated rows = `remaining_rows / remaining_distinct` = 650,000 / 197 ≈ **3299.5 rows**.

```lab country 3
Equality estimates for 1,500,000 companies
Country | US | GB | DE | Others
Rows | 600000 | 150000 | 100000 | +650000
Distinct codes | 1 | 1 | 1 | +197
US estimate | [600000]
FR estimate | [3299.49]
```

The selectivity for this predicate is approximately `3299.5 / 1,500,000 ≈ 0.0022`.

This two-pronged strategy—using exact counts for common values and assuming uniformity for the long tail of rare values—provides a pragmatic balance between accuracy and the cost of storing statistics. It focuses statistical detail where it has the most impact.

### The independence assumption

Life is rarely as simple as a single `WHERE` clause. Most queries involve multiple conditions joined by `AND`. For example:

```sql
SELECT *
FROM movies
WHERE genre = 'Sci-Fi' AND release_year > 2020;
```

How does the optimizer estimate the selectivity of this combined predicate? The standard approach, used by BuzzDB, is to assume the predicates are **statistically independent**. If two events are independent, the probability of both happening is the product of their individual probabilities. The same logic is applied to selectivities:

> Selectivity(p<sub>1</sub> AND p<sub>2</sub>) = Selectivity(p<sub>1</sub>) × Selectivity(p<sub>2</sub>)

To estimate the number of recent sci-fi movies, the optimizer would first estimate the selectivity of `genre = 'Sci-Fi'` and `release_year > 2020` separately, and then multiply them together. If 10% of movies are sci-fi and 5% were released after 2020, the combined selectivity would be estimated as `0.10 * 0.05 = 0.005`, or 0.5%.

This assumption is simple and computationally cheap, but it has a significant weakness: real-world data is full of correlations. The independence assumption is often wrong, sometimes spectacularly so.

Consider a query on a `vehicles` table:

```sql
SELECT *
FROM vehicles
WHERE make = 'Ferrari' AND price > 200000;
```

Suppose Ferraris make up 0.01% of the vehicles in the table (Selectivity ≈ 0.0001) and vehicles costing over $200,000 make up 0.5% of the table (Selectivity ≈ 0.005). If we assume independence, the combined selectivity is `0.0001 * 0.005 = 0.0000005`. For a table with 10 million vehicles, the optimizer would predict `10,000,000 * 0.0000005 = 5` rows.

This estimate is almost certainly wrong. The `make` and `price` of a car are highly correlated. A vehicle being a Ferrari makes it *extremely likely* that its price is over $200,000. The second predicate, `price > 200000`, does very little to filter the rows that have already passed the `make = 'Ferrari'` check. The true number of matching rows is likely much closer to the number of Ferraris in the table (around 1,000), not 5.

When predicates are correlated, multiplying their selectivities leads to a severe **underestimation** of the result size. This can trick the optimizer into choosing a nested loop join, believing the inner relation will be tiny, when a hash join would have been far more appropriate for the actual, larger intermediate result.

While BuzzDB relies on the independence assumption for its simplicity, more advanced commercial database systems may employ multi-column statistics or histograms to detect and account for such correlations, leading to more robust estimates in the face of skewed and correlated data.

> #### True or false?
>
> In a table of 2,000 rows, conditions with selectivities 0.2 and 0.1 give an estimate of 40 rows for their conjunction under independence.
>
> **True.** The product of the fractions is 0.02. Multiplying by 2,000 gives 40. The count in the file may be quite different.

### The cardinality of a join

Estimating the impact of `WHERE` clauses is only half the battle. The most complex and critical estimates are those for joins. The size of a join result can vary dramatically, from zero rows to the full Cartesian product of the two tables. A good estimate here is the difference between a query plan that finishes in seconds and one that runs for hours.

The classic formula for estimating the cardinality of an inner equijoin is based on a simple, powerful intuition. Imagine joining two tables, R and S, on a column A: `R ⋈ S on R.A = S.A`.

1. The maximum possible number of rows is the Cartesian product: `Cardinality(R) × Cardinality(S)`.
2. However, a tuple from R only joins with a tuple from S if their values in column A match.
3. Consider a single tuple `r` from R. How many tuples in S is it likely to match? If we assume the values in `S.A` are uniformly distributed among its `NDV(A, S)` distinct values, then `r` will match, on average, `Cardinality(S) / NDV(A, S)` tuples in S.
4. To get the total join size, we multiply this by the number of tuples in R: `Cardinality(R) × (Cardinality(S) / NDV(A, S))`.

This formula works, but it implicitly assumes that every value in `R.A` has a match in `S.A`. A more robust version considers the distinct value counts from both tables. The number of unique values that can participate in the join is limited by the domains of both columns. The formula used by BuzzDB and many other systems captures this by dividing by the *maximum* of the two distinct value counts.

> Cardinality(R ⋈ S) = (Cardinality(R) × Cardinality(S)) / max(NDV(A,R), NDV(A,S))

The `max` term reflects the containment of value sets. If every customer in the `Customers` table has placed an order in the `Orders` table, then the set of `customer_id`s in `Orders` contains the set of `id`s in `Customers`. The size of the value intersection is `NDV(id, Customers)`. Using the maximum of the two NDVs in the denominator correctly models this relationship.

BuzzDB's implementation in [`estimateJoinRows` (lines 4966-4983)](#ch27-queryoptimizer-estimatejoinrows-4966-4984) is a direct translation of this formula.

The code takes the row counts and column statistics for the two inputs, calculates the denominator using `std::max` on their `distinct_count` properties, and then applies the formula.

#### Orders and customers

Consider a common scenario: joining an `Orders` table with a `Customers` table on the customer ID.

| Table | Rows | Join Column | Distinct Values in Join Column |
| :--- | :--- | :--- | :--- |
| `Orders` | 1,000,000 | `customer_id` | 80,000 |
| `Customers` | 100,000 | `id` | 100,000 |

The query is `FROM Orders o JOIN Customers c ON o.customer_id = c.id`.

1. `left_rows` = 1,000,000
2. `right_rows` = 100,000
3. `left_stats.distinct_count` (for `o.customer_id`) = 80,000
4. `right_stats.distinct_count` (for `c.id`) = 100,000
5. `denominator` = `max(80000, 100000)` = 100,000
6. Estimated join rows = `(1,000,000 * 100,000) / 100,000` = **1,000,000 rows**.

The result makes perfect sense. This is a many-to-one join (many orders to one customer). Since the `Customers.id` column is likely a primary key, each of the 80,000 distinct `customer_id` values present in the `Orders` table should find exactly one match in the `Customers` table. The 20,000 customers who have not placed orders will be filtered out. The total number of rows in the result should be equal to the number of rows in the `Orders` table, which our formula correctly predicted.

---
#### Check Your Understanding

1. You have a `Products` table with 500,000 rows. The `category` column has 250 distinct values. Its MCV list is `{'Electronics': 80000, 'Books': 65000}`. Estimate the number of rows returned by `WHERE category = 'Toys'`.
2. You are joining a `Sessions` table (20 million rows, `user_id` has 500,000 distinct values) with a `Users` table (600,000 rows, `id` has 600,000 distinct values) on `Sessions.user_id = Users.id`. Estimate the size of the join result.
3. Consider a `Students` table with columns `major` and `enrollment_year`. Give an example of a query with two `AND` predicates on these columns where the independence assumption would likely lead to a significant estimation error. Explain why.

---

### Statistics for intermediate results

Suppose we compute `R ⋈ S` and call the result `I`. We then join `I` to `T`.

```scheme tree
-: Join I and T
0: I = R join S | 0: T
0: R | 0: S
```

A column of `R` can have a different distribution in `I`. A row that has no match in `S` contributes nothing to `I`. A row with ten matches contributes ten copies of its values. We need statistics for the input to the second join.

This is the task of **statistics propagation**. After estimating the cardinality of an operation, the optimizer must also estimate the statistical properties of the result. BuzzDB's `estimateJoinedRelationStats` function is responsible for this complex task. It synthesizes a new `RelationStats` object that describes the output of a join, which can then be fed into the next level of cost estimation.

Consider how it works. The function takes the stats for the left and right inputs, the join columns, and the already-estimated output cardinality (`output_rows`).

For columns that were **not** part of the join condition, their properties are carried over, but with an important adjustment. The number of distinct values in a column cannot be greater than the total number of rows in the relation. So, the new NDV is capped by the join's output cardinality (see [`estimateJoinedRelationStats`, lines 5001-5003](#ch27-queryoptimizer-estimatejoinedrel-4998-5043)).

For the **join columns** themselves, the logic is different. For a value to appear in the result of an inner join, it must have been present in *both* the left and the right input tables. Therefore, the number of distinct values in the join column of the output is limited by the number of distinct values in *both* input columns. The new NDV is the minimum of the two input NDVs, also capped by the total output rows (see [`estimateJoinedRelationStats`, lines 5021-5030](#ch27-queryoptimizer-estimatejoinedrel-4998-5043)).

This logic is sound. If `R.A` has 100 distinct values and `S.A` has 50 distinct values, their join on `A` can have at most 50 distinct values in the resulting `A` column.

Finally, the function also propagates information about data skew by scaling the MCV counts. The `scaledMcvCounts` helper function (not shown) adjusts the frequency counts of the most common values based on the reduction or expansion factor of the join (`output_rows / side.rows`). This ensures that if a common value in an input table survives the join, the optimizer knows it will still be a common value in the intermediate result.

By meticulously constructing a new statistical profile for each intermediate result, the optimizer maintains a much more accurate picture of the data as it flows through a complex plan. This allows it to make more intelligent decisions about subsequent joins, such as choosing the best join algorithm or the most effective build and probe sides for a hash join. This propagation of statistics is the mechanism that allows cost-based optimization to scale from simple two-table queries to the complex, multi-join analytical queries that are the hallmark of modern data systems.

## Choosing a plan by estimated cost

A statement that a join costs 500 is incomplete. It might refer to page reads, comparisons, or units of an optimizer's own accounting. We need not convert the units to seconds if we can use them to order the alternatives reliably.

Given a method of charging for individual operations, we can price a plan from the leaves up. A join consumes two inputs and supplies a third number, its estimated output size, for use in pricing the operations above it.

#### `nestedLoopJoinCost, hashJoinCost` in `90-buzzdb.cpp:4718-4754` <a id="ch27-nestedloopjoincost-hashjoincost-4718-4754"></a>

Simple cost functions for physical join operators. They show how estimated input and output cardinalities are used to assign a comparable cost to different plan choices.

```cpp {4741,4752}
4718	    static double tupleScanCost(double tuples) {
4719	        return std::max(0.0, tuples);
4720	    }
4721	
4722	    static double tupleComparisonCost(double comparisons) {
4723	        return 0.01 * std::max(0.0, comparisons);
4724	    }
4725	
4726	    static double tupleHashCost(double tuples) {
4727	        return 0.05 * std::max(0.0, tuples);
4728	    }
4729	
4730	    static double tupleMaterializationCost(double tuples) {
4731	        return 0.10 * std::max(0.0, tuples);
4732	    }
4733	
4734	    static double nestedLoopJoinCost(double left_total_cost,
4735	                                     double right_total_cost,
4736	                                     double left_rows,
4737	                                     double right_rows,
4738	                                     double output_rows) {
4739	        return left_total_cost +
4740	               right_total_cost +
4741	               tupleComparisonCost(left_rows * right_rows) +
4742	               tupleMaterializationCost(output_rows);
4743	    }
4744	
4745	    static double hashJoinCost(double left_total_cost,
4746	                               double right_total_cost,
4747	                               double left_rows,
4748	                               double right_rows,
4749	                               double output_rows) {
4750	        return left_total_cost +
4751	               right_total_cost +
4752	               tupleHashCost(left_rows + right_rows) +
4753	               tupleMaterializationCost(output_rows);
4754	    }
```

#### `QueryOptimizer::chooseGreedyJoinOrder` in `90-buzzdb.cpp:5532-5646` <a id="ch27-queryoptimizer-choosegreedyjoino-5532-5646"></a>

The implementation of a greedy search algorithm for join order selection. It iteratively picks the next join that results in the smallest intermediate relation, demonstrating a heuristic approach to navigating the plan search space.

```cpp {5555-5558,5616-5617,5645}
5532	        for (const auto& edge : edges) {
5533	            for (TableRefId start_table_ref_id :
5534	                 {edge.left.table_ref_id, edge.right.table_ref_id}) {
5535	                std::set<TableRefId> joined_table_refs{start_table_ref_id};
5536	                auto oriented = orientJoinEdge(edge, joined_table_refs);
5537	                if (!oriented) {
5538	                    continue;
5539	                }
    ...
5541	                auto step = estimateJoinOrderStep(
5542	                    base_relations,
5543	                    joined_table_refs,
5544	                    *oriented,
5545	                    base_relations.at(start_table_ref_id),
5546	                    tupleScanCost(base_relations.at(start_table_ref_id).rows)
5547	                );
    ...
5555	                if (!best_first_step ||
5556	                    betterJoinOrderStep(step, *best_first_step)) {
5557	                    best_start_table_ref_id = start_table_ref_id;
5558	                    best_first_step = step;
5559	                }
5560	            }
    ...
5593	        while (joined_table_refs.size() < components.table_refs.size()) {
5594	            std::optional<JoinOrderStepEstimate> best_step;
5595	            std::vector<std::string> round_trace;
5596	            for (const auto& edge : edges) {
5597	                auto oriented = orientJoinEdge(edge, joined_table_refs);
5598	                if (!oriented) {
5599	                    continue;
5600	                }
5601	
5602	                auto step = estimateJoinOrderStep(
5603	                    base_relations,
5604	                    joined_table_refs,
5605	                    *oriented,
5606	                    current_relation,
5607	                    current_total_cost
5608	                );
    ...
5616	                if (!best_step || betterJoinOrderStep(step, *best_step)) {
5617	                    best_step = step;
5618	                }
5619	            }
5620	
    ...
5641	            join_order.push_back(best_step->join);
5642	            steps.push_back(*best_step);
5643	            joined_table_refs.insert(best_step->join.input_table_ref_id);
5644	            current_relation = best_step->output_relation;
5645	            current_total_cost = best_step->chosen_cost;
5646	            greedy_round++;
```

Compare the two optimizer calls in [`runImdbJoinOrdering` (lines 7126-7149)](#ch27-runimdbjoinordering-7112-7150) with the physical plans they produce in [`runImdbJoinOrdering` (lines 7168-7179)](#ch27-runimdbjoinordering-7151-7195).

With a way to score plans, the optimizer's job becomes a search problem: find the plan with the lowest score. This is harder than it sounds. For a query joining just ten tables, the number of possible plan arrangements explodes into the hundreds of thousands. Searching through all of them is not feasible. The optimizer must therefore use a clever search strategy to navigate this vast space of possibilities and find a very good plan, if not the absolute best one, in a fraction of a second. This section explores how BuzzDB defines the cost of a plan and the search algorithm it uses to choose a winner.

### Units of cost

At its heart, a cost model is a function that takes a description of a query plan and returns a number. The inputs to this function are the things we believe dominate the work of executing the query. In large-scale database systems running on spinning disks, the most expensive operation by far was, and often still is, reading a block of data from disk into memory. A disk read can be thousands of times slower than a CPU instruction. Consequently, traditional cost models are heavily weighted towards estimating the number of I/O operations a plan will perform.

BuzzDB, as a modern, main-memory-focused system, simplifies this by using a CPU-centric cost model. It assumes that data is largely in memory and that the primary costs are related to processing tuples: comparing them, hashing them, and constructing new ones for the output. This is a reasonable simplification that keeps the model understandable while still capturing the essential trade-offs between different algorithms.

Consider how BuzzDB calculates the cost for the two join algorithms we've discussed: the nested loop join and the hash join (see [`join costs`, lines 4734-4753](#ch27-nestedloopjoincost-hashjoincost-4718-4754)).

These two functions reveal the core logic of the cost model. Notice the first two parameters: `left_total_cost` and `right_total_cost`. This shows that cost is recursive. The total cost of a join operation is the cost of executing its left child's subplan, plus the cost of executing its right child's subplan, plus the cost of the join operation itself. This structure allows the optimizer to build up the total cost for an entire plan tree from the bottom up.

The remaining parameters—`left_rows`, `right_rows`, and `output_rows`—are the cardinality estimates we worked so hard to produce in the previous section. This is the crucial link: the statistical profile of the data directly feeds the cost model. If our estimates are wrong, the optimizer's cost calculations will be misleading, and it may choose a poor plan.

Consider the specific costs for each join type:

1. **Nested Loop Join Cost:** The unique cost component here is `tupleComparisonCost(left_rows * right_rows)`. This term models the fundamental work of a nested loop join: for each of the `left_rows`, it iterates through all `right_rows` to find matches. The total number of comparisons is therefore the product of the two input cardinalities.

2. **Hash Join Cost:** Notice the symmetry of `tupleHashCost(left_rows + right_rows)`. In v090 the join builds a hash table from the *right* input and probes it with rows from the *left*. Swap the inputs and the sum stays put. The memory needed for the hash table may change dramatically. The formula counts the work of hashing the inputs, not the cost of producing every matching pair.

Both models also include a `tupleMaterializationCost(output_rows)`. This represents the work of allocating memory for each resulting tuple and copying the necessary values from the input tuples. This cost is proportional to the estimated size of the join's output.

The functions `tupleComparisonCost`, `tupleHashCost`, and `tupleMaterializationCost` simply multiply their inputs by small, arbitrary constants (0.01, 0.05, and 0.10, respectively). These constants provide a rough weighting. For example, materializing a tuple is considered ten times more expensive than comparing two values. These weights are not derived from hardware performance counters; they are heuristics that encode assumptions about the relative expense of different CPU operations.

For a join of `R` and `S` suppose the cardinality estimates are as follows:

| Parameter | Estimated Value |
| :--- | :--- |
| `R.rows` | 1,000 |
| `S.rows` | 500,000 |
| `(R JOIN S).rows` | 5,000 |

Suppose for simplicity that `R` and `S` are base tables being read from a scan, and the cost of scanning them is equal to their row count (`left_total_cost = 1000`, `right_total_cost = 500000`). Now we can compare the cost of two physical plan choices.

**Plan 1: Nested Loop Join (`R` as outer, `S` as inner)**

- **Input Costs:** 1,000 (scan R) + 500,000 (scan S) = 501,000
- **Comparison Cost:** `0.01 * (1,000 * 500,000)` = 5,000,000
- **Materialization Cost:** `0.10 * 5,000` = 500
- **Total Cost:** 501,000 + 5,000,000 + 500 = **5,501,500**

**Plan 2: Hash Join (`R` as build, `S` as probe)**

- **Input Costs:** 1,000 (scan R) + 500,000 (scan S) = 501,000
- **Hash Cost:** `0.05 * (1,000 + 500,000)` = 25,050
- **Materialization Cost:** `0.10 * 5,000` = 500
- **Total Cost:** 501,000 + 25,050 + 500 = **526,550**

Based on these estimates, the hash join is an order of magnitude cheaper than the nested loop join. The optimizer, seeing a cost of ~5.5 million versus ~526 thousand, would decisively choose the hash join. This decision hinges entirely on the structure of the cost functions and the quality of the cardinality estimates. A bad estimate for `output_rows` could have easily tipped the scales.

### Greedy choice of the next join

Having a cost model allows us to score any given plan. But which plans should we score? A query joining tables `A`, `B`, `C`, and `D` could be executed as `((A ⨝ B) ⨝ C) ⨝ D`, or `((C ⨝ A) ⨝ D) ⨝ B`, or any of thousands of other combinations. This is the classic join ordering problem. The number of possible arrangements, or join trees, grows factorially with the number of tables. Exhaustively generating and costing every single possibility is computationally infeasible for all but the most trivial queries.

Database systems therefore rely on heuristics—clever algorithms that search for a low-cost plan without guaranteeing it is the absolute, mathematically optimal one. One of the most intuitive and common heuristics is a **greedy algorithm**. A greedy algorithm makes the best-looking local choice at each step, hoping that a series of locally optimal decisions will lead to a globally optimal result.

BuzzDB implements a greedy join ordering strategy in its `chooseGreedyJoinOrder` method. The core idea is to build the join plan one table at a time, always choosing the next join that produces the smallest intermediate result. The intuition is powerful: if you can keep the intermediate data sets small at every step, you minimize the amount of work that subsequent operations have to do. A join that produces a billion intermediate rows, even if it's cheap to perform itself, saddles the rest of the query with a large amount of data to process. Conversely, a join that filters the data down to just a few rows early on is highly desirable.

The algorithm proceeds in rounds:

1. **Round 1: Find the best starting pair.** The optimizer considers every possible two-table join defined by the query's `WHERE` clause. It uses the cardinality estimation logic to predict the number of rows that would result from each of these initial joins. It then picks the join that produces the *fewest* output rows. The estimated cost is used as a tie-breaker if two potential joins produce the same number of rows.

2. **Subsequent Rounds: Add the next best table.** After the first round, we have a composite relation (the result of the first join). In each subsequent round, the optimizer looks for all the remaining tables that can be joined to this current composite relation. Again, it estimates the output size for each of these possible next joins and greedily picks the one that results in the smallest new composite relation.

3. **Termination:** This process repeats until all tables in the query have been added to the plan.

Suppose the only join predicates connect `t` to `mc`, `mc` to `mi`, and `mi` to `ci`. We use the abbreviations for `title`, `movie_companies`, `movie_info` and `cast_info`. The estimates for the first join are as follows.

| Pair | Estimated rows |
| --- | ---: |
| t, mc | 1,000,000 |
| mc, mi | 5,000,000 |
| mi, ci | 50,000 |

Once the procedure chooses `mi` and `ci`, the other two choices are forced. Only `mc` can be added without a Cartesian product. Only `t` remains.

```scheme tree
-: Add t: 400,000 rows
0: Add mc: 200,000 rows | 0: t
0: Join: 50,000 rows | 0: mc
0: mi | 0: ci
```

The procedure `chooseGreedyJoinOrder` retains the first choice in `best_first_step`. Its loop extends this one plan. The loop never asks whether the pair estimated at a million rows would have led to a cheaper complete plan.

### A trace of the optimizer

The driver `runImdbJoinOrdering` passes a vector, `propagated_trace`, to `chooseGreedyJoinOrder`. In `90-buzzdb.cpp` the query has nine table references, two of them to `info_type`. We can illustrate the decisions with the four tables above and a different set of estimates.

| Round | Candidate Join | Estimated Output Rows | Estimated Cost | Decision |
| :--- | :--- | :--- | :--- | :--- |
| **1** | `start(t) join(mc)` | 2,769,460 | 5,538,920 | |
| | `start(mc) join(t)` | 2,769,460 | 5,538,920 | |
| | `start(mc) join(mi)` | 14,835,700 | 29,671,400 | |
| | `start(mi) join(mc)` | 14,835,700 | 29,671,400 | |
| | `start(mi) join(ci)` | 36,291,300 | 72,582,600 | |
| | `start(ci) join(mi)` | 36,291,300 | 72,582,600 | |
| | `start(t) join(mi)` | **1,000** | 14,836,900 | **Chosen** |
| | `start(mi) join(t)` | **1,000** | 14,836,900 | |
| **2** | `join({t,mi} with mc)` | **1,000** | 17,406,300 | **Chosen** |
| **3** | `join({t,mi,mc} with ci)` | **1,000** | 53,700,000 | **Chosen** |

Consider this trace.

**Greedy Round 1:** The optimizer evaluates every possible starting pair. It considers joining `t` and `mc`, `mc` and `mi`, `mi` and `ci`, and `t` and `mi`. For each pair, it considers both orderings (e.g., `t` as the outer/build table and `mc` as the inner/probe, and vice-versa). In this first round, the physical algorithm (hash vs. NLJ) doesn't significantly change the output cardinality estimate, so the symmetric pairs have identical `rows` and `cost` estimates.

The results are striking. The `t ⨝ mi` join is estimated to produce only 1,000 rows, while all other options are predicted to produce millions. This is an incredibly selective join, and the greedy algorithm immediately latches onto it. Even though its estimated *cost* is higher than the `t ⨝ mc` join, the algorithm prioritizes the smallest intermediate result. The log confirms the choice: `Choice: start(t) join(mi) (rows=1000 cost=1.48369e+07)`. The optimizer has its starting point: the combined relation `{t, mi}`.

**Greedy Round 2:** The set of joined tables is now `{t, mi}`. The optimizer searches for any remaining tables that connect to this set. Looking at the query's join conditions, `mc` connects to `t`, and `ci` connects to `mi`. The optimizer evaluates both possibilities. The trace only shows one candidate, `join({t,mi} with mc)`, which is estimated to also produce 1,000 rows. This implies that the other candidate, joining with `ci`, was estimated to produce more. The optimizer greedily chooses to add `mc` to the set. The new composite relation is `{t, mi, mc}`.

**Greedy Round 3:** The only table left is `ci`. The optimizer has no other choice. It adds `ci` to the plan.

The final join order chosen by the greedy search is `((t ⨝ mi) ⨝ mc) ⨝ ci`. This entire decision process, which determines how a potentially multi-second query will run, was driven by a simple heuristic: at every step, make the join that keeps the intermediate data as small as possible. The quality of that decision rests entirely on the accuracy of the cardinality estimates that predict those intermediate sizes.

### Dynamic programming

BuzzDB's greedy algorithm is fast, intuitive, and often produces excellent results. However, it has a potential weakness inherent in all greedy approaches: it can get stuck in a local optimum and miss a better global solution. A choice that looks best in the first step might lead to a series of subsequent choices that are far from ideal.

The classic academic solution to the join ordering problem, pioneered in the System R project in the 1970s, is based on **dynamic programming**. This approach is more exhaustive than a greedy search but still avoids the full combinatorial explosion.

The core idea of dynamic programming is to solve a complex problem by breaking it down into a collection of simpler subproblems. For join ordering, it works as follows:

1. **Size 1:** Find the best plan to access each individual table (e.g., a full table scan or an index scan).
2. **Size 2:** Find the best plan for every possible pair of tables (e.g., `A ⨝ B`, `A ⨝ C`, `B ⨝ C`). It does this by considering joining the best plans from Size 1.
3. **Size 3:** Find the best plan for every possible triplet of tables (e.g., `{A, B, C}`). To find the best plan for `{A, B, C}`, it considers all ways to form it from a Size 2 plan and a Size 1 plan:
    * (Best plan for `{A, B}`) ⨝ C
    * (Best plan for `{A, C}`) ⨝ B
    * (Best plan for `{B, C}`) ⨝ A
    It calculates the cost of all three options and keeps only the best one for the subset `{A, B, C}`.
4. **Continue:** This process continues, building up optimal plans for larger and larger subsets of tables, until it has found the best plan for the full set of tables in the query.

The key is that at each stage `k`, it only needs to remember the single best plan for each `k`-table subset. This pruning prevents the search space from growing uncontrollably.

Dynamic programming is guaranteed to find the optimal plan *according to the cost model*. However, this guarantee comes at a price. The number of subsets grows exponentially, so the algorithm's runtime and memory usage can become prohibitive for queries with many joins (e.g., more than 10-15).

BuzzDB's greedy algorithm represents a common engineering trade-off. It sacrifices the guarantee of optimality for speed and simplicity. For most queries, the plans it finds are very good, and it finds them much faster than a full dynamic programming approach would. This allows the optimizer to make quick decisions for common queries while still being able to handle complex queries with dozens of joins where dynamic programming would be too slow. The choice between these strategies highlights a recurring theme in database systems: the constant search for the right balance between perfect, provable solutions and fast, effective heuristics.

> #### Check Your Understanding
>
> **Question:** What is a potential problem with a greedy join ordering algorithm? Describe a hypothetical scenario with tables A, B, C, and D where picking the best local choice at each step leads to a suboptimal global plan. Assume the cost of a plan is proportional to the sum of the sizes of all intermediate results.

## Testing an optimizer

There are at least three tests of an estimate. How near was it to the actual number of rows? Did it affect the choice of plan? How long did the chosen plan take? These questions have different answers and require different observations.

BuzzDB compares an estimator using the statistics of the base tables with one that propagates statistics through intermediate results. We can inspect the numbers, the two join orders and the times separately.

#### `runImdbJoinOrdering` in `90-buzzdb.cpp:7151-7195` <a id="ch27-runimdbjoinordering-7151-7195"></a>

The driver reports estimation error separately from execution time. It clears the buffer pool before timing each plan.

```cpp {7159,7163,7174-7175,7180-7181,7188}
7151	    db.optimizer().printJoinOrderPlan(
7152	        "Base-table MCV optimizer order",
7153	        basic_plan
7154	    );
7155	    db.optimizer().printJoinOrderPlan(
7156	        "Propagated-stats optimizer order",
7157	        propagated_plan
7158	    );
7159	    db.optimizer().printFinalJoinQError(
7160	        "Base-table MCV final join q-error",
7161	        basic_plan
7162	    );
7163	    db.optimizer().printFinalJoinQError(
7164	        "Propagated-stats final join q-error",
7165	        propagated_plan
7166	    );
7167	
7168	    auto basic_join_kinds =
7169	        db.optimizer().physicalJoinKindsForPlan(basic_plan);
7170	    auto propagated_join_kinds =
7171	        db.optimizer().physicalJoinKindsForPlan(propagated_plan);
7172	    std::cout << "\nQuery time comparison "
7173	              << "(buffer pool cleared before each run):" << std::endl;
7174	    db.clearBufferPool();
7175	    auto basic_result = executeJoinQueryInTransaction(
7176	        db,
7177	        basic_plan.components,
7178	        &basic_join_kinds
7179	    );
7180	    db.clearBufferPool();
7181	    auto propagated_result = executeJoinQueryInTransaction(
7182	        db,
7183	        propagated_plan.components,
7184	        &propagated_join_kinds
7185	    );
7186	    printTimedQueryResult("Base-table MCV optimizer", basic_result);
7187	    printTimedQueryResult("Propagated-stats optimizer", propagated_result);
7188	    if (basic_result.result.row_count != propagated_result.result.row_count) {
7189	        throw std::runtime_error("Join reordering changed the query result.");
7190	    }
7191	
7192	    std::cout << "\nResult: Propagating estimated row, NDV, uniqueness,"
7193	              << " and MCV stats through joins improves the cardinality"
7194	              << " estimates used by the same greedy search.\n";
7195	}
```

#### `qError, formatQError` in `90-buzzdb.cpp:3994-4010` <a id="ch27-qerror-formatqerror-3994-4010"></a>

A utility function to calculate the q-error, a standard metric for measuring the accuracy of cardinality estimates. This provides a quantitative way to evaluate the quality of the optimizer's predictions.

```cpp {3995-3996,3998-3999,4001}
3994	double qError(double estimate, double actual) {
3995	    if (estimate == 0.0 && actual == 0.0) {
3996	        return 1.0;
3997	    }
3998	    if (estimate <= 0.0 || actual <= 0.0) {
3999	        return std::numeric_limits<double>::infinity();
4000	    }
4001	    return std::max(estimate / actual, actual / estimate);
4002	}
4003	
4004	std::string formatQError(double estimate, double actual) {
4005	    double value = qError(estimate, actual);
4006	    if (std::isinf(value)) {
4007	        return "inf";
4008	    }
4009	    return formatEstimate(value);
4010	}
```

See [`estimateJoinedRelationStats` (lines 5018-5043)](#ch27-queryoptimizer-estimatejoinedrel-4998-5043).

### The q-error of an estimate

Before we can evaluate our optimizer, we need a metric. What does it mean for an estimate to be "good"? A simple difference, `actual - estimate`, isn't useful. If the true cardinality is 1,000,000 rows, an estimate of 1,000,050 is accurate—an error of just 0.005%. But if the true cardinality is 100 rows, an estimate of 150 is much less impressive, with an error of 50%. The absolute difference of 50 is the same in both cases, but the relative impact is different.

Furthermore, we need a metric that treats overestimates and underestimates symmetrically. An optimizer that predicts 10 rows when the actual result is 1,000 is just as wrong as one that predicts 1,000 when the actual is 10. In both cases, the optimizer is off by a factor of 100, and this error will propagate through the rest of the plan, likely leading to a poor choice.

A standard metric used in database research to capture these properties is the **q-error**. It is defined as the maximum of the ratio of the estimate to the actual, and its inverse.

> q-error = max(estimate / actual, actual / estimate)

If the estimate is perfect, then `estimate == actual`, and the q-error is `max(1.0, 1.0)`, which is 1.0. A q-error of 1.0 represents a perfect estimate. As the estimate diverges from the actual value, the q-error grows.

Consider our two "factor of 100" errors:
- **Overestimate:** Estimate = 1,000, Actual = 10.
    q-error = `max(1000 / 10, 10 / 1000)` = `max(100, 0.01)` = 100.
- **Underestimate:** Estimate = 10, Actual = 1,000.
    q-error = `max(10 / 1000, 1000 / 10)` = `max(0.01, 100)` = 100.

The q-error correctly scores both of these estimates as being equally bad. The metric is always greater than or equal to 1.0, and the higher the value, the worse the estimate.

BuzzDB implements this metric in a straightforward helper function (see [`qError`, lines 3994-4001](#ch27-qerror-formatqerror-3994-4010)).

The implementation handles two edge cases. If both the estimate and the actual are zero, it's considered a perfect estimate and returns 1.0. If either is zero (or negative) while the other is not, the estimate is infinitely wrong, so it returns `infinity`. Otherwise, it computes the ratio and its inverse and returns the larger of the two, exactly matching our formula. With this tool in hand, we can now quantitatively score our optimizer's predictions.

> #### True or false?
>
> For positive row counts, exchanging the estimate and the observation changes the q-error whenever they differ.
>
> **False.** The two ratios exchange places. Their maximum is unchanged.

### Estimates with and without propagation

The driver `runImdbJoinOrdering` compares two ways of estimating the sizes of intermediate results. In both cases it uses a greedy search.

For a smaller example suppose that a title `t` names a production company `cn`, and that a cast entry `ci` gives both a title and a person `n`. We want the people who appeared in titles made by a specified company. The direct link from title to company is an assumption of this example.

The experiment proceeds as follows:
1. Load the IMDB dataset.
2. Run `ANALYZE` on all tables to gather base statistics.
3. Invoke the optimizer twice to find a join order for the same query.

The difference concerns the statistics used after the first join.

**Strategy 1: Basic MCV-Only Estimation**
The first strategy, implemented in `chooseBasicMcvGreedyJoinOrder`, uses a simple greedy algorithm. At each step, it considers joining another table to the current intermediate result. To estimate the size of this potential join, it *only* looks at the base-table statistics collected by `ANALYZE`. For example, when estimating the join between `(title ⨝ cast_info)` and `name`, it uses the original statistics for `title`, `cast_info`, and `name`. It makes no attempt to model how the statistical properties of the data change after the first join between `title` and `cast_info`. This is a limitation, as the distribution of `cast_info.person_id` values in the intermediate result is different from its distribution in the original `cast_info` table.

**Strategy 2: Propagated Statistics Estimation**
The procedure `chooseGreedyJoinOrder` computes a `RelationStats` for each intermediate result. For example, the estimate of the number of distinct join keys cannot exceed either input's number of distinct keys, or the number of rows in the result ([lines 5023-5026](#ch27-queryoptimizer-estimatejoinedrel-4998-5043)). Using the new counts in the next estimate is called **statistics propagation**.

Here are two possible plans for the smaller example. Both use the same three equalities: the title ID in `ci` identifies `t`, the company ID in `t` identifies `cn`, and the person ID in `ci` identifies `n`.

```scheme tree
-: Base counts: 1,000,000 rows
0: Add cn | 0: n
0: Join t and ci | 0: cn
0: t | 0: ci
```

```scheme tree
-: Propagated: 10,531.14 rows
0: Add ci | 0: n
0: Join t and cn | 0: ci
0: t | 0: cn
```

The second plan can eliminate titles belonging to other companies before reading their cast entries in the join. Whether this saves work depends in part on the number of such entries.

### Row counts and running times

Suppose both plans return 10,532 rows. For the first estimate the q-error is 1,000,000 divided by 10,532.

```lab qerror 2
Error in the final join estimate
Estimated: 1000000 rows
Observed: 10532 rows
Q-error | [94.95]
```

The second estimate misses by 0.86 of a row. Its q-error is a little greater than one and prints as 1.00 to two decimal places.

The following figures are illustrative, including the times. They are not measurements of the nine-reference query. The ratio of times is about 8.7. Agreement of the two counts would not suffice to establish agreement of the answers. We would have to compare the rows with their multiplicities.

| Optimizer Strategy | Chosen Join Order | Final Estimate | Actual Cardinality | q-error | Execution Time (s) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Basic MCV | `(t ⨝ ci) ⨝ cn ⨝ n` | 1,000,000 | 10,532 | 94.95 | 1.83 |
| Propagated Stats | `(t ⨝ cn) ⨝ ci ⨝ n` | 10,531.14 | 10,532 | 1.00 | 0.21 |

The first plan joins `t` to `ci` and the second joins `t` to `cn`. By the time the final row count is known, the cost of that choice has already been incurred. To explain the difference in time we would examine the intermediate counts and the work done to produce them.

### Sources of estimation error

`ANALYZE` gives us a description of the tables at a particular time. Even a freshly collected description leaves things out. Here are three places to look when the row counts in a plan bear little resemblance to the ones we measure:

* **Stale Statistics:** The entire process begins with `ANALYZE`. If the data in the tables has changed significantly since `ANALYZE` was last run—for example, after a large data import or deletion—the optimizer is working with outdated information. Its estimates will be based on a past reality, not the current state of the database, and its plan choices will suffer accordingly.
* **Correlated Data:** Our estimation formulas largely assume that the values in different columns are independent. This is often not true. For example, in a customer table, the `city` column is highly correlated with the `state` column. A query with `WHERE city = 'Seattle' AND state = 'CA'` should return zero rows. An optimizer assuming independence would estimate the selectivity of each predicate separately and multiply them, predicting a small but non-zero result. This error can lead it to misjudge the size of an intermediate result and make a poor join ordering decision.
* **Complex predicates:** The count of distinct names alone does not say how many begin with a given prefix. For a user-supplied function we may lack even this much information about its arguments and results.

An estimate earns its keep when it helps us choose between plans. If we expect 60 actors for a film and there turn out to be 50, we'd probably still start with that film. A perfectly accurate count is less helpful if the optimizer never considers starting there.

> #### Check Your Understanding
>
> 1.  An optimizer estimates a join will produce 50 rows, but it actually produces 2,000. What is the q-error of this estimate?
> 2.  Another optimizer estimates a join will produce 800,000 rows, but it actually produces 20,000. What is the q-error? Which of the two optimizers made a better prediction?
> 3.  Imagine the `runImdbJoinOrdering` experiment was run on a database where the `ANALYZE` command had not been executed for over a year, during which time the `company_name` table grew by a factor of 100. How might this affect the plan chosen by the "Propagated-Stats" optimizer? Explain your reasoning.

## Key Terms

### Summarizing a column

**Cardinality.** The number of rows a relation or an operator produces. The optimizer has to choose a plan before it knows most intermediate cardinalities.

**Number of distinct values (NDV).** The number of different values in a column. The [statistics collector](#ch27-queryoptimizer-analyzetable-4767-4819) counts a repeated key once for this statistic but many times for its frequency.

**Most common values (MCVs).** Values whose frequencies are stored individually. BuzzDB's [equality estimator](#ch27-queryoptimizer-estimateequalityf-5252-5284) uses the remaining rows and distinct values for the rest.

**Histogram.** A set of buckets summarizing a distribution. A narrow range crossing a bucket boundary may require estimating two partial buckets.

### Judging a prediction

**Independence assumption.** Treating one condition as leaving the other condition's selectivity unchanged. It can fail even when the estimates for the individual conditions are exact.

**Q-error.** For two positive counts, the larger divided by the smaller. [The metric](#ch27-qerror-formatqerror-3994-4010) measures the size of a multiplicative error without telling us its direction.

**Cost model.** A rule for translating estimated work into comparable units. The [join costs](#ch27-nestedloopjoincost-hashjoincost-4718-4754) guide a choice; their values are not elapsed milliseconds.

## Exercises

### The part of the cast we didn't count

A table has 1,000 rows and twelve distinct role codes. The MCV list contains only actor (400 rows) and director (100). There are no nulls.

1. Apply [the equality estimator](#ch27-queryoptimizer-estimateequalityf-5252-5284) to actor and to stunt, a code known to occur but absent from the list. Account for every row of probability mass.
2. Stunt actually occurs ten times. Compute its Q-error. Could a different unlisted code occur 200 times without contradicting these statistics?

### Popular on opposite sides

One input has eight copies of key A and two of B. The other has one A and nine B. The join keeps every matching pair.

1. Compare [the NDV estimate](#ch27-queryoptimizer-estimatejoinrows-4966-4984) with the exact output count and compute Q-error.
2. Swap the two frequencies on the right. Which inputs to the estimator changed? Explain why one prediction can now err in the opposite direction.

### The festival circuit

Of 10,000 films, 2,000 were screened at a particular festival and 500 won a prize there. Every prizewinner was screened there.

1. Estimate the number satisfying both predicates under independence. Compare with the actual count and give the conditional probability of a prize given a screening.
2. A downstream operator chooses a small in-memory table for estimates at or below 200 rows. Which statistic would help it avoid a bad choice here?

### Cumulative Problem: Two descriptions of the same film

Of 1,000 films, 100 are silent and 100 are black and white. There are four credits per film. A query joins the films satisfying both conditions to their credits.

1. Give the estimated number of joined rows assuming independence. Construct two assignments of the attributes, one with one film in common and the other with all 100 in common. Compute both q-errors.
2. The hash table can hold 25 film rows. Describe the consequence of the estimation error for a join that builds on the selected films. What one further count would settle the matter?

## Recommended Papers

### Spending a limited statistics budget

[Improved Histograms for Selectivity Estimation of Range Predicates](https://doi.org/10.1145/233269.233342)

Viswanath Poosala, Peter J. Haas, Yannis E. Ioannidis, and Eugene J. Shekita. *SIGMOD*, 1996.

A count for a particular date settles an equality query for that date. A count for a month settles a range query for the whole month. The choice of boundaries determines which other queries require an assumption about the distribution within a bucket.

### When a mistake changes a plan

[How Good Are Query Optimizers, Really?](https://doi.org/10.14778/2850583.2850594)

Viktor Leis et al. *Proceedings of the VLDB Endowment*, 2015.

One can supply the optimizer with the actual sizes of intermediate results and leave its cost formulas alone. A bad choice that persists in this experiment cannot be attributed solely to an error in estimating those sizes.
