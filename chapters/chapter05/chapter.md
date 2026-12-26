# Chapter 5: Buffer Management

There is no reason to read a page a hundred times merely because a program asks for it a hundred times. Nor is there much reason to read a page that nobody asks for.

The buffer manager keeps a selection of the file's pages in main memory. In following a request through BuzzDB we can determine when it requires a read. Before reusing the space occupied by another page we must settle two further questions. Is anyone still using it? Has it been changed?

> #### What changed in BuzzDB?
>
> In v014 the [storage manager](../chapter03/chapter.md#ch3-storagemanager-287-323) reads every page when it opens the file. In v015 the buffer manager calls for a page only when [`getPage`](#ch5-buffermanager-getpage-396-416) fails to find it in memory. A request for page 7 may cause a read, or it may merely move an entry to the front of a list. The file format has not changed.

## Files Larger Than Memory

The first BuzzDB storage manager reads the middle page of the sorted file exactly once, whether we make a hundred searches or none.

By the time we ask for page 5, the constructor of `StorageManager` has read every page in the file. On a small course catalog the delay is easy to miss. On a file larger than RAM, the program can run out of memory before we get to ask for anything at all.

The constructor already knows the size of the file. That's enough to tell us whether page 5 exists. Fetching its contents can wait.

See [`StorageManager` (Chapter 3, lines 287-295)](../chapter03/chapter.md#ch3-storagemanager-287-323) and [`StorageManager` (Chapter 3, lines 314-321)](../chapter03/chapter.md#ch3-storagemanager-287-323).

#### `StorageManager::StorageManager` in `15-buzzdb.cpp:295-313` <a id="ch5-storagemanager-storagemanager-295-313"></a>

The refactored StorageManager in v015. Its constructor no longer loads all pages, transforming it into a pure on-demand disk I/O layer.

```cpp {305-306,309-310}
295	    StorageManager(){
296	        fileStream.open(database_filename, std::ios::in | std::ios::out);
297	        if (!fileStream) {
298	            // If file does not exist, create it
299	            fileStream.clear(); // Reset the state
300	            fileStream.open(database_filename, std::ios::binary | std::ios::out);
301	        }        
302	        fileStream.close(); 
303	        fileStream.open(database_filename, std::ios::in | std::ios::out); 
304	
305	        fileStream.seekg(0, std::ios::end);
306	        num_pages = fileStream.tellg() / PAGE_SIZE;
307	
308	        std::cout << "Storage Manager :: Num pages: " << num_pages << "\n";        
309	        if(num_pages == 0){
310	            extend();
311	        }
312	
313	    }
```

Replacing the memory with twice as much postpones the difficulty until the file is twice as large. The question is whether every page in the file is needed at the same time.

### Loading the File at Startup

In its v014 incarnation, BuzzDB's `StorageManager` is a perfect example of the "all-in-memory" design. Its architecture is built around a single, central data structure that holds the entire database ([Chapter 3, lines 287-293](../chapter03/chapter.md#ch3-storagemanager-287-323)).

The key member variable is `pages`, a `std::vector` of smart pointers to `SlottedPage` objects. This vector isn't a temporary cache or a small window into the data; it *is* the database from the perspective of the query execution engine. Every page in the database file on disk has a corresponding `SlottedPage` object in this vector.

The logic that enforces this "all-in-memory" contract is found in the `StorageManager`'s constructor. When the database is opened, the constructor immediately and unconditionally loads every single page from the disk file into the [`pages` (Chapter 3, lines 314-319)](../chapter03/chapter.md#ch3-storagemanager-287-323) vector.

A 10,000-page file entails 10,000 calls to `load` at startup. A request for just the first page cannot take advantage of the fact that the other 9,999 were unnecessary.

For a small database, this is acceptable. If a page is 4 KB and the database has 1,000 pages, the total size is only 4 MB. Loading this from a modern SSD might take a few milliseconds. Accessing any page thereafter is a simple vector lookup, which is computationally trivial. The design prioritizes post-startup query speed over startup time and memory usage, a valid trade-off when the scale is small.

### The Memory Requirement

The simplicity of the v014 `StorageManager` is also its greatest weakness. The design is fundamentally unscalable because it directly ties memory consumption to database size. As the database grows, so does the memory required to run the system, on a one-to-one basis. This creates a hard limit—a "memory ceiling"—beyond which the system simply cannot operate.

Quantify this. A standard page size in many database systems is 4 KB or 8 KB. Suppose BuzzDB uses 4 KB pages.

* **100 MB Database:** 100 MB / 4 KB = 25,600 pages. This requires 100 MB of RAM, plus overhead. Most modern laptops and servers can handle this easily.
* **10 GB Database:** 10 GB / 4 KB = 2,621,440 pages. This requires 10 GB of RAM. This is still feasible on a server but is pushing the limits of a typical developer laptop, especially when other applications are running. The startup time, reading 10 GB from disk, would be noticeable, potentially taking many seconds.
* **1 TB Database:** 1 TB / 4 KB = 268,435,456 pages. This requires 1 TB of RAM. Only high-end, specialized servers are equipped with this much memory. For the vast majority of machines, it is impossible to load a database of this size using the v014 approach. The program would fail to allocate memory and crash, or the operating system would begin swapping heavily, leading to performance so poor the system would be unusable.

This memory ceiling is a direct consequence of ignoring the **I/O bottleneck**, the vast performance gap between accessing data in memory versus on persistent storage. The CPU operates on a timescale of nanoseconds. Accessing data from RAM is also measured in nanoseconds (typically 50-100 ns). Accessing data from a fast SSD, however, is measured in microseconds (10-100 µs), and from a spinning hard drive, in milliseconds (2-10 ms).

A request for a resident page requires no file read. Otherwise the manager must obtain the page from storage. The times below illustrate the difference in scale. They are not measurements of BuzzDB.

```scheme route
Processor | Main memory | Storage
Page request | 1 to 10 ns | 10,000 to 1,000,000 ns
```

The `StorageManager` of v014 reads the whole file at startup. This makes subsequent requests inexpensive, provided the file fits in memory.

### The Operating System Cache

When faced with this problem, a common and insightful question arises: "Why build a complex caching layer inside the database? Doesn't the operating system already do this?" It's true that modern operating systems have a sophisticated file system cache (or buffer cache). When a program reads from a file, the OS reads the data from disk into its own cache in memory. Subsequent reads of the same file block can be served directly from the OS cache, avoiding a slow disk access. So, why would a DBMS go to the trouble of implementing its own?

The answer lies in control and knowledge. A database system understands the *semantics* of its data and the *intent* of its queries in a way the operating system never can. This specialized knowledge allows it to manage memory far more effectively than a general-purpose OS cache.

| Feature | DBMS Buffer Manager | OS File Cache |
|---|---|---|
| **Access Pattern Knowledge** | High (knows about scans, joins, index lookups) | Low (sees a generic stream of block requests) |
| **Replacement Policy** | Specialized (e.g., MRU, Clock) | General-purpose (e.g., LRU variant) |
| **Write Ordering Control** | Explicit and strict (for transaction recovery) | Best-effort, opportunistic |
| **Prefetching** | Intelligent (e.g., follow index pointers) | Simple (e.g., linear read-ahead) |

Consider these differences:

1. **Access Pattern Knowledge:** When you execute `SELECT * FROM employees;`, the DBMS knows you are about to perform a full sequential scan of the `employees` table. It will read every page of that table once and likely never touch them again during this query. A general-purpose OS cache, typically using a Least Recently Used (LRU) replacement policy, would handle this poorly. It would diligently load every page of the `employees` table into its cache, pushing out other, more valuable cached data (like parts of an important index). The DBMS, knowing this is a one-off scan, can use a more appropriate policy, like placing the scanned pages in a part of the cache that is first to be evicted, thus protecting the more "hot" data.

2. **Replacement Policy:** Because of this knowledge, the DBMS can implement a variety of page replacement policies tailored to different workloads. While LRU is a reasonable default, it performs badly for scans that are larger than the cache size. The DBMS might use policies like MRU (Most Recently Used) for scans or more complex algorithms like Clock or 2Q that better balance recency and frequency of access.

3. **Write ordering.** Suppose a page contains a change described in the log. If the page reaches storage but the log record does not, recovery may have no account of the change. Under write-ahead logging the manager keeps the changed page in its own buffer until the log is durable through the corresponding record. Issuing two ordinary writes, one to each file, would establish the order of the calls, not the order in which their effects survive a crash.

For these reasons, virtually all high-performance transactional database systems bypass the OS file cache for their data files (often by opening files with a special `O_DIRECT` flag on Linux) and implement their own buffer management layer.

### Fetching Pages on Demand

Recognizing the limitations of the "all-in-memory" model and the inadequacy of the OS cache, the path forward is to build a dedicated caching layer within the database itself. This component, the buffer manager, is responsible for managing a fixed-size region of memory known as the buffer pool. The buffer pool contains a subset of the database pages. When the query engine needs a page, it asks the buffer manager. If the page is already in the buffer pool (a "cache hit"), the manager returns a pointer to it immediately. If it's not (a "cache miss"), the buffer manager reads the page from disk into a free slot in the pool, evicting another page if necessary, and then returns the pointer.

This architectural shift is visible in the evolution of BuzzDB's `StorageManager` between v014 and v015. The `StorageManager` is demoted from being the database itself to being a simple, low-level disk I/O utility.

Compare the constructors directly.

**v014 `StorageManager` Constructor (All-in-Memory)** ([Chapter 3, lines 296-319](../chapter03/chapter.md#ch3-storagemanager-287-323)).

**v015 `StorageManager` Constructor (On-Demand I/O)** ([lines 295-310](#ch5-storagemanager-storagemanager-295-313)).

The v015 constructor opens the file, obtains its size and provides a page if the file is empty. The vector of resident pages no longer belongs to the storage manager.

This refactoring creates a vacuum. The `StorageManager` is no longer managing the set of in-memory pages. This deliberate void is the space that the buffer manager will fill. By stripping the `StorageManager` of its caching duties, we have isolated the problem of disk I/O and paved the way for a more sophisticated, scalable solution. The system no longer attempts to pull the entire mountain of data to the CPU at once; instead, it will now intelligently bring only the necessary handful of rocks, one at a time, as needed.

---

#### Check Your Understanding

1. **Quantitative Reasoning:** Using the v014 `StorageManager` design, if a database page is 8 KB, what is the maximum size of a database (in gigabytes) that could be loaded on a server with 128 GB of available RAM?

2. **Conceptual Analysis:** A common OS file cache replacement policy is Least Recently Used (LRU). Explain why this policy would lead to poor performance for a database query that performs a sequential scan of a table that is twice as large as the buffer pool. What happens to the pages that were in the cache before the scan started?

3. **Design Trade-offs:** The v015 `StorageManager` has a much faster startup time than the v014 version for large databases. What is the corresponding performance trade-off? Specifically, what operation will now be potentially much slower in v015 (and subsequent versions) than it was in v014 after startup?

## The Buffer Manager

Suppose a database contains a million pages and we provide space for a thousand. The storage manager can read any page by number. It cannot tell us whether we read it a moment ago and still have it.

The **buffer manager** keeps this information. A request specifies a page in the file. The answer identifies a place in memory, called a **frame**, in which the page can be used. On two occasions the same page may occupy different frames, and the same frame may hold quite different pages.

For a read we want a mapping from page number to frame. For replacement we also need to know which page, if any, occupies a frame and whether we are at liberty to remove it.

#### `BufferManager` in `15-buzzdb.cpp:368-382` <a id="ch5-buffermanager-368-382"></a>

The new BufferManager class in v015, showing its core data structures: a StorageManager instance, an LRU list (`lruList`), and a hash map for fast lookups (`pageMap`).

```cpp {375-376,378,381}
368	class BufferManager {
369	private:
370	    using PageID = uint16_t;
371	    using PageList = std::list<std::pair<PageID, std::unique_ptr<SlottedPage>>>;
372	    using PageMap = std::unordered_map<PageID, typename PageList::iterator>;
373	
374	    StorageManager storage_manager;
375	    PageList lruList;
376	    PageMap pageMap;
377	
378	    void touch(typename PageList::iterator it) {
379	        // Move page to front of list
380	        //std::cout << "Moving page " << it->first << " to front of list \n";
381	        lruList.splice(lruList.begin(), lruList, it);
382	    }
```

See [`BuzzDB` (Chapter 3, lines 383-389)](../chapter03/chapter.md#ch3-buzzdb-383-397).

#### `BuzzDB` in `15-buzzdb.cpp:433-439` <a id="ch5-buzzdb-433-439"></a>

The BuzzDB class definition in v015, showing the architectural shift where it now owns a BufferManager instead of a StorageManager.

```cpp {438}
433	class BuzzDB {
434	public:
435	    // a map is an ordered key-value container
436	    std::map<int, std::vector<int>> index;
437	
438	    BufferManager buffer_manager;
439	
```

### Requests by Page Number

In v014, [`BuzzDB`](../chapter03/chapter.md#ch3-buzzdb-383-397) asks the storage manager for a page. The storage manager already has a copy.

```scheme route
BuzzDB v014 | StorageManager | File
Requests a page | Holds all pages | Read at startup
```

In v015, [`BuzzDB`](#ch5-buzzdb-433-439) asks the buffer manager. Only a miss requires a call to `StorageManager::load`.

```scheme route
BuzzDB v015 | BufferManager | StorageManager | File
Requests a page | Tests residence | Loads on a miss | Page bytes
```

The [buffer manager](#ch5-buffermanager-368-382) has two questions to settle. The map `pageMap` tells it whether a specified page is present. The list `lruList` tells it which page to remove if the pool is full.

### The Buffer Pool

The central component managed by the `BufferManager` is the **buffer pool**. The buffer pool is a fixed-size cache in main memory consisting of multiple slots, each called a **frame**. Each frame is precisely the size of one disk page. When the `BufferManager` needs to bring a page from disk into memory, it loads the page's contents into one of these frames.

In BuzzDB, the buffer pool is implemented by the [`lruList` (lines 371-375)](#ch5-buffermanager-368-382) member.

Consider this C++ type definition. `PageList` is an alias for a `std::list`. A `std::list` is a doubly-linked list, a choice whose importance we will explore shortly. Each element in this list is a `std::pair` containing two items:

1. `PageID`: The unique identifier for the page (e.g., page number 5, page number 123). This tells us *which* page from the database file currently occupies this frame.
2. `std::unique_ptr<SlottedPage>`: A smart pointer to the actual page data, which has been read from disk and parsed into a `SlottedPage` object on the heap. This is the in-memory copy of the page that the rest of the database engine will interact with.

So, the `lruList` is a linked list of pairs, where each pair represents a frame in the buffer pool, containing both the ID of the page and its data. The total number of frames in the pool determines the size of the cache. While a `std::list` can grow dynamically, the `BufferManager`'s logic will enforce a hard limit on its size, dictated by a configuration constant (e.g., `MAX_PAGES_IN_MEMORY`). This fixed size is the critical constraint that makes the buffer manager's job challenging and interesting. When the pool is full, bringing in a new page requires evicting an old one.

### The Page Map

With the buffer pool established, the `BufferManager` faces a constant, pressing question: when a client requests a page, how can it quickly determine if that page is already in one of the frames?

Consider a buffer pool with 10,000 frames. If the query engine requests `PageID` 42, one possible approach is to iterate through the `lruList` from beginning to end, checking the `PageID` of each of the 10,000 frames until a match is found or the list ends. This is a linear scan, an O(N) operation, where N is the number of frames. For a component that is on the critical path of every data access, this is far too slow. A database might handle thousands of page requests per second; we need a lookup that is closer to constant time.

This is precisely the problem that hash tables are designed to solve. BuzzDB's `BufferManager` employs a second data structure, the [`pageMap` (lines 372-376)](#ch5-buffermanager-368-382), for exactly this purpose.

The `pageMap` is a hash map (`std::unordered_map` in C++) that maintains a mapping from a `PageID` to an iterator pointing to that page's element within the `lruList`. This structure acts as a directory or an index for the buffer pool.

When a request for `PageID` 42 arrives:
1. The `BufferManager` performs a lookup for the key `42` in `pageMap`.
2. Because `std::unordered_map` provides average-case O(1) complexity for lookups, this check is fast.
3. If the key `42` is not found, the `BufferManager` knows the page is not in the pool (a "cache miss") and must be fetched from disk.
4. If the key `42` is found, the map returns the corresponding value: a `PageList::iterator`. This iterator is a direct "pointer" to the node in the `lruList` that holds page 42's data. The `BufferManager` can use this iterator to access the page's data instantly, without scanning the list (a "cache hit").

Suppose we restrict the pool to three frames and request pages 50, 12 and 50. After the second request, `pageMap[50]` refers to the last element of `lruList`. After the third it refers to the first.

```buffer map 3
Request | MRU to LRU | Result | Victim | Reads | Writes
Read 50 | 50 | Miss | - | 1 | 0
Read 12 | 12 50 | Miss | - | 2 | 0
Read 50 | 50 12 | Hit | - | 2 | 0
```

The iterator has not changed. Moving a list element by `splice` preserves iterators to it. Eviction is different. On removing the element we must also erase its map entry.

### The Recency List

We've established that `lruList` holds the page data and `pageMap` provides fast lookups. But this raises a new question: why was `std::list` chosen for the `lruList`? A `std::vector` or a plain C-style array could also store the page data, and with the `pageMap`, lookups would still be fast.

The answer lies in the second, crucial role of the `lruList`: its ordering is used to manage a **replacement policy**. When the buffer pool is full and a new page must be read from disk, the `BufferManager` must choose a page currently in a frame to evict. A common and effective strategy is **Least Recently Used (LRU)**. The LRU policy dictates that the page that has not been accessed for the longest time is the best candidate for eviction. The intuition is that pages used recently are likely to be used again soon (a principle known as temporal locality), while pages that have sat untouched for a while are less likely to be needed.

The `lruList` is not just a list; it's an *ordered* list that tracks recency. The `BufferManager` maintains a simple invariant:
- The **most** recently used (MRU) page is always at the **front** of the list.
- The **least** recently used (LRU) page is always at the **back** of the list.

This ordering is maintained with every page access:
- **On a cache miss:** When a new page is fetched from disk, it is, by definition, the most recently used. It is inserted at the front of the `lruList`.
- **On a cache hit:** When a page already in the pool is accessed, it is also now the most recently used. The `BufferManager` must move its corresponding node from its current position in the list to the front.

This is where the choice of `std::list` (a doubly-linked list) becomes critical. Moving a node within a linked list is a highly efficient O(1) operation, provided you have an iterator to that node. And thanks to our `pageMap`, we do! If we had used a `std::vector` (a dynamic array), moving an element from the middle to the front would require shifting all the intermediate elements, an expensive O(N) operation.

Consider our 3-frame example to see the LRU logic in action.

**Initial State:** The pool is full. Page 33 is the most recent, page 12 is the least.
`lruList`: `[ (33, Ptr), (50, Ptr), (12, Ptr) ]`

**4. Request Page 50 (a cache hit):**
   - Lookup `50` in `pageMap` succeeds, returning an iterator to the middle node.
   - The `BufferManager` uses this iterator to "splice" the node for page 50 out of its current position and move it to the front of the list.
   - The new order reflects that 50 is now the most recently used page.

`lruList`: `[ (50, Ptr), (33, Ptr), (12, Ptr) ]`

**5. Request Page 99 (a cache miss):**
   - The pool is full. A page must be evicted.
   - The LRU policy says to evict the page at the back of the list: page 12.
   - The `BufferManager` removes the node for page 12 from the back of `lruList` and also removes the entry for key `12` from `pageMap`.
   - It then reads page 99 from disk and inserts it at the front of the list, adding a corresponding entry to `pageMap`.

`lruList`: `[ (99, Ptr), (50, Ptr), (33, Ptr) ]`

The combination of a hash map for lookups and a linked list for LRU ordering is a classic, time-tested design for high-performance caches, and it forms the architectural foundation of BuzzDB's `BufferManager`. This structure ensures that the two most common operations—checking for a page and updating its recency on access—are both fast. With this architecture in place, we can now examine the specific methods that clients use to interact with the buffer manager to request and release pages.

---

#### Check Your Understanding

1. In the v015 architecture, if the query engine requests a page that is already in the buffer pool, which component—the `BufferManager` or the `StorageManager`—will handle the request, and why?
2. Suppose BuzzDB's `BufferManager` was implemented using a `std::vector` for the `lruList` instead of a `std::list`. What would be the performance impact on a cache hit for a page that is not the most recently used? Explain in terms of algorithmic complexity.
3. The `pageMap` stores an iterator as its value, not a direct copy of the `SlottedPage`. What is the key advantage of storing an iterator?

## Page Requests and Replacement

Consider the requests `5, 5, 8, 5` to an empty pool of two frames. They require two reads. Give the same program one frame and they require three. The difference is accounted for by the last request, not the first one for 8.

To verify the count in BuzzDB, follow `getPage` twice with the same page number. On the second call locate the test which makes it unnecessary to consult the file.

#### `BufferManager::getPage` in `15-buzzdb.cpp:396-416` <a id="ch5-buffermanager-getpage-396-416"></a>

The central method of the BufferManager, which implements the core logic for handling a page request: checking for a hit, or handling a miss by loading and potentially evicting another page.

```cpp {400-403,406-407,412-413}
396	public:
397	    BufferManager() {}
398	
399	    std::unique_ptr<SlottedPage>& getPage(int page_id) {
400	        auto it = pageMap.find(page_id);
401	        if (it != pageMap.end()) {
402	            touch(it->second);
403	            return it->second->second;
404	        }
405	
406	        if (lruList.size() >= MAX_PAGES_IN_MEMORY) {
407	            evict();
408	        }
409	
410	        auto page = storage_manager.load(page_id);
411	        std::cout << "Loading page: " << page_id << "\n";
412	        lruList.emplace_front(page_id, std::move(page));
413	        pageMap[page_id] = lruList.begin();
414	
415	        return lruList.begin()->second;
416	    }
```

#### `BufferManager::evict` in `15-buzzdb.cpp:384-394` <a id="ch5-buffermanager-evict-384-394"></a>

The eviction logic for the BufferManager. It identifies the least-recently-used page, flushes it to disk, and removes it from the in-memory data structures to make space.

```cpp {390,392-393}
384	    void evict() {
385	        auto last = lruList.end();
386	        last--;
387	        int evictedPageId = last->first;
388	        std::cout << "Evicting page " << evictedPageId << "\n";
389	
390	        storage_manager.flush(evictedPageId, pageMap[evictedPageId]->second);
391	
392	        pageMap.erase(evictedPageId);
393	        lruList.pop_back();
394	    }
```

### The `getPage` Procedure

When a component like the query executor needs to read or modify a tuple, it first determines which page the tuple resides on and then asks the `BufferManager` for that page by its unique `page_id`. The `getPage` method is the sole public interface for this request. Its design must be robust enough to handle any valid page request, whether the page is already cached or not.

Consider the complete implementation of [`getPage` (lines 399-415)](#ch5-buffermanager-getpage-396-416) in BuzzDB. It serves as a clear roadmap for the `BufferManager`'s decision-making process.

At a high level, the method follows a clear, logical flow:

1. **Check the Cache:** It first consults an internal hash map, `pageMap`, to see if the `page_id` is already in memory.
2. **Handle a Hit:** If the page is found, this is a buffer hit. The method performs a quick bookkeeping step to record that the page was just used and immediately returns it. This is the fast path.
3. **Handle a Miss:** If the page is not found, it's a buffer miss. The logic proceeds to the slow path.
4. **Check for Space:** The first step on the slow path is to check if the buffer pool is full.
5. **Evict if Necessary:** If the pool is full, the `evict` method is called to choose a victim page and remove it from memory, freeing up a frame.
6. **Load from Disk:** With a free frame now guaranteed, the `storage_manager` is called to read the requested page from disk into a new memory buffer.
7. **Update Cache Metadata:** The newly loaded page is added to the `BufferManager`'s internal data structures, placing it at the front of the recency list.
8. **Return the Page:** Finally, the newly loaded page is returned to the caller.

This structure separates the logic for hits and misses, ensuring that the common case of a hit is handled with minimal overhead. The next subsections will trace each of these paths in detail.

### Buffer Hits

The most frequent and performance-critical operation for a buffer manager is the buffer hit. The goal is to locate and return an in-memory page as quickly as possible. In BuzzDB, this is achieved in the first few lines of the [`getPage` (lines 400-403)](#ch5-buffermanager-getpage-396-416) method.

The efficiency of this code hinges on the tight coordination between two data structures: `pageMap` and `lruList`.

* `pageMap`: This is an `std::unordered_map`, a hash map that provides, on average, constant-time O(1) lookups. It maps a `page_id` (an integer) to an *iterator* pointing to an element within the `lruList`.
* `lruList`: This is an `std::list`, a doubly-linked list. Each element in the list is a pair containing a `page_id` and a `std::unique_ptr<SlottedPage>` which holds the actual page data.

The first line, `auto it = pageMap.find(page_id);`, performs the check. It queries the hash map to see if an entry exists for the requested `page_id`. If `find` returns an iterator other than `pageMap.end()`, it means the key was found—the page is in the buffer pool. This is a **buffer hit**.

Once a hit is confirmed, the `BufferManager` must perform a piece of bookkeeping. It needs to record that this page has been accessed recently. This is the core responsibility of the **Least Recently Used (LRU)** replacement policy. The policy dictates that if we ever need to evict a page, we should choose the one that hasn't been used for the longest time. To maintain this ordering, BuzzDB's `lruList` is organized by recency: the most recently used page is always at the front, and the least recently used is at the back.

The line `touch(it->second);` executes this logic. While the source for `touch` is not shown here, its function is straightforward: it takes the iterator to the list element (which was retrieved from `pageMap`) and moves that element to the front of `lruList`. Because `std::list` is a doubly-linked list, this "splicing" operation is fast—it only requires updating a few pointers and does not involve copying the actual page data. This is precisely why `pageMap` stores iterators instead of the page data itself; it gives us a direct handle to the list element for efficient reordering.

Finally, `return it->second->second;` returns the page to the caller. The expression `it->second` retrieves the list iterator stored in the map, and the subsequent `->second` accesses the `unique_ptr<SlottedPage>` part of the list element's pair. The caller now has a reference to the in-memory page and can proceed with its work. This entire sequence—a hash map lookup, a list splice, and returning a reference—is completed entirely in memory without any disk I/O, making it exceptionally fast.

### Buffer Misses

When the initial check in `pageMap` fails, `pageMap.find(page_id)` returns `pageMap.end()`, and the `if` condition is false. The `BufferManager` has a **buffer miss** on its hands. The requested page is not in memory and must be loaded from disk. This triggers the "slow path" logic.

The first question the `BufferManager` must answer is whether it has any room to store the new page. The buffer pool is a fixed-size resource, defined in BuzzDB by the constant [`MAX_PAGES_IN_MEMORY` (lines 406-407)](#ch5-buffermanager-getpage-396-416). The check is simple and direct.

The `lruList` contains exactly one entry for every page currently in the buffer pool. Therefore, its size is a direct measure of how many frames are occupied. If the number of pages in the list is equal to or greater than the maximum capacity, there are no free frames.

In this scenario, the `BufferManager` cannot simply load the new page. It must first free up a frame by choosing a page currently in memory and removing it. This process is called **eviction**, and the chosen page is the **victim**. The `evict()` method is called to perform this task, which we will explore in the next subsection. If, on the other hand, `lruList.size()` is less than `MAX_PAGES_IN_MEMORY`, it means there is at least one free frame available. The `if` block is skipped, and the manager can proceed directly to loading the new page from disk.

This check ensures that the buffer pool never grows beyond its configured size. It is the gatekeeper that forces the replacement policy to be invoked, maintaining the delicate balance between holding useful pages in memory and making room for new requests.

### Victim Selection

When a buffer miss occurs and the pool is full, the `evict()` method is called. Its job is to implement the "Least Recently Used" part of the LRU policy. It must identify the victim page, write it back to disk if it has been modified, and then remove it from the `BufferManager`'s tracking data structures.

Here is the implementation of [`evict` (lines 384-393)](#ch5-buffermanager-evict-384-394) in BuzzDB.

The logic is a step-by-step execution of the eviction process:

1. **Identify the Victim:** The lines `auto last = lruList.end();` and `last--;` get an iterator to the very last element in the `lruList`. Because we always move recently accessed pages to the front of the list, the page at the absolute back is, by definition, the least recently used. This is our chosen victim. `int evictedPageId = last->first;` extracts its `page_id` for later use.

2. **Flush to Disk:** `storage_manager.flush(evictedPageId, pageMap[evictedPageId]->second);` writes the victim back before we discard our copy. Has the page changed since we read it? v015 doesn't keep a dirty bit, so it writes the page either way.

3. **Update Metadata:** After the page is safely persisted, the `BufferManager` must update its own internal state. The two data structures, `pageMap` and `lruList`, must be modified to reflect that the page is no longer in memory.
    * `pageMap.erase(evictedPageId);` removes the entry for the victim page from the hash map. Future lookups for this `page_id` will now fail, correctly resulting in a buffer miss.
    * `lruList.pop_back();` removes the last element from the linked list. This physically removes the page from the LRU chain and, because the list holds the `unique_ptr` to the page data, this action also deallocates the memory used by the page.

After `evict()` completes, one frame in the buffer pool has been freed, and the `BufferManager`'s state is consistent. Control returns to the `getPage` method, which can now proceed with loading the originally requested page.

### Reading the Requested Page

After a buffer miss has been identified and a frame has been secured (either because one was already free or `evict()` just made one), the `getPage` method can finally perform its primary task on the slow path: loading the page from disk.

The code for this final stage is executed after the `if` block that checks the buffer pool size (see [`getPage`, lines 410-415](#ch5-buffermanager-getpage-396-416)).

Consider this sequence:

1. **Disk I/O:** `auto page = storage_manager.load(page_id);` is the moment of truth. The `BufferManager` delegates the slow work of disk I/O to the `StorageManager`. The `load` method reads the raw bytes for the given `page_id` from the database file on disk and constructs a `SlottedPage` object in a newly allocated region of memory. This operation is the source of the **miss penalty**—the significant delay associated with a buffer miss.

2. **Add to Recency List:** `lruList.emplace_front(page_id, std::move(page));` adds the newly loaded page to the `BufferManager`'s metadata. It is placed at the **front** of the `lruList`. This establishes the page as the new Most Recently Used (MRU) page, which is correct—it was just requested. Using `emplace_front` and `std::move` is an efficient way to construct the list element in place and transfer ownership of the page's memory buffer into the list without any extra copies.

3. **Add to Lookup Map:** `pageMap[page_id] = lruList.begin();` completes the metadata update. A new entry is created in the `pageMap`. The key is the `page_id` of the new page, and the value is `lruList.begin()`, which is an iterator pointing directly to the element we just added at the front of the list. Now, both `pageMap` and `lruList` are in sync, and a subsequent request for this same `page_id` will result in a fast buffer hit.

4. **Return the Page:** Finally, `return lruList.begin()->second;` returns a reference to the `unique_ptr` holding the new page. The caller who initiated the `getPage` request now has the data it asked for and can continue its work, unaware of the complex eviction and loading process that just occurred.

> #### True or false?
>
> With five empty frames in v015, the requests `0, 1, 2, 3, 4, 1, 5` evict page 1.
>
> **False.** The second request for 1 moves it to the front. Just before the miss on 5 the order is 1, 4, 3, 2, 0. Page 0 goes.

### A Reference Sequence

The limit in v015 is five pages. Request pages 0 through 4, then 0 again, then 5. The leftmost page in the list is the one most recently used. Reads and writes are cumulative calls to the storage manager.

```buffer reference 7
Request | MRU to LRU | Result | Victim | Reads | Writes
Read 0 | 0 | Miss | - | 1 | 0
Read 1 | 1 0 | Miss | - | 2 | 0
Read 2 | 2 1 0 | Miss | - | 3 | 0
Read 3 | 3 2 1 0 | Miss | - | 4 | 0
Read 4 | 4 3 2 1 0 | Miss | - | 5 | 0
Read 0 | 0 4 3 2 1 | Hit | - | 5 | 0
Read 5 | 5 0 4 3 2 | Miss | 1 | 6 | 1
```

The second request for 0 does no I/O. Its effect becomes apparent on the next miss. Page 1 is written and removed instead of page 0. Nothing in this sequence has modified page 1.

### Mean Access Time

The trace makes the mechanics clear, but the *reason* for all this complexity is performance. The goal of a buffer manager is to maximize the hit rate, thereby minimizing the number of times the system must pay the steep penalty of a disk access. We can quantify this relationship with a simple but powerful formula for the **Average Memory Access Time (AMAT)**.

The formula is a weighted average of the time it takes to service a hit and the time it takes to service a miss:

`AMAT = (Hit Rate × T_memory) + (Miss Rate × T_disk)`

Where:
* **`Hit Rate`** is the fraction of total requests that are buffer hits.
* **`Miss Rate`** is the fraction of requests that are misses (`1 - Hit Rate`).
* **`T_memory`** is the time to access a page that is already in memory (the hit time). This is typically measured in nanoseconds or microseconds.
* **`T_disk`** is the time to read a page from disk (the miss penalty). This includes finding the page, waiting for the disk to rotate, and transferring the data, and is typically measured in milliseconds.

Plug in some realistic values to see the dramatic impact of the hit rate. Assume:
* `T_memory` = 1 microsecond (0.000001 seconds)
* `T_disk` = 10 milliseconds (0.01 seconds)

A disk access is **10,000 times slower** than an in-memory access in this example.

**Scenario 1: 90% Hit Rate**
If our workload and buffer manager achieve a 90% hit rate (and thus a 10% miss rate):

`AMAT = (0.90 × 1 μs) + (0.10 × 10,000 μs)`
`AMAT = 0.9 μs + 1,000 μs`
`AMAT = 1000.9 μs`

The average time to get a page is dominated by the 10% of requests that go to disk.

**Scenario 2: 99% Hit Rate**
Consider what happens if we can improve our hit rate to 99% (a 1% miss rate), perhaps by increasing the buffer pool size or by having a workload with better locality of reference.

`AMAT = (0.99 × 1 μs) + (0.01 × 10,000 μs)`
`AMAT = 0.99 μs + 100 μs`
`AMAT = 100.99 μs`

Raising the hit rate by nine percentage points eliminated nine tenths of the misses. When the time for a hit is small compared with that for a miss, the miss fraction is the more informative of the two figures.

---

#### Check Your Understanding

1. Using the same 5-frame buffer pool from the example, trace the following sequence of requests: `getPage(1)`, `getPage(2)`, `getPage(3)`, `getPage(4)`, `getPage(5)`, `getPage(2)`, `getPage(1)`, `getPage(6)`, `getPage(7)`. Which pages are in the buffer pool at the end, and what is their LRU order? Which two pages were evicted?

2. In BuzzDB's `getPage` method, the `pageMap` stores an `std::list::iterator` as its value. An alternative design might be to just store a boolean `true` and, on a hit, search the `lruList` from front to back to find the page to move. Why is BuzzDB's iterator-based approach significantly more efficient? (Hint: Consider the time complexity of searching a linked list versus directly accessing an element via an iterator).

---

The LRU policy implemented in BuzzDB is a highly effective, general-purpose strategy. However, it is not without its weaknesses. Certain access patterns, such as a large sequential scan that touches many pages just once, can "pollute" the buffer pool by evicting valuable, frequently-used pages in favor of single-use ones. This observation leads to more advanced replacement policies and buffer management techniques that we will explore later.

## Page Residence and Modification

The first question about a reference returned by `getPage` is how long it remains valid. Suppose we fetch page 10, fetch page 55, then resume examining page 10. The second request may have been satisfied by using the space formerly occupied by page 10.

A **pin** is a claim on the continued residence of a page. With two independent users, one release still leaves one claim outstanding. A replacement policy is entitled to choose only among eligible frames. It must not override a pin merely because a page was last used a long time ago.

This is a requirement we might impose on a more general interface. A C++ reference returned by v015 does not by itself register such a claim.

See [`getPage` (lines 399-416)](#ch5-buffermanager-getpage-396-416) and [`evict` (lines 384-394)](#ch5-buffermanager-evict-384-394).

#### `BuzzDB::try_to_insert` in `15-buzzdb.cpp:466-471` <a id="ch5-buzzdb-try-to-insert-466-471"></a>

The v015 implementation of tuple insertion, showing the new abstraction: instead of accessing a vector, it calls `buffer_manager.getPage(page_itr)`.

```cpp {466,468,471}
466	            auto& page = buffer_manager.getPage(page_itr);
467	
468	            status = page->addTuple(std::move(newTuple));
469	            if (status == true){
470	                //std::cout << "Inserted into page: " << page_itr << "\n";
471	                buffer_manager.flushPage(page_itr);
```

To avoid this waste, production-grade buffer managers use a tool: the "dirty bit." This is a flag associated with each frame in the buffer pool. When a page is first loaded from disk, its dirty bit is set to `false`. If any component modifies the page, the buffer manager sets its dirty bit to `true`. Now, when the time comes to evict a page, the buffer manager can make an intelligent decision. If the victim page's dirty bit is `false`, the frame can be overwritten immediately. If the bit is `true`, the manager must first flush the page to disk before reusing the frame. Together, pinning and the dirty bit form the core of the page lifecycle, governing how a page is safely used, modified, and eventually removed from memory.

### Pin Counts

The fundamental contract of a buffer manager is that a page given to a client must remain resident and valid until the client signals it is done. In BuzzDB, the [`getPage` (lines 399-403)](#ch5-buffermanager-getpage-396-416) method is the entry point for this contract.

`try_to_insert` receives a reference to a `std::unique_ptr<SlottedPage>`. The buffer manager retains ownership. Returning a reference makes the object accessible; it does not extend its lifetime.

In v015, `try_to_insert` uses the page immediately. It calls `addTuple` and, on success, flushes the page. There's no intervening request that could evict it. Even in a single thread, though, we could get into trouble by hanging on to the reference while fetching enough other pages to evict this one. Going out of scope doesn't notify the manager, and staying in scope doesn't prevent eviction.

With two threads, we don't even have to make that second request ourselves. Imagine that individual calls to the manager are synchronized, but pages aren't pinned:

1. **Thread A** calls `getPage(10)` and receives a reference to the page. It begins a long-running scan of the tuples on that page.
2. **Thread B** requests page 55. Enough other pages have been accessed in the meantime that page 10 is now the least recently used page in a full pool.
3. The `BufferManager` flushes page 10, erases its entry, and loads page 55. Erasing the entry destroys the `unique_ptr` that owned page 10.
4. **Thread A** resumes its scan through a dangling reference. Using it is undefined behavior, whether or not the allocator happens to reuse the same memory.

To solve this, multi-threaded database systems use an explicit **pin count** (sometimes called a "fix count") for each buffer frame. This is typically an integer counter associated with each page in the pool. The logic works as follows:

- When a page is first loaded into a frame, its pin count is set to 1.
- Every subsequent call to `getPage` for an already-resident page increments its pin count.
- A new method, `unpinPage(page_id)`, is introduced. Clients must call this method when they are finished with a page, which decrements the pin count.
- The eviction logic is modified: it is only allowed to choose a victim from the set of pages with a pin count of zero.

This explicit counting mechanism ensures that a page remains in memory as long as at least one thread is actively using it. BuzzDB v015 does not implement a pin count, as its single-threaded execution model makes the simpler reference-based approach sufficient. However, understanding the role of the pin count is crucial for building robust, concurrent database systems.

### Dirty Pages

Once a page is securely pinned in memory, database operators can read from it or write to it. Reading a page is a harmless operation; the in-memory copy remains identical to the on-disk version. Writing to it, however, changes its state. The in-memory version is now newer than the one on disk. The page has become "dirty."

The most efficient way to manage this is with a **dirty bit**: a single boolean flag for each frame in the buffer pool. When a page is loaded, this flag is `false`. The first time an operation modifies the page, the flag is set to `true`. This tiny piece of metadata has a huge impact on performance by allowing the buffer manager to avoid unnecessary disk writes. When a page is chosen for eviction, the manager checks the dirty bit:
- If `dirty == false` (the page is "clean"), the on-disk version is still up-to-date. The buffer manager can overwrite the frame with new data without writing anything to disk.
- If `dirty == true`, the in-memory copy contains changes that are not yet on disk. The buffer manager must first flush the page to disk before it can reuse the frame.

Consider how BuzzDB v015 handles modifications. The [`evict` (lines 384-393)](#ch5-buffermanager-evict-384-394) method is the primary place where we would expect to see logic based on a dirty bit.

Line 390 calls `storage_manager.flush` unconditionally. A scan that changes no records at all can therefore cause a page write at every eviction.

Furthermore, look at how insertions are handled in [`try_to_insert` (lines 466-471)](#ch5-buzzdb-try-to-insert-466-471).

On a successful insertion, `try_to_insert` calls `buffer_manager.flushPage(page_itr)`. A thousand successful insertions into resident pages give us a thousand calls to write a page, even if the same few pages keep turning up. It would be a mistake to infer a thousand device writes. The operating system has a cache of its own.

### Writing a Page Back

When we **flush** a page, we write its contents back to the database file. In v015, `fileStream.flush()` drains the C++ stream buffer. That's useful, but it doesn't guarantee that the bytes would survive a power failure. We'll return to that distinction when we talk about recovery.

In a system that uses a dirty bit, flushing is driven by two main events:
1. **Eviction:** As we've seen, when the replacement policy chooses a dirty page as a victim, it must be flushed before its frame can be reused. This is a reactive, on-demand flush.
2. **Checkpoints:** A system can flush dirty pages to reduce the work needed at restart. Some checkpoints wait for a batch of writes to finish. Others record which pages might still be dirty and let the writes continue in the background.

BuzzDB v015, lacking a dirty bit, adopts a much simpler and more aggressive flushing policy. As we saw in the source code, flushing occurs in two scenarios:
1. **Unconditionally on Eviction:** The `evict` method always calls `storage_manager.flush`.
2. **Immediately on Modification:** The `try_to_insert` method calls `buffer_manager.flushPage` right after `addTuple` succeeds.

Suppose ten new tuples fit on one resident page. Count the writes BuzzDB requests before the next eviction or checkpoint. For comparison, suppose a second manager marks the page dirty on the first change and postpones the write.

| Action | BuzzDB v015 Behavior | Behavior with Dirty Bit |
| :--- | :--- | :--- |
| **Insert Tuple 1** | Page modified in memory. Page flushed to disk. | Page modified in memory. Dirty bit set to `true`. |
| **Insert Tuple 2** | Page modified in memory. Page flushed to disk. | Page modified in memory. (Dirty bit already `true`). |
| ... | ... | ... |
| **Insert Tuple 10** | Page modified in memory. Page flushed to disk. | Page modified in memory. (Dirty bit already `true`). |
| **Page writes requested** | **10** | **0** before eviction or a checkpoint |

If the second manager now evicts the page, one write suffices for all ten changes. The dirty bit records that the file copy is out of date. It need not count the changes.

> #### True or false?
>
> A read-only scan can cause v015 to call `flush`.
>
> **True.** Once the pool is full, a miss calls `evict`. It writes the victim without asking whether the page was modified.

### States of a Buffered Page

A pin count and a dirty bit answer different questions. The count tells us whether the frame may be reused. The bit tells us whether reuse requires a write.

Consider a manager with two frames. A read or a write takes one pin. Unpin releases one. Among unpinned frames the manager replaces the one whose last pin was released first. This is a different rule from that of v015.

```buffer pins 7
Request | Frames (page:pins) | Result | Victim | Reads | Writes
Read 0 | 0:1 - | Miss | - | 1 | 0
Write 1 | 0:1 1:1* | Miss | - | 2 | 0
Read 2 | 0:1 1:1* | All pinned | - | 2 | 0
Unpin 1 | 0:1 1:0* | Unpin | - | 2 | 0
Read 2 | 0:1 2:1 | Miss | 1 | 3 | 1
Unpin 0 | 0:0 2:1 | Unpin | - | 3 | 1
Read 3 | 3:1 2:1 | Miss | 0 | 4 | 1
```

Each frame entry gives the page number and pin count. An asterisk denotes a dirty page. The first request for page 2 fails because both frames are pinned. Releasing the pin on page 1 permits the second request to succeed, at the cost of one write. Replacing page 0 later requires no write.

The transitions of a single page are as follows:

1. **On Disk → In Pool, Clean, Pinned:** A request is made for a page that is not in the buffer pool (a miss). The `BufferManager` reads the page from disk into an available frame. Its dirty bit is `false` (clean), and because it was just handed to a client, its pin count is at least 1 (pinned).
2. **In Pool, Clean, Pinned → In Pool, Dirty, Pinned:** While pinned, a client modifies the page. The `BufferManager` sets the page's dirty bit to `true`. It remains pinned.
3. **In Pool, Pinned → In Pool, Unpinned:** The client finishes its work and unpins the page. The pin count is decremented. If the count reaches zero, the page is now unpinned and becomes a candidate for eviction. This can happen whether the page is clean or dirty.
4. **In Pool, Clean, Unpinned → On Disk (Conceptually):** The replacement policy chooses a clean, unpinned page as a victim. Since it's clean, no flush is needed. The frame is overwritten with a new page. The old page's data is gone from memory, and the on-disk version remains the authoritative copy.
5. **In Pool, Dirty, Unpinned → On Disk:** The replacement policy chooses a dirty, unpinned page as a victim. The `BufferManager` must first write the page's contents to disk (flush it). Only after the I/O completes can the frame be reused.

In v015, `try_to_insert` writes the page after a successful `addTuple`. Since `evict` keeps no record of this write, it writes the page again. Nor is there a pin count to protect a page still in use.

### Check Your Understanding

1. **Concurrency Problem:** What could go wrong in a multi-threaded database if the buffer manager did not use a pin count, relying only on a simple "in-use" flag? Describe a specific sequence of events involving two threads that leads to data corruption.

2. **System Design:** Propose a set of changes to the `BufferManager` and its related classes in `15-buzzdb.cpp` to add support for a dirty bit. Which method signatures would need to change? How would the logic in `evict` and `try_to_insert` be modified? Provide short pseudo-code or descriptions for the new logic.

## Insertion and Scanning

The insertion routine and the scan can ask for pages through the same interface. It does not follow that a reference can be kept for the same length of time in both routines. For each caller, find the last use of the page and the next request that might displace it.

There is also a difference in what the callers know. An insertion may change a page. A scan that merely reads a tuple need not cause any new version of that page to be written.

See [`try_to_insert` (Chapter 4, lines 416-419)](../chapter04/chapter.md#ch4-buzzdb-insert-399-442), [`try_to_insert` (lines 466-471)](#ch5-buzzdb-try-to-insert-466-471), [`BuzzDB` (Chapter 3, lines 383-389)](../chapter03/chapter.md#ch3-buzzdb-383-397), and [`BuzzDB` (lines 433-439)](#ch5-buzzdb-433-439).

### Insertion Through the Buffer Manager

One of the most fundamental database operations is inserting a new record. In BuzzDB, this is handled by the `try_to_insert` method, which finds a page with enough free space and adds a new tuple to it. Compare how this operation was implemented in v014, before the buffer manager, with its implementation in v015, after the buffer manager was integrated.

In v014, the `BuzzDB` class directly owned a `StorageManager` instance. This `StorageManager` was responsible for loading the entire table from disk into a [`std::vector` (Chapter 3, lines 383-389)](../chapter03/chapter.md#ch3-buzzdb-383-397) of `Page` objects upon startup.

When `try_to_insert` needed to access a page, it indexed into this public vector (see [`insert`, Chapter 4, lines 416-419](../chapter04/chapter.md#ch4-buzzdb-insert-399-442)).

The subscript in `sm.pages[page_itr]` presupposes that the page is in memory. In v014 this is true of every page, at the expense of finding room for the whole file. The caller also decides when to write the page back, by calling `sm.flush(page_itr)`.

Now, consider the v015 implementation. The `BuzzDB` class has undergone a significant architectural change. It no longer owns a `StorageManager`; instead, it owns a [`BufferManager` (lines 433-438)](#ch5-buzzdb-433-439).

This change propagates to the [`try_to_insert` (lines 466-471)](#ch5-buzzdb-try-to-insert-466-471) method. The logic of finding a page and adding a tuple remains the same, but the mechanism for accessing the page is completely different.

Consider the two versions side-by-side to appreciate the change.

```diff
--- a/14-buzzdb.cpp
+++ b/15-buzzdb.cpp
-            status = sm.pages[page_itr]->addTuple(std::move(newTuple));
-            if (status == true){
-                sm.flush(page_itr);
-            }
+            auto& page = buffer_manager.getPage(page_itr);
+
+            status = page->addTuple(std::move(newTuple));
+            if (status == true){
+                buffer_manager.flushPage(page_itr);
+            }
```

The call to `sm.pages[page_itr]` has been replaced by `buffer_manager.getPage(page_itr)`. This is not just a renaming. The new call is a request, not a direct memory access. When `getPage` is called, the `BufferManager` performs a complex sequence of actions that we explored in the previous section:
1. It checks if the requested page is already in one of its buffer pool frames.
2. If it is (a cache hit), it pins the page and returns a reference to it.
3. If it is not (a cache miss), it finds a victim frame to evict (using its LRU policy), writes the victim to disk if it's dirty, reads the requested page from disk into the newly freed frame, pins the new page, and returns a reference.

In v015 the caller asks `BufferManager` for the page and calls `buffer_manager.flushPage` after changing it. The buffer manager decides which pages to keep. The storage manager still does the file I/O.

### Page References During a Scan

The benefits of the buffer manager are clear for single-page operations like our tuple insertion example. But what happens when an operation needs to access many different pages in a short amount of time? A full table scan, where the system reads every page of a table in sequence, is a perfect test case. This operation is common for queries without a suitable index, for building a new index, or for performing aggregate calculations.

In BuzzDB, the `scanTableToBuildIndex` method performs exactly this kind of sequential scan. It iterates through every page ID from 0 to `N-1`, where `N` is the total number of pages in the table, requesting each page from the buffer manager to read its tuples. Analyze the performance of this access pattern (`P_0, P_1, P_2, ... P_{N-1}`) when the table is larger than the buffer pool.

For this example limit the pool to four frames and scan a file of ten pages in page number order.

```buffer scan 10
Request | MRU to LRU | Result | Victim | Reads | Writes
Read 0 | 0 | Miss | - | 1 | 0
Read 1 | 1 0 | Miss | - | 2 | 0
Read 2 | 2 1 0 | Miss | - | 3 | 0
Read 3 | 3 2 1 0 | Miss | - | 4 | 0
Read 4 | 4 3 2 1 | Miss | 0 | 5 | 1
Read 5 | 5 4 3 2 | Miss | 1 | 6 | 2
Read 6 | 6 5 4 3 | Miss | 2 | 7 | 3
Read 7 | 7 6 5 4 | Miss | 3 | 8 | 4
Read 8 | 8 7 6 5 | Miss | 4 | 9 | 5
Read 9 | 9 8 7 6 | Miss | 5 | 10 | 6
```

Ten misses on the first pass tell us very little about LRU. Starting with an empty pool, any policy would miss the first time it saw each page. The trouble shows up on the second pass. By the time we get back to `P_6`, the reads of `P_0` through `P_5` have pushed all four survivors out of the pool. This is **sequential flooding**.

We could reserve a few frames for the scan, or treat a page we've just finished scanning as a particularly good candidate for eviction.

### Information Available to the Caller

From the point of view of `try_to_insert`, the file might as well still be in memory. It asks `getPage` for a page, works on it, and leaves the business of making room to the buffer manager. The scan in `scanTableToBuildIndex` uses the same interface.

A scan may have finished with a page just when the replacement policy judges it most valuable: immediately after its last use. The insertion routine may need the page again on the very next call. The buffer manager has observed one recent reference in either case.

---

#### Check Your Understanding

1. **Scenario Analysis**: Imagine the `scanTableToBuildIndex` operation is run twice in a row on the same 10-page table with a 4-frame buffer pool. Using the LRU policy, trace the buffer pool state for the *second* scan (requests for `P_0` through `P_9`). How many cache hits and misses occur? What does this tell you about LRU and repeated sequential scans of data larger than the cache?

2. **Design Question**: The v015 `try_to_insert` method calls `buffer_manager.flushPage(page_itr)` immediately after a single tuple is inserted. This strategy is often called a "force" policy, as it forces dirty pages to disk. What are the pros and cons of this immediate-flush approach in terms of performance and data durability? How might you modify this behavior to improve performance for a bulk-insert operation that adds thousands of tuples?

## Key Terms

### Page and Frame Identifiers

**Frame.** A page-sized region of memory. A frame can hold page 12 now and page 90 a moment later.

**Page table.** The buffer manager's mapping from resident page IDs to their locations in memory. [`getPage`](#ch5-buffermanager-getpage-396-416) consults this mapping before asking the storage manager for bytes.

**Buffer hit.** A request that finds the page resident. A miss means the buffer manager must obtain the page; an operating system cache may still save a device read.

### Residence and Modification

**Pin count.** The number of outstanding claims that keep a frame's current page resident. A pin alone gives no exclusive right to edit its contents.

**Dirty page.** A page with changes that haven't been propagated to its backing store. A subsequent read doesn't make it clean.

**Eviction.** Removing a page from the pool to reuse its frame. The chapter's [`evict`](#ch5-buffermanager-evict-384-394) writes the victim even when a dirty bit could have saved the write.

## Exercises

### Two Readers and a Writer

In a two-frame pool with pin counts, Ana and Ben each pin P once. Cy pins Q, modifies it, then unpins it dirty. Ana releases P. A miss for R follows. Dirty victims must be written before reuse.

1. Give both pin counts just before the miss. Which frame can be reused, and what I/O must occur?
2. Suppose Cy had kept the pin. Explain why waiting for a release can be correct even if both pages are clean.

### Unnecessary Writes

Run the read-only request stream `A B A C B` through an initially empty two-frame pool. Evict the least recently used page on a full miss. Each request releases its page before the next. Ignore shutdown.

1. List the victims and count page reads and writes using [the unconditional flush](#ch5-buffermanager-evict-384-394).
2. Repeat with a dirty bit. Which counters change? Design a second stream with one edit that would expose an implementation that always skips the flush.

### Lifetime of a Page Reference

A caller obtains a reference from [`getPage`](#ch5-buffermanager-getpage-396-416), saves it, and requests a different page from a one-frame pool with no pins. Only then does it inspect the original reference.

1. At which operation does the caller lose its guarantee? Why is a test that prints the expected old value inconclusive?
2. Sketch a contract for a page handle that safe callers could follow even if an exception interrupts their work.

### Cumulative Problem: Two scans for one report

A file contains six slotted pages, numbered 0 through 5. A report counts occupied slots and then lists the records. Each pass requests every page once in increasing order. Start with the five empty frames of v015.

1. Count calls to `load` and `flush` during the two passes. Exclude shutdown. Repeat with the second pass in decreasing order.
2. Suppose the listing must be in increasing page order but the count must appear first. Which pass can be reversed? Give the resulting counts and explain why the answer does not depend on the number of empty slots.

## Recommended Papers

### Buffer Management Policies

Wolfgang Effelsberg and Theo Haerder, [Principles of Database Buffer Management](https://doi.org/10.1145/1994.2022). *ACM Transactions on Database Systems*, 1984.

A random replacement rule has no use for a list ordered by recency. It still requires a way of finding the frame containing a given page. The directory and the replacement rule serve different purposes.

### Allocation of Frames to Queries

Hong-Tai Chou and David J. DeWitt, [An Evaluation of Buffer Management Strategies for Relational Database Systems](https://www.vldb.org/conf/1985/P127.PDF). *VLDB*, 1985.

A scan that reads each page once gains nothing by retaining the pages it has passed. The inner input of a nested loop may be read once for each outer tuple. The query plan supplies this information before either input has been read.
