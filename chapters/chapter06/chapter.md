# Chapter 6: Replacement Policies and Working Sets

Which pages deserve to stay in memory depends on how we use them. BuzzDB lets us vary that decision without changing the code that fetches a page.

## The Limits of a Single Strategy

Four pages are enough to keep a three-frame buffer pool busy all afternoon. The requests come in this order: `A B C D A B C D`, over and over.

After the first three reads, the pool holds A, B, and C. To bring in D, BuzzDB evicts A, the **least recently used** page (LRU). The very next request is for A. In comes A, out goes B, just in time for the request for B. We could go round this little circuit all day without a single hit.

LRU bets that a page we used recently is one we'll use again soon. Usually that's a reasonable bet. Here the oldest page is always the one whose turn is coming up.

In Chapter 5, the buffer manager chose its victims directly. Compare [`getPage` (Chapter 5, lines 396-416)](../chapter05/chapter.md#ch5-buffermanager-getpage-396-416) with [`evict` (Chapter 5, lines 384-394)](../chapter05/chapter.md#ch5-buffermanager-evict-384-394): both depend on [`BufferManager` (Chapter 5, lines 368-376)](../chapter05/chapter.md#ch5-buffermanager-368-382).

We'd like to try a different bet on the same sequence. First we have to find all the places where the buffer manager has committed us to LRU.

### A Hardcoded Policy

In our first iteration of BuzzDB, the buffer manager's design directly embeds the LRU policy into its core logic. The choice of replacement strategy is not a configurable parameter; it is an inseparable part of the `BufferManager` class itself. This tight coupling is a common starting point in system design, but it reveals its limitations when we need more flexibility.

Let's examine the key components of the v015 [`BufferManager` (Chapter 5, lines 370-376)](../chapter05/chapter.md#ch5-buffermanager-368-382) to see how this hardcoded policy works. The manager uses two primary data structures to track the pages in the buffer pool.

1.  `lruList`: A `std::list` of pairs, where each pair contains a page ID and a pointer to the actual page data. This list maintains the pages in LRU order. The front of the list holds the most recently used page, and the back holds the least recently used page.
2.  `pageMap`: A `std::unordered_map` that maps a page ID to an iterator pointing to that page's entry in the `lruList`.

This two-structure approach is a classic solution to a common trade-off. A linked list like `std::list` is excellent for reordering elements efficiently—we can move a node from the middle to the front in constant time. However, finding an element in a list requires a linear scan, which is far too slow. A hash map like `std::unordered_map` provides fast, near-constant-time lookups. By storing list iterators in the map, we get the best of both worlds: fast lookups via the map, followed by fast reordering via the list.

The entire LRU logic is orchestrated within the `getPage` method. When a page is requested, the manager first checks the [`pageMap` (Chapter 5, lines 399-403)](../chapter05/chapter.md#ch5-buffermanager-getpage-396-416).

If the page is found (a buffer hit), the manager calls a helper method, `touch`, before returning the page. The [`touch` (Chapter 5, lines 378-382)](../chapter05/chapter.md#ch5-buffermanager-368-382) method is responsible for updating the page's status to "most recently used."

This single line is the core of the LRU bookkeeping on a cache hit. The `std::list::splice` operation is a highly efficient way to move a node from one position in a list to another. It takes the element pointed to by the iterator `it` and moves it to the beginning of `lruList`, all without allocating or deallocating memory. This action perfectly implements the LRU rule: upon access, a page becomes the most recently used.

If the requested page is not in the [`pageMap` (Chapter 5, lines 406-415)](../chapter05/chapter.md#ch5-buffermanager-getpage-396-416) (a buffer miss), the manager must load it from disk. But first, it checks if the buffer pool is full.

If the pool is full, the `evict` method is called. This method's job is to remove the least recently used page. Given our data structure, this page is always the one at the very back of the [`lruList` (Chapter 5, lines 384-393)](../chapter05/chapter.md#ch5-buffermanager-evict-384-394).

The `evict` method identifies the victim page, writes its contents back to the file, and then removes it from both the `pageMap` and the `lruList`. Once space is freed (or if there was space to begin with), the new page is loaded from disk, placed at the front of the `lruList` (making it the new most recently used page), and an entry for it is added to the `pageMap`.

This implementation is clean, correct, and efficient for an LRU policy. However, the policy itself is an assumption baked into every line of the code. The methods are named `touch` and `evict`, but they could have been named `moveToFrontOfLruList` and `evictFromBackOfLruList`. There is no way to ask the `BufferManager` to, for example, evict the *most* recently used page or a randomly selected page without rewriting the class. This lack of abstraction is a ticking time bomb, set to go off when the database encounters a workload that violates LRU's fundamental assumptions.

### When LRU Fails: The Sequential Scan

The central assumption of LRU is **temporal locality**: if a page is accessed, it is likely to be accessed again in the near future. This holds true for many patterns, such as repeatedly accessing a user's profile data or looking up items in a B-Tree index. But what about a query that needs to read every single row in a large table?

Consider a simple SQL query: `SELECT COUNT(*) FROM sales;`. To answer this, the database must perform a **sequential scan**, reading every page of the `sales` table from beginning to end. This access pattern is the nemesis of LRU. When scanning a table, the system reads page 1, then page 2, then page 3, and so on. After reading page `i`, it is immediately done with it and moves on to page `i+1`. Page `i` has no temporal locality; it is not likely to be needed again soon, if ever, during this query.

When a sequential scan operates on a table larger than the buffer pool, a pathological behavior known as **sequential flooding** (or sequential pollution) occurs. The pages from the scan systematically march through the buffer pool, entering at the "most recently used" end and pushing every other page towards the "least recently used" end, until they are evicted. In the process, they flush out potentially valuable pages—like index nodes or metadata pages that have high temporal locality—to make room for scan pages that will be used exactly once.

Let's trace this disaster with a concrete example. Imagine a buffer pool with only four frames and a query that needs to scan a table spanning pages P1 through P7.

The initial state of the buffer pool is empty.

`Buffer Pool (MRU -> LRU): [ ] [ ] [ ] [ ]`

1.  **Request P1 (Miss):** P1 is loaded from disk and placed at the front.
    `[P1]`
2.  **Request P2 (Miss):** P2 is loaded.
    `[P2, P1]`
3.  **Request P3 (Miss):** P3 is loaded.
    `[P3, P2, P1]`
4.  **Request P4 (Miss):** P4 is loaded. The buffer pool is now full.
    `[P4, P3, P2, P1]`

So far, we have had four misses, which is expected when warming up a cold cache. The problem begins with the next request.

5.  **Request P5 (Miss):** The pool is full. The `evict` method is called. The LRU page is P1, at the back of the list. P1 is evicted, and P5 is loaded at the front.
    `[P5, P4, P3, P2]` (Evicted P1)
6.  **Request P6 (Miss):** The pool is full. The LRU page is now P2. P2 is evicted, and P6 is loaded.
    `[P6, P5, P4, P3]` (Evicted P2)
7.  **Request P7 (Miss):** The pool is full. The LRU page is P3. P3 is evicted, and P7 is loaded.
    `[P7, P6, P5, P4]` (Evicted P3)

The table below summarizes the churn.

| Request | Buffer Pool State (MRU → LRU) | Hit/Miss | Evicted Page |
| :------ | :---------------------------- | :------- | :----------- |
| P1      | `[P1]`                        | Miss     | -            |
| P2      | `[P2, P1]`                    | Miss     | -            |
| P3      | `[P3, P2, P1]`                | Miss     | -            |
| P4      | `[P4, P3, P2, P1]`            | Miss     | -            |
| P5      | `[P5, P4, P3, P2]`            | Miss     | P1           |
| P6      | `[P6, P5, P4, P3]`            | Miss     | P2           |
| P7      | `[P7, P6, P5, P4]`            | Miss     | P3           |

After the pool fills, every single request results in a miss and an eviction. The hit rate for this portion of the scan is 0%. The buffer pool is doing little more than streaming pages from disk to the CPU, providing almost no caching benefit. Worse, if P1, P2, or P3 were important index pages needed by another concurrent query, they have been needlessly flushed from memory. The sequential scan has polluted the cache with pages that have no reuse value.

This failure mode is a direct consequence of the hardcoded logic in our v015 `BufferManager`. The `touch` method dutifully moves every single scan page to the front of the `lruList`, guaranteeing that they will displace older, potentially more valuable pages. The `evict` method then obediently removes the page at the back, which is exactly the wrong thing to do when the pages at the front have no chance of being reused. The implementation correctly executes a policy that is fundamentally mismatched to the workload.

This single, dramatic failure case demonstrates that a "one size fits all" approach to buffer replacement is insufficient for a general-purpose database system. The system needs to be more intelligent. It could try to detect a sequential scan and treat its pages differently, perhaps by placing them at the LRU end of the list immediately so they are the first to be evicted. Or, it could employ a different policy altogether, one that is more resistant to this kind of pollution.

To enable any of these more advanced solutions, we must first break the tight coupling between the buffer management mechanism and the replacement policy. Our next step will be to refactor the `BufferManager` to delegate the replacement decisions to a separate, swappable strategy object. This will transform our buffer manager from a rigid, single-purpose tool into a flexible framework capable of adapting to the diverse and demanding access patterns of real-world database workloads.

---

#### Check Your Understanding

1.  Suppose a buffer pool managed by an LRU policy has **3** frames. Trace the state of the buffer pool and calculate the final hit rate for the following sequence of page requests: `A, B, C, D, A, B, E, C, D`.

2.  The `touch` method in BuzzDB v015 uses `std::list::splice` to move a page to the front of the `lruList`. An alternative might be to find the page, erase it from the list, and then push a copy to the front. Why is `splice` a more performant choice for this operation?

3.  Describe a different database access pattern (other than a sequential scan) where LRU might perform well. Explain why the assumption of temporal locality holds in that case.

## The Strategy Pattern: Separating Mechanism from Policy

In our previous exploration of buffer management, we saw a system with a single, fixed approach to page replacement. The BuzzDB v015 `BufferManager` implemented a Least Recently Used (LRU) policy, and this logic was woven directly into its core methods. This design is simple and effective for a specific goal, but it carries a significant hidden cost: inflexibility. What if we discover that for a particular workload, a simple First-In, First-Out (FIFO) policy performs better? Or what if we want to experiment with a more sophisticated algorithm that considers both recency and frequency of access?

With the v015 design, implementing such a change would require invasive surgery on the `BufferManager` class itself. We would need to rip out the `std::list` that tracks the LRU order, replace it with a different data structure, and rewrite the `touch` and `evict` methods to implement the new logic. Changing the policy would mean changing the manager. This tight coupling of the *what* (evicting a page) with the *how* (the specific LRU algorithm) makes the system brittle and difficult to extend.

This is a classic software design challenge. We have a stable component—the buffer manager's mechanism for mapping page IDs to memory frames and handling I/O—and a variable component—the policy for choosing a victim page. The key to a more robust and extensible system is to separate these two concerns. We need a way to define a family of interchangeable eviction algorithms and allow the buffer manager to use one without being permanently tied to its implementation. This is precisely the problem that the **Strategy design pattern** is designed to solve. By encapsulating the eviction algorithm in a separate object, we can transform the `BufferManager` from a component that *is* an LRU manager into a component that *has* a replacement policy, whatever that policy may be.

See [`getPage` (Chapter 5, lines 399-416)](../chapter05/chapter.md#ch5-buffermanager-getpage-396-416).

#### `Policy` in `16-buzzdb.cpp:369-374` <a id="ch6-policy-369-374"></a>

The abstract `Policy` base class introduced in v016, defining the contract for all replacement strategies with `touch` and `evict` methods.

```cpp {371-372}
369	class Policy {
370	public:
371	    virtual void touch(PageID page_id) = 0;
372	    virtual PageID evict() = 0;
373	    virtual ~Policy() = default;
374	};
```

#### `BufferManager` in `16-buzzdb.cpp:434-471` <a id="ch6-buffermanager-434-471"></a>

The refactored v016 BufferManager, which now holds a `std::unique_ptr<Policy>` and delegates eviction decisions, demonstrating the Strategy pattern.

```cpp {440,448,453,456-457,462}
434	class BufferManager {
435	private:
436	    using PageMap = std::unordered_map<PageID, std::unique_ptr<SlottedPage>>;
437	
438	    StorageManager storage_manager;
439	    PageMap pageMap;
440	    std::unique_ptr<Policy> policy;
441	
442	public:
443	    BufferManager(): policy(std::make_unique<FifoPolicy>()) {}
444	
445	    std::unique_ptr<SlottedPage>& getPage(int page_id) {
446	        auto it = pageMap.find(page_id);
447	        if (it != pageMap.end()) {
448	            policy->touch(page_id);
449	            return pageMap.find(page_id)->second;
450	        }
451	
452	        if (pageMap.size() >= MAX_PAGES_IN_MEMORY) {
453	            auto evictedPageId = policy->evict();
454	            if(evictedPageId != INVALID_VALUE){
455	                std::cout << "Evicting page " << evictedPageId << "\n";
456	                storage_manager.flush(evictedPageId, 
457	                                      pageMap[evictedPageId]);
458	            }
459	        }
460	
461	        auto page = storage_manager.load(page_id);
462	        policy->touch(page_id);
463	        std::cout << "Loading page: " << page_id << "\n";
464	        pageMap[page_id] = std::move(page);
465	        return pageMap[page_id];
466	    }
467	
468	    void flushPage(int page_id) {
469	        //std::cout << "Flush page " << page_id << "\n";
470	        storage_manager.flush(page_id, pageMap[page_id]);
471	    }
```

### An Interface for Eviction

The first step in decoupling the policy from the mechanism is to define a clear contract. What, at a minimum, must any replacement policy be able to do? The `BufferManager` needs to interact with a policy in two fundamental ways. First, it needs to inform the policy whenever a page is accessed, as this is the primary signal used by most algorithms. Second, when the buffer pool is full and a new page must be loaded, the manager needs to ask the policy which existing page should be evicted.

BuzzDB v016 introduces this contract as a C++ abstract base class named [`Policy` (lines 369-373)](#ch6-policy-369-374). It is a concise and powerful declaration of these two essential responsibilities.

This interface is the cornerstone of the new design. Let's break down its components:

*   **`virtual void touch(PageID page_id) = 0;`**: This is a pure virtual function that serves as a notification. When the `BufferManager` handles a request for a page that is already in the buffer pool (a cache hit), or when it loads a new page from disk, it will call `touch()` and pass the corresponding `page_id`. It is up to the concrete policy implementation to decide what to do with this information. An LRU policy would use this signal to mark the page as "most recently used." A Least Frequently Used (LFU) policy might increment a counter associated with the page. A simple FIFO policy might ignore this call entirely for pages that are already resident.

*   **`virtual PageID evict() = 0;`**: This is the second pure virtual function, representing a direct request. When the `BufferManager` needs to free up a frame, it calls `evict()`. The policy is expected to consult its internal state—which it maintains based on the history of `touch()` calls—and return the `PageID` of the page it has selected as the victim.

The most elegant aspect of this `Policy` interface is what it leaves out. Notice that it knows nothing about `SlottedPage` objects, file handles, or the `StorageManager`. It doesn't deal with memory pointers or the actual contents of a page. Its entire world consists of `PageID`s, which are just simple integers. This strict separation of concerns is critical. The `Policy`'s job is not to *manage* pages but to *reason about* which page is the best candidate for eviction based on a history of accesses. The `BufferManager` retains the responsibility for the mechanical tasks of flushing the victim page's data to disk and deallocating its memory frame. This clean division of labor makes both components simpler and easier to understand.

### A Refactored Buffer Manager

With the `Policy` contract in place, we can now refactor the `BufferManager` to delegate eviction decisions. Comparing the implementation in v015 with the one in v016 reveals a dramatic shift in responsibility.

First, let's look at the private members of the v015 [`BufferManager` (Chapter 5, lines 371-378)](../chapter05/chapter.md#ch5-buffermanager-368-382).

Here, the LRU logic is an integral part of the class. The `lruList` directly stores the page data, ordered by recency. The `touch` and `evict` methods are private helpers that directly manipulate this list. The policy is baked in.

Now, consider the private members of the refactored v016 [`BufferManager` (lines 436-440)](#ch6-buffermanager-434-471).

The change is striking. The `lruList` is gone. The private `touch` and `evict` methods are also gone. In their place is a single new member: `std::unique_ptr<Policy> policy`. The `BufferManager` no longer maintains its own complex data structure for tracking usage order. Instead, it holds a smart pointer to a `Policy` object. This object will now encapsulate all the state and logic required for the chosen replacement strategy.

This fundamental architectural change is most apparent in the `getPage` method, the workhorse of the buffer manager. Let's compare its logic side-by-side.

| Event | BuzzDB v015 (hardcoded LRU) | BuzzDB v016 (delegated policy) |
| :--- | :--- | :--- |
| Cache hit | `touch(it->second)` moves the entry in the manager's list. | `policy->touch(page_id)` records the access. |
| Miss with a full pool | `evict()` flushes the victim and erases it from the list and map. | `policy->evict()` names a victim. The manager flushes it but leaves it in `pageMap`. |

This delegation is the heart of the Strategy pattern. The `BufferManager` no longer needs to know *how* the victim was chosen. But look closely at that last row. Suppose the policy chooses page 7. What happens if we ask for page 7 again?

In v016, we get a hit! Writing a page to disk doesn't remove it from memory. The manager never erases the entry, so its map can grow past the supposed limit. The same distinction matters in v018: removing an ID from the 2Q policy's map doesn't remove the page from the manager's map. In the policy traces that follow, we'll give the manager the one missing step: actually reclaim the victim's frame.

### The Power of Polymorphism

The true benefit of this new architecture comes from C++'s support for polymorphism. The `BufferManager` holds a `std::unique_ptr<Policy>`, a pointer to the abstract base class. This means it can hold an instance of *any* concrete class that inherits from `Policy` and implements its pure virtual functions.

For example, we can now create separate classes for each replacement algorithm:

```cpp
// A FIFO policy that uses a queue to track arrival order
class FifoPolicy : public Policy {
private:
    std::list<PageID> fifo_queue;
public:
    void touch(PageID page_id) override {
        // On first load, add to queue. Subsequent touches are ignored.
        // (Implementation details would go here)
    }
    PageID evict() override {
        // Return and remove the page at the front of the queue.
        // (Implementation details would go here)
    }
};

// A new LRU policy, now in its own class
class LruPolicy : public Policy {
private:
    std::list<PageID> lru_list;
    std::unordered_map<PageID, std::list<PageID>::iterator> lru_map;
public:
    void touch(PageID page_id) override {
        // Move page to the front of the list.
        // (Implementation details would go here)
    }
    PageID evict() override {
        // Return and remove the page at the back of the list.
        // (Implementation details would go here)
    }
};
```

The `BufferManager` can be configured to use any of these policies at runtime, without changing a single line of its own code. In the v016 implementation, the choice is made in the constructor (see [`BufferManager`, line 443](#ch6-buffermanager-434-471)).

By simply changing this one line to `std::make_unique<LruPolicy>()`, we could switch the entire database's eviction strategy. This is a profound improvement. It allows for:

1.  **Experimentation:** Database developers can easily implement and benchmark different policies to find the best fit for expected workloads.
2.  **Configuration:** A database administrator could potentially select a policy from a configuration file when the system starts, tuning the database for its specific use case (e.g., transactional vs. analytical workloads).
3.  **Maintainability:** The logic for each policy is isolated in its own class, making it easier to debug, test, and reason about. A bug in the `LruPolicy` will not affect the `FifoPolicy` or the `BufferManager` itself.

This separation of mechanism (the `BufferManager`) from policy (the `Policy` implementations) is a hallmark of mature, well-engineered systems. It replaces a rigid, monolithic design with a flexible, component-based architecture that is prepared for future evolution. The next step, of course, is to build out these concrete policy classes and see how their different internal behaviors affect the overall performance of the system.

#### Check Your Understanding

1.  **Design:** Imagine you want to implement a "Random" eviction policy, which simply picks a random page to evict when space is needed. What internal data structure(s) would a `RandomPolicy` class need to maintain? How would you implement its `touch` and `evict` methods?
2.  **Analysis:** In the v016 `BufferManager::getPage` method, there is a check: `if(evictedPageId != INVALID_VALUE)`. This implies that `policy->evict()` might sometimes indicate that no page should be evicted. Under what circumstances would a policy implementation correctly return an "invalid" page ID?

## Implementing Classic Policies

The Strategy pattern gives us a powerful architectural tool: it separates the *mechanism* of buffer management from the *policy* of page replacement. The `BufferManager` is now a neutral arbiter, responsible for pinning pages, tracking dirty status, and coordinating with the disk. When it needs to make a value judgment—"which page should I sacrifice to make room for a new one?"—it delegates that decision to a `Policy` object. This design is clean, extensible, and testable.

But this clean separation pushes the complexity elsewhere. We have traded a monolithic `BufferManager` for a simpler one that relies on a potentially complex `Policy` implementation. Now, we must confront the details of that implementation. What does it actually take to build a policy like Least Recently Used (LRU)? The core idea is simple: when you need to evict a page, choose the one that has gone the longest without being accessed. The intuition is that pages used recently are likely to be used again soon, a principle known as temporal locality.

Executing this simple idea efficiently under pressure is a classic data structures problem. A buffer pool might handle thousands of requests per second. For every single request that "touches" a page, the policy must update its internal state to record that this page is now the *most* recently used. When an eviction is needed, it must be able to identify the *least* recently used page almost instantly. A naive implementation, perhaps scanning a list of all pages in the buffer to find the one with the oldest timestamp, would be disastrously slow. The cost of managing the policy cannot be allowed to dominate the cost of the actual database work. This is the central tension: the policy must be smart, but it must also be fast.

Source excerpts:

#### `LruPolicy` in `18-buzzdb.cpp:399-433` <a id="ch6-lrupolicy-399-433"></a>

The concrete implementation of the LRU policy, showing the use of a `std::list` and `std::unordered_map` to efficiently track page usage.

```cpp {404-407,417-418,428-430}
399	    bool touch(PageID page_id) override {
400	        //printList("LRU", lruList);
401	
402	        bool found = false;
403	        // If page already in the list, remove it
404	        if (map.find(page_id) != map.end()) {
405	            found = true;
406	            lruList.erase(map[page_id]);
407	            map.erase(page_id);            
408	        }
409	
410	        // If cache is full, evict
411	        if(lruList.size() == cacheSize){
412	            evict();
413	        }
414	
415	        if(lruList.size() < cacheSize){
416	            // Add the page to the front of the list
417	            lruList.emplace_front(page_id);
418	            map[page_id] = lruList.begin();
419	        }
420	
421	        return found;
422	    }
423	
424	    PageID evict() override {
425	        // Evict the least recently used page
426	        PageID evictedPageId = INVALID_VALUE;
427	        if(lruList.size() != 0){
428	            evictedPageId = lruList.back();
429	            map.erase(evictedPageId);
430	            lruList.pop_back();
431	        }
432	        return evictedPageId;
433	    }
```

### The Recency Principle: An Efficient LRU

To implement the LRU policy, we need a data structure that can satisfy two conflicting demands. First, on every page access, we must be able to take a given `PageID`, find it among all the pages currently in the buffer, and promote it to "most recently used" status. This suggests a data structure optimized for fast lookups, like a hash map. Second, when we need to evict a page, we must be able to find the "least recently used" page just as quickly. This suggests a data structure that maintains a strict order, like a queue or a list.

Using either one alone is insufficient. A simple list or vector would require a linear scan (an O(N) operation, where N is the number of pages in the buffer) to find a page before it could be moved. A hash map provides O(1) average-case lookup, but it offers no inherent ordering; we cannot ask it "which key was inserted earliest or accessed least recently?"

The classic and highly efficient solution is to use both. BuzzDB's `LruPolicy` demonstrates this pattern perfectly. It combines a doubly-linked list, which maintains the strict ordering of pages from most- to least-recently used, with a hash map that provides immediate access to any page's position within that list.

```cpp
class LruPolicy : public Policy {
private:
    // List to keep track of the order of use
    std::list<PageID> lruList;

    // Map to find a page's iterator in the list efficiently
    std::unordered_map<PageID, std::list<PageID>::iterator> map;

    size_t cacheSize;
// ...
```

The `lruList` is the heart of the ordering mechanism. We will treat its front (`lruList.begin()`) as the Most Recently Used (MRU) end and its back (`lruList.back()`) as the Least Recently Used (LRU) end. The `map` is the key to efficiency. It doesn't just tell us *if* a page is in the list; it stores a `PageID` as its key and a `std::list<PageID>::iterator` as its value. This iterator is a direct pointer to the node for that `PageID` within the `lruList`. This allows us to jump directly to a node in the list in O(1) time, without having to traverse the list from the beginning.

Let's trace the logic of the two main `Policy` methods, `touch` and `evict`.

The [`touch` (lines 399-421)](#ch6-lrupolicy-399-433) method is called by the `BufferManager` every time a page is accessed. Its job is to update the recency ordering.

When `touch(page_id)` is called, it first checks the `map`. If the `page_id` is found, it's a "hit"—the page is already in the buffer. Because this page has just been accessed, it must become the new MRU page. The implementation achieves this by first completely removing the page from its current position. It uses the iterator from the map (`map[page_id]`) to erase the element from the `lruList` in O(1) time, and then removes the corresponding entry from the `map`. The code then proceeds as if it were a new page, adding it to the front of the list and updating the map. This two-step process of remove-then-add is a simple way to guarantee the page ends up at the MRU position.

If the `page_id` is not found in the map, it's a "miss." The page needs to be loaded into the buffer. Before adding it, the policy checks if the buffer is full (`lruList.size() == cacheSize`). If it is, an existing page must be evicted by calling `evict()`. Finally, the new `page_id` is added to the front of the `lruList` (the MRU position) and an iterator to its new location is stored in the `map`.

The [`evict` (lines 424-432)](#ch6-lrupolicy-399-433) method is simpler. Its single responsibility is to identify and remove the LRU page.

By our convention, the LRU page is always at the back of the list. The method retrieves its `PageID` using `lruList.back()`, removes it from the `map`, and then removes it from the list using `pop_back()`. All of these are O(1) operations. The combination of the list and map ensures that the core operations of the LRU policy—promotion on access and eviction of the least-used—are performed in constant time.

#### A Worked Example

To see how these data structures interact, let's trace a sequence of page accesses with a buffer pool of size 4. The access sequence is: **1, 2, 3, 1, 4, 2, 5, 6**.

The state of the `lruList` is shown with the MRU page on the left and the LRU page on the right.

| Access | Hit/Miss | Action | `lruList` State (MRU -> LRU) | `map` Contents |
| :--- | :--- | :--- | :--- | :--- |
| **1** | Miss | Add 1 | `[1]` | `{1: iter_to_1}` |
| **2** | Miss | Add 2 | `[2, 1]` | `{1:..., 2:...}` |
| **3** | Miss | Add 3 | `[3, 2, 1]` | `{1:..., 2:..., 3:...}` |
| **1** | Hit | Promote 1 | `[1, 3, 2]` | `{1:..., 2:..., 3:...}` |
| **4** | Miss | Add 4 | `[4, 1, 3, 2]` | `{1:..., 2:..., 3:..., 4:...}` |
| **2** | Hit | Promote 2 | `[2, 4, 1, 3]` | `{1:..., 2:..., 3:..., 4:...}` |
| **5** | Miss | Evict 3, Add 5 | `[5, 2, 4, 1]` | `{1:..., 2:..., 4:..., 5:...}` |
| **6** | Miss | Evict 1, Add 6 | `[6, 5, 2, 4]` | `{2:..., 4:..., 5:..., 6:...}` |

Let's break down a few key steps:
- **Access 1:** A hit on page 1. It was previously the third-most-recently used page. The policy finds it in the map, removes it from its old position in the list, and re-inserts it at the front. The new order is `[1, 3, 2]`.
- **Access 4:** A miss, but the buffer is not yet full. Page 4 is added to the front, becoming the new MRU page. The buffer is now at capacity.
- **Access 5:** A miss, and the buffer is full. The `evict()` method is called. It looks at the back of the list, `[2, 4, 1, 3]`, and identifies page 3 as the LRU victim. Page 3 is removed from both data structures. Then, page 5 is added to the front.
- **Access 6:** Another miss with a full buffer. The LRU page is now page 1. It is evicted, and page 6 is brought in as the new MRU page.

This trace shows the dynamism of the LRU policy. It constantly reorders pages based on access, ensuring that "hot" pages like 1 and 2 stay in the buffer, while "cold" pages like 3 are quickly identified as candidates for eviction.

### A Simpler Baseline: First-In, First-Out

The dual-structure implementation of LRU is effective, but it carries a certain complexity. Is it always necessary? To appreciate why this effort is worthwhile, it helps to compare it to a much simpler policy: First-In, First-Out (FIFO).

As its name implies, FIFO ignores all information about how frequently or recently a page has been used. It tracks only one thing: arrival time. The page that has been in the buffer for the longest period is always the first to be evicted. This is analogous to a checkout line at a grocery store; the first person in line is the first to be served, regardless of how many items they have.

A FIFO policy can be implemented with a single, simple data structure: a queue. When a new page is brought into the buffer, it is added to the back of the queue. When an eviction is needed, the page at the front of the queue is removed. Unlike LRU, a "hit" on a page already in the buffer requires no action at all; the page's position in the queue does not change.

There's a wrinkle in v016. The manager calls `touch` even on a hit, and its FIFO policy queues the ID again. After `1, 2, 1`, the queue contains `1, 2, 1`, even though we only loaded two pages. A FIFO queue of *arrivals* should still contain just `1, 2`.

Let's reconsider our previous access sequence (**1, 2, 3, 1, 4, 2, 5, 6**) with four frames and the usual FIFO rule: enqueue only on arrival.

| Access | Hit/Miss | Action | Buffer State (Front -> Back) |
| :--- | :--- | :--- | :--- |
| **1** | Miss | Add 1 | `[1]` |
| **2** | Miss | Add 2 | `[1, 2]` |
| **3** | Miss | Add 3 | `[1, 2, 3]` |
| **1** | Hit | No change | `[1, 2, 3]` |
| **4** | Miss | Add 4 | `[1, 2, 3, 4]` |
| **2** | Hit | No change | `[1, 2, 3, 4]` |
| **5** | Miss | Evict 1, Add 5 | `[2, 3, 4, 5]` |
| **6** | Miss | Evict 2, Add 6 | `[3, 4, 5, 6]` |

The outcome is starkly different. When page 5 needs to be loaded, FIFO evicts page 1. Why? Because page 1 was the first one to arrive. It doesn't matter that page 1 was accessed more recently than pages 2 and 3. Its fate was sealed the moment it entered the buffer. Similarly, when page 6 arrives, page 2 is evicted because it is now the oldest resident.

The weakness of FIFO is that it conflates arrival time with importance. A core data page that is accessed constantly by many queries might be evicted simply because it was loaded at the start of the database's uptime. LRU, by contrast, would recognize this page's frequent use and keep it resident in the buffer. While FIFO is simple to implement and has very low overhead, its simplistic logic often leads to poor hit rates in real-world database workloads, which exhibit strong temporal locality. It serves as a useful baseline for appreciating the intelligence of more sophisticated policies.

### The Cost of Perfection: Approximating LRU with Clock

The LRU implementation in BuzzDB is a textbook example of an efficient, "true" LRU policy. For every page access, it perfectly updates its internal ordering to reflect that the touched page is now the most recently used. However, this perfection comes at a price. Every `touch` operation, whether a hit or a miss, requires modifications to both the list and the map. In a highly concurrent system, these data structures would need to be protected by a lock or other synchronization primitive, and the constant manipulation could become a point of contention.

For this reason, many operating systems and database systems opt for an approximation of LRU that offers a better balance between performance and accuracy. The most famous of these is the **Clock algorithm**, also known as the second-chance algorithm.

The Clock algorithm avoids the overhead of reordering a list on every access. Instead, it arranges the buffer frames in a conceptual circle and uses a single "reference bit" for each frame. A pointer, or "clock hand," cycles through the frames.

The algorithm works as follows:
1.  **Arrangement:** All buffer frames are treated as a circular array. A clock hand points to one of the frames, which is the next candidate for eviction.
2.  **Reference Bit:** Each frame has a reference bit, initially set to 0.
3.  **On Page Access:** When a page in a frame is accessed (a hit), its reference bit is set to 1. This is a very cheap operation—just flipping a single bit in memory. No pointers are moved, and no nodes are reordered.
4.  **On Page Fault (Eviction):** When a new page must be loaded into a full buffer, the system needs to find a victim. The clock hand begins to sweep across the frames from its current position:
    -   If the hand points to a frame whose reference bit is 1, the system sees this as a sign of recent use. It gives the page a "second chance" by flipping the reference bit back to 0 and advancing the clock hand to the next frame.
    -   If the hand points to a frame whose reference bit is 0, this page is the victim. It has not been referenced since the last time the clock hand swept past it. The new page is loaded into this frame, the frame's reference bit is set to 1 (as it has just been used), and the clock hand is advanced to the next position.

The following figure illustrates the state of a 4-frame buffer managed by the Clock algorithm.

```
     Buffer Frames (Circular)

          [F1 (R=1)]
        /            \
     [F4 (R=0)]      [F2 (R=0)] <-- Clock Hand
        \            /
          [F3 (R=1)]
```

In this scenario, the clock hand is currently pointing at Frame 2. If an eviction were needed, the system would inspect F2. Since its reference bit (R) is 0, the page in F2 would be evicted immediately. The new page would be loaded, its bit set to 1, and the hand would move to F3. If, however, the hand were pointing at F1, it would see the reference bit is 1. It would flip the bit to 0, advance the hand to F2, and then inspect F2 as the next candidate.

The Clock algorithm is a clever compromise. It approximates LRU by dividing pages into two simple groups: those used recently (R=1) and those not used recently (R=0). It doesn't maintain the perfect, fine-grained ordering of a true LRU policy, but it avoids the expensive data structure manipulation on every hit. The only time the system does significant work is during an eviction, and even then, the work is a bounded scan rather than a complex shuffle of pointers. While BuzzDB implements a true LRU policy, understanding the Clock algorithm is crucial, as its low-overhead approach has made it a mainstay in practical systems for decades.

---

#### Check Your Understanding

1.  **Policy Tracing:** Given a buffer pool with 4 frames, trace the access sequence `{A, B, C, D, A, E, B}`. For both the LRU and FIFO policies, show the final state of the buffer and calculate the total number of page faults (misses).

2.  **Design Question:** Imagine you are designing a buffer replacement policy for a workload where large, sequential scans are very common (e.g., `SELECT SUM(column) FROM large_table`). A pure LRU policy can perform poorly in this scenario, as the scanned pages quickly fill the entire buffer and flush out genuinely "hot" pages that might be needed again soon. This is sometimes called "LRU pollution." How might you modify the `LruPolicy` to be more resistant to this kind of pollution? Describe the change in logic and what data you might need to track.

## Beyond LRU: The Two-Queue Policy

The Strategy pattern has given us a clean separation between the buffer manager's mechanics and its page replacement policy. This is a powerful design, but it doesn't change the fundamental behavior of the policies themselves. As we saw with the Least Recently Used (LRU) policy, a simple and intuitive heuristic can have significant, and sometimes disastrous, performance implications. The core weakness of LRU is its single-minded focus on recency. It assumes that any page accessed recently is important, and any page that hasn't been accessed in a while is not.

This assumption breaks down spectacularly in the face of a common database operation: the sequential scan. Imagine a query that needs to read every record in a large `students` table to calculate the average GPA. If this table spans thousands of pages—far more than can fit in the buffer pool—the scan will systematically read one page after another. With an LRU policy, each new page brought in for the scan evicts the least recently used page. If the buffer pool has `N` frames, after reading the first `N` pages of the table, the buffer is full. When the `(N+1)`-th page is requested, the *first* page of the scan is evicted. This continues for the entire scan.

The result is what's known as **sequential flooding**. The scan effectively flushes the entire buffer pool, replacing every page that was there before—index root pages, frequently accessed user profiles, system catalog data—with the final pages of the `students` table. These are the very pages that are *least* likely to be needed again soon. The scan, a single, low-value operation in terms of data reuse, has polluted the cache and destroyed its carefully curated working set. To recover, the database must slowly rebuild its hot set through a series of expensive disk reads. This is the price of LRU's simplicity: it cannot distinguish between a one-time access and a genuinely popular page.

Source excerpts:

#### `TwoQPolicy` in `18-buzzdb.cpp:438-483` <a id="ch6-twoqpolicy-438-483"></a>

The implementation of the 2Q (Two-Queue) policy, a more advanced strategy that uses separate FIFO and LRU lists to handle mixed workloads better than plain LRU.

```cpp {461-464,478-479}
438	class TwoQPolicy : public Policy {
439	private:
440	    size_t cacheSize;
441	
442	    std::list<PageID> FIFO; // Read-once pages (FIFO)
443	    std::list<PageID> LRU;  // Hot pages (LRU)
444	
445	    std::unordered_map<PageID, std::list<PageID>::iterator> pageMap;
    ...
450	    bool touch(PageID page_id) {
451	        bool found = false;
452	        //printList("FIFO", FIFO);
453	        //printList("LRU", LRU);
454	
455	        // Check if page is already in cache
456	        if (pageMap.find(page_id) != pageMap.end()) {
457	            found = true;
458	            auto it = pageMap[page_id];
459	
460	            // If it's in FIFO, move to LRU
461	            if (std::find(FIFO.begin(), FIFO.end(), page_id) != FIFO.end()) {
462	                FIFO.erase(it);
463	                LRU.push_front(page_id);
464	                pageMap[page_id] = LRU.begin();
465	            } else {
466	                // If it's in LRU, move to the front
467	                LRU.erase(it);
468	                LRU.push_front(page_id);
469	                pageMap[page_id] = LRU.begin();
470	            }
471	        } else {
472	            // If cache is full, evict
473	            if (FIFO.size() + LRU.size() >= cacheSize) {
474	                evict();
475	            }
476	
477	            // Add page to FIFO
478	            FIFO.push_back(page_id);
479	            pageMap[page_id] = std::prev(FIFO.end());
480	        }
481	
482	        return found;
483	    }
```

### A Tale of Two Queues

To solve the sequential flooding problem, we need a policy that can differentiate between fleeting, single-use pages and pages with demonstrated, lasting value. The policy needs a memory of access *frequency*, not just recency. This is the motivation behind the **Two-Queue (2Q)** replacement policy. Instead of one list tracking all pages, 2Q partitions the buffer pool into two logical groups, managed by two separate queues.

The core idea is to treat new pages with suspicion. When a page is first read from disk, it isn't immediately considered valuable. It's placed on a "probationary" queue. Only if that page is accessed a *second* time while it's still in the buffer is it "promoted" to a protected status. This design elegantly separates the transient traffic of a sequential scan from the repeated hits on truly "hot" data.

BuzzDB's `TwoQPolicy` implements this strategy using two internal lists:

1.  `FIFO`: A queue for new, "cold" pages that have only been accessed once. It's managed with a First-In, First-Out discipline. Think of this as the buffer's waiting room.
2.  `LRU`: A list for "hot" pages that have been accessed at least twice. It's managed with a standard Least Recently Used discipline. This is the VIP section.

The movement of a page between these two lists, and ultimately out of the buffer, follows a clear lifecycle:

```
                                     ┌──────────────────┐
                                     │ Page Re-Accessed │
                                     └─────────┬────────┘
                                               │
                                               ▼
┌────────────┐     ┌────────────────┐     ┌──────────────┐
│ New Page   ├────►│ FIFO Queue     ├────►│ LRU List     │
│ from Disk  │     │ (Cold / New)   │     │ (Hot / Proven) │
└────────────┘     └───────┬────────┘     └──────┬───────┘
                           │                     │
                           │ Evicted First       │ Evicted Second
                           │ (if not promoted)   │ (if FIFO is empty)
                           ▼                     ▼
                         ┌───┴───┐             ┌───┴───┐
                         │ EVICT │             │ EVICT │
                         └───────┘             └───────┘
```

When a page is first requested, it enters the back of the `FIFO` queue. If the buffer is full, an eviction must occur. The 2Q policy's first choice for a victim is the page at the front of the `FIFO` queue—the one that has been in the probationary area the longest without being re-accessed. This is the crucial defense against scan pollution. Pages from a sequential scan will enter the `FIFO` queue and be pushed out by later pages in the same scan, never getting a chance to disturb the hot pages.

If a page in the `FIFO` queue is accessed again, the policy recognizes its value. The page is promoted to the `LRU` list, marking it as hot. From then on, any subsequent access to that page will simply move it to the front of the `LRU` list, just as in a standard LRU policy. Evictions only target the `LRU` list when the `FIFO` queue is completely empty. This simple partitioning protects the working set of frequently used pages while allowing transient data to flow through a separate channel.

### Tracing 2Q's Logic

The logic for managing these two queues is encapsulated in the `touch` and `evict` methods of BuzzDB's `TwoQPolicy`. Let's examine how they work together to protect the buffer pool.

The [`TwoQPolicy` (lines 438-445)](#ch6-twoqpolicy-438-483) class maintains the two lists and a hash map for quick lookups.

The [`touch` (lines 450-482)](#ch6-twoqpolicy-438-483) method is called by the `BufferManager` every time a page is accessed. Its job is to update the policy's internal state based on this access.

The logic follows two main paths. If the page is already in the buffer (`pageMap.find(page_id) != pageMap.end()`), the policy must decide if this is a promotion or a simple refresh. The code checks if the page exists in the `FIFO` list. If so, this is the page's second touch, and it gets promoted: it's erased from `FIFO` and added to the front of `LRU`. If it's not in `FIFO`, it must already be in `LRU`, so it's just moved to the front of `LRU` to mark it as most-recently-used.

If the page is not in the buffer, it's a new arrival. The policy first checks if the buffer is full. If `FIFO.size() + LRU.size() >= cacheSize`, it calls `evict()` to make room. Then, the new page is placed at the back of the `FIFO` queue, beginning its probationary period.

The [`evict` (lines 485-502)](#ch6-twoqpolicy-485-503) method contains the other half of the policy's intelligence.

The logic is direct and powerful. It first checks if the `FIFO` queue has any pages. If it does, the victim is the page at the very front—the one that arrived earliest and has not been re-accessed. Only if the `FIFO` queue is empty does the policy fall back to evicting the least-recently-used page from the back of the `LRU` list.

#### Worked Example: Surviving a Scan

Let's trace the same scenario that caused sequential flooding in LRU and see how 2Q handles it. Assume a buffer pool with a `cacheSize` of 5.

Our workload consists of two phases:
1.  **Warm-up:** A series of accesses establishes a hot set: `A, B, C, B, A`.
2.  **Scan:** A sequential scan reads new pages: `P1, P2, P3, P4, P5`.

The table below shows the state of the `FIFO` and `LRU` lists after each access. The front of each list is on the left.

| Access | Action | `FIFO` Queue (Cold) | `LRU` List (Hot) | Evicted | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `A` | New page | `[A]` | `[]` | - | A enters probation. |
| `B` | New page | `[A, B]` | `[]` | - | B enters probation. |
| `C` | New page | `[A, B, C]` | `[]` | - | C enters probation. |
| `B` | Re-access | `[A, C]` | `[B]` | - | B is promoted to hot. |
| `A` | Re-access | `[C]` | `[A, B]` | - | A is promoted to hot. |
| `P1` | New page | `[C, P1]` | `[A, B]` | - | P1 enters probation. |
| `P2` | New page | `[C, P1, P2]` | `[A, B]` | - | P2 enters probation. Buffer is now full (3+2=5). |
| `P3` | New page | `[P1, P2, P3]` | `[A, B]` | `C` | Buffer full. `evict()` removes `C` from `FIFO`. `P3` added. |
| `P4` | New page | `[P2, P3, P4]` | `[A, B]` | `P1` | Buffer full. `evict()` removes `P1` from `FIFO`. `P4` added. |
| `P5` | New page | `[P3, P4, P5]` | `[A, B]` | `P2` | Buffer full. `evict()` removes `P2` from `FIFO`. `P5` added. |

At the end of this sequence, the buffer contains `{P3, P4, P5}` in the `FIFO` queue and, crucially, `{A, B}` in the `LRU` list. The sequential scan pages (`P1` through `P5`) flowed through the `FIFO` queue, pushing each other out. The genuinely hot pages, `A` and `B`, remained safe and untouched in the protected `LRU` list. The 2Q policy successfully weathered the scan, preserving the valuable working set. This is a dramatic improvement over a simple LRU policy, which would have ended with a buffer containing only `{P1, P2, P3, P4, P5}`.

The 2Q policy is not without its own complexities. The original academic proposal includes parameters to control the relative sizes of the queues, allowing database administrators to tune the policy. BuzzDB's implementation uses a simplified model where the queues can grow dynamically, but the core principle remains the same. Furthermore, in a high-performance system, one might optimize the check for a page's location. The `std::find` on the `FIFO` list in `touch` is an O(N) operation. A more complex implementation could store a bit or a pointer in the `pageMap`'s value to indicate which queue a page belongs to, making the check an O(1) operation.

Even with these simplifications, BuzzDB's `TwoQPolicy` is a significant step up from basic LRU. It introduces the idea that not all data access is equal. By creating a simple probationary system, it protects the long-term value of the buffer pool from the transient needs of a single query, leading to more stable and predictable performance under mixed workloads.

---
#### Check Your Understanding

1.  **Performance Bottleneck:** In the `touch` method of BuzzDB's `TwoQPolicy`, the line `std::find(FIFO.begin(), FIFO.end(), page_id)` performs a linear scan to see if a page is in the cold queue. If the `FIFO` queue contains thousands of pages, this could become a performance issue. How could you modify the `TwoQPolicy`'s data structures to determine which list a page belongs to in O(1) time?
2.  **Workload Analysis:** Consider a workload that exclusively consists of large, non-repeating sequential scans where each scan touches more pages than the buffer pool's capacity. How would the 2Q policy's performance compare to a simple LRU policy under these conditions? What would be the state of the `FIFO` and `LRU` lists?
3.  **Policy Tuning:** The original 2Q algorithm proposed splitting the buffer into three sections: `A_in` (a FIFO queue), `A_out` (a list of identifiers of recently evicted pages from `A_in`), and `A_m` (the main LRU-managed hot section). A page was only promoted to `A_m` if it was re-accessed after being evicted from `A_in`. How does this differ from BuzzDB's implementation, and what kind of access pattern might it handle more effectively?

## Measuring What Matters: Simulating Policy Performance

Theoretical discussions about "recency" and "frequency" are essential for understanding the design of replacement policies, but they can only take us so far. To truly grasp the impact of choosing LRU over 2Q, or any policy over another, we need to see how they perform under pressure. What happens when a real sequence of page requests hits the buffer manager? Which policy will yield a higher hit rate, and by how much? Answering these questions with confidence requires empirical evidence.

Running a full database system with a complex application workload just to measure the buffer hit rate is often impractical. The performance of the system as a whole is influenced by countless factors: query optimization, lock contention, disk I/O speed, and more. Isolating the effect of a single component—the replacement policy—can be like trying to hear a whisper in a crowded stadium.

A common and powerful technique in systems development is to build a focused simulator or test harness. Instead of running the entire database, we can lift the component we care about, in this case, the `Policy` objects, and drive them with a controlled, repeatable sequence of inputs. This allows us to observe their behavior in isolation, compare them fairly, and understand their strengths and weaknesses on specific workloads. BuzzDB v018 does exactly this, replacing the complex, unpredictable life of a database server with a simple, direct simulation.

Source excerpts:

#### `main` in `18-buzzdb.cpp:671-701` <a id="ch6-main-671-701"></a>

The standalone simulator in v018's main function, which directly compares the hit rates of LRU and 2Q policies on a crafted access pattern, providing empirical evidence for their performance differences.

```cpp {676-680,687-688,692-693}
671	int main() {
672	    size_t cacheSize = 5;
673	    LruPolicy lru(cacheSize);
674	    TwoQPolicy twoQ(cacheSize);
675	
676	    std::vector<PageID> accessPattern = {
677	        1, 2, 3, 4, 5, 
678	        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 
679	        1, 2, 3, 4, 5
680	    };
681	    
682	    int lruHits = 0;
683	    int twoQHits = 0;
684	
685	    for (PageID page : accessPattern) {
686	        // Simulate LRU policy
687	        if (lru.touch(page) != false) {
688	            lruHits++;
689	        }
690	        
691	        // Simulate TwoQ policy
692	        if (twoQ.touch(page) != false) {
693	            twoQHits++;
694	        }
695	    }
696	
697	    std::cout << "LRU Cache Hits: " << lruHits << "\n";
698	    std::cout << "2Q Cache Hits: " << twoQHits << "\n";
699	
700	    return 0;
701	}
```

See [`LruPolicy` (lines 424-433)](#ch6-lrupolicy-399-433).

#### `TwoQPolicy` in `18-buzzdb.cpp:485-503` <a id="ch6-twoqpolicy-485-503"></a>

The implementation of the 2Q (Two-Queue) policy, a more advanced strategy that uses separate FIFO and LRU lists to handle mixed workloads better than plain LRU.

```cpp {490-499}
485	    PageID evict() {
486	        //printList("2Q FIFO", FIFO);
487	        //printList("2Q LRU", LRU);
488	
489	        PageID evictedPageId = INVALID_VALUE;
490	        if (!FIFO.empty()) {
491	            evictedPageId = FIFO.front();
492	            //std::cout << "FIFO:: Evicting page " << evictedPageId << "\n";
493	            FIFO.pop_front();
494	            pageMap.erase(evictedPageId);
495	        } else {
496	            evictedPageId = LRU.back();
497	            //std::cout << "LRU:: Evicting page " << evictedPageId << "\n";
498	            LRU.pop_back();
499	            pageMap.erase(evictedPageId);
500	        }
501	
502	        return evictedPageId;
503	    }
```

### From Database to Simulator

If you look at the `main` function in BuzzDB v018, you won't find the familiar loop of a server waiting for client connections. Instead, you'll find a short, self-contained experiment designed to compare our two replacement policies head-to-head ([lines 671-700](#ch6-main-671-701)).

The setup is straightforward. Two policy objects, `lru` and `twoQ`, are created with a small cache size of five frames. A specific sequence of page requests, `accessPattern`, is defined. The core of the simulation is the `for` loop, which iterates through every page ID in the pattern and calls the `touch` method on each policy object.

This is where a subtle but important modification comes into play. In a fully integrated buffer manager, the `touch` method's primary job is to update the internal state of the policy (e.g., moving a page to the front of a list). It might not need to return a value. For this simulation, however, we need to know whether an access was a hit or a miss. The [`Policy::touch` (lines 399-421)](#ch6-lrupolicy-399-433) method has been adapted to support this.

The method now returns `true` for a hit and `false` for a miss. The main loop uses this return value to increment the `lruHits` and `twoQHits` counters. This small change transforms the policy objects from simple state managers into testable components whose performance can be easily quantified. At the end of the run, the program prints the final scores, giving us a clear winner for this specific access pattern.

### Anatomy of an Access Pattern

The sequence of page requests used in a simulation is not arbitrary. A well-designed access pattern acts like a diagnostic test, crafted to expose the specific behaviors—and potential flaws—of an algorithm. The `accessPattern` in BuzzDB v018 is a classic example, designed specifically to challenge the simple recency-based logic of LRU.

Let's break it down into three phases:

1.  **Phase 1: Initial Working Set (`{1, 2, 3, 4, 5}` repeated)**
    This phase simulates a program accessing a small, "hot" set of pages repeatedly. These five pages represent the core data a query is working on. By accessing them twice, we establish them as frequently used items that a good cache policy should prioritize keeping in memory.

2.  **Phase 2: The Sequential Scan (`{6, 7, ..., 15}`)**
    This phase simulates a table scan or another operation that reads a long sequence of pages exactly once. These pages are not part of the hot working set. From the cache's perspective, they are transient; once read, they are unlikely to be needed again soon. This kind of access pattern is notorious for causing "cache pollution," where useless, one-off pages displace valuable, frequently used ones.

3.  **Phase 3: Re-accessing the Working Set (`{1, 2, 3, 4, 5}`)**
    This final phase tests the policy's memory. After the disruptive sequential scan, does the cache still hold the hot pages from Phase 1? If so, these requests will be hits. If the scan has polluted the cache and evicted the hot pages, these requests will be costly misses.

The following table traces the state of both policies as they process this access pattern. For 2Q, the state is shown as `FIFO` | `LRU`. For LRU, the list is shown with the most-recently-used page on the left.

| Access | LRU State         | LRU Hit? | 2Q State (FIFO / LRU)        | 2Q Hit? | Notes                                                              |
| :----- | :---------------- | :------- | :-------------------------- | :------ | :----------------------------------------------------------------- |
| 1      | `[1]`             | Miss     | `[1]` \| `[]`               | Miss    | Both policies load page 1.                                         |
| 2      | `[2,1]`           | Miss     | `[1,2]` \| `[]`             | Miss    |                                                                    |
| 3      | `[3,2,1]`         | Miss     | `[1,2,3]` \| `[]`           | Miss    |                                                                    |
| 4      | `[4,3,2,1]`       | Miss     | `[1,2,3,4]` \| `[]`         | Miss    |                                                                    |
| 5      | `[5,4,3,2,1]`     | Miss     | `[1,2,3,4,5]` \| `[]`       | Miss    | The cache is now full for both policies.                           |
| **1**  | `[1,5,4,3,2]`     | **Hit**  | `[2,3,4,5]` \| `[1]`        | **Hit** | LRU moves 1 to front. 2Q promotes 1 from FIFO to LRU.              |
| **2**  | `[2,1,5,4,3]`     | **Hit**  | `[3,4,5]` \| `[2,1]`        | **Hit** | 2Q promotes 2.                                                     |
| **3**  | `[3,2,1,5,4]`     | **Hit**  | `[4,5]` \| `[3,2,1]`        | **Hit** | 2Q promotes 3.                                                     |
| **4**  | `[4,3,2,1,5]`     | **Hit**  | `[5]` \| `[4,3,2,1]`        | **Hit** | 2Q promotes 4.                                                     |
| **5**  | `[5,4,3,2,1]`     | **Hit**  | `[]` \| `[5,4,3,2,1]`       | **Hit** | 2Q promotes 5. The hot set is now fully in 2Q's LRU list.          |
| 6      | `[6,5,4,3,2]`     | Miss     | `[6]` \| `[5,4,3,2]`        | Miss    | LRU evicts 1. 2Q evicts 1 (from LRU back) and adds 6 to FIFO.      |
| 7      | `[7,6,5,4,3]`     | Miss     | `[7]` \| `[5,4,3,2]`        | Miss    | LRU evicts 2. 2Q evicts 6 (from FIFO) and adds 7 to FIFO.          |
| 8      | `[8,7,6,5,4]`     | Miss     | `[8]` \| `[5,4,3,2]`        | Miss    | LRU evicts 3. 2Q evicts 7 (from FIFO) and adds 8 to FIFO.          |
| 9      | `[9,8,7,6,5]`     | Miss     | `[9]` \| `[5,4,3,2]`        | Miss    | LRU evicts 4. 2Q evicts 8 (from FIFO).                             |
| 10     | `[10,9,8,7,6]`    | Miss     | `[10]` \| `[5,4,3,2]`       | Miss    | LRU evicts 5. The entire hot set is now gone from LRU.             |
| 11     | `[11,10,9,8,7]`   | Miss     | `[11]` \| `[5,4,3,2]`       | Miss    | 2Q continues to cycle scan pages through its single FIFO slot.     |
| 12     | `[12,11,10,9,8]`  | Miss     | `[12]` \| `[5,4,3,2]`       | Miss    |                                                                    |
| 13     | `[13,12,11,10,9]` | Miss     | `[13]` \| `[5,4,3,2]`       | Miss    |                                                                    |
| 14     | `[14,13,12,11,10]`| Miss     | `[14]` \| `[5,4,3,2]`       | Miss    |                                                                    |
| 15     | `[15,14,13,12,11]`| Miss     | `[15]` \| `[5,4,3,2]`       | Miss    | The scan is complete. LRU's cache is full of useless scan pages.   |
| **1**  | `[1,15,14,13,12]` | Miss     | `[1]` \| `[5,4,3,2]`        | Miss    | LRU has a miss. 2Q also has a miss (page 1 was evicted).           |
| **2**  | `[2,1,15,14,13]`  | Miss     | `[1]` \| `[2,5,4,3]`        | **Hit** | LRU misses. 2Q finds page 2 in its LRU list!                       |
| **3**  | `[3,2,1,15,14]`   | Miss     | `[1]` \| `[3,2,5,4]`        | **Hit** | Another miss for LRU, another hit for 2Q.                          |
| **4**  | `[4,3,2,1,15]`    | Miss     | `[1]` \| `[4,3,2,5]`        | **Hit** | The pattern is clear.                                              |
| **5**  | `[5,4,3,2,1]`     | Miss     | `[1]` \| `[5,4,3,2]`        | **Hit** | LRU misses again. 2Q gets its final hit.                           |

### Interpreting the Results

The trace table tells a clear story. When the simulation finishes, it prints the final scores:

```
LRU Cache Hits: 5
2Q Cache Hits: 9
```

Both policies scored five hits during the warm-up phase. The difference came after the scan. LRU, which treats all pages equally based only on recency, was completely fooled. The long, sequential scan of pages 6 through 15 methodically pushed every one of the valuable hot pages (1-5) out of the cache. When the workload returned to the hot set, the cache was filled with the five *most recently used* but *least useful* pages (`[15,14,13,12,11]`). The result was five consecutive misses, a catastrophic failure of the cache.

The 2Q policy, in contrast, demonstrated its resilience. During the warm-up, it correctly identified pages 1-5 as having been accessed more than once and promoted them to its protected LRU list. When the scan began, the new pages (6, 7, 8...) were admitted to the FIFO queue. Because these scan pages were never accessed a second time, they were never promoted. The [`evict` (lines 485-498)](#ch6-twoqpolicy-485-503) method in 2Q is designed to be clever.

It always tries to evict from the FIFO queue first. This acts as a filter, sacrificing the "probationary" pages in FIFO to protect the "tenured" hot pages in the LRU list. As scan pages 7 through 15 arrived, they simply pushed the previous scan page out of the FIFO queue, leaving the hot set largely untouched.

However, the trace also reveals that 2Q is not a perfect, magical solution. The very first scan page, page 6, arrived when the FIFO queue was empty. To make room, 2Q was forced to evict the least-recently-used page from its LRU list, which was page 1. This single eviction cost 2Q a hit in the final phase. Nonetheless, it successfully protected four of the five hot pages, resulting in four crucial hits where LRU had none. For this workload, 2Q's 36% hit rate (9/25) is a dramatic improvement over LRU's 20% (5/25).

### No Silver Bullet

This simulation provides powerful evidence that 2Q can substantially outperform LRU on workloads with a mix of frequently-accessed hot data and large, one-off scans. This is a common access pattern in database systems, which is why policies like 2Q and its relatives are so important.

However, it would be a mistake to conclude that 2Q is *always* better than LRU. No replacement policy is optimal for all possible access patterns. The goal of a systems designer is not to find a single "best" policy, but to choose a policy whose heuristics best match the expected workloads of the application. The simulator is our most valuable tool in making that choice. By crafting different access patterns—simulating different kinds of queries and application behaviors—we can gain deep insight into how our system will perform in the real world and make informed decisions about its internal algorithms.

> #### Check Your Understanding
>
> The access pattern in the simulator was designed to make LRU look bad. Can you do the opposite? Design a short access pattern where simple LRU would achieve a higher hit rate than the simplified 2Q policy implemented in BuzzDB. Assume a cache size of 5. Explain why your pattern favors LRU.
>
> *Hint: Think about the "cost" of promoting a page in 2Q. A page must be touched a second time to move from the FIFO queue to the LRU list. What if pages are evicted from the FIFO queue before they get a chance for a second touch?*

## The Bigger Picture: Working Sets and Query-Aware Buffering

The replacement policies we have explored, from LRU to 2Q, share a common goal: to make intelligent guesses about the future by looking at the past. They analyze the stream of page requests—recency, frequency, or both—to predict which pages are most likely to be needed again soon. This is a powerful approach, and it works because many data access patterns have temporal locality. A page that was just used is often a good candidate for being used again.

But for a database management system, this is an incomplete picture. A DBMS is not just a passive observer of a random request stream. It is the *creator* of that stream. Before a single page is requested from the buffer manager, the query optimizer has already produced a detailed execution plan. This plan is a roadmap, describing exactly how the database will access data to answer a query. It might specify a full table scan, an index seek followed by a few page reads, or a complex hash join involving multiple tables.

This knowledge of the future is the database's superpower. Unlike a general-purpose operating system, which can only react to a sequence of `read` and `write` system calls, a DBMS can be proactive. It can use the query plan to inform the buffer manager about the *intent* behind each page request. This allows for far more sophisticated strategies than simply looking at the access history. The system can move from making educated guesses to making informed decisions, tailoring its buffering strategy to the precise needs of the query at hand.

See [`Policy` (lines 369-374)](#ch6-policy-369-374).

### A Query's Working Set

To understand how a query plan can guide buffering, we first need to define a query's **working set**. The working set is the set of pages that a query or a specific query operator needs to have resident in the buffer pool *at the same time* to make efficient progress. If the buffer pool is too small to hold a query's working set, the query will begin to **thrash**: it will spend most of its time waiting for the disk as it repeatedly evicts a page it needs, only to request that same page again moments later. Performance degrades catastrophically.

The size and nature of the working set depend entirely on the operation being performed. Consider these common database operations:

*   **B+ Tree Index Seek:** To find a specific record, the database traverses the B+ Tree from the root down to a leaf node. The working set consists of one page at each level of the tree. For a tree of height 4, the working set is just 4 pages. This is a very small memory footprint.

*   **Sequential Scan:** When performing a full table scan, the query executor reads every page of a table in order. At any given moment, it only needs to be processing the *current* page. Once it's done with page `P`, it moves to `P+1` and (in a simple scan) will not need `P` again. The working set is arguably just one page.

*   **Hash Join:** A hash join is more demanding. To join two tables, `R` and `S`, the executor typically chooses the smaller table, say `R`, and builds an in-memory hash table on its join key. This is the "build" phase. Then, it scans the larger table `S` (the "probe" phase), looking up each row in the hash table to find matches. For the build phase to be efficient, the entire hash table must fit in memory. Therefore, the working set for this operator is the set of all pages required to hold the hash table for table `R`.

The following table summarizes these distinct memory requirements:

| Query Operation | Access Pattern | Typical Working Set Size | Thrashing Risk |
| :--- | :--- | :--- | :--- |
| **Index Seek** | Traverses a path in a tree | Very Small (e.g., 3-5 pages) | Low |
| **Sequential Scan** | Reads pages `P`, `P+1`, `P+2`... | Tiny (1 page) | Very Low |
| **Hash Join (Build)** | Reads all of one table to build a hash table | Large (all pages for the hash table) | High |
| **Nested-Loop Join** | Scans the inner table once for each row of the outer | Medium (all pages of the inner table) | High |

If the buffer pool has 10,000 frames, it can easily accommodate the working set of an index seek. But if it's asked to perform a hash join where the build table's hash map requires 15,000 pages, the system is in trouble. The buffer manager, unaware of the query's goal, will start evicting pages from the *beginning* of the hash table to make room for pages from the *end*. The join operator will fail to make progress, as it constantly re-reads the pages it just lost.

### From Policies to Hints

This is where the query plan becomes invaluable. The query executor knows it's about to perform a hash join. It knows the working set will be large. It also knows that a sequential scan has a completely different access pattern. The executor can provide **hints** to the buffer manager, giving it the semantic context it needs to make better decisions.

Consider the access pattern of a sequential scan. The pages are read once and are not needed again. This is a classic case of "no temporal locality." An LRU policy would treat these pages just like any other, placing them at the MRU end of the list. A large scan could therefore "pollute" the entire buffer pool, flushing out valuable, frequently-used index pages. A better approach would be to treat these pages differently. The executor could hint to the buffer manager, "This is a one-time sequential scan. Please use a Most-Recently-Used (MRU) eviction policy for these pages." With an MRU policy, the pages from the scan would be the very first candidates for eviction, protecting the rest of the cache.

This idea requires a richer communication channel between the components that request pages and the buffer manager that serves them. In BuzzDB, our [`Policy` (lines 369-373)](#ch6-policy-369-374) interface is simple and abstract.

This interface is "one size fits all." The `touch` method is called for every access, regardless of the reason. The policy has no information about whether the page is part of an index traversal, a temporary relation, or a one-time scan.

A more advanced system might extend this interface to accept hints. The `BufferManager`'s `getPage` method could be modified to take an extra parameter describing the access pattern, which it would then pass down to the policy's `touch` method. The policy object could then use this hint to manage its internal data structures more intelligently. For example, a `HintAware2QPolicy` might immediately place pages from a sequential scan into its `out` queue, effectively marking them for early eviction, while placing index pages directly into the `main` hot queue.

### Advanced Techniques: Prefetching and Partitioning

Hints about replacement are just one way a database can leverage the query plan. Two other common techniques are prefetching and buffer pool partitioning.

**Prefetching**, also known as read-ahead, is a strategy for hiding I/O latency. When the query executor informs the buffer manager that it is beginning a sequential scan, the buffer manager doesn't have to wait for the request for page `P+1` after serving page `P`. Knowing that `P+1` will be needed next, it can proactively issue an asynchronous read request to the disk for `P+1`, `P+2`, and so on. By the time the executor finishes processing `P` and asks for `P+1`, that page may already be in a buffer frame, waiting. The query experiences no I/O delay. This is only possible because the query plan provides a predictable roadmap of future accesses.

**Buffer Pool Partitioning** is a more structured approach to managing different access patterns. Instead of having one monolithic buffer pool governed by a single replacement policy, some systems divide the pool into several independent regions. For example, a system might dedicate:
*   20% of the buffer pool to index pages, managed by a policy that heavily favors frequently accessed pages.
*   70% to data pages, managed by a policy that is more resistant to pollution from large scans.
*   10% as a temporary pool for short-lived operations, where an MRU policy might be most effective.

This partitioning prevents operations in one region from negatively impacting others. A large table scan in the data region cannot evict a critical B+ Tree root node from the index region. It provides isolation and allows the database administrator to tune the memory allocation based on the specific workload's needs.

### Why Databases Don't Just Use the OS Cache

The operating system already caches file blocks. From its point of view a read of page 17 looks much the same whether we're on our way through a long scan or coming back to the root of an index for the thousandth time. The query executor can often tell the difference. It can suggest pages to prefetch, keep a scan from displacing a working set, or give different parts of the pool different replacement policies.

The database also has an obligation when it writes a dirty page. Under **write-ahead logging (WAL)** the log records describing the changes must reach stable storage before the changed page does. A database that uses the operating system's cache still has to arrange that ordering.

For all our care over page 17, we've taken one detail for granted. Someone had to supply the number 17.

---

#### Check Your Understanding

Imagine you are adding a query planner to BuzzDB. How would you modify the `BufferManager::getPage` method and the `Policy` interface to allow the query executor to provide hints about an access pattern (e.g., 'this is a one-time scan' or 'this is a high-priority index page')? Describe the changes to the method signatures and explain how a policy implementation might use this new information.

## Key Terms

### Which page goes next?

**Replacement policy.** The rule for choosing a victim among eligible residents. The [`Policy` interface](#ch6-policy-369-374) separates that decision from the job of moving bytes.

**First in, first out (FIFO).** The earliest admitted resident leaves first. Reading a page again doesn't change its place in a plain FIFO queue.

**Least recently used (LRU).** The eligible page whose most recent reference is furthest in the past leaves first. A hit changes the order in [`LruPolicy`](#ch6-lrupolicy-399-433).

**Two queues (2Q).** A family of policies that distinguish first encounters from evidence of reuse. The [BuzzDB variant](#ch6-twoqpolicy-438-483) uses a FIFO for newcomers and an LRU list for promoted pages.

### Reading a reference stream

**Working set.** The distinct pages a computation uses over a chosen interval. The interval matters: a program can have a small working set in each of two very different phases.

**Scan pollution.** Displacement of frequently reused pages by pages read only once during a scan.

**Hit ratio.** Hits divided by requests over a stated measurement interval. Two identical ratios can hide very different write costs.

## Exercises

### The page that came back

Start empty with three frames. Read `A B A C D E A`. For the two-queue policy, admit misses to the FIFO tail, promote a FIFO hit to the hot list, and refresh hot hits. On a full miss [evict](#ch6-twoqpolicy-485-503) the FIFO head if possible, otherwise the least recent hot page.

1. Draw both queues after each request. Which request first distinguishes this policy from ordinary LRU in victim choice?
2. Continue with `C D E C`. Count the additional misses under both policies. Did protecting A help once the workload changed?

### A fair race

A benchmark reads `P Q R` a hundred times in a three-frame pool. One run starts empty; the other starts with P, Q, and R resident. Neither run writes.

1. Calculate both hit ratios. Then report the ratios if the first repetition warms the pool but is excluded from both measurements.
2. Design a short trace on which FIFO and LRU choose different victims even with identical starting states.

### The cheaper miss

Two policies handle the same 100 requests. A misses 12 times and evicts eight dirty pages. B misses 15 times and evicts one dirty page. Each miss costs one read, each dirty eviction one extra write. Operations are serial; ignore final flushing.

1. Which wins if reads cost 2 ms and writes 3 ms? At what write cost would they tie, keeping the read cost fixed?
2. Name a counter besides hits that you would add to [the experiment](#ch6-main-671-701) to test this model.

## Recommended Papers

### Remembering more than the last touch

[The LRU-K Page Replacement Algorithm for Database Disk Buffering](https://doi.org/10.1145/170035.170081)

Elizabeth J. O'Neil, Patrick E. O'Neil, and Gerhard Weikum. *SIGMOD*, 1993.

Find two pages with the same most recent access time in separate traces but very different second-to-last touches. How would LRU-K distinguish them?

### Remembering an eviction

[2Q: A Low Overhead High Performance Buffer Management Replacement Algorithm](https://www.vldb.org/conf/1994/P439.PDF)

Theodore Johnson and Dennis Shasha. *VLDB*, 1994.

Compare the paper's history of evicted pages with BuzzDB's two resident lists. What happens when a page gets its second touch just after eviction?
