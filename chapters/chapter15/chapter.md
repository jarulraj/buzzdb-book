# Chapter 15: Column Stores and Analytical Execution

A column store puts values from the same field together. That layout changes how many pages a report reads, how well the data compresses, and how many values a processor can handle at once.

## The Two Worlds of Data: OLTP vs. OLAP

The shipping clerk and the CEO both need the orders table. The clerk needs one order at a time, address and all. The CEO wants to know how much revenue came from electronics in North America last holiday season. We can leave every shipping address out of that calculation.

In a file of complete rows, leaving a field out of the calculation is easy. Leaving it out of the read is harder. The bytes of the address come along on the same page as the price, taking up room we could have used for more prices.

These are typical **online transaction processing (OLTP)** and **online analytical processing (OLAP)** workloads. BuzzDB's column-store experiment gives us a particularly fair comparison: it runs the same calculation on the same data laid out two different ways.

#### `main` in `z-columnar.cpp:228-272` <a id="ch15-main-228-272"></a>

The main driver of the z-columnar experiment, which times and compares the performance of an analytical query on both row-oriented and column-oriented storage layouts, printing the I/O counts for each.

```cpp {242,244,246,255-256,258}
228	int main() {
229	    std::vector<std::vector<int>> data;
230	    generateData(data);
231	    storeData(data);
232	    std::cout << "Data generated and stored." << std::endl;
233	
234	    std::cout << "PAGE SIZE: " << PAGE_SIZE << "\n";
    ...
242	    int rowPagesRead = 0;
243	    auto start = std::chrono::high_resolution_clock::now();
244	    auto [countFilteredRows, rowStorageResult] = queryRowStorage(rowPagesRead);
245	
246	    double selectivity = static_cast<double>(countFilteredRows) / NUM_ROWS;
247	    std::cout << "Filter Selectivity: " << selectivity << std::endl;
248	
249	    auto end = std::chrono::high_resolution_clock::now();
250	    std::chrono::duration<double> rowStorageTime = end - start;
251	    std::cout << "Row Storage Query Result: " << rowStorageResult << std::endl;
252	    std::cout << "Row Storage Query Time: " << rowStorageTime.count() << " seconds" << std::endl;
253	
254	    // Measure and display the performance of columnar storage with late materialization
255	    int filterPagesRead = 0;
256	    int aggregatePagesRead = 0;
257	    start = std::chrono::high_resolution_clock::now();
258	    auto columnarStorageResult = queryColumnarStorage(filterPagesRead, aggregatePagesRead);
259	    end = std::chrono::high_resolution_clock::now();
260	    std::chrono::duration<double> columnarStorageTime = end - start;
261	    std::cout << "Columnar Storage Query Result: " << columnarStorageResult << std::endl;
262	    std::cout << "Columnar Storage Query Time: " << columnarStorageTime.count() << " seconds" << std::endl;
263	
264	    std::cout <<"\n\nPages Read: \n";
265	
266	    std::cout << "Total Row Storage Pages Read: " << rowPagesRead << std::endl;
267	    std::cout << "Filter Pages Read: " << filterPagesRead << std::endl;
268	    std::cout << "Aggregate Pages Read: " << aggregatePagesRead << std::endl;
269	    std::cout << "Total Columnar Storage Pages Read: " << (filterPagesRead + aggregatePagesRead) << std::endl;
270	
271	    return 0;
272	}
```

### The World of Transactions (OLTP)

OLTP systems are the operational backbone of modern organizations. They are the engines behind airline reservation systems, banking applications, point-of-sale terminals, and e-commerce checkouts. Their primary purpose is to record and manage the daily transactions that drive the business.

The defining characteristic of an OLTP workload is the nature of its queries. They are typically simple, predictable, and target a very small number of records. Think of common operations:
*   **Create:** A new user signs up for an account (`INSERT`).
*   **Read:** Retrieve a specific customer's shipping address (`SELECT` with a `WHERE` clause on a primary key).
*   **Update:** Change the status of an order from "processing" to "shipped" (`UPDATE`).
*   **Delete:** A user removes an item from their shopping cart (`DELETE`).

These operations are highly concurrent. Thousands of users or automated systems may be issuing transactions simultaneously. Therefore, the primary performance metric for an OLTP system is not how fast it can answer one massive query, but how many of these small transactions it can process per second (TPS). High throughput and low latency are paramount.

To achieve this, OLTP databases are almost universally built on a **row-oriented storage** model. In this model, all the attributes for a single record (or "row") are stored contiguously on disk. For example, a `Customer` record might store `CustomerID`, `FirstName`, `LastName`, `Address`, and `PhoneNumber` all next to each other in memory and on the storage device. This is incredibly efficient for OLTP workloads. When you need to retrieve all the information for customer #54321, the database can perform a single read operation to fetch the entire row. It doesn't have to jump around to different locations to piece the record together. This design minimizes disk I/O for the point-queries that dominate transactional systems.

Furthermore, data in OLTP systems is typically organized into a highly **normalized** schema. Normalization is a database design technique that reduces data redundancy and improves data integrity by dividing larger tables into smaller, well-structured tables. For example, instead of storing a customer's full address in every order they place, we would store a `CustomerID` in the `Orders` table, which acts as a foreign key pointing to a single, authoritative record in the `Customers` table. This ensures that if a customer updates their address, it only needs to be changed in one place, guaranteeing consistency. While this requires joining tables to reconstruct a full picture, these joins are fast for OLTP queries that are already focused on a specific customer or order via an index.

### The World of Analysis (OLAP)

While OLTP systems are focused on *running* the business, OLAP systems are designed to *understand* it. They answer the "big picture" questions posed by business analysts, data scientists, and executives. These are not the rapid-fire queries of an operational system but deep, exploratory dives into historical data.

An OLAP query typically has two main parts:
1.  **Filtering:** It scans a huge number of rows, but only considers those that meet specific criteria (e.g., sales from the "Electronics" category, in the "North America" region, during "Q4").
2.  **Aggregation:** It performs a calculation—like `SUM`, `COUNT`, `AVG`—over a specific column for all the rows that passed the filter (e.g., `SUM(Revenue)`).

The query at the heart of the BuzzDB experiment in `z-columnar.cpp` is a perfect example of a classic OLAP workload. The program first generates a large dataset and then runs a query that filters rows based on the value in one column and calculates the sum of values in another column (see [`main`, lines 244-258](#ch15-main-228-272)).

The goal of this experiment is not to measure transactions per second, but to compare the total time taken (`rowStorageTime` vs. `columnarStorageTime`) to answer this single, complex question. This is the core performance metric for OLAP systems: query response time. An analyst might be willing to wait a few seconds, or even minutes, for a particularly complex query, but a response time of hours is often unacceptable.

Notice the access pattern. The query needs to read one column (`column_A`) for every single row in the table to see if it meets the filter condition. Then, for the rows that pass, it needs to read a different column (`column_B`) to perform the aggregation. It has absolutely no interest in any of the other columns that might exist in the table. This is a critical observation. If our data is stored in a row-oriented layout, the database has no choice but to load entire rows from disk into memory, even though it will immediately discard most of the data it just read. This wasted I/O is a primary reason why traditional OLTP databases perform poorly on analytical workloads.

### Why One Size Doesn't Fit All

The fundamental conflict between OLTP and OLAP arises from their diametrically opposed access patterns. OLTP wants to read and write *all columns* for a *few rows*, while OLAP wants to read a *few columns* for *all rows*. A database architecture optimized for one will inevitably be suboptimal for the other.

This tension manifests in several key areas:

*   **Disk I/O:** As we've seen, row-oriented storage is ideal for OLTP's record-at-a-time access. For an OLAP query that only needs two columns out of twenty, a row-store will wastefully read the eighteen unnecessary columns from disk. The BuzzDB experiment is designed to quantify this exact cost. The [`main` (lines 266-269)](#ch15-main-228-272) function carefully tracks the number of pages read by each storage strategy.

    We will see in a later section how a column-oriented layout can dramatically reduce the total pages read for this query by only accessing the pages containing the two columns it actually needs.

*   **Concurrency:** OLTP systems rely on sophisticated locking mechanisms to allow thousands of short transactions to run concurrently without corrupting the data. A long-running OLAP query that scans an entire table can acquire locks that block these critical operational transactions for an unacceptably long time, effectively grinding the business to a halt.

*   **Data Model:** The normalized schemas that prevent update anomalies in OLTP systems become a liability for OLAP. Answering a simple business question might require joining ten or fifteen tables, which is computationally expensive and difficult for analysts to write.

This inherent conflict led to the widespread practice of maintaining two separate systems: an OLTP database for live operations and a separate **data warehouse** or **data lake** optimized for analytics. Data is periodically extracted from the OLTP system, transformed into a more analysis-friendly format, and loaded into the data warehouse (a process known as ETL). This separation allows each system to be optimized for its specific workload without interference.

The following table summarizes the key distinctions between these two worlds.

| Dimension             | OLTP (Online Transaction Processing)                               | OLAP (Online Analytical Processing)                                |
| --------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| **Primary Goal**      | Run the business; record and process daily operations              | Understand the business; support decision-making and reporting     |
| **Workload**          | High volume of simple, repetitive transactions (read, insert, update) | Low volume of complex, ad-hoc queries (scans, aggregations)        |
| **Unit of Work**      | A single transaction, often touching a few rows                    | A single large query, often touching millions of rows              |
| **Data Scope**        | Current, up-to-the-minute operational data                         | Historical and aggregated data, often spanning years               |
| **Users**             | End-users, clerks, automated systems (thousands of concurrent users) | Business analysts, data scientists, executives (few concurrent users) |
| **Performance Metric**| Transactions per second (TPS), low latency                         | Query response time, throughput of large queries                   |
| **Typical Data Model**| Highly normalized (e.g., 3NF) to ensure data integrity            | Denormalized (e.g., Star Schema) to simplify and speed up queries  |

### Conceptual Modeling for Analysis: The Star Schema

Since the normalized schemas of OLTP systems are poorly suited for analytics, a different approach to data modeling is needed for data warehouses. The most common and influential model is the **star schema**. It gets its name from its visual appearance: a central table connected to several other tables, resembling a star.

The two components of a star schema are:

1.  **Fact Table:** This is the large central table that contains the quantitative measurements or "facts" about the business. A fact is typically a numeric value that can be aggregated, such as `SalesAmount`, `UnitsSold`, or `Profit`. The fact table also contains foreign keys that link to the surrounding dimension tables. Fact tables can be enormous, often containing billions or even trillions of rows.

2.  **Dimension Tables:** These are smaller tables that surround the fact table. They contain the descriptive attributes, or "dimensions," that provide context for the facts. Dimensions are the "who, what, where, when, and why" of the data. Examples include `DimProduct` (with attributes like `ProductName`, `Category`, `Brand`), `DimDate` (with `Year`, `Quarter`, `Month`, `DayOfWeek`), and `DimStore` (with `StoreName`, `City`, `Region`).

A simple star schema for a retail business might look like this:

```
      +------------------+
      |    DimProduct    |
      |------------------|
      | ProductKey (PK)  |
      | ProductName      |
      | Category         |
      +------------------+
              |
              |
+-------------+-------------+      +----------------+
|         FactSales         |------|    DimStore    |
|---------------------------|      |----------------|
| ProductKey (FK)           |      | StoreKey (PK)  |
| DateKey (FK)              |      | StoreName      |
| StoreKey (FK)             |      | City           |
| UnitsSold                 |      | Region         |
| Revenue                   |      +----------------+
+---------------------------+
              |
              |
      +------------------+
      |     DimDate      |
      |------------------|
      | DateKey (PK)     |
      | FullDate         |
      | Quarter          |
      | Year             |
      +------------------+
```

This denormalized structure is highly optimized for OLAP queries. Let's revisit our CEO's question: "What was our total revenue for electronics in North America during the last holiday season?" Using the star schema, this translates into a relatively simple SQL query:

```sql
SELECT SUM(f.Revenue)
FROM FactSales f
JOIN DimProduct p ON f.ProductKey = p.ProductKey
JOIN DimStore s ON f.StoreKey = s.StoreKey
JOIN DimDate d ON f.DateKey = d.DateKey
WHERE p.Category = 'Electronics'
  AND s.Region = 'North America'
  AND d.Year = 2023
  AND d.Quarter = 'Q4';
```

The query logic is straightforward: join the central fact table with the relevant dimension tables, filter on the descriptive attributes in the dimensions, and aggregate the metric in the fact table. This model is not only efficient for the database to execute but also intuitive for analysts to understand and query.

---

#### Check Your Understanding

1.  For each of the following database operations, classify it as primarily OLTP or OLAP and briefly explain your reasoning.
    *   A customer withdrawing cash from an ATM.
    *   A marketing team generating a report of the top 10 most-viewed products by customers aged 18-25 in the last month.
    *   A university registrar's system enrolling a student in a course.
    *   A city planning department analyzing traffic patterns across all major intersections over the past five years to decide where to build a new bridge.

2.  Imagine you are designing a data warehouse for a hospital. The goal is to analyze patient visits. The key metrics to track are the `cost_of_visit` and `length_of_stay_in_days`. The analysis should be sliceable by patient demographics (age group, gender), diagnosis (e.g., 'influenza', 'fracture'), and the attending physician. Sketch a simple star schema for this scenario, identifying the central fact table and at least three dimension tables.

---

By understanding the fundamental split between transactional and analytical workloads, we can appreciate why a single database architecture cannot serve both masters well. The pressures of OLAP—queries that scan vast histories but only touch a few columns—demand a different approach to storing data on disk. Having established this motivation, we are now ready to explore the physical storage layout that revolutionized analytical databases: the column store.

## A New Foundation: Column-Oriented Storage

In the world of analytical databases, where queries scan millions or billions of rows to compute aggregates, the single greatest performance bottleneck is often the time it takes to move data from disk into memory. A typical analytical query, such as calculating the total sales for a specific product category, might only need to access two or three columns from a table that has dozens. If the database is forced to read the entire table—every row and every column—just to answer this simple question, it spends the vast majority of its time reading data that it will immediately discard. This is not just inefficient; at scale, it is prohibitively slow.

This problem stems from a fundamental decision in database design: how to arrange data on disk. For decades, the dominant model, born from the needs of transactional workloads, was the *row-oriented* store. In this model, all the attributes for a single record, or tuple, are stored together contiguously. The first row's data is followed by the second row's data, and so on. This is a natural and intuitive way to store records, and it is highly efficient for queries that need to access an entire row at once, like fetching a user's complete profile or an entire order's details.

However, for analytical queries, this layout is deeply suboptimal. The act of reading a single column value requires reading all the other columns in the same row that happen to be stored next to it on the disk page. This observation led to a simple but profound idea: what if we organized the data on disk differently? Instead of storing rows together, what if we stored *columns* together? This is the core principle of a *column-oriented* database. By physically grouping all the values for a single attribute, a query can read only the specific columns it needs, dramatically reducing the amount of I/O required. This section will explore this foundational shift in storage architecture, using a BuzzDB experiment to demonstrate its powerful real-world impact.

Source excerpts:

#### `storeData` in `z-columnar.cpp:65-109` <a id="ch15-storedata-65-109"></a>

Demonstrates how to persist the same logical table into two different physical layouts: a single file for row-wise storage and multiple files (one per column) for columnar storage.

```cpp {77-80,100-103}
65	void storeData(const std::vector<std::vector<int>>& data) {
66	    std::ofstream rowFile("row_storage.dat", std::ios::binary);
67	    std::vector<std::ofstream> colFiles(NUM_COLS);
68	    for (int i = 0; i < NUM_COLS; ++i) {
69	        colFiles[i].open("column_storage_" + std::to_string(i) + ".dat", std::ios::binary);
70	    }
71	
72	    int rowBytesWritten = 0;
73	    std::vector<int> colBytesWritten(NUM_COLS, 0);
    ...
76	
77	    for (const auto& row : data) {
78	        // Write row-wise data
79	        rowFile.write(reinterpret_cast<const char*>(row.data()), row.size() * sizeof(int));
80	        rowBytesWritten += row.size() * sizeof(int);
81	        if (rowBytesWritten >= PAGE_SIZE) {
82	            rowBytesWritten = 0;
83	        }
84	    }
85	
    ...
99	
100	    for (const auto& row : data) {
101	        for (int j = 0; j < NUM_COLS; ++j) {
102	            colFiles[j].write(reinterpret_cast<const char*>(&row[j]), sizeof(int));
103	            colBytesWritten[j] += sizeof(int);
104	            if (colBytesWritten[j] >= PAGE_SIZE) {
105	                colBytesWritten[j] = 0;
106	            }
107	        }
108	    }
109	
```

#### `queryRowStorage` in `z-columnar.cpp:156-174` <a id="ch15-queryrowstorage-156-174"></a>

Implements an analytical query (filter and aggregate) on the row-oriented storage file. This function must read entire rows from disk, including columns not needed by the query.

```cpp {162,165-166}
156	std::pair<double, long long> queryRowStorage(int& pagesRead) {
157	    std::ifstream rowFile("row_storage.dat", std::ios::binary);
158	    long long sum = 0;
159	    int countFilteredRows = 0;
160	
161	    for (int startRow = 0; startRow < NUM_ROWS; startRow += ROWS_PER_PAGE) {
162	        auto page = readRowPage(rowFile, startRow, pagesRead);
163	        for (const auto& row : page) {
164	            //std::cout << row[FILTER_COLUMN] << "\n";
165	            if (row[FILTER_COLUMN] > FILTER_THRESHOLD) {
166	                sum += row[AGGREGATE_COLUMN];
167	                countFilteredRows++;
168	            }
169	        }
170	    }
171	
172	    rowFile.close();
173	    return {countFilteredRows, sum};
174	}
```

#### `queryColumnarStorage` in `z-columnar.cpp:177-206` <a id="ch15-querycolumnarstorage-177-206"></a>

Implements the same analytical query on the columnar storage files. It demonstrates the I/O advantage by reading only the two columns required for the query (the filter and aggregate columns).

```cpp {185,188-189,196-198}
177	long long queryColumnarStorage(int& filterPagesRead, int& aggregatePagesRead) {
178	    std::ifstream filterFile("column_storage_" + std::to_string(FILTER_COLUMN) + ".dat", std::ios::binary);
179	    std::ifstream aggregateFile("column_storage_" + std::to_string(AGGREGATE_COLUMN) + ".dat", std::ios::binary);
180	    long long sum = 0;
181	    std::unordered_map<int, std::vector<int>> pageOffsetMap;
182	
183	    // Read the filter column and collect row offsets for qualifying rows
184	    for (int startRow = 0; startRow < NUM_ROWS; startRow += INTS_PER_PAGE) {
185	        auto filterPage = readColumnPage(filterFile, startRow, filterPagesRead);
186	        for (size_t i = 0; i < filterPage.size(); ++i) {
187	            //std::cout << filterPage[i] << "\n";
188	            if (filterPage[i] > FILTER_THRESHOLD) {
189	                pageOffsetMap[startRow / INTS_PER_PAGE].push_back(i);
190	            }
191	        }
192	    }
193	
194	    // Read the aggregate column using the collected row offsets
195	    for (const auto& [pageIndex, offsets] : pageOffsetMap) {
196	        auto aggregatePage = readColumnPage(aggregateFile, pageIndex * INTS_PER_PAGE, aggregatePagesRead);
197	        for (const auto& rowIndex : offsets) {
198	            sum += aggregatePage[rowIndex];
199	        }
200	    }
201	
202	    filterFile.close();
203	    aggregateFile.close();
204	
205	    return sum;
206	}
```

See [`main` (lines 242-272)](#ch15-main-228-272).

### How Data Hits the Disk: Row vs. Column Layouts

To understand the performance implications of these two storage models, we must first visualize how they translate a logical table into a physical sequence of bytes on disk. Imagine a simple `Sales` table with three integer columns: `product_id`, `quantity`, and `price`.

A traditional row-oriented database would lay out this data tuple by tuple. The values for the first sale (`P1`, `Q1`, `Price1`) are stored together, followed by the values for the second sale (`P2`, `Q2`, `Price2`), and so on. When the database reads from disk, it fetches data in fixed-size blocks called pages. A single page in a row store will therefore contain a series of complete, but heterogeneous, tuples.

```text
-- Row-Oriented Storage Page --

| P1, Q1, Price1 | P2, Q2, Price2 | P3, Q3, Price3 | P4, Q4, Price4 | ... |
^------------------^
    One complete row
```

A column-oriented database takes a completely different approach. It "shreds" the logical table into its constituent columns and stores each column in a separate physical location, often in its own file. All the `product_id` values are stored together, contiguously. All the `quantity` values are stored together, and all the `price` values are stored together. A page in a column store contains a long, homogeneous sequence of values from a single column.

```text
-- Column-Oriented Storage Pages --

Page from 'product_id' file:
| P1 | P2 | P3 | P4 | P5 | P6 | P7 | P8 | P9 | P10 | P11 | P12 | ... |

Page from 'quantity' file:
| Q1 | Q2 | Q3 | Q4 | Q5 | Q6 | Q7 | Q8 | Q9 | Q10 | Q11 | Q12 | ... |

Page from 'price' file:
| Price1 | Price2 | Price3 | Price4 | Price5 | Price6 | ... |
```

The key insight here is that the logical relationship between the parts of a row—the fact that `P1`, `Q1`, and `Price1` all belong to the same sale—is maintained not by physical proximity but by their shared position, or implicit offset. The first value in the `product_id` file corresponds to the first value in the `quantity` file.

This is not just a conceptual model; it's precisely how BuzzDB implements the two storage formats in our experiment. The `storeData` function takes an in-memory table and persists it to disk in both layouts. First, it opens a single file for the row-wise data and a vector of files for the columnar data, one for each of the table's [`NUM_COLS` (lines 66-69)](#ch15-storedata-65-109) columns.

To write the row-oriented file, the function iterates through each row of the in-memory table and writes the entire row's data as a single, contiguous block. This directly creates the physical layout we diagrammed above, where all columns for a given row are adjacent on disk (see [`storeData`, lines 77-79](#ch15-storedata-65-109)).

To create the column-oriented files, the logic is inverted. The code still iterates through the rows, but for each row, it performs an inner loop through the columns. In each step of this inner loop, it writes a single integer value (`row[j]`) to the specific file corresponding to that column (`colFiles[j]`) (see [`storeData`, lines 100-102](#ch15-storedata-65-109)).

After this function runs, the same logical table exists on disk in two physically distinct formats. This setup allows us to execute the same analytical query against both layouts and measure the performance difference, isolating the impact of the storage architecture itself.

### The I/O Advantage in Action

Having stored our data in two different ways, we can now see how this choice affects query performance. The BuzzDB experiment focuses on a classic analytical query: scan a table, filter rows based on a value in one column, and compute an aggregate (a sum) over another column.

```sql
SELECT SUM(aggregate_column)
FROM table
WHERE filter_column > threshold;
```

Let's first examine how this query is executed on the row-oriented file. The [`queryRowStorage` (lines 161-163)](#ch15-queryrowstorage-156-174) function implements this logic. It must scan the entire `row_storage.dat` file, page by page.

The critical line is `readRowPage(...)`. This function call reads a 4096-byte page from disk into memory. Because of the row-oriented layout, this page contains a series of full tuples. The subsequent loop iterates through these in-memory tuples, checks the `FILTER_COLUMN`, and, if the condition passes, adds the value from the `AGGREGATE_COLUMN` to a running total.

The performance trap is subtle but severe. To access the two columns it actually needs, the query is forced to load all `NUM_COLS` columns for every single row in the table. In our experiment, where `NUM_COLS` is 8, this means that for every row processed, 6 columns' worth of data are read from disk only to be immediately ignored. The disk-to-memory bandwidth is saturated with useless data.

Now, consider the columnar approach in `queryColumnarStorage`. The function begins not by opening one file, but by opening the two specific files it needs: one for the filter column and one for the aggregate column ([lines 178-179](#ch15-querycolumnarstorage-177-206)).

From the very start, the query engine has avoided any interaction with the other six column files. The I/O operations that follow will only touch the data relevant to the query. The function proceeds by first scanning the `filterFile` to identify which rows satisfy the predicate. Then, it uses the positions of those matching rows to fetch the corresponding values from the `aggregateFile`. We will examine the mechanics of this two-phase process in the next subsection, but for now, the key takeaway is that only the data from `FILTER_COLUMN` and `AGGREGATE_COLUMN` is ever read from disk.

The [`main` (lines 266-269)](#ch15-main-228-272) function of the experiment quantifies this difference by tracking the number of pages read by each query. The results are stark.

Let's perform a back-of-the-envelope calculation to predict what these numbers should be. We can use the constants defined in the BuzzDB experiment:

| Constant | Value | Description |
| :--- | :--- | :--- |
| `PAGE_SIZE` | 4096 bytes | The size of a single disk I/O operation. |
| `NUM_COLS` | 8 | The number of columns in our logical table. |
| `sizeof(int)` | 4 bytes | The size of each column value. |
| `NUM_ROWS` | 1,000,000 | The total number of rows in the table. |

**Row Store I/O Calculation:**
1.  **Size of one row:** `NUM_COLS * sizeof(int)` = 8 * 4 = 32 bytes.
2.  **Rows per page:** `PAGE_SIZE / size of one row` = 4096 / 32 = 128 rows.
3.  **Total pages for the table:** `NUM_ROWS / rows per page` = 1,000,000 / 128 = 7,812.5. Since we must read whole pages, this rounds up to **7,813 pages**.

The `queryRowStorage` function must scan the entire table to find the qualifying rows, so it will read all 7,813 pages.

**Column Store I/O Calculation:**
1.  **Integers per page:** `PAGE_SIZE / sizeof(int)` = 4096 / 4 = 1,024 integers.
2.  **Pages per column file:** `NUM_ROWS / integers per page` = 1,000,000 / 1,024 = 976.56. This rounds up to **977 pages** for each column file.
3.  **Total pages read:** The query reads the entire filter column (977 pages) and the entire aggregate column (977 pages). The total is `977 + 977` = **1,954 pages**.

The calculation predicts that the column store will perform `1954 / 7813 ≈ 0.25` times the I/O of the row store. This makes perfect sense: the query needs 2 out of 8 columns, so it should only need to read 2/8ths (or 25%) of the data. When you run the BuzzDB experiment, the reported `pagesRead` counts will closely match these calculated values, providing concrete proof of the columnar I/O advantage. This reduction in I/O is the primary reason column stores can outperform row stores by orders of magnitude on analytical workloads.

### Late Materialization: Rebuilding Tuples on Demand

The I/O savings of the columnar approach are clear, but they introduce a new challenge. Once the data is shredded into separate column files, how does the query engine connect a value in the filter column to its corresponding value in the aggregate column? The `queryColumnarStorage` function demonstrates a powerful technique used by modern analytical engines to solve this problem: **late materialization**.

The term "materialization" refers to the process of reconstructing a full tuple from its separate column values. "Late" simply means that we postpone this reconstruction as long as possible—or, in many cases, avoid it entirely. Instead of rebuilding rows, the engine works with columns as vectors and passes positional information between processing stages.

Let's trace the execution of `queryColumnarStorage` to see this in action. The query operates in two distinct phases.

**Phase 1: Filtering and Collecting Offsets**

The first phase (lines 184-192) is responsible for scanning the filter column and identifying the rows that match the predicate (see [`queryColumnarStorage`, lines 181-189](#ch15-querycolumnarstorage-177-206)).

As the code iterates through the pages of the `filterFile`, it checks each value against `FILTER_THRESHOLD`. When a value passes the test, the engine does *not* immediately jump to the `aggregateFile` to fetch the corresponding value. Doing so would result in a series of small, random disk reads, which is extremely inefficient.

Instead, it records the *position* of the qualifying value. This position is stored in a `pageOffsetMap`. The map's key is the index of the page where the value was found, and the value is a list of offsets *within that page*. For example, an entry `pageOffsetMap[10] = {5, 83, 250}` signifies that on the 10th page of the filter column, the values at the 5th, 83rd, and 250th positions met the filter criteria. This map efficiently encodes the locations of all rows we care about for the rest of the query.

**Phase 2: Fetching and Aggregating**

Only after the entire filter column has been scanned and the `pageOffsetMap` is fully populated does the second phase begin. This phase (lines 195-200) is responsible for fetching the necessary values from the aggregate column and computing the final sum (see [`queryColumnarStorage`, lines 195-198](#ch15-querycolumnarstorage-177-206)).

The code now iterates through the `pageOffsetMap`. For each entry, it performs two steps:
1.  It reads the required page from the `aggregateFile`. For the map entry `[10, {5, 83, 250}]`, it seeks to and reads the 10th page of the aggregate column's data.
2.  It then iterates through the stored offsets (`{5, 83, 250}`) and uses them as indices to access the values from the `aggregatePage` that was just loaded into memory, adding them to the `sum`.

This strategy is remarkably effective. At no point did we ever reconstruct a tuple. We never created an in-memory object that held both the `filter_column` value and the `aggregate_column` value together. The query was processed by operating on compressed, homogeneous vectors of data (the column pages) and passing only lightweight positional information between the filtering and aggregation stages. This not only saves I/O but also makes excellent use of the CPU cache, as the core logic consists of tight loops over contiguous arrays of the same data type. This "vectorized" processing model is a key component of high-performance analytical execution.

### The Other Side of the Coin: When Column Stores are Slow

Given their decisive advantage in analytical queries, it's natural to ask why row stores still exist at all. The answer is that the same physical layout that makes column stores fast for reading a few columns makes them slow for operations that need to access an entire row. The choice of storage architecture is a fundamental trade-off, optimized for a specific workload.

**Full Tuple Reconstruction**

Consider a common OLTP (Online Transaction Processing) query, such as fetching all information about a single customer: `SELECT * FROM customers WHERE customer_id = 123;`.

In a row store, this operation is highly efficient. The database can use an index to find the exact disk page containing the data for customer 123. It then performs a single read to load that page and can immediately access the contiguous block of memory containing the entire customer record.

In a column store, this same query becomes a performance bottleneck. To reconstruct the record for customer 123, the database must find the correct offset (let's say it's the 500th position) and then perform a separate read from *every single column file* at that 500th position. If the `customers` table has 50 columns, this requires 50 separate, likely random, disk seeks and reads. The process of "stitching" the tuple back together from its disparate parts is far more expensive than the single, sequential read performed by the row store.

**Point Updates, Inserts, and Deletes**

The cost is even higher for write operations. Imagine updating a customer's phone number: `UPDATE customers SET phone = '555-1234' WHERE customer_id = 123;`.

A row store handles this by finding the row, reading it into memory, modifying the `phone` field, and writing the entire (small) block of data back to its original location. This is typically one read and one write.

A column store must find the correct offset for customer 123 and then seek to that position within the `phone` column file to overwrite the old value. This might seem simple, but an `INSERT` operation reveals the true cost. To insert a new customer, the database must append a value to the end of *every one of the 50 column files*. This phenomenon, where a single logical write triggers many physical writes, is known as **write amplification**. It makes column stores poorly suited for transactional workloads characterized by a high volume of small, individual writes.

This fundamental trade-off explains the divergence in the database market. Systems designed for OLTP—powering e-commerce sites, banking applications, and reservation systems—overwhelmingly use row-oriented storage to optimize for fast single-record lookups and modifications. In contrast, systems designed for OLAP—powering data warehouses and business intelligence tools—have embraced column-oriented storage to optimize for fast scans and aggregations over a small subset of columns. The physical layout of data on disk is not a minor detail; it is the foundational choice that defines what a database system is good at.

---

#### Check Your Understanding

1.  **I/O Calculation:** Suppose our experimental table has 12 columns of 4-byte integers, a page size of 4096 bytes, and 2,000,000 rows. An analytical query needs to scan one column for a filter and sum the values of two other columns. Calculate the total pages read for this query on a row store versus a column store. What is the approximate I/O savings percentage?

2.  **Write Path Analysis:** Describe the sequence of file I/O operations (reads and writes) required to execute `INSERT INTO table (col1, ..., col8) VALUES (v1, ..., v8);` on BuzzDB's `row_storage.dat` file versus its eight `column_storage_N.dat` files. Which approach involves more distinct I/O calls?

3.  **Design Challenge:** The `queryColumnarStorage` function builds a `pageOffsetMap` in memory to store the positions of rows that pass the filter. If the filter is not very selective (e.g., 95% of rows match), this map could become very large, potentially consuming more memory than the column data itself. How might a real-world database system mitigate this problem? (Hint: Think about what you would do if the map becomes too large to hold in memory. Is there an alternative to storing offsets?)

## The Compression Advantage

In the last section, we saw the foundational benefit of a column-oriented layout: by storing all values for a single column together, an analytical query can read only the data it needs, dramatically reducing the amount of I/O required. A query that sums a single `total_amount` column in a billion-row table no longer needs to read the `customer_name`, `order_date`, or `shipping_address` for every single row. This selective reading is a game-changing optimization, but it is only the first of two major performance advantages that columnar storage unlocks.

The second advantage is compression. While data compression is a familiar concept used in everything from ZIP files to streaming video, it takes on a new level of power inside a database. The reason is simple: effective compression relies on finding and exploiting patterns in data. A traditional row-oriented database, which stores tuples like `(101, 'Alice', '2023-10-26', 19.99)`, presents a messy, heterogeneous stream of data to a compression algorithm. An integer is followed by a string, which is followed by a date, which is followed by a floating-point number. It is difficult for any general-purpose algorithm to find a repeating pattern in this jumble of different data types.

A column store, however, presents a much more inviting target. By grouping all values of a single column together, it creates long, homogeneous runs of data of the same type. A column of dates contains only dates. A column of integers contains only integers. This homogeneity makes patterns leap out. Are the values always increasing by a small amount? Are there only a few distinct values that repeat over and over? Do all the values fall within a very narrow numerical range? A columnar layout makes these patterns visible, and specialized compression algorithms can exploit them to achieve compression ratios that are unthinkable in a row-oriented system. This doesn't just save disk space; it directly translates to faster queries. If a 10 GB column can be compressed down to 1 GB, the database now only needs to read one-tenth of the data from disk, resulting in a proportional speedup in the I/O-bound phase of query execution.

Source excerpts:

#### `storeCompressedColumnar` in `z-columnar-compression.cpp:169-216` <a id="ch15-storecompressedcolumnar-169-216"></a>

Shows how columnar data can be effectively compressed. It applies delta encoding to a timestamp column and bit-packing to a temperature column before writing them to disk.

```cpp {186-188,208-209,212}
169	void storeCompressedColumnar(const std::vector<std::vector<int>>& data) {
170	    std::vector<int> timestamps, temperatures;
171	    for (const auto& row : data) {
172	        timestamps.push_back(row[0]);
173	        temperatures.push_back(row[1]);
174	    }
175	
176	    // Delta encoding for timestamps
177	    std::vector<int> deltaTimestamps(timestamps.size());
178	    // Store the first timestamp directly as there is no previous timestamp to form a delta with
179	    deltaTimestamps[0] = timestamps[0];
    ...
186	    std::transform(timestamps.begin() + 1, timestamps.end(), timestamps.begin(), deltaTimestamps.begin() + 1,
187	               [](int current, int previous) {
188	                   return current - previous;
189	               });
190	
191	    // Since the first element isn't a delta, reassign it to be the first actual timestamp
192	    deltaTimestamps[0] = timestamps[0];
    ...
201	    int minTemp = *std::min_element(temperatures.begin(), temperatures.end());
202	    globalMinTemp = minTemp;
203	
204	    std::cout << "Minimum Temperature: " << minTemp << "\n";
205	
206	    // Adjust temperatures for zero-based indexing
207	    std::vector<int> adjustedTemperatures(temperatures.size());
208	    std::transform(temperatures.begin(), temperatures.end(), adjustedTemperatures.begin(),
209	                [minTemp](int temp) { return temp - minTemp; });
210	
211	    // Bit-pack adjusted temperature values
212	    auto packedTemperatures = bitPack(adjustedTemperatures, TEMPERATURE_BIT_WIDTH);
213	
214	    // Optionally output some bit-packed data for verification
215	    std::cout << "Sample adjusted temperatures: ";
216	    for (size_t i = 0; i < std::min(size_t(10), adjustedTemperatures.size()); i++) {
```

#### `bitPack` in `z-columnar-compression.cpp:149-164` <a id="ch15-bitpack-149-164"></a>

A utility function that implements bit-packing, a compression technique that stores integers using fewer than the standard 32 or 64 bits, ideal for columns with a small range of values.

```cpp {156-158}
149	std::vector<uint8_t> bitPack(const std::vector<int>& values, int bitWidth) {
150	    int numBits = values.size() * bitWidth;
151	    int numBytes = (numBits + BITS_PER_BYTE - 1) / BITS_PER_BYTE;
152	    std::vector<uint8_t> packedData(numBytes, 0);
153	
154	    int bitPos = 0;
155	    for (int value : values) {
156	        for (int b = 0; b < bitWidth; ++b) {
157	            if (value & (1 << b)) {
158	                packedData[bitPos / BITS_PER_BYTE] |= (1 << (bitPos % BITS_PER_BYTE));
159	            }
160	            ++bitPos;
161	        }
162	    }
163	    return packedData;
164	}
```

#### `queryCompressedColumnar` in `z-columnar-compression.cpp:241-295` <a id="ch15-querycompressedcolumnar-241-295"></a>

Executes a query over the compressed columnar data, showing the logic required to decompress data (reconstructing timestamps from deltas and unpacking bits for temperatures) on the fly.

```cpp {251,266-267,285}
241	double queryCompressedColumnar(int startTimestamp, int endTimestamp) {
242	    std::ifstream deltaFile("delta_encoded_timestamps.dat", std::ios::binary);
243	    std::ifstream tempFile("packed_temperatures.dat", std::ios::binary);
244	
245	    int currentTimestamp = 0;
    ...
250	    while (deltaFile.read(reinterpret_cast<char*>(&delta), sizeof(delta))) {
251	        currentTimestamp += delta;
252	        if (currentTimestamp >= startTimestamp && startOffset == -1) {
253	            startOffset = currentOffset;
254	            withinRange = true;
255	        }
256	        if (currentTimestamp > endTimestamp && withinRange) {
257	            endOffset = currentOffset - 1;
258	            break;
259	        }
260	        currentOffset++;
    ...
266	    size_t startBitPos = startOffset * TEMPERATURE_BIT_WIDTH;
267	    size_t endBitPos = (endOffset + 1) * TEMPERATURE_BIT_WIDTH; // +1 to include the end offset
268	    size_t bufferSize = (endBitPos - startBitPos + BITS_PER_BYTE - 1) / BITS_PER_BYTE;
269	
270	    std::vector<uint8_t> buffer(bufferSize);
271	    tempFile.seekg(startBitPos / BITS_PER_BYTE);
272	    tempFile.read(reinterpret_cast<char*>(buffer.data()), bufferSize);
273	    tempFile.close();
    ...
277	    for (long long i = startOffset; i <= endOffset; ++i) {
278	        size_t bitIndex = (i - startOffset) * TEMPERATURE_BIT_WIDTH;
279	        int temperature = 0;
280	        for (int b = 0; b < TEMPERATURE_BIT_WIDTH; ++b) {
281	            if (buffer[(bitIndex + b) / BITS_PER_BYTE] & (1 << ((bitIndex + b) % BITS_PER_BYTE))) {
282	                temperature |= (1 << b);
283	            }
284	        }
285	        temperature += globalMinTemp;  // Adjust back based on encoding offset
286	        //std::cout << i << " : " << temperature << "\n";
287	        sumTemperatures += temperature;
288	        count++;
    ...
294	    return count > 0 ? static_cast<double>(sumTemperatures) / count : 0.0;
295	}
```

In BuzzDB, we can see this principle in action. The system doesn't just store columns contiguously; it applies specialized compression techniques tailored to the properties of the data within those columns. Let's explore two of these techniques, delta encoding and bit-packing, to see how a column store turns data homogeneity into a powerful performance multiplier.

### Case Study 1: Delta Encoding for Sorted Data

Imagine a table that records sensor readings every few seconds. One of its columns is a timestamp, likely stored as a large integer representing the number of nanoseconds since a fixed point in time (the "Unix epoch"). A typical timestamp might look like `1672531200000000000`. Storing billions of these 64-bit integers directly can consume a vast amount of space. However, if the data is loaded in chronological order, as is common for sensor data, the timestamps will be sorted. This reveals a crucial pattern: the difference, or *delta*, between any two consecutive timestamps is likely to be a very small number.

Instead of storing each massive timestamp, we can store the first timestamp in full and then store only the small deltas for every subsequent value. This is the core idea behind delta encoding.

Consider a short sequence of four timestamps:
`[1672531200, 1672531202, 1672531203, 1672531207]`

Storing these as standard 32-bit integers would require 16 bytes. With delta encoding, we transform the sequence:
1.  The first value is stored as the base: `1672531200`
2.  The second value is `1672531202 - 1672531200 = 2`
3.  The third value is `1672531203 - 1672531202 = 1`
4.  The fourth value is `1672531207 - 1672531203 = 4`

The delta-encoded representation is `[1672531200, 2, 1, 4]`. While the first value is still large, the subsequent deltas are tiny. These small integers can be stored using far fewer than 32 or 64 bits, leading to significant space savings. To reconstruct the original data, one simply starts with the base value and successively adds each delta.

BuzzDB implements this exact strategy in its `storeCompressedColumnar` function. When writing a table containing timestamp and temperature data, it first separates the data into two column vectors, `timestamps` and `temperatures`. It then applies delta encoding to the [`timestamps` (lines 176-192)](#ch15-storecompressedcolumnar-169-216) vector.

The logic begins by creating a new vector, `deltaTimestamps`, to hold the compressed data. The heart of the operation is the call to `std::transform`. This is a powerful function from the C++ standard library that applies a given operation to a range of elements. Here, it is configured to walk through the `timestamps` vector, starting from the second element (`timestamps.begin() + 1`). For each `current` timestamp it visits, it also looks at the `previous` one (`timestamps.begin()` provides the corresponding previous element). The provided lambda function, `[](int current, int previous) { return current - previous; }`, computes the difference and stores the result in the `deltaTimestamps` vector.

Finally, the code explicitly sets the first element of `deltaTimestamps` to be the first raw timestamp from the original data. This is the crucial base value from which all other timestamps will be reconstructed during a query. The resulting `deltaTimestamps` vector, containing one large base value followed by many small deltas, is then written to the file `delta_encoded_timestamps.dat`. This technique is highly effective for any column of sorted or nearly-sorted numerical data, such as primary keys, event times, or version numbers.

### Case Study 2: Bit-Packing for Small-Range Integers

Delta encoding is a powerful tool because it transforms a sequence of large, similar numbers into a sequence of small numbers. This naturally leads to the next question: what is the most efficient way to store these small numbers? A standard `int` type in C++ typically occupies 32 bits (4 bytes) of memory, regardless of the value it holds. Storing the number `5` takes just as much space as storing `2,000,000,000`. When we have millions of values that we know will fit into a much smaller range—say, 0 to 15—using a full 32-bit integer for each one is incredibly wasteful. The range 0-15 can be represented with only 4 bits, since 2⁴ = 16.

This is where **bit-packing** comes in. It is a compression technique that stores integers using the minimum number of bits required for their range, packing multiple values together into a single byte or word. If we need 4 bits per value, we can pack two values into a single 8-bit byte. If we need 5 bits per value, we can pack 6 values into a 32-bit integer with 2 bits to spare.

BuzzDB uses bit-packing for its `temperatures` column. The first step, however, is to ensure the numbers are as small as possible. Temperatures in a dataset might range from, for example, 68°F to 80°F. These are not small numbers. But the *range* of values is small (only 13 distinct integer values). BuzzDB first applies a technique called **frame of reference encoding**. It finds the minimum value in the entire column and then subtracts this minimum from every value (see [`storeCompressedColumnar`, lines 201-209](#ch15-storecompressedcolumnar-169-216)).

If the minimum temperature is 68, the values `[68, 69, 72, 70]` become `[0, 1, 4, 2]`. These adjusted, zero-based values are now perfect candidates for bit-packing. The system then calls the [`bitPack` (line 212)](#ch15-storecompressedcolumnar-169-216) utility function to perform the compression.

Let's examine the `bitPack` function to understand how this works at the lowest level. The function takes a vector of integers and the desired `bitWidth` (e.g., 4 bits for our temperature data). Its goal is to produce a compact [`std::vector<uint8_t>` (lines 149-164)](#ch15-bitpack-149-164)—a byte array.

The logic iterates through each `value` to be packed. For each value, it iterates from `b = 0` to `bitWidth - 1`, examining each of the bits that make up the value. The core of the function is the `if` statement on line 157. Let's trace it with an example. Suppose we are packing the adjusted temperatures `[5, 9]` with a `bitWidth` of 4.

*   **Value 1: `5`** (binary `0101`)
    *   The outer loop starts with `value = 5`. `bitPos` is 0.
    *   The inner loop checks the bits of `5`:
        *   `b=0`: The 0th bit is 1. The code calculates the target position: `packedData[0 / 8]` (the first byte) and the target bit `0 % 8` (the 0th bit). It sets this bit. `packedData[0]` is now `00000001`. `bitPos` becomes 1.
        *   `b=1`: The 1st bit is 0. Nothing happens. `bitPos` becomes 2.
        *   `b=2`: The 2nd bit is 1. The code sets the 2nd bit of `packedData[0]`. `packedData[0]` is now `00000101`. `bitPos` becomes 3.
        *   `b=3`: The 3rd bit is 0. Nothing happens. `bitPos` becomes 4.
*   **Value 2: `9`** (binary `1001`)
    *   The outer loop continues with `value = 9`. `bitPos` is now 4.
    *   The inner loop checks the bits of `9`:
        *   `b=0`: The 0th bit is 1. The target is `packedData[4 / 8]` (still the first byte) and bit `4 % 8` (the 4th bit). `packedData[0]` becomes `00010101`. `bitPos` becomes 5.
        *   `b=1`: The 1st bit is 0. Nothing happens. `bitPos` becomes 6.
        *   `b=2`: The 2nd bit is 0. Nothing happens. `bitPos` becomes 7.
        *   `b=3`: The 3rd bit is 1. The target is bit `7 % 8` (the 7th bit). `packedData[0]` becomes `10010101`. `bitPos` becomes 8.

After processing two values, we have successfully packed them into a single byte, `10010101`.

| Decimal Value | 4-bit Binary | Packing Operation | Resulting Byte (`packedData[0]`) |
| :--- | :--- | :--- | :--- |
| 5 | `0101` | Bits 0-3 are set according to `0101` | `00000101` |
| 9 | `1001` | Bits 4-7 are set according to `1001` | `10010101` |

Two integers that would have consumed 8 bytes in their standard representation now occupy just a single byte—an 8x reduction in space. This is the power of combining a columnar layout with a compression scheme tailored to the data's properties.

### Querying Compressed Data

Storing data in a compressed format is only useful if we can query it efficiently. A naive approach might be to decompress an entire column into memory before a query can even begin. This would negate much of the I/O savings, as we would still be processing the full, uncompressed data volume. A well-designed columnar engine integrates decompression directly into the query pipeline, a strategy sometimes called "late materialization." Values are decompressed on the fly, just before they are needed by a query operator.

BuzzDB's `queryCompressedColumnar` function demonstrates this principle. The function is designed to calculate the average temperature for a given range of timestamps. It must therefore read from both the delta-encoded timestamp file and the bit-packed temperature file.

The first challenge is handling the delta-encoded timestamps. To find which rows fall within the `startTimestamp` and `endTimestamp` predicate, the query can't just seek to a random position in the file. Each delta depends on the sum of all preceding deltas. The query must scan the timestamp file from the beginning, reconstructing the full timestamp for each row (see [`queryCompressedColumnar`, lines 250-260](#ch15-querycompressedcolumnar-241-295)).

This loop reads each delta, adds it to a running total `currentTimestamp`, and checks if this reconstructed timestamp falls within the query's range. It records the row numbers (`currentOffset`) that correspond to the start and end of the matching range. This scan is a necessary cost of delta encoding, but because the file is so small, it is still much faster than scanning an uncompressed file.

Once the query identifies the range of matching rows (from `startOffset` to `endOffset`), it can turn its attention to the temperature data. Here, the benefit of bit-packing becomes clear. The system does not need to scan the temperature file at all. It can calculate the exact byte range it needs to read from disk (see [`queryCompressedColumnar`, lines 266-272](#ch15-querycompressedcolumnar-241-295)).

The seek takes us to the byte *containing* the first bit we want. That's almost the same thing as taking us to the first bit. Almost.

Finally, the query iterates through the row offsets in the matching range and unpacks the temperature value for each one from the in-memory [`buffer` (lines 277-288)](#ch15-querycompressedcolumnar-241-295).

The inner loop reconstructs an integer one bit at a time and adds back `globalMinTemp`. Now start at row 1 with six bits per temperature, numbering the rows from zero. Row 1 begins at bit 6 of byte 0. The seek lands on byte 0, all right, but `bitIndex` starts at zero. We've just decoded row 0 again.

Keep the remainder, `startBitPos % 8`, and add it to each buffer-relative bit index. We also need to read enough bytes: from `startBitPos / 8` up to, but not including, `(endBitPos + 7) / 8`, using integer division. Even a single six-bit reading can straddle two bytes.

### A Look at Other Techniques

Delta encoding and bit-packing are powerful, but they are just two of many compression schemes used in modern analytical databases. A mature system will often analyze each column and choose the most effective scheme automatically. Two other common and highly effective techniques are Run-Length Encoding and Dictionary Encoding.

**Run-Length Encoding (RLE)** is exceptionally effective for sorted columns with a low number of distinct values. Instead of storing a long sequence of identical values like `['USA', 'USA', 'USA', 'USA', 'CAN', 'CAN']`, RLE stores pairs of (value, run_length). The sequence above would become `[('USA', 4), ('CAN', 2)]`. This is ideal for columns representing status, flags, or categories on data that has been sorted by that column.

**Dictionary Encoding** is one of the most versatile and widely used techniques. It is best for columns that have a limited number of unique values (low "cardinality"), but where the values themselves are large, such as strings. The system builds a dictionary of all unique values in the column. It then replaces each value in the column with the small integer ID that corresponds to its entry in the dictionary. For a `Country` column, the data `['USA', 'Canada', 'Mexico', 'USA']` might be encoded as `[0, 1, 2, 0]`, with a separate dictionary mapping `0` to `'USA'`, `1` to `'Canada'`, and so on. This column of small integers can then be further compressed using a technique like bit-packing.

The choice of compression scheme is a critical design decision in a columnar database, as it directly impacts both storage footprint and query performance. The right choice depends entirely on the statistical properties of the data within a specific column.

> #### Check Your Understanding
>
> For each of the following columns, which compression scheme (Delta, Bit-Packing, RLE, Dictionary) would likely be most effective and why?
>
> 1.  A `Country` column in a customer table containing 200 distinct country names out of 500 million total rows.
> 2.  A `Status` column with three possible values ('ACTIVE', 'INACTIVE', 'PENDING'). The table is sorted by `Status`, so all 'ACTIVE' rows appear first, followed by all 'INACTIVE' rows, etc.
> 3.  A `StockPrice` column, stored as an integer number of cents, for a single stock ticker over time. The price is recorded every second and typically changes by only a few cents between recordings.

## From I/O to CPU: Vectorized Execution and SIMD

In the last section, we saw the foundational benefit of a column-oriented layout: by storing all values for a single column together, an analytical query can read only the data it needs, dramatically reducing the amount of I/O required. A query that sums a single `total_amount` column in a billion-row table no longer needs to read the `customer_name`, `order_date`, or `shipping_address` for every single row. This selective reading, especially when combined with compression, is a game-changing optimization. It can reduce the data read from disk by orders of magnitude, turning queries that once took hours into queries that take minutes or seconds.

But what happens when you make one part of a system one hundred times faster? The next-slowest part becomes the new bottleneck. By solving the I/O problem so effectively, columnar systems shine a harsh spotlight on the next major performance hurdle: the CPU. When data can be fetched from disk and decompressed into memory with breathtaking speed, the cost of actually processing that data—of iterating through it, applying filters, and performing aggregations—becomes the dominant factor in query execution time.

Traditional database systems, often designed for row-oriented transactional workloads, typically process data using an *iterator model*. In this model, also known as the Volcano or pipeline model, each operator in a query plan (like a filter, a join, or an aggregation) has a `GetNext()` method. The top-level operator calls `GetNext()` on its child, which in turn calls `GetNext()` on its own child, and so on, all the way down to the table scan at the bottom. A single tuple is pulled up through this pipeline, processed at each stage, and finally contributes to the result. Then the process repeats for the next tuple.

Source excerpts:

#### `queryAverageTemperatureSIMD, queryAverageTemperatureNonSIMD` in `z-simd-simple.cpp:42-94` <a id="ch15-queryaveragetemperaturesimd-quer-42-94"></a>

A simplified, direct comparison between a scalar (non-SIMD) loop and a SIMD-accelerated loop for a filter-and-aggregate query, illustrating the core concepts of SIMD processing.

```cpp {50-52,55-57,61,63}
42	float queryAverageTemperatureSIMD(const SensorData& data, int count, int startTimestamp, int endTimestamp) {
43	    // Initialize vectors to hold sum and count of temperatures in the query range
44	    float32x4_t sum_vec = vdupq_n_f32(0.0);  // Sum vector initialized to zero
45	    float32x4_t count_vec = vdupq_n_f32(0.0);  // Count vector initialized to zero
46	
47	    // Loop over the data in steps of 4 to use SIMD operations
48	    for (int i = 0; i <= count - 4; i += 4) {
49	        // Load four timestamps from the sensor data into a 32-bit integer vector
50	        int32x4_t ts_vec = vld1q_s32(&data.timestamps[i]);
51	        // Load four temperatures from the sensor data into a 32-bit float vector
52	        float32x4_t temp_vec = vld1q_f32(&data.temperatures[i]);
53	
54	        // Create masks to filter temperatures within the query time range
55	        uint32x4_t in_range_mask = vandq_u32(vcgeq_s32(ts_vec, vdupq_n_s32(startTimestamp)),
56	                                             vcleq_s32(ts_vec, vdupq_n_s32(endTimestamp)));
57	
58	        // Apply the mask to the temperatures, keeping only those within the time range
59	        float32x4_t masked_temps = vmulq_f32(temp_vec, vcvtq_f32_u32(in_range_mask));
60	        // Sum up the masked temperatures
61	        sum_vec = vaddq_f32(sum_vec, masked_temps);
62	        // Count how many temperatures were added
63	        count_vec = vaddq_f32(count_vec, vcvtq_f32_u32(in_range_mask));
64	    }
65	
66	    // Perform a horizontal addition to sum up all elements in the sum and count vectors
67	    float total_sum = vaddvq_f32(sum_vec);  // Sum up all elements in sum_vec
68	    float total_count = vaddvq_f32(count_vec);  // Sum up all elements in count_vec
    ...
84	float queryAverageTemperatureNonSIMD(const SensorData& data, int count, int startTimestamp, int endTimestamp) {
85	    float sum = 0.0;
86	    int valid_count = 0;
87	    for (int i = 0; i < count; ++i) {
88	        if (data.timestamps[i] >= startTimestamp && data.timestamps[i] <= endTimestamp) {
89	            sum += data.temperatures[i];
90	            valid_count++;
91	        }
92	    }
93	    return valid_count > 0 ? sum / valid_count : 0;
94	}
```

#### `queryCompressedColumnarWithSIMD` in `z-columnar-compression-simd.cpp:343-385` <a id="ch15-querycompressedcolumnarwithsimd-343-385"></a>

Integrates SIMD (using ARM NEON intrinsics) into the query path for compressed columnar data. This function shows how vectorized processing can be applied after decompression to accelerate the final aggregation.

```cpp {366,369,373,381,384}
343	    int32x4_t sum_vec = vdupq_n_s32(0);
344	    int32x4_t partial_sum_vec = vdupq_n_s32(0);
345	    int temperatures[4];  // Array to hold unpacked temperatures
346	    size_t count = 0;
347	    const int temps_per_loop = 4;  // Number of temperatures processed per loop iteration
348	
349	    for (long long i = startOffset; i <= endOffset; i += temps_per_loop) {
350	        int32x4_t temp_vec = vdupq_n_s32(0);
351	
352	        // Unpack temperatures from bit-packed buffer
353	        for (int j = 0; j < temps_per_loop && (i + j) <= endOffset; ++j) {
354	            size_t bitIndex = (i + j - startOffset) * TEMPERATURE_BIT_WIDTH;
355	            int temperature = 0;
356	            for (int b = 0; b < TEMPERATURE_BIT_WIDTH; ++b) {
357	                if (buffer[(bitIndex + b) / 8] & (1 << ((bitIndex + b) % 8))) {
358	                    temperature |= (1 << b);
359	                }
360	            }
361	            temperature += globalMinTemp;  // Adjust temperature based on encoding offset
362	            temperatures[j] = temperature;  // Store temperature in array
363	        }
364	
365	        // Load unpacked temperatures into a NEON vector
366	        temp_vec = vld1q_s32(reinterpret_cast<int*>(temperatures));
367	
368	        // Add the temperatures to the partial sum vector
369	        partial_sum_vec = vaddq_s32(partial_sum_vec, temp_vec);
370	
371	        // Periodically accumulate partial sums to avoid overflow
372	        if ((i - startOffset) % (temps_per_loop * 1024) == 0) {
373	            sum_vec = vaddq_s32(sum_vec, partial_sum_vec);
374	            partial_sum_vec = vdupq_n_s32(0);  // Reset partial sum vector
375	        }
376	
377	        count += temps_per_loop;  // Increment the count by the number of processed temperatures
378	    }
379	
380	    // Add any remaining partial sums to the total sum
381	    sum_vec = vaddq_s32(sum_vec, partial_sum_vec);
382	
383	    // Perform a horizontal add to sum the elements of the NEON vector
384	    int total_sum = vaddvq_s32(sum_vec);
385	    size_t total_count = count;
```

#### `main` in `z-columnar-compression-simd.cpp:405-436` <a id="ch15-main-405-436"></a>

The main driver that compares the performance of four approaches: row-store, uncompressed column-store, compressed column-store, and compressed column-store with SIMD.

```cpp {410,418,426,434}
405	    int startTimestamp = START_TIMESTAMP + NUM_ROWS * QUERY_START_OFFSET;  
406	    // Example end of query window
407	    int endTimestamp = START_TIMESTAMP + NUM_ROWS * QUERY_END_OFFSET;  
408	
409	    auto startRow = std::chrono::high_resolution_clock::now();
410	    double avgTempRow = queryAverageTemperatureRowStorage(startTimestamp, endTimestamp);
411	    auto endRow = std::chrono::high_resolution_clock::now();
412	    std::chrono::duration<double> elapsedRow = endRow - startRow;
413	
414	    std::cout << "Average Temperature (Row Storage): " << avgTempRow << "°C\n";
415	    std::cout << "Query Time (Row Storage): " << elapsedRow.count() << " seconds\n";
416	
417	    auto startCol = std::chrono::high_resolution_clock::now();
418	    double avgTempCol = queryAverageTemperatureColumnarStorage(startTimestamp, endTimestamp);
419	    auto endCol = std::chrono::high_resolution_clock::now();
420	    std::chrono::duration<double> elapsedCol = endCol - startCol;
421	
422	    std::cout << "Average Temperature (Columnar Storage): " << avgTempCol << "°C\n";
423	    std::cout << "Query Time (Columnar Storage): " << elapsedCol.count() << " seconds\n";
424	
425	    auto startCompressed = std::chrono::high_resolution_clock::now();
426	    double averageTempCompressed = queryCompressedColumnar(startTimestamp, endTimestamp);
427	    auto endCompressed = std::chrono::high_resolution_clock::now();
428	    std::chrono::duration<double> elapsedCompressed = endCompressed - startCompressed;
429	
430	    std::cout << "Average temperature in compressed columnar storage: " << averageTempCompressed << "°C\n";
431	    std::cout << "Query time on compressed data: " << elapsedCompressed.count() << " seconds\n";
432	
433	    auto startCompressedSIMD = std::chrono::high_resolution_clock::now();
434	    double averageTempCompressedSIMD = queryCompressedColumnarWithSIMD(startTimestamp, endTimestamp);
435	    auto endCompressedSIMD = std::chrono::high_resolution_clock::now();
436	    std::chrono::duration<double> elapsedCompressedSIMD = endCompressedSIMD - startCompressedSIMD;
```

#### `filter_tuples_with_key_5_with_simd` in `z-simd-4.cpp:711-748` <a id="ch15-filter-tuples-with-key-5-with-si-711-748"></a>

A more advanced example showing how SIMD can be used to accelerate a filter predicate within a BuzzDB-like page-scanning loop, operating on batches of slots within a single page.

```cpp {729,734-735,741}
711	        for (size_t page_itr = 0; page_itr < num_pages; page_itr++) {
712	            auto& page = buffer_manager.getPage(page_itr);
713	            Slot* slot_array = reinterpret_cast<Slot*>(page->page_data.get());
714	
715	            // Create a constant vector with the value 5
716	            uint8x16_t key_to_match_vec = vdupq_n_u8('5');
717	
718	            uint8_t INVALID_UINT8_T_VALUE =std::numeric_limits<uint8_t>::max(); // Sentinel value
719	
720	            for (size_t slot_itr = 0; slot_itr < MAX_SLOTS; slot_itr += 64) { 
721	                uint8_t keys[64];
722	                for (size_t i = 0; i < 64; ++i) {
723	                    keys[i] = slot_array[slot_itr + i].empty ? INVALID_UINT8_T_VALUE : *(reinterpret_cast<uint8_t*>(page->page_data.get() + slot_array[slot_itr + i].offset + 6));
724	                }
725	
726	                // Load the keys into 4 NEON 8-bit integer vectors
727	                uint8x16_t keys_vec[4];
728	                for (int i = 0; i < 4; ++i) {
729	                    keys_vec[i] = vld1q_u8(&keys[i * 16]);
730	                }
731	
732	                // Compare the key vectors with key_to_match_vec (value 5)
733	                for (int i = 0; i < 4; ++i) {
734	                    uint8x16_t res_vec = vceqq_u8(keys_vec[i], key_to_match_vec);
735	
736	                    // Extract results
737	                    uint8_t results[16];
738	                    vst1q_u8(results, res_vec);
739	
740	                    for (int j = 0; j < 16; j++) {
741	                        if (results[j]) {
742	                            tuple_count++;
743	                        }
744	                    }
745	                }
746	            }
747	
748	        }
```

While elegant and easy to implement, this one-tuple-at-a-time approach is profoundly inefficient for analytical queries that process millions or billions of rows. For every single tuple, the system incurs the overhead of a virtual function call for each operator in the plan. This constant jumping between different pieces of code wreaks havoc on the CPU's instruction cache and branch predictor. Furthermore, the CPU is only ever operating on a tiny amount of data at once, preventing it from using its most powerful features. It's the equivalent of a factory assembly line where each worker handles a single screw, passes it to the next person, and then waits for the next screw to arrive. The overhead of communication and context switching dwarfs the actual work being done. Having conquered the I/O bottleneck, we now face a new challenge: the "death by a thousand cuts" from CPU inefficiency.

### Beyond One Tuple at a Time: Vectorized Processing

To overcome the CPU bottleneck, modern analytical databases discard the one-tuple-at-a-time model in favor of a *vectorized* or *batch-oriented* processing model. The core idea is simple but powerful: instead of operators calling `GetNext()` to retrieve a single tuple, they retrieve a *batch* of values at a time. This batch, typically a few hundred to a few thousand values, is often called a "vector."

By changing the fundamental unit of processing from a single value to a vector of values, the entire dynamic of query execution shifts. An operator, such as a filter, can now be implemented as a tight loop that iterates over the input vector, applies its logic, and produces an output vector. The overhead of function calls is now amortized over the entire batch. If a batch contains 1,024 values, we pay the cost of a single function call to process all 1,024 values, rather than 1,024 separate calls.

This has two immediate and significant benefits. First, the tight loop over a contiguous array of data is exactly what modern CPUs are designed to execute quickly. The instructions for the loop can remain hot in the CPU's instruction cache, and the data being processed can be loaded efficiently into the data caches. This principle of *locality of reference*—keeping related data and instructions physically close together—is a cornerstone of high-performance computing.

Second, and perhaps more importantly, organizing data into vectors unlocks the ability to use a processor's most powerful parallel execution capabilities. Modern CPUs are not limited to performing an operation on a single piece of data at a time. They contain special hardware and instructions designed to perform the same operation on multiple pieces of data simultaneously. This is the principle of SIMD.

### Unlocking Hardware Parallelism: SIMD

SIMD stands for **Single Instruction, Multiple Data**. It's a form of data-level parallelism where a single CPU instruction can operate on a "vector" of multiple data points held in a wide hardware register. Instead of loading one integer, adding another integer to it, and storing the result, a CPU with SIMD capabilities can load a vector of, say, four integers, add another vector of four integers to it, and store the resulting vector of four sums—all in a single instruction.

Let's visualize the difference. A traditional scalar addition works like this:

```
Scalar Add (one operation per pair):
  Register A: [ 10 ]
  Register B: [ 50 ]
  Instruction: ADD A, B
  Result in A: [ 60 ]
```

A SIMD addition, using a 128-bit register that can hold four 32-bit integers, performs four additions at once:

```
SIMD Add (one operation for all four pairs):
  Vector Register A: [ 10 | 20 | 30 | 40 ]
  Vector Register B: [ 50 | 60 | 70 | 80 ]
  Instruction: VADD A, B
  Result in Vector A: [ 60 | 80 | 100 | 120 ]
```

This is not a theoretical speedup; it's a concrete hardware feature available in virtually all modern processors, from mobile phones (ARM NEON) to laptops and servers (Intel/AMD SSE and AVX). For the data-intensive loops found in analytical queries—applying a filter to millions of values, summing a column, or multiplying two columns—SIMD can provide a nearly 4x, 8x, or even 16x performance boost, depending on the width of the SIMD registers and the data types involved.

The columnar data layout is a perfect match for SIMD. Because all values for a column are stored contiguously in memory, they can be efficiently loaded into these wide SIMD registers. A row store, in contrast, would require an expensive "gather" operation to collect values from disparate rows before they could be processed with SIMD, often negating the performance benefit.

BuzzDB provides a clear, isolated example of this principle in `z-simd-simple.cpp`. The file contains two functions that perform the same task: calculating the average temperature from a sensor data array for timestamps within a given range. The first, [`queryAverageTemperatureNonSIMD` (lines 84-93)](#ch15-queryaveragetemperaturesimd-quer-42-94), is a straightforward scalar implementation.

This is a classic C++ loop. It iterates one element at a time, performs two comparisons, and conditionally performs an addition and an increment. Now, let's examine the SIMD version, [`queryAverageTemperatureSIMD` (lines 48-63)](#ch15-queryaveragetemperaturesimd-quer-42-94).

This code looks more complex, but it's executing the same logic in parallel. The loop increment is `i += 4` because it processes four elements in each iteration. Let's break down the key operations, which use ARM NEON "intrinsics"—special functions that the compiler translates directly into single SIMD instructions:

*   `vld1q_s32(&data.timestamps[i])`: **Vector Load**. This instruction loads four consecutive 32-bit integers starting from the memory address `&data.timestamps[i]` into a 128-bit SIMD register named `ts_vec`.
*   `vdupq_n_s32(startTimestamp)`: **Vector Duplicate**. This creates a vector where all four lanes contain the same value, `startTimestamp`. This is necessary to compare each of the four timestamps in `ts_vec` against the same range boundary.
*   `vcgeq_s32(...)`: **Vector Compare Greater Than or Equal**. This instruction compares the four integers in `ts_vec` with the four integers in the duplicated start-timestamp vector. It doesn't return a single `true` or `false`. Instead, it returns a *mask* vector. For each lane where the condition is true, all bits in that lane of the result vector are set to 1; otherwise, they are set to 0.
*   `vandq_u32(...)`: **Vector Bitwise AND**. This performs a bitwise AND on the two masks generated by the `>= startTimestamp` and `<= endTimestamp` comparisons. The final `in_range_mask` has its lanes set to all 1s only for timestamps that satisfy *both* conditions.
*   `vaddq_f32(...)`: **Vector Add**. This performs a parallel addition of the four floating-point values in two vectors.

What number do we get when we convert a true lane to a float? Look at the last three letters of `vcvtq_f32_u32`. We're converting an *unsigned integer*. All 32 bits set gives us 4,294,967,295, which rounds to 4,294,967,296 in single precision. That's quite a weight to give one temperature reading.

Here's how the mistake hides. Give the vector loop three matches, 20, 30, and 40. The horizontal add, `vaddvq_f32`, combines the lanes. Both the sum and the count carry the same enormous factor, so dividing gives us 30. So far, so good.

Now extend the input from four rows to six. Suppose just one of the two leftover rows matches, with a temperature of 50. The scalar loop adds 50 to the sum and 1 to the count, without the factor. The vector contributions swamp both additions. We still get **30**, where the four matches give us `(20 + 30 + 40 + 50) / 4 = 35`.

Use the mask to *select* the temperature or zero, and shift each unsigned mask lane right by 31 bits to count a match as one. Then the vector loop and its scalar tail are finally counting in the same units.

### Putting It All Together: A SIMD-Accelerated Columnar Query

We've seen how columnar storage reduces I/O and how SIMD accelerates CPU-bound loops. Now we can combine these concepts to see the full power of a modern analytical query engine. The function `queryCompressedColumnarWithSIMD` in `z-columnar-compression-simd.cpp` demonstrates this synergy.

The function's goal is the same as before: compute an average temperature over a time range. However, it operates on the compressed columnar files we created in the previous section. The execution flow is a microcosm of a real analytical query:

1.  **Prune Data (I/O Reduction)**: The code first reads the delta-encoded `timestamps` file to find the start and end *offsets* of the data relevant to the query's time range. It doesn't need to decompress all the timestamps; it can scan them quickly to identify the small slice of the temperature file it actually needs to read. This is the primary I/O optimization.
2.  **Fetch and Decompress (Data Staging)**: It reads the relevant segment of the bit-packed `temperatures` file into a memory buffer.
3.  **Process in Batches (Vectorized Execution with SIMD)**: The core logic now iterates over the relevant data, processing it in batches of four.

Let's look closely at the main processing loop (see [`queryCompressedColumnarWithSIMD`, lines 349-369](#ch15-querycompressedcolumnarwithsimd-343-385)).

Here the timestamp filter has already selected a slice of rows. We still need the bit offset within the first byte, just as in the scalar reader. And watch the last batch. If only two readings remain, the inner loop fills two slots, but the vector load reads four and `count` goes up by four. The other two slots may contain old values or may never have been initialized. Handle the tail separately, or zero the unused lanes and count only the readings we actually unpacked.

Staging the decompressed data in batches lets the processor add several values at once. One more detail matters for long runs: adding a 32-bit partial sum to another 32-bit vector doesn't widen it. We need a sufficiently wide accumulator for the range and number of readings we're adding.

How much could we save? Let's do the arithmetic with hypothetical times for the four strategies in `z-columnar-compression-simd.cpp`. These are numbers to reason with, not measurements from the program.

| Storage & Execution Model | Example Time (s) | Speedup vs. Row-Store | Description |
| ------------------------------------- | ---------------------- | --------------------- | ------------------------------------------------------------------------ |
| Row-Store                             | ~2.1 s                 | 1.0x                  | Reads all columns for all rows. High I/O, inefficient CPU access.        |
| Column-Store (Uncompressed)           | ~0.5 s                 | ~4.2x                 | Reads only the two required columns, reducing I/O significantly.         |
| Column-Store (Compressed)             | ~0.12 s                | ~17.5x                | Reads even less data from disk and benefits from faster memory bandwidth. |
| Column-Store (Compressed + SIMD)      | ~0.04 s                | ~52.5x                | Adds CPU-level parallelism to the I/O-optimized compressed data.         |

In this example, `2.1 / 0.04 = 52.5`. To find out what the speedup is on your machine, compare the sums and counts first. Try a range that starts partway through a byte and ends partway through a vector. Those last few rows have a knack for spoiling a beautiful benchmark.

> #### Check Your Understanding
>
> The SIMD loop in `queryCompressedColumnarWithSIMD` processes temperatures in batches of 4, because it uses 128-bit NEON registers which can hold four 32-bit integers. Modern x86 CPUs often support AVX-512, which uses 512-bit registers capable of holding sixteen 32-bit integers at once.
>
> **Question:** How would you modify the main processing loop to take advantage of AVX-512? What would be the new value of `temps_per_loop`? What would be the expected performance impact on the CPU-bound portion of the query, and what factors might prevent you from achieving a perfect 4x speedup over the NEON version?

### Vectorizing a Page Scan

The examples we've seen so far operate on simple, contiguous arrays in memory. In a real database system, data is stored on pages managed by a buffer pool. A vectorized operator must be able to process data directly from these pages. The function `filter_tuples_with_key_5_with_simd` from `z-simd-4.cpp` provides a more realistic look at how this works.

This function scans all pages of a table to count how many tuples have a key equal to '5'. It iterates through each page in the buffer manager. Within each page, instead of processing one slot at a time, it processes slots in batches of 64 (see [`filter_tuples_with_key_5_with_simd`, lines 720-734](#ch15-filter-tuples-with-key-5-with-si-711-748)).

This code demonstrates a crucial pattern in vectorized execution: **gather-process-scatter**.

1.  **Gather**: The first inner loop is a "gather" phase. It iterates through 64 slots. For each slot, it calculates the memory offset of the key and copies that single byte into a contiguous temporary array, `keys`. This is necessary because the actual tuple data within the page is not necessarily laid out contiguously in the way SIMD instructions require. This step transforms the scattered data on the page into a dense, SIMD-friendly format.
2.  **Process**: The next two loops perform the SIMD processing. Since a 128-bit NEON register can hold sixteen 8-bit keys, the 64-key buffer is processed using four SIMD vectors. The `vld1q_u8` instruction loads 16 keys at a time, and `vceqq_u8` (Vector Compare Equal) generates a result mask, just as we saw in the previous example.
3.  **Scatter (or in this case, Count)**: The final loop inspects the mask vector to count the number of matches. In a more complex query, this step might be a "scatter," where it uses the mask to write qualifying tuple IDs to an output buffer.

In the timing results, the gather loop deserves as much attention as the four vector comparisons. For every batch, the processor still has to find 64 scattered keys and copy them into `keys`. A column laid out that way to begin with saves us doing the gathering over and over.

The shipping clerk has been waiting for us to finish this report. She has a correction to make to one order. Changing an address and adjusting the shipping charge may now touch two different pages, though as far as she's concerned it's a single correction.

## Key Terms

### How values line up

**Column store.** A layout that places values of the same attribute together. In [the column scan](#ch15-querycolumnarstorage-177-206) a position connects values belonging to the same row.

**Late materialization.** Keeping positions or selected columns through much of a plan and reconstructing wider rows only for survivors.

**Dictionary encoding.** Replacing a repeated value with a compact code. Comparing codes for order works only if the dictionary assignment preserves that order.

**Bit packing.** Storing values in fields narrower than a machine word. [`bitPack`](#ch15-bitpack-149-164) can put the end of one value and the start of the next in the same byte.

### Processing a batch

**Vectorized execution.** Passing batches of values between operators, amortizing the overhead of a call across many rows.

**Single instruction, multiple data (SIMD).** A processor executes one operation on several lanes at once. A batch can span many instructions and need a separate tail loop.

**Selection mask.** A per-lane record of which values qualify. The [temperature comparison](#ch15-queryaveragetemperaturesimd-quer-42-94) produces a bit pattern, which needn't be the number one.

## Exercises

### The cost of reading the clock

A sensor file holds 4,096 rows of eight four-byte integers each. Pages hold 4,096 usable bytes. Rows never straddle pages, each column starts on a fresh page, and there is no compression.

1. How many cold pages does a complete pass over timestamps and temperatures read in each layout? No index or page summary is available.
2. If only two readings qualify, what can a late fetch save when the report also requests a third column? Bound the extra column pages read for those two positions.

### The ninth code

A dictionary uses consecutive unsigned codes starting at zero. Pack 17 codes for eight distinct locations into one byte-aligned stream with [`bitPack`](#ch15-bitpack-149-164). Ignore the dictionary and header.

1. How many bytes are needed, including end padding? Repeat for a new 17-row batch containing nine distinct locations.
2. Why can't an old reader infer the new width from the first few codes? Specify the metadata it needs.

### One reading past the vector

Five successive timestamps are `1, 2, 3, 4, 5` and temperatures are `8, 12, 16, 20, 24`. The interval includes timestamps 2 through 5. A true comparison lane in [the four-wide loop](#ch15-queryaveragetemperaturesimd-quer-42-94) has all 32 bits set.

1. Give the scalar sum, count, and average. Which row needs tail handling?
2. Suppose true lanes are converted to unsigned magnitudes and then to floats, while a scalar tail increments the count by one. Why can a four-row test hide the error? Explain how to give all five rows the same weight.

## Recommended Papers

### Choosing what to place together

[C-Store: A Column-Oriented DBMS](https://people.csail.mit.edu/edmond/research/cstore/cstore.pdf)

Michael Stonebraker et al. *VLDB*, 2005.

Design a projection for the temperature report. What would make a second projection useful for a technician looking up a complete sensor record?

### Doing work before unpacking

[Integrating Compression and Execution in Column-Oriented Database Systems](https://doi.org/10.1145/1142473.1142548)

Daniel J. Abadi, Samuel R. Madden, and Miguel C. Ferreira. *SIGMOD*, 2006.

Choose a compressed representation from the paper. Which part of the temperature calculation could work directly on that representation?
