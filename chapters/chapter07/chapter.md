# Chapter 7: Indexing Basics and Access Paths

An access path is a way to get to the rows a query needs. The simplest one visits every row. An index lets us spend some time and space in advance to avoid doing that on every query.

## Why We Need Indexes: The Cost of Finding Data

`SELECT * FROM sales WHERE product_id = 42;` doesn't mention a single page number. Neither does the person waiting for the report.

If `sales` is an unordered **heap file** and all we have is the file itself, we'll have to open every page. Finding a match on page 1 buys us nothing on page 2. There could be another sale of product 42 anywhere in the file, right down to the last slot on the last page.

That's a **table scan**. Even with the whole file in memory we still have a comparison to make for every row. BuzzDB's first index starts with just such a scan.

#### `main` in `24-buzzdb.cpp:623-644` <a id="ch7-main-623-644"></a>

The main application loop, which shows the overall workflow: load data, scan the entire table to build an index, and then use the index to perform a query. This establishes the context for why and when the index is built.

```cpp {637-638,641,643}
623	int main() {
624	    // Get the start time
625	    auto start = std::chrono::high_resolution_clock::now();
626	
627	    BuzzDB db;
628	
629	    std::ifstream inputFile("output.txt");
630	
631	    if (!inputFile) {
632	        std::cerr << "Unable to open file" << std::endl;
633	        return 1;
634	    }
635	
636	    int field1, field2;
637	    while (inputFile >> field1 >> field2) {
638	        db.insert(field1, field2);
639	    }
640	
641	    db.scanTableToBuildIndex();
642	    
643	    db.selectGroupBySum();
644	
```

#### `BuzzDB::scanTableToBuildIndex` in `24-buzzdb.cpp:589-614` <a id="ch7-buzzdb-scantabletobuildindex-589-614"></a>

This method implements a full table scan. It iterates through every page and every slot to read all tuples, demonstrating the baseline access path that indexing aims to improve upon.

```cpp {595-596,599-600,609}
589	    void scanTableToBuildIndex(){
590	
591	        std::cout << "Scanning table to build index \n";
592	
593	        auto num_pages = buffer_manager.getNumPages();
594	
595	        for (size_t page_itr = 0; page_itr < num_pages; page_itr++) {
596	            auto& page = buffer_manager.getPage(page_itr);
597	            char* page_buffer = page->page_data.get();
598	            Slot* slot_array = reinterpret_cast<Slot*>(page_buffer);
599	            for (size_t slot_itr = 0; slot_itr < MAX_SLOTS; slot_itr++) {
600	                if (slot_array[slot_itr].empty == false){
601	                    assert(slot_array[slot_itr].offset != INVALID_VALUE);
602	                    const char* tuple_data = page_buffer + slot_array[slot_itr].offset;
603	                    std::istringstream iss(tuple_data);
604	                    auto loadedTuple = Tuple::deserialize(iss);
605	                    int key = loadedTuple->fields[0]->asInt();
606	                    int value = loadedTuple->fields[1]->asInt();
607	
608	                    // Build index
609	                    index.insertOrUpdate(key, value);
610	                }
611	            }
612	        }
613	
614	    }
```

### The Baseline Access Path: Full Table Scans

The brute-force strategy of reading an entire table to find matching records is formally known as a **full table scan** or **file scan**. It is the default access path the database uses when no better method is available. To analyze its performance, we must consider the primary bottleneck in most database operations: disk input/output (I/O). Reading data from a spinning hard drive or even a solid-state drive is many orders of magnitude slower than processing data already in main memory (RAM). Consequently, the cost of a database operation is typically measured by the number of disk pages it must read.

A database table is stored on disk as a collection of fixed-size blocks called **pages**. To process any record, its corresponding page must first be read from disk into the database's in-memory buffer pool. A full table scan, by definition, must inspect every record, which means it must read every single page that contains data for that table.

This gives us a simple but powerful formula for the I/O cost of a full table scan:

**Cost of a Full Table Scan (in I/Os) = B**

Where `B` is the total number of pages in the file.

This cost is fixed. It doesn't matter if you are looking for one record or one million records. It doesn't matter if the records you want are all on the first page or scattered throughout the file. To guarantee that it has found all possible matches, the system must read all `B` pages.

We can visualize a heap file and a full scan like this:

```
  Heap File (unordered records stored across B pages)
  +----------+----------+----------+-----+----------+----------+
  |  Page 1  |  Page 2  |  Page 3  | ... | Page B-1 |  Page B  |
  +----------+----------+----------+-----+----------+----------+
    <---------------------------------------------------------->
             Full Table Scan (reads every page from 1 to B)
```

This linear process is exactly what BuzzDB implements when it needs to process every tuple in a table. While the main goal of this chapter is to build faster access paths called indexes, the very first step in creating an index is often to perform a full table scan to read the data that will be indexed.

The [`main` (lines 637-641)](#ch7-main-623-644) function of BuzzDB demonstrates this workflow. After opening a data file and inserting its contents into the database, it makes a crucial call.

The `scanTableToBuildIndex` method is our concrete example of a full table scan. Its job is to read every tuple in the table and use its values to populate an index structure in memory. Let's examine its implementation to see the mechanics of a scan ([lines 589-614](#ch7-buzzdb-scantabletobuildindex-589-614)).

This code perfectly embodies the full scan algorithm. Let's trace its execution:

1.  **Determine the Scope (Line 593):** The scan begins by asking the buffer manager for the total number of pages in the database file: `auto num_pages = buffer_manager.getNumPages();`. This value is `B` in our cost formula. The scan now knows it must process this many pages.

2.  **Outer Loop: Iterate Through Pages (Line 595):** The code enters a `for` loop that runs from `page_itr = 0` to `num_pages - 1`. This is the heart of the scan, ensuring that every single page in the file is visited sequentially.

3.  **Fetch a Page (Line 596):** Inside the loop, `buffer_manager.getPage(page_itr)` requests the current page. If this page is not already in the buffer pool, the buffer manager will issue a disk I/O request to read it from the file into a memory frame. This is where the I/O cost is incurred.

4.  **Inner Loop: Iterate Through Slots (Line 599):** Once a page is in memory, the scan isn't done. A page contains many records, organized into "slots." This inner `for` loop iterates through every possible slot on the page to find the records it holds.

5.  **Process Each Record (Lines 600-609):** For each valid, non-empty slot, the code performs several steps:
    *   It calculates the memory address of the tuple's data using a stored offset.
    *   It deserializes the raw bytes back into a `Tuple` object, reconstructing the original fields.
    *   It extracts the key and value from the tuple.
    *   Finally, it uses this information to build the index (`index.insertOrUpdate(key, value)`).

The purpose of this particular scan is to build an index, but the mechanism is universal. If the goal were instead to find all sales records for `product_id = 42`, the code inside the `if` block would change to check `if (key == 42)`, but the two nested loops—the fundamental structure of the scan—would remain identical. The system would still have to read all `B` pages and check every single record.

The performance implications are stark. If our table has 10 million records and each page can hold 100 records, the total number of pages `B` is 10,000,000 / 100 = 100,000. A full table scan will always cost 100,000 page I/Os, whether the query returns one record or half the table. If each disk read takes 10 milliseconds, the scan would take 100,000 * 10 ms = 1,000 seconds, or nearly 17 minutes! This is far too long for any interactive application.

This is the problem that indexing solves. An index is a separate data structure that acts like a card catalog for your data. Instead of scanning the entire table, the database can use the index to quickly find the exact page or pages where the desired records reside, drastically reducing the number of I/Os required. But before we can appreciate the elegance and efficiency of an index, we must internalize the high cost of the alternative. The full table scan is our baseline—the performance benchmark that every other access path must beat.

> #### Check Your Understanding
>
> A university database has a `students` table with 2 million records. The database stores records on 8 KB pages, and each page can hold 50 student records.
>
> 1.  What is the I/O cost, in pages, of a full table scan to find a single student by their unique `student_id`?
> 2.  What is the I/O cost to find all students who enrolled in the year 2023, assuming there are 5,000 such students?
> 3.  If the disk can perform 200 I/O operations per second (IOPS), what is the minimum time this scan would take?
>
> **Answers:**
>
> 1.  First, calculate `B`, the total number of pages: `B = 2,000,000 records / 50 records/page = 40,000 pages`. The cost of a full table scan is always `B`, so the cost is **40,000 I/Os**. Even though only one record is needed, the system must scan the entire table to find it.
> 2.  The cost is still **40,000 I/Os**. The number of matching records does not change the cost of a full table scan.
> 3.  The time is the total I/Os divided by the IOPS rate: `Time = 40,000 I/Os / 200 IOPS = 200 seconds`.

## The Index Abstraction: Search Keys and Data Entries

In the last section, we saw the punishing cost of a full table scan—the database equivalent of searching for a single sentence by reading every book in a library from cover to cover. The obvious solution, in a library and in a database, is to build a catalog or an index. An index is a separate, auxiliary data structure designed to speed up the retrieval of records from a table. Just as a book's index lets you jump directly to the page discussing "B+ Trees" without reading the entire book, a database index lets you find records with a specific value without scanning the entire table.

This simple analogy, however, hides a wealth of important design decisions. What exactly do we put in this "catalog"? If we're indexing a table of university students by their major, what information should the index entry for "Computer Science" contain? Should it contain the full records for every CS student? Or should it just contain pointers to where those records are stored in the main table file? And what if the query we want to speed up is not "find all CS students" but "find the *count* of CS students"? Perhaps the index could store the count directly.

These questions bring us to the core abstraction of any index. At its heart, an index is simply a collection of **data entries**. Each data entry is a pair of `(search key, information)`. The **search key** is a value corresponding to one or more columns of the table being indexed. It's the "term" we're looking up, like "Computer Science". The "information" part is what the index provides once it finds a matching key. As we'll see, the design of this second component is a critical choice that determines the index's size, speed, and flexibility.

Source excerpts:

#### `BuzzDB::index` in `23-buzzdb.cpp:491-491` <a id="ch7-buzzdb-index-491-491"></a>

The 'before' version of the index from v023, using `std::map<int, std::vector<int>>`. This serves as a concrete example of a tree-based index structure that maps a key to a list of values.

```cpp {491}
491	    std::map<int, std::vector<int>> index;
```

#### `HashIndex` in `24-buzzdb.cpp:488-515` <a id="ch7-hashindex-488-515"></a>

The new `HashIndex` class introduced in v024. It uses `std::unordered_map` and encapsulates the logic for a hash-based index that pre-aggregates values during insertion.

```cpp {490,497,500}
488	class HashIndex {
489	private:
490	    std::unordered_map<int, int> hash_index;
491	
492	public:
493	    void insertOrUpdate(int key, int value) {
494	        auto it = hash_index.find(key);
495	        if (it != hash_index.end()) {
496	            // Key already exists, increment its value
497	            it->second += value;
498	        } else {
499	            // Key doesn't exist, insert it with the given value
500	            hash_index[key] = value;
501	        }
502	    }
503	
504	    int getValue(int key) const {
505	        auto it = hash_index.find(key);
506	        return it != hash_index.end() ? it->second : -1; // Return -1 if key not found
507	    }
508	
509	    void print() const{
510	        for (auto const& pair : hash_index) { 
511	            std::cout << "key: " << pair.first << ", sum: " << pair.second << '\n';
512	        }
513	    }
514	
515	};
```

### What Does an Index Store? Data Entries

Let's formalize the structure of the information stored alongside a search key. In a database system, every tuple in a table is stored at a specific physical location on disk. This location can be identified by a **Record ID**, or **RID**. An RID is a stable pointer to a record; it doesn't change even if the contents of the record are updated (as long as the record doesn't outgrow its space). A common way to implement an RID is as a pair: `(page_id, slot_id)`. The `page_id` identifies the disk page where the record resides, and the `slot_id` identifies the specific slot within that page's directory that points to the record's starting byte.

With the concept of an RID in hand, we can now define the three primary strategies for what an index's data entries can contain.

**Alternative 1: The Full Data Record**

The most direct approach is to store the entire data record within the index itself. If the search key is found, the database has the complete tuple immediately, with no need to fetch it from another location. An index that stores the full records is called a **clustered index** (or in some systems, an index-organized table). Because the data records themselves form the leaf level of the index, the table's rows are physically stored on disk in the order of the search key. For example, if we have a clustered index on a `student_id` column, the student records will be physically sorted by `student_id` in the data file. A table can have at most one clustered index, for the same reason that a book can only be physically sorted in one way (e.g., by chapter, but not by chapter and by author's name simultaneously).

**Alternative 2: `<search key, RID>`**

A more common and flexible approach, especially for secondary indexes (any index that is not the clustered index), is to store a pair consisting of the search key and the RID of the record that contains that key. For example, if we have an index on the `email` column of a `Users` table, a data entry might look like `('buzz@db.edu', (page=503, slot=4))`. To find the full record for this user, the database first searches the index to get the RID, and then performs a second disk I/O to fetch page 503 and read the record from slot 4. This extra step is called "RID lookup" or "tuple lookup". While it requires an additional I/O, this design keeps the index small and allows a single table to have many secondary indexes.

**Alternative 3: `<search key, list of RIDs>`**

The second alternative works perfectly if the search key is unique for each record. But what if it's not? Consider an index on the `zip_code` column. Many users will share the same zip code. We could create a separate `<key, RID>` entry for each of them:
- `(94720, (page=101, slot=2))`
- `(94720, (page=108, slot=5))`
- `(94720, (page=233, slot=1))`

This is valid, but it's inefficient. We are repeating the search key `94720` for every matching record. A more compact solution is to store the search key just once, followed by a list of all the RIDs that correspond to it: `(94720, [(101, 2), (108, 5), (233, 1), ...])`. This approach is much more space-efficient when a search key appears many times in the data. However, it can make insertions and deletions more complex. Deleting a single record requires finding its RID within a potentially long list and removing it, which can be more work than just deleting a single, self-contained data entry.

The following table summarizes these three fundamental design alternatives.

| Data Entry Contents | Pros | Cons |
| :--- | :--- | :--- |
| **Alt 1: Full Data Record** | Very fast lookups; no extra I/O needed to fetch the record. All data is available directly from the index. | Only one such index (the clustered index) is possible per table. Inserts and updates can be slow if they force records to move to maintain physical order. |
| **Alt 2: `<key, RID>`** | Indexes are small and compact. Allows for many secondary indexes on a single table. | Requires an additional I/O to follow the RID and fetch the data record after an index lookup. |
| **Alt 3: `<key, list of RIDs>`** | More space-efficient than Alternative 2 when search keys are not unique and have many duplicates. | Updates are more complex; deleting a record requires finding and removing its RID from a list. A long list of RIDs might itself span multiple pages. |

The choice between these alternatives is a classic database design trade-off. It balances the speed of data retrieval against the costs of storage and maintenance (updates, inserts, and deletes).

### Data Entries in BuzzDB: A Simplification

Now that we have a formal framework for understanding data entries, let's follow a tuple into one of BuzzDB's indexes. In v023 and v024, the table lives on slotted pages. The buffer manager fetches those pages, and the scan visits the occupied slots. At that point we could save the address of each record. What does BuzzDB save instead?

Let's first look at the index from an earlier version of BuzzDB ([line 491](#ch7-buzzdb-index-491-491)).

This line declares an index as a `std::map`. In C++, `std::map` is implemented as a balanced binary search tree (typically a red-black tree), which provides an ordered mapping from keys to values. This structure serves the same role as a B+ Tree index in a commercial database.

Let's break down the data entry structure.
- The **search key** is the first `int` type. This is the key we are looking up.
- The **data entry** is the `std::vector<int>`. This is the information associated with the key.

This looks remarkably like **Alternative 3: `<key, list of ...>`**. The search key appears once, and it maps to a list of associated items. Look at the `int` inside `std::vector<int>`, though. It isn't a record ID. It's the *value* of another column. For a query that just wants to add up those values, why make a second trip to the page?

Imagine we are indexing a stream of `(group_id, value)` pairs and we want to index on `group_id`.
1.  Process `(10, 500)`. The index becomes: `{ 10: [500] }`
2.  Process `(20, 800)`. The index becomes: `{ 10: [500], 20: [800] }`
3.  Process `(10, 300)`. The index becomes: `{ 10: [500, 300], 20: [800] }`

The data entry for key `10` is the list `[500, 300]`. This design is a clever simplification. It captures the "one-to-many" nature of a non-unique index without requiring the complexity of a tuple storage layer and record identifiers. It effectively materializes the values from the second column inside the index. This makes certain queries very fast. For example, to find all values associated with `group_id=10`, the system can just retrieve the vector from the map—no secondary lookups are needed.

In a later version, BuzzDB introduces a new [`HashIndex` (lines 488-500)](#ch7-hashindex-488-515) class to support a specific kind of aggregation query. Its internal storage looks quite different.

Here, the underlying structure is an `std::unordered_map`, which is a hash table.
- The **search key** is the first `int`.
- The **data entry** is the second `int`.

This data entry does not fit neatly into any of our three standard alternatives. It's not a full record, it's not an RID, and it's not a list of RIDs or values. So what is it? The logic in `insertOrUpdate` gives us the answer. When a new `(key, value)` pair arrives, the code checks if the key already exists. If it does, it doesn't append to a list; instead, it executes `it->second += value`. It adds the new value to the existing value.

This index is not storing pointers or raw data; it is storing a **pre-computed aggregate**. Specifically, it is maintaining a running sum for each key. Let's trace the same sequence of pairs with this new index:
1.  Process `(10, 500)`. The index becomes: `{ 10: 500 }`
2.  Process `(20, 800)`. The index becomes: `{ 10: 500, 20: 800 }`
3.  Process `(10, 300)`. The key `10` is found, so its value is updated: `500 + 300 = 800`. The index is now: `{ 10: 800, 20: 800 }`

The data entry for key `10` is simply the integer `800`. This is a powerful optimization for a very specific workload. If the most common query is "What is the sum of values for group X?", this index can answer it instantly by looking up the key. The v023 index could also answer this query, but it would have to retrieve the list `[500, 300]` and then iterate through it to compute the sum at query time. The v024 `HashIndex` shifts this work to insertion time.

This comparison highlights the profound impact of the data entry's design.
- The v023 `std::map` index is more general. It stores the raw values, so at query time you could compute the `SUM`, `COUNT`, `AVG`, `MIN`, or `MAX`. It preserves the original information.
- The v024 `HashIndex` is highly specialized. It is incredibly fast for `SUM` queries but has lost information. Using this index, you can no longer determine how many values were associated with key `10`, nor can you find their average.

The choice of what an index stores is not merely an implementation detail; it is a fundamental decision that defines the capabilities and performance characteristics of the index. By simplifying the storage layer, BuzzDB allows us to see these trade-offs with exceptional clarity, contrasting a general-purpose, list-based data entry with a specialized, pre-aggregated one.

#### Check Your Understanding

1.  A music streaming service wants to build an index to quickly find all songs by a given `artist_id`. The main table is `Songs(song_id, title, artist_id, album_id)`. Which of the three standard data entry alternatives would be most appropriate for this index? Explain your reasoning.
2.  Suppose you needed to compute the `AVERAGE` of the values for each key. Which BuzzDB index (the v023 `std::map` or the v024 `HashIndex`) could support this query? Why is the other one unable to?
3.  Consider the v024 `HashIndex`. If you wanted to modify it to support `COUNT` queries instead of `SUM` queries, what single line in the `insertOrUpdate` method would you change, and what would you change it to?

## A Tale of Two Indexes: Tree vs. Hash

Imagine you're building a simple analytics engine for an e-commerce site. The most frequent and critical question the business asks is, "What is the total sales revenue for each product category?" To answer this, you need to process a stream of sales data, where each record might look like `(category_id, sale_amount)`. As we saw in the last section, scanning the entire sales table every time this question is asked is prohibitively slow. An index is the clear solution.

A first, intuitive approach is to build a general-purpose index. For each category ID, we could maintain a list of every single sale amount. When the business asks for the total revenue, our system would look up the category, retrieve the long list of sales, and sum them up on the spot. This is flexible. If they change their minds and ask for the *average* sale amount, or the *number* of sales, our index can handle it. It retains all the original information.

But what if they *never* change their minds? What if the `SUM` query is run a thousand times a day, and no other query on this data is ever needed? The process of repeatedly fetching long lists and summing them starts to feel wasteful. Could we design a data structure that is purpose-built for this one question? Instead of keeping a list of all sales for each category, we could just maintain a single, running total. When a new sale comes in, we don't add it to a list; we simply add its amount to the running total for its category. When the query comes, the answer is already there, pre-calculated.

See [`index` (line 491)](#ch7-buzzdb-index-491-491).

#### `BuzzDB::selectGroupBySum` in `23-buzzdb.cpp:589-597` <a id="ch7-buzzdb-selectgroupbysum-589-597"></a>

The 'before' query implementation from v023. It iterates through the `std::map` and manually computes the sum for each group, showing how a general-purpose index is used for aggregation.

```cpp {590-594}
589	    void selectGroupBySum() {
590	        for (auto const& pair : index) { // for each unique key
591	            int sum = 0;
592	            for (auto const& value : pair.second) {
593	                sum += value; // sum all values for the key
594	            }
595	            std::cout << "key: " << pair.first << ", sum: " << sum << '\n';
596	        }
597	    }
```

See [`HashIndex` (lines 488-507)](#ch7-hashindex-488-515).

#### `BuzzDB::index` in `24-buzzdb.cpp:519-519` <a id="ch7-buzzdb-index-519-519"></a>

The 'after' version of the index from v024, which is an instance of the new `HashIndex` class. This shows the switch in data structure at the top level of the `BuzzDB` class.

```cpp {519}
519	    HashIndex index;
```

#### `BuzzDB::selectGroupBySum` in `24-buzzdb.cpp:617-619` <a id="ch7-buzzdb-selectgroupbysum-617-619"></a>

The simplified 'after' query implementation from v024. It just calls `index.print()`, demonstrating the power of the specialized index which has already performed the aggregation.

```cpp {618}
617	    void selectGroupBySum() {
618	       index.print();
619	    }
```

This scenario captures one of the most fundamental trade-offs in database system design: the tension between generality and specialization. A general-purpose tool can solve many problems adequately, while a specialized tool can solve one problem exceptionally well. In BuzzDB, a shift between two versions reveals a deliberate move along this spectrum, trading the flexibility of a tree-based index for the raw speed of a specialized hash index.

### Before: A General-Purpose Tree Index

In version 23, BuzzDB's index is a straightforward, general-purpose structure. It is declared as a C++ [`std::map` (line 491)](#ch7-buzzdb-index-491-491) that associates an integer key with a vector of integer values.

This declaration tells a detailed story. The choice of `std::map` is significant. In the C++ standard library, `std::map` is implemented as a balanced binary search tree (typically a Red-Black Tree). This is a close cousin to the B+ Tree, the data structure that powers the majority of indexes in relational databases. The most crucial property of a tree-based map is that it maintains its keys in sorted order. If you insert keys 50, 20, and 80, the map will internally arrange them so it can iterate over them in the sequence 20, 50, 80. This property is essential for *range queries*—for example, finding all records where the key is between 100 and 200.

The value type, `std::vector<int>`, is equally important. It means that for any given key, the index stores a complete list of all associated values. It doesn't summarize, aggregate, or alter them. If we insert three records with the same key, the vector for that key will contain three distinct entries.

Let's trace how this index is built. Suppose we are indexing sales data where the key is `category_id` and the value is `sale_amount`. We process the following three sales:

1.  `insert(10, 150)`: A sale of $150 in category 10.
2.  `insert(20, 200)`: A sale of $200 in category 20.
3.  `insert(10, 50)`: Another sale of $50 in category 10.

After these insertions, the internal state of the `index` would look like this:

```
{
  10: [150, 50],
  20: [200]
}
```

The index faithfully stores all the raw data, grouped by key. Now, consider how BuzzDB v023 uses this index to answer the `GROUP BY SUM` query (see [`selectGroupBySum`, lines 589-595](#ch7-buzzdb-selectgroupbysum-589-597)).

The logic performs the aggregation at query time. It walks through the data structure and does the math when the user asks for the result. Let's trace its execution with our example data:

1.  The outer loop begins. Because `std::map` is sorted, it first yields the pair for key `10`.
2.  Inside the loop, `sum` is initialized to `0`.
3.  The inner loop iterates over the vector `[150, 50]`.
    -   `sum` becomes `0 + 150 = 150`.
    -   `sum` becomes `150 + 50 = 200`.
4.  The inner loop finishes. The system prints `key: 10, sum: 200`.
5.  The outer loop continues to the next key, `20`.
6.  `sum` is re-initialized to `0`.
7.  The inner loop iterates over the vector `[200]`.
    -   `sum` becomes `0 + 200 = 200`.
8.  The system prints `key: 20, sum: 200`.

This approach works perfectly. It's robust and flexible. If we needed to calculate the average, we could easily modify the query to track both the sum and the count of elements in the vector. If we needed to find the maximum sale in each category, we could do that too. The index doesn't restrict the kinds of questions we can ask; it simply organizes the data to make finding the relevant records faster than a full table scan.

However, this flexibility comes at a performance cost. The work done by the `selectGroupBySum` function is proportional to the total number of records indexed, not just the number of unique keys. If category 10 had a million sales, the inner loop would have to perform a million additions every single time the query is run. For a frequently executed query, this query-time aggregation can become a significant bottleneck.

### After: A Specialized Hash Index

Observing this potential bottleneck, the developers of BuzzDB took a different approach in version 24. They recognized that the `selectGroupBySum` query was the primary workload and decided to create an index specifically for it. This led to the creation of a new [`HashIndex` (lines 488-500)](#ch7-hashindex-488-515) class.

The changes here are profound. First, the underlying data structure is now `std::unordered_map`. As its name implies, this is a hash table. Unlike a tree, a hash table makes no guarantees about the order of its keys. Its single-minded purpose is to provide extremely fast (average-case constant time, or O(1)) access to values based on their key. This is ideal for equality lookups, but it immediately sacrifices the ability to perform efficient range scans.

The second, and more critical, change is in the value type. The index no longer stores a `std::vector<int>` for each key. It stores a single `int`. This is a structural guarantee that the index is not storing raw data; it is storing a pre-computed aggregate.

The core logic has moved from the query function into the insertion method, `insertOrUpdate`. This method implements insert-time aggregation. When a new `(key, value)` pair arrives, it doesn't just add the value to a list. Instead, it checks if the key already exists. If it does, it adds the new value directly to the stored aggregate (`it->second += value`). If the key is new, it initializes the aggregate with the incoming value.

Let's re-run our previous example with the new `HashIndex`:

1.  `insertOrUpdate(10, 150)`: The `hash_index` is empty. The key `10` is not found. A new entry is created. The state is now `{10: 150}`.
2.  `insertOrUpdate(20, 200)`: The key `20` is not found. A new entry is created. The state is now `{10: 150, 20: 200}` (the order is not guaranteed).
3.  `insertOrUpdate(10, 50)`: The key `10` is found. The existing value (`150`) is updated by adding the new value (`50`). The state becomes `{10: 200, 20: 200}`.

Notice the final state of the index. It no longer contains the individual sale amounts `150` and `50`. It only stores the final sum, `200`. The raw information has been intentionally discarded in favor of the pre-computed result.

This design dramatically simplifies the query logic. The [`selectGroupBySum` (lines 617-618)](#ch7-buzzdb-selectgroupbysum-617-619) function in v024 becomes almost trivial.

All it does is delegate to the index's `print` method, which simply iterates through the `hash_index` and prints the key and its pre-calculated sum. The expensive nested loop is gone. The work of aggregation, which was previously done every time the query ran, is now done incrementally, once per inserted record. For a workload with many insertions but even more queries, this is a massive performance win. The query cost is now proportional only to the number of unique keys, regardless of how many underlying records contributed to their sums.

### The Trade-off: Generality vs. Specialization

The evolution from the v023 `std::map` index to the v024 `HashIndex` is a perfect case study in engineering trade-offs. By moving from a general-purpose data structure to one that was purpose-built for a single query, the system gained significant performance for its target workload. But this gain was not free; it came at the cost of flexibility and information.

The v023 index was a classic secondary index. It organized data to speed up access but preserved the original values. It could have supported a wide variety of queries beyond just `SUM`: `COUNT`, `AVG`, `MAX`, `MIN`, or even just retrieving the full list of values for a given key. It used a tree structure that kept keys sorted, making it suitable for range queries, a common requirement in many database applications.

The v024 index is something different. It's closer to a *materialized view* or an *aggregate index*. It doesn't just organize data; it transforms it. It pre-computes the result of a specific aggregation (`SUM`) and stores that result instead of the original data. This makes it incredibly fast for that one query but useless for any other. If a user of BuzzDB v024 were to ask, "How many sales were there for category 10?", the `HashIndex` would have no answer. That information was lost at insertion time.

The following table summarizes the key differences between the two approaches.

| Feature                      | v023 Tree Index (`std::map`)                               | v024 Hash Index (`HashIndex`)                               |
| ---------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------- |
| **Underlying Data Structure**| Balanced Binary Search Tree (e.g., Red-Black Tree)         | Hash Table                                                  |
| **Key Order**                | Keys are stored in sorted order.                           | Keys are stored in an unordered fashion.                    |
| **Good for Range Queries?**  | Yes. The sorted nature allows for efficient scans over a key range. | No. Keys are not ordered, requiring a full scan of the index. |
| **Good for Equality Lookups?**| Good (logarithmic time, O(log N)).                         | Excellent (average constant time, O(1)).                    |
| **Workload Specialization**  | General-purpose. Stores all values, supports many query types. | Specialized. Pre-aggregates for a specific `SUM` query.     |
| **Information Stored**       | All original values for each key.                          | Only the aggregated sum for each key. Information is lost.  |
| **Aggregation Time**         | At query time (`selectGroupBySum` does the work).          | At insertion time (`insertOrUpdate` does the work).         |

This trade-off is central to the design of any high-performance data system. While tree-based indexes like B+ Trees remain the default, general-purpose workhorse in most databases, specialized structures are often employed for specific, performance-critical workloads. Hash indexes are chosen for their lightning-fast equality lookups when range scans aren't needed. And for analytical systems where the same complex aggregations are run repeatedly, pre-calculating the results in a structure like BuzzDB's `HashIndex` is a common and powerful optimization strategy.

The choice is not about which index is "better" in an absolute sense, but which is better for the task at hand. The v023 index is a versatile multi-tool, while the v024 index is a high-performance socket wrench, perfectly machined for a single type of bolt. Knowing which one to use requires understanding your data and, more importantly, the questions you intend to ask of it.

> #### Check Your Understanding
>
> 1.  **Extending Functionality:** Suppose you needed to add a new query, `selectGroupByCount`, which counts the number of records for each key.
>     -   How would you implement this in the `BuzzDB` class of v023?
>     -   Could you implement it in v024 using the `HashIndex` as it is currently written? Why or why not? What change would be required to support both `SUM` and `COUNT` efficiently?
>
> 2.  **The Importance of Order:** The `selectGroupBySum` query in v023 iterates through a `std::map`. What does this imply about the order of the results printed to the console? What would happen to the correctness and the output order if you replaced `std::map<int, std::vector<int>>` with `std::unordered_map<int, std::vector<int>>` in v023 but changed nothing else?
>
> 3.  **Design Problem:** You are designing an index for a music streaming service to answer the query: "Find all songs by a given artist, sorted by album release year." The data you receive is `(artist_id, release_year, song_title)`. Would a tree-based or hash-based index be a better fit? What would you use as the index's search key?

## A Taxonomy of Indexes: Clustered vs. Unclustered

In the previous section, we explored the difference between hash and tree-based indexes, a distinction rooted in their logical data structure and the kinds of comparisons they support. A hash index excels at equality lookups, while a B+ Tree index can efficiently handle both equality and range queries. This is a crucial part of the story, but it leaves out an equally important dimension: the index's physical relationship to the data it describes.

Think of a printed book. The main text is organized sequentially by chapter and page number. If you want to read from page 100 to page 110, you simply find page 100 and turn the pages. The logical order (page number) and the physical order (the sequence of paper sheets) are one and the same. This is the book's primary, or "clustered," organization. Now, consider the index at the back of the book. It's a separate section, alphabetized by topic. Each entry points you to one or more page numbers. To find all mentions of "database transactions," you look up that term in the index and then jump to pages 42, 157, and 311. The index has its own logical order (alphabetical) that is completely independent of the book's physical page order.

This analogy maps directly to the world of database indexes. The most fundamental physical classification of an index is whether it dictates the data's storage order or merely points to it. This choice between a "clustered" and an "unclustered" index has profound consequences for query performance, data modification costs, and overall system design.

See [`scanTableToBuildIndex` (lines 595-612)](#ch7-buzzdb-scantabletobuildindex-589-614) and [`HashIndex` (lines 488-507)](#ch7-hashindex-488-515).

### Clustered Indexes: Ordering the Data File

A **clustered index** determines the physical order of data records in a table. When a table has a clustered index, the database system attempts to keep the data rows on disk sorted according to the index key. The data file itself *is* the index, or more precisely, the leaf level of the index structure contains the actual data rows, not pointers to them.

Because data can only be physically sorted in one way at a time, a table can have **at most one** clustered index. If you sort your music library by artist, you can't simultaneously sort it by album title in the same physical file. You have to pick one primary organization. In many database systems, the primary key of a table is, by default, the key for the clustered index.

Let's consider a table of `Employees` with columns `EmployeeID`, `LastName`, `Department`, and `StartDate`. If we create a clustered index on `EmployeeID`, the rows on disk will be stored in ascending order of their ID. The row for employee 101 will be physically located just before the row for employee 102, which will be just before 103, and so on.

The primary advantage of this organization is its extraordinary efficiency for range queries on the clustered key. Suppose you need to retrieve all employees hired in the first quarter of 2023. If you have a clustered index on `StartDate`, the query `WHERE StartDate BETWEEN '2023-01-01' AND '2023-03-31'` becomes trivial for the storage engine. It performs a single seek to find the first employee record from January 1st and then reads sequentially through the data pages until it passes the last record from March 31st. This access pattern is ideal for spinning disks and still highly efficient for solid-state drives, as it maximizes the amount of useful data read for each I/O operation.

However, this physical coupling comes with a cost. Inserting a new record can be more expensive. If we hire a new employee whose record needs to be stored between two existing records on a data page that is already full, the database must make space. This often involves a "page split," where half the records on the full page are moved to a new page. This operation can cascade, creating additional I/O and overhead. Similarly, updating a record's clustered index key might require the entire row to physically move to a new location to maintain the sorted order.

### Unclustered Indexes: A Separate Logical Order

In contrast, an **unclustered index** (often called a secondary index) is a data structure that is separate from the data file. Its logical order is independent of the physical order of the data rows. The data itself is typically stored in a structure called a **heap**, which is an unordered collection of records. New rows are simply added wherever there is available space.

The unclustered index contains the index key values, and for each key, a "pointer" to the corresponding data record. This pointer, often called a Record ID (RID), uniquely identifies the location of the row, typically by encoding its page number and the slot number within that page. Because unclustered indexes are separate structures, a single table can have **many** of them. You could have one unclustered index on `LastName`, another on `Department`, and a third on `StartDate`, all pointing to the same underlying data heap.

This is precisely the model that BuzzDB employs. The `HashIndex` is a structure held in memory, completely separate from the on-disk data file managed by the `StorageManager`. The process of building this index, shown in the [`scanTableToBuildIndex` (lines 589-609)](#ch7-buzzdb-scantabletobuildindex-589-614) method, makes this separation clear.

This code reveals the classic access pattern for a heap file. The nested loops iterate through every page (`page_itr`) and every slot (`slot_itr`) in the data file, reading tuples one by one. There is no assumption of order; it is a full table scan. As each tuple is read, its key and value are extracted and used to populate the index via `index.insertOrUpdate(key, value)`. The data file remains untouched and unordered, while the `HashIndex` creates a new, logically organized map that provides a fast access path to information *derived from* that data.

The `HashIndex` itself is a [`std::unordered_map` (lines 488-490)](#ch7-hashindex-488-515), an in-memory hash table.

This confirms its status as an unclustered index. It is a separate data structure that provides a logical mapping from a key to a value. In the general case, an unclustered index maps a key to an RID. BuzzDB's `HashIndex` is a specialized variant tailored for a specific aggregation query. Instead of storing a pointer back to the original tuple, it stores a running sum (`it->second += value`). This is still fundamentally an unclustered index because its organization is separate from the physical data layout. This design is a clever optimization: for its target query, it can provide the final answer without ever having to go back to the data file, a concept we will later explore as a "covering index."

### Performance Implications

The choice between a clustered and unclustered index strategy is one of the most critical physical design decisions in a database, as it creates a sharp trade-off between different query types.

A clustered index provides a massive performance boost for range scans on its key. An unclustered index also supports range scans (if it's a B-Tree), but the process is very different and potentially much slower. To satisfy a range query using an unclustered index, the database first scans the leaf nodes of the index to find all the RIDs of rows that match the range. Then, for each of those RIDs, it must perform a separate lookup into the heap file to fetch the actual data row. If the matching rows are scattered randomly across the data file, this can result in one random disk I/O per row. This "pointer chasing" can be orders of magnitude slower than the sequential scan enabled by a clustered index.

The following diagram illustrates the structural difference.

```text
Clustered Index (e.g., B+ Tree on EmployeeID)
---------------------------------------------

                 [ Internal Node ]
                /                 \
 [ Leaf Page 1 ]---------------------[ Leaf Page 2 ]
 |                                   |
 | [101, 'Alice', 'Sales', ...]      | [104, 'David', 'Eng', ...]
 | [102, 'Bob',   'Sales', ...]      | [105, 'Eve',   'Mktg', ...]
 | [103, 'Carol', 'Eng', ...]        | ...
 |                                   |
 +-----------------------------------+
 (Data records are stored IN the leaf nodes, sorted by key)

Unclustered Index (e.g., B+ Tree on LastName)
-----------------------------------------------

                 [ Internal Node ]
                /                 \
 [ Leaf Page A ]---------------------[ Leaf Page B ]
 |                                   |
 | ['Alice', RID(P5,S2)]             | ['David', RID(P8,S1)]
 | ['Bob',   RID(P1,S4)]             | ['Eve',   RID(P2,S9)]
 | ['Carol', RID(P5,S1)]             | ...
 |                                   |
 +-----------------------------------+
 (Leaf nodes contain <key, RID> pairs, pointing to the heap)

                               |
                               V

Heap File (Unordered Data Pages)
--------------------------------
Page 1: [..., [102, 'Bob', ...], ...]
Page 2: [..., [105, 'Eve', ...], ...]
...
Page 5: [[103, 'Carol', ...], [101, 'Alice', ...], ...]
...
Page 8: [[104, 'David', ...], ...]
```

As the figure shows, with the clustered index, the records for employees 101, 102, and 103 are physically adjacent. With the unclustered index on `LastName`, the records for Alice, Bob, and Carol are scattered across pages 5 and 1. Fetching them requires jumping around the heap file.

This trade-off is summarized in the table below.

| Feature                 | Clustered Index                                 | Unclustered Index                               |
| ----------------------- | ----------------------------------------------- | ----------------------------------------------- |
| **Number per table**    | At most one                                     | Many                                            |
| **Data ordering**       | Dictates physical data order                    | Independent of physical data order              |
| **Data storage**        | Data is stored in the leaf nodes of the index   | Data is in a separate heap file                 |
| **Leaf node content**   | Full data records                               | Index key + pointer (RID) to data record        |
| **Range query speed**   | Excellent (sequential I/O)                      | Can be slow (potential for random I/O per row)  |
| **Point query speed**   | Excellent                                       | Excellent                                       |
| **Insertion cost**      | Can be high (page splits, data movement)        | Lower (update heap + update N indexes)          |
| **Storage overhead**    | Minimal (part of the table itself)              | Requires extra space for each index structure   |

BuzzDB, with its heap-based storage and separate in-memory `HashIndex`, follows the unclustered model. This is a common and flexible approach, especially for analytical systems where data might be loaded in bulk and indexes are built afterward to support specific, fast lookups. The cost of the initial table scan in `scanTableToBuildIndex` is paid once to build an index that can then accelerate many subsequent queries.

---

#### Check Your Understanding

1.  **Scenario:** You are designing the database for an e-commerce platform. Your `Orders` table contains `order_id` (a unique integer), `customer_id`, `order_date`, and `total_amount`. The two most critical query patterns are:
    *   Looking up a single order by its `order_id` to show a customer its status. (A point query)
    *   A nightly dashboard that calculates total sales for the past week, which requires scanning all orders where `order_date` is within the last 7 days. (A range query)

2.  **Question:** Your database system allows you to define one clustered index and multiple unclustered indexes per table. How would you assign indexes to the `order_id` and `order_date` columns? Justify your choice by explaining the performance implications for both query patterns. Is there a viable alternative strategy?

## The Hidden Costs of Indexing

Imagine you are the sole librarian for a new, rapidly growing library. To help visitors find books, you create a card catalog—a meticulously organized set of index cards, one for each book, sorted by title. When the library first opens, this system is a marvel of efficiency. A visitor can find any book in moments just by consulting the catalog.

Then, a new shipment of 1,000 books arrives. Your job just got more complicated. For each new book you place on a shelf, you must also type up a new index card and file it in the correct alphabetical position in the catalog. This is tedious but necessary work. A few weeks later, the library decides to discard 500 old books. Now you must not only remove the books from the shelves but also hunt down and remove each of their corresponding cards from the catalog. If you don't, the catalog will become misleading, pointing to books that no longer exist.

This "librarian's work" is the hidden cost of maintaining a pristine, useful catalog. The catalog itself doesn't store the books, but it requires constant effort to keep it synchronized with the actual collection. In a database, an index is exactly like this card catalog. It is a separate data structure that makes finding data incredibly fast, but it is not free. Every change to the underlying data—every `INSERT`, `UPDATE`, or `DELETE`—imposes a maintenance cost to keep the indexes synchronized. This overhead is the primary trade-off of indexing: you accelerate reads at the expense of slowing down writes.

See [`main` (lines 636-643)](#ch7-main-623-644) and [`scanTableToBuildIndex` (lines 599-612)](#ch7-buzzdb-scantabletobuildindex-589-614).

### The Write Penalty

In a database system, every `INSERT`, `DELETE`, or `UPDATE` on a table may require a corresponding modification to every index on that table. This additional work is often called the **write penalty** or **index maintenance cost**. The more indexes a table has, the higher the penalty for each data modification.

Let's consider a simple `Products` table with an index on the `sku` (Stock Keeping Unit) column to support fast product lookups.

| ProductID | Sku         | Name            | Price |
|-----------|-------------|-----------------|-------|
| 501       | ABC-123-XYZ | Quantum Widget  | 19.99 |
| 502       | DEF-456-UVW | Hyper Sprocket  | 24.50 |
| 503       | GHI-789-RST | Nano Flange     | 9.75  |

The index on `sku` would contain entries that map each SKU value to the location of its corresponding row.

-   `ABC-123-XYZ` → pointer to row 501
-   `DEF-456-UVW` → pointer to row 502
-   `GHI-789-RST` → pointer to row 503

Now, let's see how the three basic data modification operations affect both the table and its index.

1.  **`INSERT`**: A new product is added to the inventory.
    ```sql
    INSERT INTO Products (ProductID, Sku, Name, Price)
    VALUES (504, 'JKL-012-OPQ', 'Omega Gear', 31.00);
    ```
    The database must perform two distinct operations:
    -   **Table Write**: Add the new row for the Omega Gear to the `Products` table's data pages.
    -   **Index Write**: Add a new entry to the `sku` index, mapping `'JKL-012-OPQ'` to the location of the new row 504.

2.  **`DELETE`**: A product is discontinued.
    ```sql
    DELETE FROM Products WHERE ProductID = 501;
    ```
    Again, the database must perform two operations to maintain consistency:
    -   **Table Write**: Remove the row for the Quantum Widget (ID 501) from the table.
    -   **Index Write**: Find and remove the entry for `'ABC-123-XYZ'` from the `sku` index. If this step were skipped, the index would contain a "dangling pointer" to a non-existent row, which could cause query errors.

3.  **`UPDATE`**: The SKU for a product is changed.
    ```sql
    UPDATE Products SET Sku = 'DEF-457-NEW' WHERE ProductID = 502;
    ```
    This is often the most expensive operation from an indexing perspective.
    -   **Table Write**: Update the `Sku` field in the row for the Hyper Sprocket (ID 502).
    -   **Index Write**: This is effectively a delete followed by an insert. The database must find and remove the old index entry (`'DEF-456-UVW'`) and then insert the new index entry (`'DEF-457-NEW'`).

Notice that if we update a non-indexed column, the index maintenance cost is avoided. An update to the `Price` of the Nano Flange would only require a write to the table data; the `sku` index would be unaffected. This is why the write penalty is directly proportional to the number of indexes that cover the columns being modified. A table with five indexes could require up to six I/O operations for a single `INSERT`: one for the table data itself and one for each of the five indexes.

### BuzzDB's Approach: On-Demand Indexing

Most transactional databases pay the write penalty on every single modification to ensure the index is always perfectly synchronized with the data. This is essential for applications like e-commerce or banking, where data must be immediately consistent and queryable. BuzzDB, however, demonstrates a different strategy that completely sidesteps the write penalty during data insertion: it builds its index on-demand, after all the data has been loaded.

This design choice is immediately apparent in BuzzDB's [`main` (lines 637-643)](#ch7-main-623-644) function, which orchestrates the entire workflow.

The logic is split into three distinct phases:
1.  **Data Loading**: The `while` loop reads data from a file and calls `db.insert` for each row. During this phase, BuzzDB is focused exclusively on writing tuple data to its pages. It performs no index maintenance whatsoever, making the ingestion process extremely fast.
2.  **Index Building**: Only after the last row has been inserted does the program make a single call to `db.scanTableToBuildIndex`. This function is responsible for creating the entire index from scratch.
3.  **Querying**: Finally, `db.selectGroupBySum` is called, which can now use the newly built index to execute its query efficiently.

This approach is analogous to our librarian ignoring the daily book deliveries and instead waiting for the entire year's acquisitions to arrive. Once the storeroom is full, they lock the doors for a week and build the entire card catalog in one massive, uninterrupted effort.

The implementation of [`scanTableToBuildIndex` (lines 589-614)](#ch7-buzzdb-scantabletobuildindex-589-614) reveals how this "massive effort" is accomplished.

The nested loops perform a **full table scan**. The code iterates through every page (`page_itr`) and every slot (`slot_itr`) in the database, reading every single tuple that was just inserted. For each tuple, it deserializes the data, extracts the key and value, and then calls `index.insertOrUpdate` to populate the in-memory hash index. The cost of building the index is deferred from the many individual `insert` calls and paid all at once in this single, intensive scan.

This strategy creates a sharp trade-off, making it exceptionally well-suited for some workloads and completely inappropriate for others.

| Phase         | BuzzDB's Activity                               | Performance Characteristics                                                              |
|---------------|-------------------------------------------------|------------------------------------------------------------------------------------------|
| **Data Load** | `db.insert` is called repeatedly.               | **Very Fast Inserts.** No index maintenance overhead. Writes are likely sequential.      |
| **Index Build** | `db.scanTableToBuildIndex` is called once.      | **A significant one-time cost.** Reads the entire table from disk to build the index in memory. |
| **Query**     | `db.selectGroupBySum` uses the completed index. | **Fast Lookups.** The index is now available to accelerate queries.                      |

For a warehouse that imports yesterday's sales overnight, the interval between loading the table and publishing the index can be quite convenient. The load runs without having to maintain the index, and the morning reports all see the same finished batch.

The arrangement is less convenient at a ticket counter. If a passenger buys a ticket at noon, a lookup at 12:01 had better find it. A transactional system usually does **incremental index maintenance**: the change to the table and the corresponding change to the index belong to the same transaction.

Either way, sooner or later a new sale of product 42 reaches `insertOrUpdate`. In BuzzDB that call has to find the running total for 42, or establish that this is the first sale. We've left most of that job to `std::unordered_map`.

---

#### Check Your Understanding

-   **Problem:** The current `BuzzDB::insert` method does not maintain the index. Describe the changes you would need to make to `BuzzDB::insert` to maintain the `HashIndex` incrementally. What are the performance implications of your change?
-   **Design Question:** Suppose you are designing a system to log and analyze web server traffic. Billions of log entries arrive per day. The data is written once and queried many times by analysts, but it is never updated or deleted. Would BuzzDB's on-demand indexing strategy be a good fit? Why or why not?

## Key Terms

### What a lookup returns

**Search key.** The attribute or group of attributes supplied to a lookup. Unlike a primary key, a search key may identify many rows.

**Data entry.** The information the index holds for a key. It might be a row, a reference to one, a list of references, or even [a running sum](#ch7-hashindex-488-515).

**Covering index.** An index that contains all the information needed to answer a particular query. Add one more requested column and the same index may no longer cover it.

### What a lookup costs

**Access path.** A way to get the rows a query needs. A table scan and an index lookup followed by record fetches are competing paths to the same result.

**Clustering.** The degree to which nearby search keys lead to records on the same or nearby pages. Clustering can turn a hundred matches into a handful of page reads.

**Index maintenance.** Work done to keep entries consistent with the table. A [rebuild](#ch7-buzzdb-scantabletobuildindex-589-614) pays for a scan; incremental maintenance pays as rows change.

## Exercises

### A total without a receipt

The [hash index](#ch7-hashindex-488-515) receives `(4, 11), (4, 9), (8, 20)`. The shop wants the sum, number of sales, and largest individual sale for each key.

1. Which answers survive in the map alone? Give a different input with the same map but different answers.
2. What would you store for each key to support all three requests if sales can only be appended? Which field is hardest to maintain if a sale can be withdrawn?

### One range, two layouts

Forty matching records lie on four consecutive pages in file A and on forty distinct pages in file B. Each cold index lookup reads three index pages for the entire range. Read each needed data page once. Each file has 32 nonmatching pages in addition to the pages holding matches.

1. For each file, count page reads through the index and through a complete scan.
2. If the query needs only the matching keys and every key is present in the index leaves, which cost changes?

### The price of a second route

A parcel table is indexed by tracking number and destination. A parcel bound for Rome is rerouted to Lima without changing its tracking number. Both indexes store stable RIDs.

1. List the entries that have to change. Give a lookup that exposes each possible omission.
2. Repeat if the tracking index also stores the destination so it can answer a common request without fetching the row.

## Recommended Papers

### A choice for every table

[Access Path Selection in a Relational Database Management System](https://doi.org/10.1145/582095.582099)

Patricia G. Selinger et al. *SIGMOD*, 1979.

Which statistics would let the System R optimizer tell the two range layouts apart? Look for the distinction between index pages and data pages.

### What lives at the leaves

[The Ubiquitous B-Tree](https://doi.org/10.1145/356770.356776)

Douglas Comer. *ACM Computing Surveys*, 1979.

Compare the information available at an internal node and a leaf. Which organization would let the parcel service scan destinations in order?
