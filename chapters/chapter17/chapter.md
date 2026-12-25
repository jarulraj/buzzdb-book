# Chapter 17: Shadow Paging

Shadow paging keeps the old database available while a transaction prepares a new one. The two versions can share every page the transaction leaves alone.

## The Problem of Atomic Updates

Most of the database has very little to do with Garcia's seat. If the old and new versions of the booking file agree on page 83, both can refer to the same copy of page 83. We only need a second copy of a page when we're about to change it.

Think of two editions of a loose-leaf reference work in a library. A chapter moves from one volume to another. The librarian can prepare a new pair of volumes off the shelf while readers keep using the old edition. A single entry in the catalog tells readers which edition to use. In a database, the catalog can even point both editions at the same unchanged pages.

Switching editions as a unit matters even for something as ordinary as extending a table. In `allocatePageAfter`, BuzzDB writes a link in the previous page and then writes the new page. A crash between the two writes can leave a link with nowhere useful to go.

#### `TableHeap::allocatePageAfter` in `50-buzzdb.cpp:623-640` <a id="ch17-tableheap-allocatepageafter-623-640"></a>

Extending the heap requires writing both the link in the previous page and the new page itself. What happens if we crash between those writes?

```cpp {633-634,639}
623	    PageID allocatePageAfter(PageID previous_page_id) {
624	        buffer_manager.extend();
625	        auto page_id = static_cast<PageID>(buffer_manager.getNumPages() - 1);
626	
627	        auto& page = buffer_manager.getPage(page_id);
628	        page->setTableId(metadata.table_id);
629	        page->setNextPage(INVALID_PAGE_ID);
630	
631	        if (previous_page_id != INVALID_PAGE_ID) {
632	            auto& previous_page = getPage(previous_page_id);
633	            previous_page->setNextPage(page_id);
634	            buffer_manager.flushPage(previous_page_id);
635	        } else {
636	            metadata.first_page = page_id;
637	        }
638	
639	        buffer_manager.flushPage(page_id);
640	        return page_id;
```

#### `main` in `53-buzzdb.cpp:2680-2711` <a id="ch17-main-2680-2711"></a>

The main function that drives the entire example, showing a transaction that is interrupted by a simulated crash, followed by a restart and recovery, proving the atomicity of the system.

```cpp {2689-2694}
2680	    {
2681	        BuzzDB db;
2682	        DatabaseImporter::importFile(db, "booking.txt");
2683	
2684	        try {
2685	            db.executeStatementsAndQueries({
2686	                "BEGIN",
2687	                "UPDATE flights SET destination = LAX WHERE id = 1",
2688	                "COMMIT",
2689	                "BEGIN",
2690	                "UPDATE seats SET status = held WHERE seat_no = 1A",
2691	                "UPDATE seats SET customer = garcia WHERE seat_no = 1A",
2692	                "INSERT INTO holds VALUES (1, 1, garcia, open)",
2693	                "COMMIT",
2694	            }, true, 6);
2695	        } catch (const std::runtime_error& crash) {
2696	            std::cout << crash.what() << std::endl;
2697	            std::cout << "Restart uses the last persisted page table."
2698	                      << std::endl;
2699	        }
2700	    }
2701	
2702	    std::cout << "\nRestart after crash\n";
2703	    {
2704	        BuzzDB db;
2705	        db.executeStatementsAndQueries({
2706	            "SELECT {*} FROM flights",
2707	            "SELECT {*} FROM seats",
2708	            "SELECT {*} FROM holds",
2709	        });
2710	        checkBookingInvariant(db);
2711	    }
```

The two listings show what we need from recovery. **Atomicity** means the change appears in full or disappears in full. **Durability** means that once we've reported a successful commit, a restart must bring us back to the committed edition.

### Why In-Place Updates Are Risky

The most straightforward way to modify data is to overwrite it. If a record on page 42 of a file needs to be changed, the system reads page 42 into memory, alters the bytes, and writes the modified page right back to its original location on disk. This is called an **in-place update**. It is simple, intuitive, and efficient in its use of disk space. It is also profoundly unsafe.

Consider the architecture of BuzzDB from a previous chapter. The `TableHeap` class was responsible for managing the pages of a table. When a new tuple needed to be added, it would find a suitable page and, if successful, ensure the change was written to disk ([Chapter 16, lines 600-621](../chapter16/chapter.md#ch16-tableheap-584-621)).

The critical line is `buffer_manager.flushPage(page_id)`. This call instructs the buffer manager to write the contents of the modified page from memory back to its corresponding block on the physical disk. This overwrites the old version of the page.

Now, let's analyze what can go wrong. A modern disk page is typically 4, 8, or 16 kilobytes. Writing this much data is not an instantaneous, atomic hardware operation. It takes time, and a power failure could occur after the first kilobyte has been written but before the last. The result is a **torn page**: a corrupted block on disk containing a nonsensical mixture of old and new data. Upon restart, the database might be unable to even read this page, potentially leading to the loss of not just one record, but every record on that page and possibly rendering the entire table inaccessible.

Even if we could magically avoid torn pages, in-place updates still threaten logical consistency. Let's trace a transaction from a booking application, which is simulated in BuzzDB's test suite. A customer, Garcia, is booking seat `1A`. This single business operation requires three distinct database modifications, which must be atomic:

1.  `UPDATE seats SET status = 'held' WHERE seat_no = '1A'`
2.  `UPDATE seats SET customer = 'garcia' WHERE seat_no = '1A'`
3.  `INSERT INTO holds VALUES (1, 1, 'garcia', 'open')`

In an in-place system, the database would execute these one by one. The first `UPDATE` would modify the page containing the `seats` table. The second `UPDATE` would modify that same page again. The `INSERT` would modify a page belonging to the `holds` table. Now, imagine a system crash occurs after the first `UPDATE` completes but before the other two can run.

Upon restart, the database is in an inconsistent state. The seat `1A` is marked as `held`, but it is not assigned to any customer, and no corresponding record exists in the `holds` table. The seat is now unavailable for booking, yet the system has no record of *why*. The atomicity of the booking transaction has been violated. We are left with a partial result, and the database no longer reflects a valid business reality. This logical corruption is just as damaging as the physical corruption of a torn page.

These two failure modes—physical torn pages and logical inconsistency from partial transactions—demonstrate that a simple "overwrite" strategy is insufficient for a reliable database. We need a mechanism that allows us to make changes without destroying the previous consistent state until we are absolutely certain the new state is complete and durable.

#### Check Your Understanding

1.  **Torn Pages:** A database uses 8 KB pages. A crash occurs after 3 KB of a modified page have been written to disk. What is the state of the page on disk? Why is this a problem?
2.  **Logical Inconsistency:** Provide another example, besides the bank transfer or seat booking, of a multi-step operation where a crash could lead to a logically inconsistent database state if updates are performed in-place.

### The Copy-on-Write Principle

If modifying data in its original location is so risky, what is the alternative? The answer lies in a simple but powerful idea: **never modify data in place**. Instead of overwriting a page, we first make a copy of it and apply our changes to the copy. This strategy is known as **copy-on-write (COW)**.

The principle is straightforward. When the database needs to modify a page, it performs the following steps:

1.  Locate an unused page on disk.
2.  Copy the contents of the original page (let's call it `P`) to this new location (call it `P'`).
3.  Apply all modifications (updates, inserts, deletes) to the new page, `P'`, in memory.
4.  Write the modified `P'` to its new location on disk.

The original page `P` is never touched. It remains on disk as a pristine, consistent snapshot of the data from before the modification began.

Let's visualize the difference between the two approaches. An in-place update is a destructive operation, while a copy-on-write update is an additive one.

```text
In-Place Update:
(A crash here is catastrophic)
       V
[ Page P (v1) ] --overwrite--> [ Page P (corrupted) ]
  at location L                    at location L

Copy-on-Write Update:
                                 [ Page P' (v2) ]
                                   at location L'
                                  /
[ Page P (v1) ] --copy & modify--+
  at location L                  
                                 (Crash here only affects P')
                                  \
                                 [ Page P (v1) ] remains untouched
                                   at location L
```

The safety of this approach is immediately apparent. If the system crashes while writing the new page `P'`, the original page `P` is completely unaffected. On restart, the system can simply discard the partially written, corrupted `P'` because it was never part of the official database structure. The database state is exactly as it was before the failed operation started. The problem of torn pages corrupting our live data is eliminated.

Copy-on-write also provides a path to solving the problem of transaction atomicity. Consider the seat booking transaction again.

1.  To update the `seats` table, we don't overwrite its page. We make a copy of it, `seats_page'`, and apply both the `status` and `customer` changes to this new copy.
2.  To insert into the `holds` table, we make a copy of a relevant page, `holds_page'`, and add the new hold record there.

Now, we have the original, unmodified pages (`seats_page`, `holds_page`) and the new, modified pages (`seats_page'`, `holds_page'`) coexisting on disk. The "state" of the database is defined by which set of pages we consider to be the current ones. To commit the transaction, we need a mechanism to atomically declare that `seats_page'` and `holds_page'` are now the "live" versions, replacing the old ones. If a crash happens anytime before this final declaration, the old pages remain the live versions, and the transaction has effectively been aborted. The entire multi-step operation becomes an "all or nothing" affair, satisfying the requirement of atomicity.

This copy-on-write principle forms the conceptual foundation for our first database recovery algorithm: **shadow paging**. The core challenge it must solve is keeping track of all these page versions. If every update creates a new copy of a page, how does the database know where the most current version of the root of a B-Tree is? How does it manage free space? And how can it make that final "declaration" of a new state atomic? The following sections will detail how shadow paging uses a page table to elegantly answer these questions.

## An Indirection Layer: The Page Table

In our library analogy, the card catalog is the source of truth. It tells a patron where to find a book, but the patron doesn't need to know the book's exact shelf, aisle, and floor number. They only need its catalog ID. If the librarians decide to reorganize a section of the library, they can move the physical books to new shelves and simply update the cards in the catalog. The patrons, still using their catalog IDs, are seamlessly directed to the new locations, often without even noticing a change occurred. This separation of a book's identity (its catalog ID) from its location (its shelf) is a powerful abstraction.

Database systems employ the same fundamental idea to manage data on disk. Components like the query executor or the B-tree implementation need to access pages of data. If these components had to know the exact byte offset of every page on disk, the system would be incredibly brittle. A simple operation like growing a file would become a nightmare, potentially requiring updates to countless internal pointers scattered throughout the database. Any strategy for atomic updates, like shadow paging, would be nearly impossible.

To solve this, we introduce a layer of indirection, just like the card catalog. We distinguish between a page's logical identity and its physical location.

Source excerpts:

#### `PageTableManager` in `53-buzzdb.cpp:571-624` <a id="ch17-pagetablemanager-571-624"></a>

The PageTableManager class, which introduces the core abstraction of mapping logical page IDs to physical page IDs. Its `resolve`, `remap`, and `allocateLogicalPage` methods are the foundation of the shadow paging mechanism.

```cpp {584,590,610}
571	class PageTableManager {
572	private:
573	    PageTable active_mapping;
574	    PageID next_logical_page_id = FIRST_LOGICAL_PAGE_ID;
575	
    ...
583	    PageID resolve(PageID logical_page_id) const {
584	        auto it = active_mapping.find(logical_page_id);
585	        if (it == active_mapping.end()) {
586	            throw std::runtime_error(
587	                "Unknown logical page: " + std::to_string(logical_page_id)
588	            );
589	        }
590	        return it->second;
591	    }
    ...
603	    void remap(PageID logical_page_id, PageID physical_page_id) {
604	        auto it = active_mapping.find(logical_page_id);
605	        if (it == active_mapping.end()) {
606	            throw std::runtime_error(
607	                "Unknown logical page: " + std::to_string(logical_page_id)
608	            );
609	        }
610	        it->second = physical_page_id;
611	    }
612	
613	    const PageTable& active() const {
614	        return active_mapping;
615	    }
616	
617	    PageTable cloneActive() const {
618	        return active_mapping;
619	    }
620	
621	    void install(PageTable new_mapping) {
622	        active_mapping = std::move(new_mapping);
623	        next_logical_page_id = nextLogicalPageId(active_mapping);
624	    }
```

#### `PageManager` in `53-buzzdb.cpp:982-1018` <a id="ch17-pagemanager-982-1018"></a>

The PageManager class, which acts as an intermediary, translating logical page requests from the TableHeap into physical page operations via the RecoveryManager and PageTableManager.

```cpp {1006,1016}
982	class PageManager {
983	private:
984	    BufferManager& buffer_manager;
985	    PageTableManager& page_table_manager;
986	    RecoveryManager& recovery_manager;
987	
988	public:
989	    PageManager(BufferManager& buffer_manager,
990	                PageTableManager& page_table_manager,
991	                RecoveryManager& recovery_manager)
992	        : buffer_manager(buffer_manager),
993	          page_table_manager(page_table_manager),
994	          recovery_manager(recovery_manager) {}
995	
996	    void resetPageTable() {
997	        recovery_manager.resetPageTable();
998	    }
999	
1000	    SlottedPage& readPage(TableId table_id,
1001	                          const std::string& table_name,
1002	                          PageID logical_page_id) {
1003	        return checkedPage(
1004	            table_id,
1005	            table_name,
1006	            page_table_manager.resolve(logical_page_id)
1007	        );
1008	    }
1009	
1010	    SlottedPage& writePage(TableId table_id,
1011	                           const std::string& table_name,
1012	                           PageID logical_page_id) {
1013	        return checkedPage(
1014	            table_id,
1015	            table_name,
1016	            recovery_manager.pageForWrite(logical_page_id)
1017	        );
1018	    }
```

*   A **logical page ID** is a stable, abstract identifier. From the perspective of the `TableHeap` or an index, logical page `123` will always be logical page `123`. It's the "what."
*   A **physical page ID** represents a specific, concrete location on disk. It's the "where."

The component that manages the mapping from "what" to "where" is the **page table**. It is the central data structure that makes shadow paging possible. By controlling this mapping, the recovery manager gains the freedom to move pages around on disk, creating new "shadow" copies without disrupting the rest of the engine. When a transaction modifies a page, the recovery manager can write the new version to a completely new physical location and, upon commit, atomically update the page table to point to this new version. The rest of the system, which only ever speaks in terms of logical page IDs, is automatically directed to the new data.

### Separating What from Where

The core responsibility of a page table is to answer one question: "Given a logical page ID, where can I find its data on disk?" This translation service decouples the logical structure of the database from its physical layout.

Imagine a simple `students` table that occupies three pages on disk. Logically, we refer to them as pages 1, 2, and 3. Initially, their physical locations might correspond directly.

| Logical Page ID | Physical Page ID |
|-----------------|------------------|
| 1               | 1                |
| 2               | 2                |
| 3               | 3                |

Now, a transaction begins and needs to update a record on logical page 3. In a shadow paging system, we don't modify physical page 3 in place. Instead, the system allocates a fresh physical page—say, page 5—copies the contents of the old page 3 into it, and then performs the modification on this new copy.

While the transaction is running, the page table remains unchanged. Other transactions reading logical page 3 will still be directed to the original data at physical page 3. When the modifying transaction is ready to commit, it makes a single, crucial change to the page table.

| Logical Page ID | Physical Page ID |
|-----------------|------------------|
| 1               | 1                |
| 2               | 2                |
| 3               | **5**            |

The mapping for logical page 3 is now updated to point to physical page 5. From this moment on, any request for logical page 3 will be resolved to the new physical location. The old version at physical page 3 is now the "shadow," an untouched snapshot of the database from before the transaction. This indirection is the pivot point for the entire recovery algorithm.

### BuzzDB's PageTableManager

In BuzzDB, the page table is managed by the `PageTableManager` class. It provides the essential operations for resolving logical IDs, remapping them to new physical locations, and allocating new logical IDs when tables grow.

At its heart, BuzzDB's implementation is straightforward and efficient for in-memory operations. The `PageTableManager` holds the current set of mappings in a `std::map`, which it refers to as the [`active_mapping` (lines 571-574)](#ch17-pagetablemanager-571-624).

This `active_mapping` is the live "card catalog" for the database. Let's examine the key methods that interact with it.

#### Reading a Page: The `resolve` Method

When any part of the database engine needs to read a page, it knows the logical ID but needs the physical ID to pass to the buffer manager. The [`resolve` (lines 583-590)](#ch17-pagetablemanager-571-624) method provides this translation.

The logic is simple: it performs a lookup in the `active_mapping`. If the logical page ID exists as a key, the method returns the corresponding value—the physical page ID. If the key is not found, it indicates a serious internal error—an attempt to access a page that doesn't logically exist—and the system throws an exception. This is the primary pathway for all read operations.

#### Updating a Page: The `remap` Method

The [`remap` (lines 603-610)](#ch17-pagetablemanager-571-624) method is the counterpart to `resolve`. It is the mechanism used to update the page table after a shadow copy has been created and modified.

This method takes a logical page ID and a *new* physical page ID. It finds the existing entry for the logical page and updates its value to the new physical location. This is the action that effectively "swings" the pointer from the old version of the page to the new one.

Let's trace the state of the `active_mapping` during an update to logical page 3.

1.  **Initial State:**
    `active_mapping` contains `{1:1, 2:2, 3:3, 4:4}`.

2.  **Transaction Begins:** A transaction requests to write to logical page 3. The recovery manager allocates a new physical page, say 5, and copies the data from physical page 3 to physical page 5. The modifications are applied to the buffered copy of page 5.

3.  **Transaction Commits:** As part of the commit process, the system calls `remap(3, 5)`.

4.  **Final State:**
    The `remap` method finds the key `3` in the map and updates its associated value. The `active_mapping` now contains `{1:1, 2:2, 3:5, 4:4}`.

Any subsequent call to `resolve(3)` will now return `5`. The change is live.

#### Allocating New Pages

When a table grows and needs a completely new page (not just a new version of an existing one), the `allocateLogicalPage` method is used. It increments a counter, `next_logical_page_id`, to generate a fresh logical ID and immediately creates a mapping for it to a supplied physical page ID. This ensures that every page in the database has a logical identifier that higher-level components can use.

### Connecting the Layers with PageManager

The `TableHeap` and other data structure implementations don't interact with the `PageTableManager` directly. Instead, they go through an intermediary called the `PageManager`. This class acts as a coordinator, shielding the upper layers of the database from the details of page translation and recovery.

The [`PageManager` (lines 982-986)](#ch17-pagemanager-982-1018) holds references to the key low-level storage components.

By routing all page requests through this single point, BuzzDB maintains a clean separation of concerns. Let's compare how the `PageManager` handles read and write requests, as the difference is fundamental to understanding the shadow paging workflow.

#### The Read Path

When a component like `TableHeap` needs to read a page, it calls [`PageManager::readPage` (lines 1000-1006)](#ch17-pagemanager-982-1018), providing the logical ID of the page it wants.

The implementation is a direct application of the concepts we've discussed.
1.  The `PageManager` receives the `logical_page_id`.
2.  It immediately calls `page_table_manager.resolve(logical_page_id)` to translate the logical ID into its current physical ID.
3.  It then passes this *physical ID* to the buffer manager (via the `checkedPage` helper) to fetch the page from disk into memory.

The `TableHeap` is completely oblivious to this translation. It asks for logical page `X` and gets back the data for logical page `X`, unaware that it might have come from physical page `Y` or `Z`.

#### The Write Path

The write path is where the "shadowing" process begins. When `TableHeap` needs to modify a page, it calls `PageManager::writePage`. One might expect this method to also call `resolve`, fetch the page, and allow it to be modified. But its implementation reveals a crucial difference ([lines 1010-1016](#ch17-pagemanager-982-1018)).

Instead of calling `page_table_manager.resolve`, this method calls `recovery_manager.pageForWrite`. This is the hook that initiates the creation of a shadow page. The `pageForWrite` method is responsible for:
1.  Allocating a new, unused physical page on disk.
2.  Reading the contents of the *current* version of the logical page into this new physical page.
3.  Returning the physical ID of this *new copy*.

The `PageManager` then passes the ID of this new copy to the buffer manager. The caller gets a reference to a page that is safe to modify, because it's a copy, not the original. The original data remains untouched on disk, preserving the previous state of the database.

The following table summarizes the critical difference in the `PageManager`'s logic.

| Operation | `PageManager` Action                               | Key Method Call                               | Result for Caller                                                              |
|-----------|----------------------------------------------------|-----------------------------------------------|--------------------------------------------------------------------------------|
| **Read**  | Find the current physical location of a page.      | `page_table_manager.resolve(logical_id)`      | A reference to the page at its *current* physical location.                    |
| **Write** | Prepare a new physical location for a page update. | `recovery_manager.pageForWrite(logical_id)` | A reference to a *copy* of the page at a *new* physical location, ready for modification. |

This elegant design ensures that the logic for creating shadows is centralized within the `RecoveryManager`, while the `PageManager` acts as a simple but essential dispatcher.

We have now established the page table as the central mechanism for indirection. It allows the rest of the database to operate on stable logical identifiers while giving the recovery manager the power to substitute new physical versions of pages for old ones. The `PageManager` orchestrates this by directing read requests to the current page version and write requests to a freshly prepared shadow copy. But how exactly does `pageForWrite` work, and how does the `remap` operation eventually get called to make a transaction's changes permanent? We will explore the mechanics of the `RecoveryManager` and the transaction commit process in the next section.

---

#### Check Your Understanding

1.  **Separation of Concerns:** Why is it beneficial for higher-level components like `TableHeap` or a B-tree implementation to be completely unaware of physical page locations? Describe one specific type of operation at the storage layer that is made simpler by this design.
2.  **Tracing an Update:** A transaction needs to update logical page `20`, which is currently mapped to physical page `55`. The `RecoveryManager` allocates a new physical page, `80`, for the update.
    a. Which `PageManager` method is called to initiate this update?
    b. Which `RecoveryManager` method does it invoke?
    c. After the page is modified, what `PageTableManager` method must be called to make the change visible to future transactions, and what are its arguments?
3.  **Design Trade-offs:** BuzzDB's `PageTableManager` uses an in-memory `std::map`. What are the performance advantages and disadvantages of this choice compared to, for example, storing the page table itself in a B-tree on disk?

## The Shadow Paging Algorithm in Action

A transaction's primary promise is isolation: its work-in-progress must remain invisible to all other concurrent operations until it successfully commits. If a transaction is updating a customer's address, no other query should see the new street name until the new city, state, and zip code are also in place. This "all-or-nothing" behavior, known as atomicity, is the other side of the same coin. If the transaction fails midway through—perhaps due to a system crash or a logical error—the database must guarantee that none of its partial changes have permanently altered the database state.

How can a database system possibly uphold these guarantees? It cannot simply lock the entire database file, perform its updates in place, and then unlock it. That would serialize all activity, destroying concurrency. Instead, the system needs a mechanism to let a transaction work in a private, temporary sandbox. The transaction can make all the changes it wants inside this sandbox, and only when it is completely finished does it "publish" its results to the rest of the world in a single, atomic step. If it aborts, it can simply discard the sandbox, leaving the original, untouched database state intact.

In BuzzDB, this sandbox is not a full copy of the database, which would be prohibitively expensive. Instead, it is built on the fly using a clever technique called copy-on-write. A transaction never modifies a committed page directly. The very first time it needs to change a page, it first creates a private copy—a "shadow" of the original—and applies its changes to that copy. This section will walk through the mechanics of this process, from the moment a transaction begins to the point where it has a hybrid view of the database: a mix of original, committed pages and its own private, modified shadow pages.

Source excerpts:

#### `RecoveryManager` in `53-buzzdb.cpp:702-716` <a id="ch17-recoverymanager-702-716"></a>

The state variables of the RecoveryManager, including the active page table index, the committed mapping, the map of shadow pages, and the free page list. This establishes the key in-memory structures.

```cpp {707-709}
702	class RecoveryManager {
703	private:
704	    BufferManager& buffer_manager;
705	    PageTableManager& page_table_manager;
706	    bool txn_active = false;
707	    int active_table = 0;
708	    PageTable committed_mapping;
709	    std::map<PageID, PageID> shadow_pages;
710	    std::vector<PageID> free_pages;
711	
712	public:
713	    RecoveryManager(BufferManager& buffer_manager,
714	                    PageTableManager& page_table_manager)
715	        : buffer_manager(buffer_manager),
716	          page_table_manager(page_table_manager) {}
```

#### `RecoveryManager::pageForWrite` in `53-buzzdb.cpp:821-838` <a id="ch17-recoverymanager-pageforwrite-821-838"></a>

The central copy-on-write logic. This method intercepts write requests, checks if a shadow page already exists, and triggers the creation of a new one if necessary.

```cpp {826-828,837}
821	    PageID pageForWrite(PageID logical_page_id) {
822	        if (!txn_active) {
823	            return page_table_manager.resolve(logical_page_id);
824	        }
825	
826	        auto shadow = shadow_pages.find(logical_page_id);
827	        if (shadow != shadow_pages.end()) {
828	            return shadow->second;
829	        }
830	
831	        if (committed_mapping.find(logical_page_id) == committed_mapping.end()) {
832	            throw std::runtime_error(
833	                "Unknown logical page: " + std::to_string(logical_page_id)
834	            );
835	        }
836	
837	        return createShadowPage(logical_page_id);
838	    }
```

#### `RecoveryManager::createShadowPage` in `53-buzzdb.cpp:964-979` <a id="ch17-recoverymanager-createshadowpage-964-979"></a>

The concrete implementation of creating a shadow page: allocating a new physical page, copying the original data, and remapping the logical page ID in the transaction's page table.

```cpp {969-970,972}
964	    PageID createShadowPage(PageID logical_page_id) {
965	        PageID source_page_id = committed_mapping[logical_page_id];
966	        auto& source_page = buffer_manager.getPage(source_page_id);
967	        PageID shadow_page_id = allocatePhysicalPage(source_page->getTableId());
968	        auto& shadow_page = buffer_manager.getPage(shadow_page_id);
969	        std::memcpy(shadow_page->page_data.get(), source_page->page_data.get(), PAGE_SIZE);
970	        buffer_manager.flushPage(shadow_page_id);
971	        shadow_pages[logical_page_id] = shadow_page_id;
972	        page_table_manager.remap(logical_page_id, shadow_page_id);
973	
974	        std::cout << "Shadowing logical page " << logical_page_id
975	                  << " from physical page " << source_page_id
976	                  << " to physical page " << shadow_page_id
977	                  << " in the transaction page table." << std::endl;
978	        return shadow_page_id;
979	    }
```

### Beginning a Transaction: A Consistent Snapshot

Before a transaction can perform any work, it needs a stable and consistent view of the database. This view serves two critical purposes. First, it is the transaction's baseline reality; all of its reads will be consistent with the state of the database at the moment the transaction began. Second, it is the transaction's safety net; if the transaction aborts, this baseline is the state to which the system must return.

In BuzzDB, the `RecoveryManager` is responsible for managing this transactional lifecycle. When a transaction begins, the `RecoveryManager` takes a conceptual "photograph" of the current, active page table. This photograph is stored in a private member variable called [`committed_mapping` (lines 702-709)](#ch17-recoverymanager-702-716).

Let's examine the key state here. The `txn_active` flag is a simple boolean that tracks whether a transaction is in progress. The `committed_mapping` is a `PageTable`, which is an in-memory map of logical page IDs to their corresponding physical page IDs on disk. When a transaction starts, this map is populated with a complete copy of the page table that represents the last successfully committed state of the database. This map is now private to the transaction and will not be modified during the transaction's lifetime. It is a read-only reference.

The third piece of state, `shadow_pages`, is a map that will track the new shadow pages created by this transaction. It starts empty. For every page the transaction modifies, this map will record the mapping from the original logical page ID to the newly allocated physical page ID of its shadow copy.

Consider a simplified database state where the active page table looks like this:

| Logical Page ID | Physical Page ID |
| :-------------- | :--------------- |
| 1 (Header)      | 1                |
| 10 (Data)       | 10               |
| 11 (Data)       | 11               |
| 25 (Index)      | 25               |

When a new transaction begins, the `RecoveryManager` initializes its state:
-   `txn_active` is set to `true`.
-   `committed_mapping` becomes a copy of the table above.
-   `shadow_pages` is initialized as an empty map: `{}`.

From this point forward, the transaction has its own consistent view of the world, anchored by `committed_mapping`. It can read any page without interfering with other operations. The real magic begins when it first attempts to write.

### The First Write: Creating a Shadow

Imagine a higher-level component of the database, such as the `TableHeap` manager, needs to insert a new record. It determines that the record belongs on logical page 10. To perform this insertion, it must first get a mutable reference to that page's data. It cannot simply read physical page 10 and start changing bytes, as that would violate isolation and atomicity. Instead, it requests write access to the page through the `PageManager`, which in turn delegates this critical task to the `RecoveryManager`. The call chain initiates the copy-on-write process.

The central method for this process is `RecoveryManager::pageForWrite`. This function acts as a gatekeeper for all write operations. Its job is to intercept a request to write to a logical page and return the physical page ID where the write should actually occur.

Let's trace the execution for the first write to logical page 10 within our new transaction.

1.  **The Request:** The `TableHeap` needs to modify logical page 10. It calls a method like `PageManager::writePage(10)`.
2.  **Delegation:** The `PageManager` knows a transaction is active and immediately passes the request to the recovery system by calling `RecoveryManager::pageForWrite(10)`.
3.  **Entering `pageForWrite`:** The `RecoveryManager` executes its [`pageForWrite` (lines 821-837)](#ch17-recoverymanager-pageforwrite-821-838) method.

4.  **Inside `pageForWrite`:**
    -   The first check, `if (!txn_active)`, is false, so execution continues.
    -   Next, it checks the `shadow_pages` map for the key `10`. Since this is the first write of the transaction, the map is empty. The `find` operation fails to locate the key.
    -   The `if (shadow != shadow_pages.end())` block is skipped.
    -   A sanity check confirms that logical page `10` actually exists in the `committed_mapping`. It does, so no error is thrown.
    -   Having confirmed that a shadow page does not yet exist for logical page 10, the method concludes it must create one. It calls `createShadowPage(10)`.

This call triggers the core "copy" step of the copy-on-write algorithm. The `createShadowPage` method is responsible for allocating a new physical page, copying the original data into it, and updating the system's state to reflect this new reality ([lines 964-978](#ch17-recoverymanager-createshadowpage-964-979)).

5.  **Inside `createShadowPage(10)`:**
    -   `PageID source_page_id = committed_mapping[logical_page_id];`
        The first step is to identify the original physical page. It consults the transaction's private, immutable `committed_mapping`. For logical page `10`, this resolves to physical page `10`. `source_page_id` is now `10`.
    -   `auto& source_page = buffer_manager.getPage(source_page_id);`
        It asks the `BufferManager` to fetch the contents of physical page `10` into memory.
    -   `PageID shadow_page_id = allocatePhysicalPage(...)`
        The `RecoveryManager` requests a fresh, unused physical page from its free list. Let's assume the next available page is `150`. `shadow_page_id` is now `150`.
    -   `auto& shadow_page = buffer_manager.getPage(shadow_page_id);`
        It gets a buffer frame for the new physical page `150`. At this moment, this frame contains garbage data.
    -   `std::memcpy(...)`
        This is the physical act of copying. The entire `PAGE_SIZE` bytes of data from the source page (`10`) are copied into the buffer frame for the new shadow page (`150`). Now, physical page `150` is an exact replica of page `10` as it existed when the transaction began.
    -   `shadow_pages[logical_page_id] = shadow_page_id;`
        The `RecoveryManager` records its action. It updates its private `shadow_pages` map to include the new mapping: `{10 -> 150}`. This log is crucial for tracking the transaction's own changes.
    -   `page_table_manager.remap(logical_page_id, shadow_page_id);`
        This is the most critical step for making the change "live" for the current transaction. The `RecoveryManager` instructs the `PageTableManager` to update the *active, system-wide page table*. The mapping for logical page `10` is changed from `10 -> 10` to `10 -> 150`. From this instant forward, any component in the system asking for logical page `10` will be directed to the new physical page `150`. The original physical page `10` is now effectively invisible to this transaction and protected from its modifications.
    -   `return shadow_page_id;`
        The method returns the new physical page ID, `150`.

6.  **Returning Control:** The value `150` is returned from `createShadowPage` to `pageForWrite`, and then from `pageForWrite` back to the `PageManager`. The `PageManager` provides the `TableHeap` with a mutable buffer frame for physical page `150`. The `TableHeap` can now insert its record into this page's data, safe in the knowledge that it is working on a private copy.

After this single write operation, the state of the system from the transaction's perspective has changed significantly:

-   **`committed_mapping`:** Unchanged. It still holds `{..., 10 -> 10, ...}`. This is the lifeline for an abort.
-   **`shadow_pages`:** Now contains `{10 -> 150}`. This is the transaction's private record of the shadows it has created.
-   **Active Page Table:** Has been modified. It now contains `{..., 10 -> 150, ...}`. This directs all future I/O for logical page 10.

The original physical page 10 remains on disk, untouched, preserving the last committed state for other transactions and for potential recovery.

### Subsequent Writes: Reusing the Shadow

The copy-on-write mechanism incurs a cost: allocating a new page and copying `PAGE_SIZE` bytes of data. This cost is necessary to ensure isolation, but it would be wasteful to repeat it for every single modification to the same page within the same transaction. For instance, if a transaction needs to insert three different records that all happen to fit on logical page 10, it should only perform the copy-and-remap operation once.

BuzzDB's implementation handles this efficiently. Let's trace what happens when the `TableHeap`, later in the same transaction, needs to write to logical page 10 for a second time.

1.  **The Request:** The `TableHeap` again calls `PageManager::writePage(10)`.
2.  **Delegation:** The `PageManager` again calls `RecoveryManager::pageForWrite(10)`.
3.  **Entering [`pageForWrite` (lines 821-828)](#ch17-recoverymanager-pageforwrite-821-838):** The code path is now different.

4.  **Inside `pageForWrite`:**
    -   The method first consults the `shadow_pages` map, searching for the key `10`.
    -   This time, the `find` operation succeeds! The map contains the entry `{10 -> 150}` from the first write.
    -   The condition `if (shadow != shadow_pages.end())` is now true.
    -   The code immediately executes `return shadow->second;`, which returns the value associated with the key `10`: the physical page ID `150`.

The call to `createShadowPage` is completely bypassed. The `RecoveryManager` efficiently recognizes that a private copy for this logical page already exists and simply returns its address. The `TableHeap` receives a pointer to the same shadow page it worked on before (physical page 150) and can apply its second modification. This ensures that the copy-on-write overhead is paid only once per logical page, per transaction, no matter how many times that page is modified.

### The Transaction's View: A Hybrid Reality

As a transaction executes, it operates on a hybrid view of the database. It does not have a complete, isolated copy of all data. Rather, its view is a dynamic composite of the original, committed pages and its own, private shadow pages.

This hybrid view is managed by the active page table.
-   **For any page the transaction has modified** (like logical page 10), the active page table has been remapped to point to a shadow page (physical page 150). Any subsequent read or write request for logical page 10 within this transaction will be seamlessly directed to physical page 150.
-   **For any page the transaction has *not* modified** (like logical page 11), the active page table still holds the original mapping (`11 -> 11`). If the transaction requests to read logical page 11, it will be given the data from the original, committed physical page 11.

The following table illustrates this hybrid state after our transaction has modified logical page 10 but has not yet touched logical page 11.

| Logical Page ID | Transaction Action | Resulting Physical Page Access | Active Page Table Mapping |
| :-------------- | :----------------- | :----------------------------- | :------------------------ |
| 10              | Read or Write      | Accesses shadow page `150`     | `10 -> 150`               |
| 11              | Read               | Accesses original page `11`    | `11 -> 11`                |
| 11              | Write (First Time) | Creates new shadow (e.g., `151`), copies data from `11` to `151`, then accesses `151` | `11 -> 151` |

This architecture elegantly provides transaction isolation. Another transaction running concurrently will be operating with its own `RecoveryManager` instance. Its `committed_mapping` will still point logical page 10 to physical page 10. When it requests to read that page, the system will serve it the original, unmodified version, completely unaware of the existence of physical page 150 created by our first transaction. The uncommitted work is perfectly hidden.

The `committed_mapping` remains the transaction's immutable source of truth. It's what allows `createShadowPage` to always copy from the correct, pre-transaction version of a page. The `shadow_pages` map is the transaction's personal journal of its modifications. And the active page table is the dynamic, living directory that routes all data access, creating the illusion for the transaction that it is working on its own private version of the database. This careful orchestration of state allows for concurrent operations while rigorously upholding the promises of atomicity and isolation.

> #### Check Your Understanding
>
> 1.  A transaction executes the following sequence of operations:
>     1.  Writes to logical page 50.
>     2.  Writes to logical page 75.
>     3.  Writes to logical page 50 again.
>     4.  Reads from logical page 80.
>
>     How many times is the `createShadowPage` method called? Explain the state of the `shadow_pages` map after the third step.
>
> 2.  In `createShadowPage`, the implementation gets the original page's content using `committed_mapping[logical_page_id]`. Why is it critical to use `committed_mapping` here instead of just looking up the logical page in the active page table managed by the `PageTableManager`? Consider a scenario where a transaction first shadows page A, and page A contains a pointer to logical page B. Later, the transaction shadows page B.

## Achieving Atomicity: Commit, Abort, and Recovery

A transaction's journey from a series of tentative, in-memory modifications to a permanent, durable part of the database state culminates in a single moment: the commit. This is the point of no return. Before the commit, the transaction is a private draft, a "what-if" scenario isolated from the rest of the world. After the commit, its changes are official, permanent, and visible to all subsequent operations. The database system makes a profound promise here: the commit operation itself is *atomic*. It either succeeds completely, making all of a transaction's changes durable, or it fails completely, leaving the database exactly as it was before the transaction began. There is no middle ground.

This "all-or-nothing" guarantee is the essence of atomicity. If a transaction transfers funds by debiting one account and crediting another, a system crash halfway through cannot leave the money deducted from the first account but missing from the second. The entire transfer must either complete or vanish as if it never happened. For a system using shadow paging, this presents a fascinating challenge. A transaction's work is represented by a new, modified page table that points to a mix of original pages and newly created shadow pages. To commit, the system must somehow make this new page table the official, authoritative map of the database.

How can this be done atomically? The most direct approach one might imagine is to have a single, canonical page table file on disk. When a transaction commits, the database could simply overwrite this file with the new, in-memory page table. But this seemingly simple strategy hides a fatal flaw. Writing a file, especially one that could be many megabytes in size, is not an atomic operation. It involves a sequence of writes to disk blocks. A power failure or system crash that occurs midway through this process would leave the page table file in a corrupted, half-written state—a nonsensical mix of old and new pointers. The database would be incoherent, likely beyond repair, with its fundamental structure destroyed. The promise of atomicity would be broken in the most catastrophic way possible.

Source excerpts:

#### `RecoveryManager::commit` in `53-buzzdb.cpp:789-810` <a id="ch17-recoverymanager-commit-789-810"></a>

The commit path writes the inactive page table before changing the root. Watch which file the next startup will read, and what we have to assume about that last write.

```cpp {795-800}
789	    void commit() {
790	        if (!txn_active) {
791	            throw std::runtime_error("COMMIT without BEGIN.");
792	        }
793	
794	        int new_active_table = inactiveTable();
795	        PageTableManager::writePageTable(
796	            pageTableFilename(new_active_table),
797	            page_table_manager.active()
798	        );
799	        writeRoot(new_active_table);
800	        active_table = new_active_table;
801	        std::cout << "Persisted transaction page table to "
802	                  << pageTableFilename(active_table)
803	                  << " and installed root "
804	                  << page_table_root_filename << "." << std::endl;
805	
806	        committed_mapping.clear();
807	        shadow_pages.clear();
808	        txn_active = false;
809	        collectGarbage("commit");
810	    }
```

#### `RecoveryManager::abort` in `53-buzzdb.cpp:812-819` <a id="ch17-recoverymanager-abort-812-819"></a>

The `abort` method, which demonstrates the simplicity of rolling back a transaction by just discarding the shadow page table. This will be paired with discussion of the equally simple `recover` method.

```cpp {816-818}
812	    void abort() {
813	        if (!txn_active) {
814	            throw std::runtime_error("ABORT without BEGIN.");
815	        }
816	        page_table_manager.install(std::move(committed_mapping));
817	        shadow_pages.clear();
818	        txn_active = false;
819	    }
```

See [`main` (lines 2680-2711)](#ch17-main-2680-2711).

Instead of trying to change thousands of pointers in one indivisible step, let's put all the new pointers in a second file. Now we have a much smaller problem: how do we switch from one file to the other without getting caught halfway?

### The Ping-Pong Commit

Instead of relying on a single, vulnerable page table file, BuzzDB maintains two of them on disk: `buzzdb.pagetable0` and `buzzdb.pagetable1`. At any given moment, one of these files represents the last successfully committed state of the database; we'll call this the *active* page table. The other is considered *inactive*, serving as a clean slate for the next transaction to commit its work.

But how does the database know which one is active, especially when it starts up after a shutdown or a crash? This is the role of a third, much smaller file: `buzzdb.root`. This file acts as the master pointer for the entire database. It contains nothing more than a single integer: `0` or `1`. If `buzzdb.root` contains `0`, then `buzzdb.pagetable0` is the active page table. If it contains `1`, then `buzzdb.pagetable1` is the active one.

The nice thing about this "ping-pong" arrangement is that we can take our time writing the inactive table. While `buzzdb.root` says `0`, nobody needs to consult table 1. The trick is to make sure that by the time the root can say `1`, every page reachable through table 1 is safe, and that a restart will see either `0` or `1`. A small integer certainly makes the problem smaller. It doesn't make it disappear.

Let's trace the lifecycle of a commit in BuzzDB's `RecoveryManager` (see [`commit`, lines 789-800](#ch17-recoverymanager-commit-789-810)).

Watch the order of the calls:

1.  **Identify the Target:** The call to `inactiveTable()` determines where the new page table will be written. If the current `active_table` is `0`, the new target is `1`, and vice-versa.
2.  **Write the New Page Table:** `writePageTable` writes the mapping, including the new shadow pages, to the inactive file. The old root still selects the old table.
3.  **Switch the Root:** `writeRoot(new_active_table)` opens `buzzdb.root` with `std::ios::trunc`, writes the new index and a newline, and flushes the output stream.
4.  **Update In-Memory State:** `active_table = new_active_table` brings the running system up to date with its choice.

Here's the sequence in v053. Suppose we start with table 0.

```
Time ->
--------------------------------------------------------------------------------
State:  DB is consistent. buzzdb.root contains '0'. pagetable0 is active.

Step 1: A transaction modifies data, creating shadow pages. The in-memory
        page table is updated to point to these new pages.

Step 2: The transaction issues a COMMIT command.

Step 3: BuzzDB writes the modified in-memory page table to the inactive
        file, buzzdb.pagetable1. This may take some time.

Step 4: writeRoot opens buzzdb.root, truncating the old file.
        It writes '1' and flushes the C++ stream.

Step 5: The running database sets active_table to 1.
--------------------------------------------------------------------------------
```

Pause the story just after that file was truncated. Which page table does an empty file name? Neither. That's the awkward interval a crash-safe publication protocol has to eliminate.

A stream flush hands buffered data to the operating system. It isn't an `fsync()`, and forcing a file after rewriting it wouldn't make the rewrite indivisible, either. A power-loss-safe design must first make the new pages and mapping durable, then publish the selector atomically and durably before acknowledging commit. The crash simulation lets us explore what happens on either side of the switch. It doesn't test a power failure in the middle of it.

### Abort and Recovery: The Payoff

The true elegance of the shadow paging commit protocol is not just in how it handles success, but in how effortlessly it handles failure. Both aborting a transaction and recovering from a system-wide crash become remarkably simple, requiring no complex log processing or data restoration.

#### Transaction Abort

Consider what happens when a user explicitly issues an `ABORT` or `ROLLBACK` command, or when the system aborts a transaction due to an error like a deadlock or a constraint violation. In a traditional database system using write-ahead logging, this would trigger an UNDO phase, where the system would have to read log records and meticulously reverse every change the transaction made to the data pages on disk.

In BuzzDB, the process is trivial. Let's examine the [`RecoveryManager::abort` (lines 812-818)](#ch17-recoverymanager-abort-812-819) method.

The logic is stunningly simple. The `committed_mapping` variable holds a copy of the page table as it existed *before* the transaction began. To abort, the system simply reinstalls this pristine copy as the active in-memory page table with `page_table_manager.install()`. All the pointers to the newly created shadow pages are instantly gone. The `shadow_pages` list is cleared, and the transaction is marked as inactive.

Notice what is conspicuously absent: there is no disk I/O whatsoever. The on-disk state, governed by the last committed page table (`pagetable0` or `pagetable1`), was never modified by this uncommitted transaction. Aborting is a purely in-memory operation that consists of throwing away the transaction's draft changes. The shadow pages it created are now orphaned; they are no longer reachable from any page table and will be cleaned up later by the garbage collector.

#### Crash Recovery

The same principle applies to the much more dramatic event of a system crash. When the database restarts, its `RecoveryManager` must determine the last consistent state of the database and resume operations from there. In a log-based system, this involves a complex recovery protocol: analyzing the log to see which transactions were committed and which were in-progress at the time of the crash, redoing the changes of committed transactions (REDO phase), and undoing the changes of uncommitted ones (UNDO phase).

Given an intact root and the pages it names, BuzzDB can choose the committed mapping in two steps:

1.  Read the single integer from the `buzzdb.root` file.
2.  Load the corresponding page table file (`buzzdb.pagetable0` or `buzzdb.pagetable1`) into memory.

If the root still says `0`, it doesn't matter how far we got writing table 1. Even a perfectly good table 1 is just an unclaimed draft. Its shadow pages can be reclaimed later. If the root says `1` and the new pages are durable, we get the new state instead.

The [`main` (lines 2684-2708)](#ch17-main-2680-2711) function gives us a particularly revealing stopping point: partway through a transaction, before it even tries to switch the root.

Let's trace the execution:
1.  The first transaction begins, updates a flight's destination to 'LAX', and successfully commits. The commit protocol completes, writing a new page table and updating the root pointer. The database state now durably includes this change.
2.  The second transaction begins.
3.  It executes `UPDATE seats SET status = held...`.
4.  It then executes `UPDATE seats SET customer = garcia...`. At this point, the program has executed 6 statements (`BEGIN`, `UPDATE`, `COMMIT`, `BEGIN`, `UPDATE`, `UPDATE`), and the crash simulation is triggered. An exception is thrown, and the program's execution flow jumps to the `catch` block, mimicking a sudden system failure.
5.  Crucially, the `COMMIT` for the second transaction is never reached.
6.  The program then prints "Restart after crash" and creates a new `BuzzDB` instance. This new instance's `RecoveryManager` performs its simple recovery procedure: read `buzzdb.root` and load the indicated page table. The root pointer still points to the page table created by the *first* transaction's commit.
7.  The `SELECT` statements are executed against this recovered database.

The output will show that the flight destination is 'LAX', confirming that the first transaction's work survived. However, it will also show that the seat status and customer have *not* been updated to 'held' or 'garcia', and the new `holds` record does not exist. The database is in a state that is perfectly consistent as of the last successful commit. The partial work of the second transaction has vanished, just as the principle of atomicity demands.

We've recovered the old state without undoing a single seat update. That's the attraction of shadow paging. We pay for it by keeping the old pages around and by putting a great deal of responsibility on that one little selector.

> #### Check Your Understanding
>
> 1.  **Crash Scenarios:** Suppose table 1 and all of its pages are safely on disk, but `writeRoot` hasn't started. Which table will we read? What could we find if we stopped immediately after truncating the root file instead? Would forcing the new root after the write close that gap?
> 2.  **Performance:** The `writePageTable` call writes the entire page table to disk on every commit, even if only one page was modified. For a database with a very large number of pages (and thus a large page table), what would be the primary performance bottleneck of this commit protocol?
> 3.  **Garbage Collection:** When a commit succeeds, the pages that were part of the *previous* database state (and are not part of the new state) become "garbage." Why is it safe for BuzzDB's `collectGarbage` function to run *after* the root pointer has been updated and the commit is considered complete?

## The Hidden Costs of Simplicity

In the world of database systems, as in all engineering, there are no perfect solutions, only trade-offs. The shadow paging mechanism we've just explored is a masterclass in this principle. It offers a beautifully simple model for atomicity and durability. A transaction's commit is a single, atomic pointer swap. Recovery from a crash is almost trivial: find the last valid root pointer, and the database is instantly restored to a consistent state. Aborting a transaction is equally clean: simply discard the "shadow" copies of pages and the original versions remain untouched.

This conceptual elegance is deeply appealing. It feels correct, safe, and easy to reason about. If a system's primary goal were ease of implementation and foolproof recovery, shadow paging would be a clear winner. However, databases are not judged on elegance alone; they are judged on performance. How quickly can they read data? How fast can they write it? How many transactions can they process per second? When we begin to ask these questions, the beautiful simplicity of shadow paging reveals its dark side.

The very mechanism that makes recovery so easy—never overwriting a live page—imposes a cascade of performance penalties that are often unacceptable in high-throughput systems. This "copy-on-write" strategy, applied at the page level, creates two major, interconnected problems. First, it systematically destroys the physical organization of data on disk, turning fast, sequential reads into slow, random seeks. Second, it leaves behind a trail of old, inaccessible page versions that must be laboriously cleaned up, a process that adds significant overhead to the commit itself. Let's dissect these hidden costs and see how they motivate the need for a different approach.

Source excerpts:

#### `RecoveryManager::collectGarbage` in `53-buzzdb.cpp:895-933` <a id="ch17-recoverymanager-collectgarbage-895-933"></a>

The garbage collection mechanism that reclaims disk space from obsolete pages after a commit or recovery, a critical but often overlooked part of shadow paging.

```cpp {897-898,919,922-923}
895	    void collectGarbage(const std::string& reason) {
896	        std::set<PageID> live_pages{CATALOG_PAGE_ID};
897	        for (const auto& entry : page_table_manager.active()) {
898	            live_pages.insert(entry.second);
899	        }
900	
901	        std::set<PageID> free_set;
902	        std::vector<PageID> cleaned_free_pages;
903	        for (PageID page_id : free_pages) {
904	            if (page_id != CATALOG_PAGE_ID &&
905	                page_id < buffer_manager.getNumPages() &&
906	                live_pages.find(page_id) == live_pages.end() &&
907	                free_set.insert(page_id).second) {
908	                cleaned_free_pages.push_back(page_id);
909	            }
910	        }
911	
912	        size_t reclaimed = 0;
913	        for (size_t page_id = 1; page_id < buffer_manager.getNumPages(); page_id++) {
914	            if (page_id >= INVALID_PAGE_ID) {
915	                break;
916	            }
917	
918	            auto physical_page_id = static_cast<PageID>(page_id);
919	            if (live_pages.find(physical_page_id) != live_pages.end()) {
920	                continue;
921	            }
922	            if (free_set.insert(physical_page_id).second) {
923	                cleaned_free_pages.push_back(physical_page_id);
924	                reclaimed++;
925	            }
926	        }
927	
928	        free_pages = std::move(cleaned_free_pages);
929	        persistFreePages();
930	        std::cout << "GC after " << reason << ": reclaimed " << reclaimed
931	                  << " page(s); free list has " << free_pages.size()
932	                  << " page(s)." << std::endl;
933	    }
```

### Destroying Data Locality

To understand the first major cost of shadow paging, we need to consider how data is physically stored. A modern disk, whether a spinning hard drive (HDD) or a solid-state drive (SSD), performs best when reading or writing large, contiguous blocks of data. For an HDD, this is because the mechanical cost of moving the read/write head to a new location (a "seek") is orders of magnitude slower than the act of reading the data once the head is in place. For an SSD, while there are no moving parts, reading larger, sequential blocks is still more efficient due to the internal architecture of flash memory.

Database systems are designed to exploit this property, a concept known as **data locality**. When a table is first created, the database will try to allocate its pages in a contiguous sequence on disk. For example, a `users` table might occupy logical pages 10, 11, and 12, which the file system places in physical disk blocks 100, 101, and 102. When a query asks for a full table scan (e.g., `SELECT * FROM users;`), the disk can satisfy this request with a single, efficient sequential read across those three blocks.

Shadow paging systematically undermines this careful arrangement. Imagine a simple transaction that updates a single user's record, which happens to reside on logical page 11.

`UPDATE users SET last_login = NOW() WHERE user_id = 42;`

Because shadow paging's core rule is "never overwrite live data," the database cannot simply modify the contents of physical block 101. Instead, it allocates a *new* block from a list of free space—say, block 542—and writes the updated version of page 11 there. When the transaction commits, the page table is updated to reflect this change. The logical-to-physical mapping of our `users` table is now fragmented.

Let's visualize this change:

**Table 1: Page Mappings Before and After an Update**

| Logical Page | Physical Block (Before Tx) | Physical Block (After Tx) |
| :----------- | :------------------------- | :------------------------ |
| 10           | 100                        | 100                       |
| 11           | 101                        | **542**                   |
| 12           | 102                        | 102                       |

The logical structure of the table is unchanged; its pages are still 10, 11, and 12. But its physical structure is now scattered. Consider what happens the next time a query requires a full scan of the `users` table. The disk must:

1.  Read block 100.
2.  Seek to a completely different location on the disk to read block 542.
3.  Seek back to the original area to read block 102.

What was once a single, fluid operation has become a disjointed and inefficient sequence of reads and seeks. A single, small update has permanently degraded the read performance for this table. Now, multiply this effect by thousands or millions of transactions. With every update, the database's data becomes more and more physically scrambled across the disk. Over time, the performance of any operation requiring sequential access degrades significantly. This ever-increasing fragmentation is not an unfortunate side effect; it is a direct and unavoidable consequence of the copy-on-write strategy at the heart of shadow paging.

### The Unseen Cleanup: Garbage Collection

The fragmentation problem leads directly to the second major cost. In our example, after the transaction committed, the page table was updated to point to the new version of page 11 at physical block 542. But what about the old version, still sitting at physical block 101? It is now "garbage"—an allocated piece of the disk that is no longer reachable from the current, active state of the database. No path from the root pointer leads to it.

If the system simply ignored this garbage, it would quickly run out of disk space. Every update would consume a new page without ever releasing the old one. To prevent this, the database must perform **garbage collection (GC)**: a process of identifying these orphaned pages and returning them to a free list so they can be reused for future writes.

While garbage collection is a common concept in computer science, its implementation in a shadow-paged database carries a heavy performance tax. Because the commit operation is what orphans the old pages, the GC process is tightly coupled to the commit itself. BuzzDB provides a clear example of this in its `RecoveryManager::collectGarbage` method. This function is not run by a lazy background thread; its name and logging output suggest it is called synchronously after events like a "commit" or "recovery."

Let's examine how BuzzDB's garbage collector works. Its goal is to build a new, correct `free_pages` list. It does this by first identifying all the *live* pages and then declaring everything else to be garbage.

The process begins by initializing a set of [`live_pages` (lines 895-899)](#ch17-recoverymanager-collectgarbage-895-933).

The collector starts with the `CATALOG_PAGE_ID`, which is the main entry point to the database's schema. It then iterates through the `page_table_manager.active()` map. This map holds the definitive list of logical-to-physical page mappings for the database's current state. By collecting all the physical page IDs (`entry.second`) from this map, BuzzDB builds a complete set of every page that is currently in use.

The next step is the core of the collection algorithm: a full scan to find what *isn't* live (see [`collectGarbage`, lines 913-926](#ch17-recoverymanager-collectgarbage-895-933)).

This loop iterates through every potential physical page ID in the entire database file, from page 1 up to the total number of pages. For each `page_id`, it performs a simple check: is this page in the `live_pages` set we just built?

-   If `live_pages.find(...)` succeeds (line 919), the page is live, and the loop continues to the next one.
-   If the page is *not* found in the `live_pages` set, it is garbage. The code then adds it to a new list of free pages, `cleaned_free_pages` (line 923).

The performance implications of this design are stark. At commit time, the system must perform work proportional to the *total size of the database*, not the size of the transaction. A tiny update to a single row in a multi-gigabyte database triggers a process that must:
1.  Traverse the entire active page table to build the `live_pages` set.
2.  Iterate through the metadata for every single page on disk to check if it's in the live set.

This makes the commit operation incredibly expensive. The user or application that issued the `COMMIT` statement must wait while the database performs this full scan. As the database grows, the latency of every single commit increases, creating a severe bottleneck that limits the system's overall throughput. The simplicity of the atomic pointer swap is paid for with a heavyweight, synchronous cleanup phase that stalls the entire system.

> #### Check Your Understanding
>
> **System Design Question:** BuzzDB's garbage collector runs synchronously as part of the commit and recovery process. An alternative design would be to run the GC in a separate background thread that constantly looks for and reclaims garbage pages.
>
> 1.  What are the primary advantages and disadvantages of BuzzDB's synchronous approach?
> 2.  What new challenges or complexities would a background GC thread introduce? How might you solve them?

### The Road to Write-Ahead Logging

We have now seen the full picture of the shadow paging trade-off. It purchases conceptual simplicity and trivial recovery at the cost of two severe, ongoing performance problems: progressive disk fragmentation that slows down reads, and a costly, synchronous garbage collection phase that slows down writes.

These performance issues are not incidental; they are direct consequences of the buffer management policies that shadow paging enforces. To guarantee its correctness, a shadow-paged system must adhere to a `NO-STEAL`/`FORCE` policy.

-   **`NO-STEAL`**: The buffer manager is not allowed to write a dirty page (a modified page from an uncommitted transaction) to its original location on disk. This is inherent to shadow paging—the entire point is to write the new version to a *new* location, preserving the old one for a potential abort.
-   **`FORCE`**: When a transaction commits, all of its dirty pages *must* be written (forced) to disk before the commit is acknowledged. The atomic commit in shadow paging *is* the act of durably writing the new pages and the updated root pointer. Without this guarantee, a crash could leave the database in a state where the commit is recorded but the data is lost, violating durability.

This rigid policy is the source of our troubles. The `NO-STEAL` rule (in its copy-on-write form) causes fragmentation. The `FORCE` rule, combined with the need for GC, causes high commit latency. For many years, database developers considered this an acceptable price for atomicity. But as the demand for higher transaction throughput grew, the search began for a new approach—one that could provide the same ACID guarantees without crippling performance.

That search led to the development of **Write-Ahead Logging (WAL)**, the dominant concurrency control and recovery technique used in nearly all modern high-performance relational databases. The core idea of WAL is to break free from the strict `NO-STEAL`/`FORCE` policy. It allows dirty pages to be written to their original locations and does not require forcing all pages to disk at commit time. It achieves this by first writing a description of any change to a separate, sequential log file. This log becomes the source of truth for recovery, allowing the system to reconstruct a consistent state after a crash even if the data pages themselves were not all written.

The following table summarizes the fundamental trade-offs between these two approaches, offering a preview of the concepts we will explore in the next chapters.

**Table 2: Comparison of Recovery Schemes**

| Metric                | Shadow Paging                               | Write-Ahead Logging (Preview)                 |
| :-------------------- | :------------------------------------------ | :-------------------------------------------- |
| **Recovery Simplicity** | Very High (atomic pointer swap)             | Moderate (requires replaying a log)           |
| **Abort Cost**        | Very Low (discard shadow pages)             | Moderate (requires "undoing" from the log)    |
| **Fragmentation**     | High (writes are always out-of-place)       | Low (writes are typically in-place)           |
| **Commit I/O**        | High (force all dirty pages + GC scan)      | Very Low (append a small record to the log)   |

Shadow paging gives us a wonderfully uneventful restart. Follow the durable root and we know which edition to read. We paid for that convenience on every successful commit, when we wrote the changed pages and their new mapping before publishing the root.

The booking service may commit thousands of transactions between restarts. Even a modest saving on each commit could more than pay for a longer recovery.

## Key Terms

### Two views of a page

**Logical page ID.** The stable name used by a table even if its contents move to a new physical location. The [page table manager](#ch17-pagetablemanager-571-624) resolves that name.

**Physical page ID.** The location of one actual copy. Two versions of a logical page can occupy different physical pages at the same time.

**Copy-on-write.** Making a private copy before modifying shared data. During a transaction [`pageForWrite`](#ch17-recoverymanager-pageforwrite-821-838) looks for an existing private copy before creating another.

### Making a version visible

**Shadow page.** A separate page that lets the old committed contents survive a write. In the chapter's [creation routine](#ch17-recoverymanager-createshadowpage-964-979) the newly allocated copy receives the changes.

**Root switch.** Publishing a complete mapping by changing which page table startup selects. [`commit`](#ch17-recoverymanager-commit-789-810) relies on the new data and mapping being durable first.

**Reachability.** A page is live if some root the system must preserve can lead to it. A [collector](#ch17-recoverymanager-collectgarbage-895-933) needs to know exactly which roots still count.

## Exercises

### Five edits, two copies

The committed mapping is `A:10, B:11, C:12`. A single transaction edits B, B, A, B, A. A first write to a logical page takes the next free physical page, beginning at 20. There is no eviction.

1. Trace [`pageForWrite`](#ch17-recoverymanager-pageforwrite-821-838) and give the physical destination of each edit. Draw the private and committed mappings before commit.
2. After an abort, which physical pages are no longer needed if no other roots exist? Does the answer depend on whether the private copies reached disk?

### The root is the last write

Root 0 names table 0, which maps A to 10. A transaction writes the new A to 22, then writes table 1 with `A:22`, then installs root 1. Each step becomes durable before the next begins. The root write is atomic.

1. Which copy does restart use after a crash between steps one and two? Between steps two and three? Just after step three?
2. Remove the ordering guarantee between the two final writes. Construct a disk state where even an atomic root write is insufficient.

### The reader still on yesterday's flight

An old reader holds a snapshot mapping `A:4, B:5`. The current mapping is `A:9, B:5`. The file has data pages 4, 5, 6, and 9, and no private writes or other references.

1. Which pages could a collector reuse now? Which additional page becomes available when the reader finishes?
2. Explain why a scan of just the current mapping would pass a single-user test and fail this one.

## Recommended Papers

### A recoverable address space

[Physical Integrity in a Large Segmented Database](https://doi.org/10.1145/320521.320540)

Raymond A. Lorie. *ACM Transactions on Database Systems*, 1977.

Follow the old and new copies of one modified segment through a failure. Which small piece of durable state makes the choice between them possible?

### Sharing across snapshots

[BTRFS: The Linux B-Tree Filesystem](https://doi.org/10.1145/2501620.2501623)

Ohad Rodeh, Josef Bacik, and Chris Mason. *ACM Transactions on Storage*, 2013.

Trace one changed leaf up a copy-on-write tree. Which ancestors need new addresses, and which siblings can remain shared?
