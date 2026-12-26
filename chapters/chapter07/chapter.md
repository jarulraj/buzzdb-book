# Chapter 7: Indexing Basics and Access Paths

The buffer manager will get us page 42. It is of no particular help in telling us which pages contain sales of product 42.

An index does part of the work of a search before the question is asked. To decide whether this is worth doing we must find out what questions the index alone can answer, how many pages we must fetch to answer the others, and what it costs to keep the index up to date.

> #### What changed in BuzzDB?
>
> The [index in v023](#ch7-buzzdb-index-491-491) keeps every amount for a key. The [index in v024](#ch7-hashindex-488-515) adds the amount to a running total. The second program can produce the same sums. It cannot, from the index alone, say how many sales it added.

## The Cost of Finding a Record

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

### A Full Table Scan

Suppose the only information available about a file is that it contains `B` pages. If we omit page 6, we cannot distinguish a file containing a match on page 6 from one otherwise identical but lacking that match. A **full table scan** examines every page. With an empty buffer and one read per page, it costs `B` reads.

Here are twelve employee records in a heap. Only the employee numbers are shown. We want all records with numbers between 101 and 103 inclusive. Slots are numbered from zero.

```access heap 2
Heap scan for keys 101 through 103
Page | P1 | P2 | P3 | P4
Slot 0 | [101] | [102] | ? | ?
Slot 1 | [103] | +106 | ? | ?
Slot 2 | +109 | +110 | ? | ?
```

The first two pages supply three answers. Without a uniqueness constraint, another occurrence of 102 is still possible. The absence of further answers costs two more reads to establish.

```access heap 4
Heap scan for keys 101 through 103
Page | P1 | P2 | P3 | P4
Slot 0 | [101] | [102] | +104 | +105
Slot 1 | [103] | +106 | +108 | +107
Slot 2 | +109 | +110 | +111 | +112
```

An index can save work on subsequent requests. Constructing it may require precisely the scan we were trying to avoid. In v024, [`main`](#ch7-main-623-644) calls [`scanTableToBuildIndex`](#ch7-buzzdb-scantabletobuildindex-589-614) after loading the records. The procedure operates as follows:

1. **Determine the Scope (Line 593):** The scan begins by asking the buffer manager for the total number of pages in the database file: `auto num_pages = buffer_manager.getNumPages();`. This value is `B` in our cost formula. The scan now knows it must process this many pages.

2. **Outer Loop: Iterate Through Pages (Line 595):** The code enters a `for` loop that runs from `page_itr = 0` to `num_pages - 1`. This is the heart of the scan, ensuring that every single page in the file is visited sequentially.

3. **Fetch a Page (Line 596):** Inside the loop, `buffer_manager.getPage(page_itr)` requests the current page. If this page is not already in the buffer pool, the buffer manager will issue a disk I/O request to read it from the file into a memory frame. This is where the I/O cost is incurred.

4. **Inner Loop: Iterate Through Slots (Line 599):** Once a page is in memory, the scan isn't done. A page contains many records, organized into "slots." This inner `for` loop iterates through every possible slot on the page to find the records it holds.

5. **Process Each Record (Lines 600-609):** For each valid, non-empty slot, the code performs several steps:
    * It calculates the memory address of the tuple's data using a stored offset.
    * It deserializes the raw bytes back into a `Tuple` object, reconstructing the original fields.
    * It extracts the key and value from the tuple.
    * Finally, it uses this information to build the index (`index.insertOrUpdate(key, value)`).

The purpose of this particular scan is to build an index, but the mechanism is universal. If the goal were instead to find all sales records for `product_id = 42`, the code inside the `if` block would change to check `if (key == 42)`, but the two nested loops—the fundamental structure of the scan—would remain identical. The system would still have to read all `B` pages and check every single record.

The performance implications are stark. If our table has 10 million records and each page can hold 100 records, the total number of pages `B` is 10,000,000 / 100 = 100,000. A full table scan will always cost 100,000 page I/Os, whether the query returns one record or half the table. If each disk read takes 10 milliseconds, the scan would take 100,000 * 10 ms = 1,000 seconds, or nearly 17 minutes! This is far too long for any interactive application.

This is the problem that indexing solves. An index is a separate data structure that acts like a card catalog for your data. Instead of scanning the entire table, the database can use the index to quickly find the exact page or pages where the desired records reside, reducing the number of I/Os required. But before we can appreciate the elegance and efficiency of an index, we must internalize the high cost of the alternative. The full table scan is our baseline—the performance benchmark that every other access path must beat.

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

## Search Keys and Data Entries

Consider three requests about product 42: Does it occur? What is the sum of its sales? Which receipts mention it? A list of product numbers suffices for the first request. A running total for each product will answer the second. Neither will produce a receipt.

The value on which we search is the **search key**. The information retained for that key is the **data entry**. It pays to settle the second matter before arguing about trees and hash tables.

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

### Alternatives for the Data Entry

Formalize the structure of the information stored alongside a search key. In a database system, every tuple in a table is stored at a specific physical location on disk. This location can be identified by a **Record ID**, or **RID**. An RID is a stable pointer to a record; it doesn't change even if the contents of the record are updated (as long as the record doesn't outgrow its space). A common way to implement an RID is as a pair: `(page_id, slot_id)`. The `page_id` identifies the disk page where the record resides, and the `slot_id` identifies the specific slot within that page's directory that points to the record's starting byte.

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

### Running Totals in BuzzDB

Now that we have a formal framework for understanding data entries, let's follow a tuple into one of BuzzDB's indexes. In v023 and v024, the table lives on slotted pages. The buffer manager fetches those pages, and the scan visits the occupied slots. At that point we could save the address of each record. What does BuzzDB save instead?

First look at the index from an earlier version of BuzzDB ([line 491](#ch7-buzzdb-index-491-491)).

This line declares an index as a `std::map`. In C++, `std::map` is implemented as a balanced binary search tree (typically a red-black tree), which provides an ordered mapping from keys to values. This structure serves the same role as a B+ Tree index in a commercial database.

Consider the data entry structure.
- The **search key** is the first `int` type. This is the key we are looking up.
- The **data entry** is the `std::vector<int>`. This is the information associated with the key.

This looks remarkably like **Alternative 3: `<key, list of ...>`**. The search key appears once, and it maps to a list of associated items. Look at the `int` inside `std::vector<int>`, though. It isn't a record ID. It's the *value* of another column. For a query that just wants to add up those values, why make a second trip to the page?

Suppose we are indexing a stream of `(group_id, value)` pairs and we want to index on `group_id`.
1. Process `(10, 500)`. The index becomes: `{ 10: [500] }`
2. Process `(20, 800)`. The index becomes: `{ 10: [500], 20: [800] }`
3. Process `(10, 300)`. The index becomes: `{ 10: [500, 300], 20: [800] }`

The entry for 10 contains `[500, 300]`. It can supply the amounts and their number. It cannot tell us where to find either sale.

In a later version, BuzzDB introduces a new [`HashIndex` (lines 488-500)](#ch7-hashindex-488-515) class to support a specific kind of aggregation query. Its internal storage looks different.

Here, the underlying structure is an `std::unordered_map`, which is a hash table.
- The **search key** is the first `int`.
- The **data entry** is the second `int`.

This data entry does not fit neatly into any of our three standard alternatives. It's not a full record, it's not an RID, and it's not a list of RIDs or values. So what is it? The logic in `insertOrUpdate` gives us the answer. When a new `(key, value)` pair arrives, the code checks if the key already exists. If it does, it doesn't append to a list; instead, it executes `it->second += value`. It adds the new value to the existing value.

This index is not storing pointers or raw data; it is storing a **pre-computed aggregate**. Specifically, it is maintaining a running sum for each key. Trace the same sequence of pairs with this new index:
1. Process `(10, 500)`. The index becomes: `{ 10: 500 }`
2. Process `(20, 800)`. The index becomes: `{ 10: 500, 20: 800 }`
3. Process `(10, 300)`. The key `10` is found, so its value is updated: `500 + 300 = 800`. The index is now: `{ 10: 800, 20: 800 }`

The entry for 10 is now `800`. The two additions needed by a report starting with a zero accumulator have already been made.

The two designs discard different information.
- The v023 `std::map` index is more general. It stores the raw values, so at query time you could compute the `SUM`, `COUNT`, `AVG`, `MIN`, or `MAX`. It preserves the original information.
- The v024 `HashIndex` records the sum. A sale of 800 and two sales of 500 and 300 give the same entry. No procedure operating on that entry alone can tell us the count or the mean.

The choice of what an index stores is not merely an implementation detail; it is a decision that defines the capabilities and performance characteristics of the index. By simplifying the storage layer, BuzzDB allows us to see these trade-offs with exceptional clarity, contrasting a general-purpose, list-based data entry with a specialized, pre-aggregated one.

#### Check Your Understanding

1. A music streaming service wants to build an index to quickly find all songs by a given `artist_id`. The main table is `Songs(song_id, title, artist_id, album_id)`. Which of the three standard data entry alternatives would be most appropriate for this index? Explain your reasoning.
2. Suppose you needed to compute the `AVERAGE` of the values for each key. Which BuzzDB index (the v023 `std::map` or the v024 `HashIndex`) could support this query? Why is the other one unable to?
3. Consider the v024 `HashIndex`. If you wanted to modify it to support `COUNT` queries instead of `SUM` queries, what single line in the `insertOrUpdate` method would you change, and what would you change it to?

## Ordered and Hashed Access

Suppose the only question asked at the end of each day concerns the total for each product. Chapter 1 gave a procedure requiring just one accumulator per product. We can keep the accumulators between requests.

BuzzDB also changes an ordered map to a hash table. It is important to separate these decisions. We could keep sums in an ordered map, or lists of amounts in a hash table. Timing the two versions as they stand would not tell us how much of a difference to attribute to hashing.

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

Versions 23 and 24 differ in two respects. They use different methods of finding a key, and they retain different information about the amounts associated with it. Either choice could have been made independently of the other.

> #### True or false?
>
> For a key with amounts 9, 4 and 9, the v024 index stores 22, not a list of three amounts.
>
> **True.** Each occurrence contributes to the same accumulator. Equality of the first and last amounts has no special significance.

### An Ordered Map of Amounts

In v023 the [`std::map`](#ch7-buzzdb-index-491-491) associates each key with a vector of amounts. Iteration visits the keys in order. Within one vector the amounts occur in insertion order. Two sales for the same amount give two entries.

Consider three sales, with the category as key:

1. `insert(10, 150)`: A sale of $150 in category 10.
2. `insert(20, 200)`: A sale of $200 in category 20.
3. `insert(10, 50)`: Another sale of $50 in category 10.

The two representations after these insertions are as follows.

```access totals 3
Sales by category
Category | 10 | 20
v023 amounts | 150, 50 | 200
v024 total | [200] | 200
```

The totals are equal. Only the first representation tells us that one category had twice as many sales as the other. In v023 [`selectGroupBySum`](#ch7-buzzdb-selectgroupbysum-589-597) computes the totals when the report is requested:

1. The outer loop begins. Because `std::map` is sorted, it first yields the pair for key `10`.
2. Inside the loop, `sum` is initialized to `0`.
3. The inner loop iterates over the vector `[150, 50]`.
    - `sum` becomes `0 + 150 = 150`.
    - `sum` becomes `150 + 50 = 200`.
4. The inner loop finishes. The system prints `key: 10, sum: 200`.
5. The outer loop continues to the next key, `20`.
6. `sum` is re-initialized to `0`.
7. The inner loop iterates over the vector `[200]`.
    - `sum` becomes `0 + 200 = 200`.
8. The system prints `key: 20, sum: 200`.

This approach works perfectly. It's robust and flexible. If we needed to calculate the average, we could easily modify the query to track both the sum and the count of elements in the vector. If we needed to find the maximum sale in each category, we could do that too. The index doesn't restrict the kinds of questions we can ask; it organizes the data to make finding the relevant records faster than a full table scan.

However, this flexibility comes at a performance cost. The work done by the `selectGroupBySum` function is proportional to the total number of records indexed, not just the number of unique keys. If category 10 had a million sales, the inner loop would have to perform a million additions every single time the query is run. For a frequently executed query, this query-time aggregation can become a significant bottleneck.

### A Hash Table of Sums

Observing this potential bottleneck, the developers of BuzzDB took a different approach in version 24. They recognized that the `selectGroupBySum` query was the primary workload and decided to create an index specifically for it. This led to the creation of a new [`HashIndex` (lines 488-500)](#ch7-hashindex-488-515) class.

`std::unordered_map` provides equality lookup in expected constant time under suitable assumptions about hashing and load. Iterating over it no longer supplies the products in increasing order.

The second, and more critical, change is in the value type. The index no longer stores a `std::vector<int>` for each key. It stores a single `int`. This is a structural guarantee that the index is not storing raw data; it is storing a pre-computed aggregate.

The core logic has moved from the query function into the insertion method, `insertOrUpdate`. This method implements insert-time aggregation. When a new `(key, value)` pair arrives, it doesn't just add the value to a list. Instead, it checks if the key already exists. If it does, it adds the new value directly to the stored aggregate (`it->second += value`). If the key is new, it initializes the aggregate with the incoming value.

Re-run our previous example with the new `HashIndex`:

1. `insertOrUpdate(10, 150)`: The `hash_index` is empty. The key `10` is not found. A new entry is created. The state is now `{10: 150}`.
2. `insertOrUpdate(20, 200)`: The key `20` is not found. A new entry is created. The state is now `{10: 150, 20: 200}` (the order is not guaranteed).
3. `insertOrUpdate(10, 50)`: The key `10` is found. The existing value (`150`) is updated by adding the new value (`50`). The state becomes `{10: 200, 20: 200}`.

Notice the final state of the index. It no longer contains the individual sale amounts `150` and `50`. It only stores the final sum, `200`. The raw information has been intentionally discarded in favor of the pre-computed result.

The consequence for [`selectGroupBySum`](#ch7-buzzdb-selectgroupbysum-617-619) is that it can report the totals without adding any amounts.

All it does is delegate to the index's `print` method, which simply iterates through the `hash_index` and prints the key and its pre-calculated sum. The expensive nested loop is gone. The work of aggregation, which was previously done every time the query ran, is now done incrementally, once per inserted record. For a workload with many insertions but even more queries, this is a massive performance win. The query cost is now proportional only to the number of unique keys, regardless of how many underlying records contributed to their sums.

### Order and Information Content

The evolution from the v023 `std::map` index to the v024 `HashIndex` is a perfect case study in engineering trade-offs. By moving from a general-purpose data structure to one that was purpose-built for a single query, the system gained significant performance for its target workload. But this gain was not free; it came at the cost of flexibility and information.

The v023 index was a classic secondary index. It organized data to speed up access but preserved the original values. It could have supported a wide variety of queries beyond just `SUM`: `COUNT`, `AVG`, `MAX`, `MIN`, or even just retrieving the full list of values for a given key. It used a tree structure that kept keys sorted, making it suitable for range queries, a common requirement in many database applications.

The v024 index is a **materialized aggregate**. It can answer other questions about the totals, including which exceed 1,000. It cannot in general tell us how many purchases produced any one total. The original sales may still be obtained from the table.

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

## Clustering

An index supplies the addresses of a hundred qualifying rows. They might all lie on one page. They might occupy a hundred pages. Even the complete list of search keys in order need not distinguish the two cases.

The extent to which adjacent keys refer to nearby records is called **clustering**.

See [`scanTableToBuildIndex` (lines 595-612)](#ch7-buzzdb-scantabletobuildindex-589-614) and [`HashIndex` (lines 488-507)](#ch7-hashindex-488-515).

### Rows in Search Key Order

A file is **clustered** on a key if its records are grouped according to that key. A file sorted by employee number is an example. With three records per page, the first page might contain 101, 102 and 103, and the second 104, 105 and 106.

A file has only one physical order. That order may serve more than one purpose if the keys are correlated. Employee numbers assigned in order of appointment may also put employees hired in a given month on a few pages.

An insertion can require moving records to maintain this order. In a tree whose leaves contain the records, insertion in a full leaf may split the leaf. The two leaves are then consecutive in key order, whether or not the new page is adjacent to the old one on the device.

### A Separate Ordering of Record Addresses

An **unclustered index** permits the entries to be ordered independently of the records. For example, its leaf entry for employee 103 might give the record identifier `P1:S1`, meaning slot 1 on page 1 of the heap. An index on appointment date can refer to the same slot.

[`scanTableToBuildIndex`](#ch7-buzzdb-scantabletobuildindex-589-614) also leaves the records in place. There is a difference. The [`HashIndex`](#ch7-hashindex-488-515) of v024 stores a sum, not an address. A report of sums makes no visits to the heap after the index has been built. Timing this report would tell us little about fetching records through an unclustered index.

> #### True or false?
>
> If the keys in an index are in order, reading the records in that order reads the data pages in order.
>
> **False.** Entries for three successive keys might point to pages 8, 2 and 8. Ordering the entries did nothing to the file.

### Data Page Reads

Consider again employees 101 through 103. In one file the records are in employee number order. In the other they occupy the slots shown in the [heap scan](#a-full-table-scan). In both cases an ordered index delivers the keys in the same order.

```access leaves 3
Index entries for keys 101 through 103
Key | 101 | 102 | [103]
Ordered page | P1 | P1 | P1
Heap RID | P1:S0 | P2:S0 | P1:S1
Ordered reads | [P1] | P2 | P3 | P4
Heap reads | [P1] | +P2 | P3 | P4
```

The ordered file requires one data page. The sequence of heap pages is 1, 2, 1. If we retain page 1, the three references require two reads. With room for only one data page they require three. Alternatively, if the order of the answer is immaterial, we can collect the record identifiers and visit the slots in page order.

For an estimate made before seeing the addresses, suppose that the index costs two page reads in addition to the data pages. We charge for two index pages once per range, not once per record. Suppose also that the clustered range starts at the beginning of a full page, and that the unclustered matches occupy as many distinct pages as possible. Each required page is read once.

```access cost 3
Estimated reads for 3 of 12 records
Path | Scan | Clustered | Unclustered
Index pages | 0 | 2 | 2
Data pages | 4 | 1 | 3
Scan: 4 pages
Clustered: 3 pages
Unclustered: 5 pages
```

The unclustered estimate gives five reads. For the actual heap above the cost is four, the same as a scan. The difference is just the second reference to page 1. The estimate for the clustered file can also be wrong. Keys 102 through 104 occupy two pages although three records fit on one.

More generally, let `r` be the number of matches, `b` the records per full page, `B` the file size in pages, and `h` the assumed index cost. Under the stated assumptions the costs are as follows.

| Access path | Index reads | Data reads |
| :--- | ---: | ---: |
| Scan | 0 | `B` |
| Clustered, page-aligned | `h` | `ceil(r / b)` |
| Unclustered, maximally dispersed | `h` | `min(r, B)` |

If the leaves contain the records, the leaf reads belong in the data column and must not be charged a second time. If the query can be answered from the index alone, there is no separate heap charge.

---

#### Check Your Understanding

1. **Scenario:** You are designing the database for an e-commerce platform. Your `Orders` table contains `order_id` (a unique integer), `customer_id`, `order_date`, and `total_amount`. The two most critical query patterns are:
    * Looking up a single order by its `order_id` to show a customer its status. (A point query)
    * A nightly dashboard that calculates total sales for the past week, which requires scanning all orders where `order_date` is within the last 7 days. (A range query)

2. **Question:** Your database system allows you to define one clustered index and multiple unclustered indexes per table. How would you assign indexes to the `order_id` and `order_date` columns? Justify your choice by explaining the performance implications for both query patterns. Is there a viable alternative strategy?

## Index Construction and Maintenance

An index that saves a scan may have required a scan to construct it. If we use it once and throw it away, we should charge that scan to the query. If we keep the index, we have to specify what happens on the next insertion, correction or deletion.

For example, a correction from 80 to 18 requires subtracting 62 from the total. A procedure to which we supply only the new amount cannot make this adjustment unless it can also find the old one.

See [`main` (lines 636-643)](#ch7-main-623-644) and [`scanTableToBuildIndex` (lines 599-612)](#ch7-buzzdb-scantabletobuildindex-589-614).

### The Cost of an Update

In a database system, every `INSERT`, `DELETE`, or `UPDATE` on a table may require a corresponding modification to every index on that table. This additional work is often called the **write penalty** or **index maintenance cost**. The more indexes a table has, the higher the penalty for each data modification.

Consider a simple `Products` table with an index on the `sku` (Stock Keeping Unit) column to support fast product lookups.

| ProductID | Sku         | Name            | Price |
|-----------|-------------|-----------------|-------|
| 501       | ABC-123-XYZ | Quantum Widget  | 19.99 |
| 502       | DEF-456-UVW | Hyper Sprocket  | 24.50 |
| 503       | GHI-789-RST | Nano Flange     | 9.75  |

The index on `sku` would contain entries that map each SKU value to the location of its corresponding row.

- `ABC-123-XYZ` → pointer to row 501
- `DEF-456-UVW` → pointer to row 502
- `GHI-789-RST` → pointer to row 503

Consider how the three basic data modification operations affect both the table and its index.

1. **`INSERT`**: A new product is added to the inventory.
    ```sql
    INSERT INTO Products (ProductID, Sku, Name, Price)
    VALUES (504, 'JKL-012-OPQ', 'Omega Gear', 31.00);
    ```
    The database must perform two distinct operations:
    - **Table Write**: Add the new row for the Omega Gear to the `Products` table's data pages.
    - **Index Write**: Add a new entry to the `sku` index, mapping `'JKL-012-OPQ'` to the location of the new row 504.

2. **`DELETE`**: A product is discontinued.
    ```sql
    DELETE FROM Products WHERE ProductID = 501;
    ```
    Again, the database must perform two operations to maintain consistency:
    - **Table Write**: Remove the row for the Quantum Widget (ID 501) from the table.
    - **Index Write**: Find and remove the entry for `'ABC-123-XYZ'` from the `sku` index. If this step were skipped, the index would contain a "dangling pointer" to a non-existent row, which could cause query errors.

3. **`UPDATE`**: The SKU for a product is changed.
    ```sql
    UPDATE Products SET Sku = 'DEF-457-NEW' WHERE ProductID = 502;
    ```
    This is often the most expensive operation from an indexing perspective.
    - **Table Write**: Update the `Sku` field in the row for the Hyper Sprocket (ID 502).
    - **Index Write**: This is effectively a delete followed by an insert. The database must find and remove the old index entry (`'DEF-456-UVW'`) and then insert the new index entry (`'DEF-457-NEW'`).

If we update a non-indexed column, the index maintenance cost is avoided. An update to the `Price` of the Nano Flange would only require a write to the table data; the `sku` index would be unaffected. This is why the write penalty is directly proportional to the number of indexes that cover the columns being modified. A table with five indexes could require up to six I/O operations for a single `INSERT`: one for the table data itself and one for each of the five indexes.

### Building an Index on Demand

Most transactional databases pay the write penalty on every single modification to ensure the index is always perfectly synchronized with the data. This is essential for applications like e-commerce or banking, where data must be immediately consistent and queryable. BuzzDB, however, demonstrates a different strategy that completely sidesteps the write penalty during data insertion: it builds its index on-demand, after all the data has been loaded.

This design choice is immediately apparent in BuzzDB's [`main` (lines 637-643)](#ch7-main-623-644) function, which orchestrates the entire workflow.

The logic is split into three distinct phases:
1. **Data Loading**: The `while` loop reads data from a file and calls `db.insert` for each row. During this phase, BuzzDB is focused exclusively on writing tuple data to its pages. It performs no index maintenance whatsoever, making the ingestion process fast.
2. **Index Building**: Only after the last row has been inserted does the program make a single call to `db.scanTableToBuildIndex`. This function is responsible for creating the entire index from scratch.
3. **Querying**: Finally, `db.selectGroupBySum` is called, which can now use the newly built index to execute its query efficiently.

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

- **Problem:** The current `BuzzDB::insert` method does not maintain the index. Describe the changes you would need to make to `BuzzDB::insert` to maintain the `HashIndex` incrementally. What are the performance implications of your change?
- **Design Question:** Suppose you are designing a system to log and analyze web server traffic. Billions of log entries arrive per day. The data is written once and queried many times by analysts, but it is never updated or deleted. Would BuzzDB's on-demand indexing strategy be a good fit? Why or why not?

## Key Terms

### Keys and Entries

**Search key.** The attribute or group of attributes supplied to a lookup. Unlike a primary key, a search key may identify many rows.

**Data entry.** The information the index holds for a key. It might be a row, a reference to one, a list of references, or even [a running sum](#ch7-hashindex-488-515).

**Covering index.** An index that contains all the information needed to answer a particular query. Add one more requested column and the same index may no longer cover it.

### Access Costs

**Access path.** A way to get the rows a query needs. A table scan and an index lookup followed by record fetches are competing paths to the same result.

**Clustering.** The degree to which nearby search keys lead to records on the same or nearby pages. Clustering can turn a hundred matches into a handful of page reads.

**Index maintenance.** Work done to keep entries consistent with the table. A [rebuild](#ch7-buzzdb-scantabletobuildindex-589-614) pays for a scan; incremental maintenance pays as rows change.

## Exercises

### Information Lost in Aggregation

The [hash index](#ch7-hashindex-488-515) receives `(4, 11), (4, 9), (8, 20)`. The shop wants the sum, number of sales, and largest individual sale for each key.

1. Which answers survive in the map alone? Give a different input with the same map but different answers.
2. What would you store for each key to support all three requests if sales can only be appended? Which field is hardest to maintain if a sale can be withdrawn?

### Clustering and Range Scans

Forty matching records lie on four consecutive pages in file A and on forty distinct pages in file B. Each cold index lookup reads three index pages for the entire range. Read each needed data page once. Each file has 32 nonmatching pages in addition to the pages holding matches.

1. For each file, count page reads through the index and through a complete scan.
2. If the query needs only the matching keys and every key is present in the index leaves, which cost changes?

### Maintaining a Second Index

A parcel table is indexed by tracking number and destination. A parcel bound for Rome is rerouted to Lima without changing its tracking number. Both indexes store stable RIDs.

1. List the entries that have to change. Give a lookup that exposes each possible omission.
2. Repeat if the tracking index also stores the destination so it can answer a common request without fetching the row.

### Cumulative Problem: Auditing the monthly total

The store wants the monthly sum for each product and, on occasion, every original sale for one product. The file consists of the slotted pages of Chapter 4.

1. Specify an index entry that answers the first request without reading the file and the second without scanning it. Give the changes required on deleting one sale.
2. A product has 100 sales on ten different pages. Give two orders of the same record addresses that have different costs in the five-frame pool of Chapter 5. Count only data page reads.

## Recommended Papers

### Access Path Selection in System R

[Access Path Selection in a Relational Database Management System](https://doi.org/10.1145/582095.582099)

Patricia G. Selinger et al. *SIGMOD*, 1979.

Two ranges with the same number of answers may require different numbers of page reads. The System R estimates distinguish the cost of reaching an index entry from that of obtaining the record it names.

### B-Tree Organization

[The Ubiquitous B-Tree](https://doi.org/10.1145/356770.356776)

Douglas Comer. *ACM Computing Surveys*, 1979.

An internal entry can direct a search for a destination without describing a single parcel. What the leaf retains determines whether a report in destination order can be made without consulting the parcel file.
