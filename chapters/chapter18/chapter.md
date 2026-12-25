# Chapter 18: Write-Ahead Logging: Log Records, LSNs, and PageLSN

Write-ahead logging lets BuzzDB commit a transaction while some of its pages are still in memory. Log sequence numbers tie the history of a change to the copy of the page on disk.

## The Limits of Shadow Paging

The ticket agent needs to know that Garcia's reservation will survive a crash. She has no particular interest in whether the seat page has made it to disk yet.

That distinction buys us time. If we put enough information to reconstruct the booking in a durable log, we can send the confirmation and write the page later. We may even be able to collect several more bookings on that page before we write it.

To see which writes we can put off, it helps to account for the ones shadow paging makes us do up front.

See [`commit` (Chapter 17, lines 789-810)](../chapter17/chapter.md#ch17-recoverymanager-commit-789-810) and [`pageForWrite` (Chapter 17, lines 821-838)](../chapter17/chapter.md#ch17-recoverymanager-pageforwrite-821-838).

### A Quick Review: Atomic Commits via Copy-on-Write

To understand the performance trade-offs, let's first revisit how BuzzDB's shadow paging implementation works. The entire process hinges on the idea of **copy-on-write (COW)**. When a transaction needs to modify a page for the first time, it can't just grab the page from the buffer pool and start changing bytes. Doing so would risk corrupting the on-disk state if a crash occurred.

Instead, the `RecoveryManager` intervenes. When the buffer manager requests a page for a write operation, it calls [`RecoveryManager::pageForWrite` (Chapter 17, lines 821-837)](../chapter17/chapter.md#ch17-recoverymanager-pageforwrite-821-838). This method is the gatekeeper for all modifications.

The logic is straightforward. If the transaction has already modified this logical page, a shadow copy must already exist, and the system simply returns a pointer to it. If this is the first time the page is being written to within this transaction, the manager calls `createShadowPage`. This function allocates a brand new physical page on disk, copies the contents of the original page into it, and records the mapping: this logical page ID is now represented by this new physical page ID for the duration of the transaction.

This process repeats for every unique page the transaction touches. A transaction that updates a thousand different customer records, each on a different page, will create a thousand new shadow pages. The original data pages remain untouched on disk, serving as a consistent snapshot of the database from before the transaction began.

At commit, [`RecoveryManager::commit` (Chapter 17, lines 789-799)](../chapter17/chapter.md#ch17-recoverymanager-commit-789-810) publishes the new mapping. `writePageTable` writes the mappings first. `writeRoot` switches the root to the new table. The design relies on that switch being atomic and on the new pages and mapping reaching stable storage before the switch becomes durable.

### The Performance Problem: I/O and Fragmentation

The copy-on-write strategy is conceptually clean, but it imposes a heavy I/O burden on the system. This cost manifests in two primary ways: high write amplification during the transaction and severe disk fragmentation over time.

First, consider the I/O cost of the commit itself. A transaction that modifies a single byte in a single 8 KB page forces the system to perform a significant amount of disk I/O. It must write the entire 8 KB shadow page to a new location on disk. But that's not all. As we saw in the `commit` method, it must also write the *entire page table* to disk. If our database contains a million pages, and each page table entry is 8 bytes, the page table is 8 MB. This means that even the smallest possible transaction—changing one byte—requires writing over 8 MB of data to disk to commit. For a system handling thousands of small transactions per second, like an e-commerce backend processing orders, this commit overhead is a catastrophic bottleneck.

Second, and more subtly, the copy-on-write approach leads to a crippling long-term problem: **data fragmentation**. When a database table is first created, its pages are often laid out contiguously on disk. For example, logical pages 1, 2, 3, and 4 of a `users` table might be stored in physical disk blocks 101, 102, 103, and 104. This is ideal for performance. A full table scan can be satisfied by a single, fast, sequential read operation that sweeps across these adjacent blocks.

Shadow paging destroys this locality. Let's trace what happens:

1.  **Initial State:** Logical pages `1..4` are physically located at `101..104`. A scan is fast.
2.  **Transaction A:** Updates a record on logical page 2. A shadow page is created at a new, free disk block, say block 567. On commit, the new page table maps logical page 2 to physical page 567. The physical layout is now `101, 567, 103, 104`.
3.  **Transaction B:** Updates a record on logical page 4. A shadow page is created at block 912. On commit, the new page table maps logical page 4 to physical page 912. The physical layout is now `101, 567, 103, 912`.

After just two small updates, our once-contiguous table is scattered across the disk. A query that needs to scan the `users` table can no longer issue a single sequential read. Instead, the disk head must seek to block 101, then jump to 567, then jump to 103, then jump to 912. These seeks, especially on spinning hard drives, are orders of magnitude slower than sequential reads. The performance of analytical queries, backups, and any other operation that reads large amounts of data degrades over time.

The following table summarizes the performance trade-off. We compare shadow paging to a hypothetical (and currently unsafe) system that simply updates data pages in their original location, or "in-place."

| Operation | Shadow Paging Cost | In-Place Update Cost (Idealized) |
| :--- | :--- | :--- |
| **Update 1 Page** | Write 1 full page to a *new* disk location. | Write 1 full page to its *original* disk location. |
| **Commit 1-Page TX** | Write 1 data page + the *entire* page table. | Minimal; only need to record that the TX is done. |
| **Scan N Pages** | Potentially N random disk reads due to fragmentation. | N sequential disk reads (if initially contiguous). |

The table makes the dilemma clear. For performance, we want the characteristics in the right-hand column. We want to avoid rewriting the page table on every commit and preserve the physical locality of our data on disk. But the in-place update strategy, as it stands, is not safe. It sacrifices the atomicity and durability guarantees that are the bedrock of a reliable database.

### The Goal: Safe and Fast In-Place Updates

This brings us to the central challenge of this chapter. Our goal is to achieve the performance benefits of in-place updates while retaining the strict correctness guarantees of shadow paging. We want to be able to overwrite a data page directly in its original location, knowing that we can recover from a system crash at any moment—even halfway through the physical write operation.

How can we possibly do this? If we overwrite a page and the power fails, the page on disk will be a garbled mix of old and new data. The original information is gone forever, and the new information was never fully written. This is a violation of both atomicity and durability. Similarly, if a transaction needs to update pages A and B, and it successfully overwrites A before the system crashes, the database is left in an inconsistent state where one part of the transaction is visible and the other is not.

To solve this puzzle, we must introduce a new mechanism. We need a way to make our in-place updates *undoable* and *redoable*. Before we overwrite a page, we need to write down instructions on how to reverse the change. And we need to write down the change itself in a separate, durable location so that if the main database file write fails, we can re-apply the change later.

This is the motivation for a **write-ahead log (WAL)**. The log is an append-only file on disk that serves as the source of truth for all database changes. By writing a description of our changes to the log *before* we attempt to modify the database pages themselves, we create a safety net. The log will give us the power to perform fast, in-place updates with the confidence that we can always restore the database to a consistent state, no matter when a failure occurs. The rest of this chapter will explore the design and implementation of this powerful and fundamental database technology.

---

#### Check Your Understanding

1.  A transaction modifies a single byte in each of 500 distinct 4 KB pages. Using BuzzDB's shadow paging implementation, roughly how much data must be written to disk to commit this transaction? Assume the database's page table is 1 MB in size.
2.  Describe a workload (i.e., a pattern of reads and writes) where the data fragmentation caused by shadow paging would be particularly damaging to performance. Describe a different workload where its effects might be less severe.
3.  Why is the `writeRoot` operation in BuzzDB's `commit` method so critical for atomicity? What would happen if a crash occurred immediately after `writePageTable` completed but before `writeRoot` began?

## The Write-Ahead Logging Protocol

In our previous implementation using shadow paging, we achieved atomicity and durability through a clever, if somewhat blunt, instrument. By never modifying data in place, we ensured that a transaction either completed fully by atomically swapping a new root pointer, or it effectively never happened, leaving the old, consistent version of the database untouched. This "never-modify-in-place" strategy is simple to reason about and provides strong safety guarantees.

However, this safety comes at a significant performance cost. Consider a transaction that updates a handful of records, each residing on a different 8 KB page. To commit this transaction, our shadow paging system had to write out a complete copy of *each* of those modified pages to new locations on disk. If the transaction modified 100 different pages, it would trigger 100 separate, potentially random, disk writes. This is inefficient. The database is doing a large amount of I/O work just to change a few bytes. Furthermore, if these pages are scattered across the database file, the disk's read/write head might have to physically move all over the platter, a slow mechanical process known as seeking. Even on modern solid-state drives (SSDs) that have no moving parts, random writes are typically slower and more taxing on the hardware than sequential writes.

This inefficiency points to a fundamental coupling in the shadow paging design: the act of making a change durable is tied directly to writing the modified data pages themselves. To improve performance, we need to sever this connection. We need a way to make transactions durable quickly, without waiting for numerous, slow, random page writes to complete. This is the core motivation for a new approach: **Write-Ahead Logging (WAL)**. The central idea is to stop writing full pages to commit a change and instead write a small, sequential log that simply *describes* the change.

Source excerpts:

#### `struct LogRecord` in `57-buzzdb.cpp:726-738` <a id="ch18-struct-logrecord-726-738"></a>

Defines the structure of a log record, the fundamental unit of the WAL system. It includes the LSN, transaction ID, page/slot location, and the crucial before- and after-images of the tuple for undo and redo.

```cpp {727-729,733-734}
726	struct LogRecord {
727	    LSN lsn = 0;
728	    LogRecordType type;
729	    int txn_id = 0;
730	    TableId table_id = INVALID_TABLE_ID;
731	    PageID page_id = INVALID_PAGE_ID;
732	    size_t slot_id = 0;
733	    std::unique_ptr<Tuple> before_tuple;
734	    std::unique_ptr<Tuple> after_tuple;
735	
736	    LogRecord(LogRecordType type, int txn_id)
737	        : type(type), txn_id(txn_id) {}
738	
```

#### `class LogManager` in `57-buzzdb.cpp:815-903` <a id="ch18-class-logmanager-815-903"></a>

Implements the append-only log file. Key methods `append` and `forceUpTo` show how log records are assigned an LSN, buffered, and then durably written to disk. This class is the heart of the logging mechanism.

```cpp {851-855,868-869,897,899}
815	class LogManager {
816	private:
817	    std::vector<std::pair<LSN, std::string>> pending_records;
818	    int log_fd = -1;
819	    bool log_existed_at_open = false;
820	    LSN next_lsn = 1;
821	    LSN flushed_lsn = 0;
    ...
851	    LSN append(LogRecord& record) {
852	        record.lsn = next_lsn++;
853	        auto text = serialize(record);
854	        pending_records.push_back({record.lsn, text});
855	        records_written++;
856	        bytes_written += text.size() + 1;
857	        return record.lsn;
858	    }
859	
860	    bool forceUpTo(LSN lsn) {
861	        if (lsn <= flushed_lsn) {
862	            return false;
863	        }
864	
865	        size_t force_count = 0;
866	        LSN last_forced_lsn = flushed_lsn;
867	        std::string log_bytes;
868	        while (force_count < pending_records.size() &&
869	               pending_records[force_count].first <= lsn) {
870	            log_bytes += pending_records[force_count].second;
871	            log_bytes += "\n";
872	            last_forced_lsn = pending_records[force_count].first;
873	            force_count++;
874	        }
875	        if (force_count == 0) {
876	            return false;
877	        }
    ...
897	        syncLogFile();
898	
899	        flushed_lsn = last_forced_lsn;
900	        pending_records.erase(pending_records.begin(),
901	                              pending_records.begin() + force_count);
902	        return true;
903	    }
```

#### `RecoveryManager::commit` in `57-buzzdb.cpp:1167-1194` <a id="ch18-recoverymanager-commit-1167-1194"></a>

Implements the new, fast commit logic under WAL. A transaction is made durable simply by appending a COMMIT record to the log and forcing the log to disk. It does not need to wait for dirty data pages to be flushed.

```cpp {1172-1174}
1167	    void commit() {
1168	        if (!txn_active) {
1169	            throw std::runtime_error("COMMIT without BEGIN.");
1170	        }
1171	
1172	        LogRecord commit_record{LogRecordType::COMMIT, current_txn_id};
1173	        LSN commit_lsn = log_manager.append(commit_record);
1174	        forceLogUpTo(commit_lsn);
1175	
1176	        if (!staged_records.empty()) {
1177	            std::cout << "NO-FORCE commit: forced log through COMMIT LSN "
1178	                      << commit_lsn << "; "
1179	                      << staged_records.size()
1180	                      << " tuple-change log record(s) are durable, but dirty data pages are not forced."
1181	                      << std::endl;
1182	        } else {
1183	            std::cout << "NO-FORCE commit: forced read-only COMMIT LSN "
1184	                      << commit_lsn
1185	                      << "."
1186	                      << std::endl;
1187	        }
1188	
1189	        staged_records.clear();
1190	        dirty_pages.clear();
1191	        current_txn_id = 0;
1192	        crash_point = CrashPoint::NONE;
1193	        txn_active = false;
1194	    }
```

### An Append-Only History of Changes

At its heart, a write-ahead log is just a file—a journal that records a history of all changes made to the database. Every time a transaction modifies data, it doesn't immediately force the modified page to disk. Instead, it first generates a small data structure called a **log record** that describes the operation in detail: which transaction performed the change, what page and slot were affected, and what the data looked like before and after. This log record is then appended to the end of the log file.

This append-only design is the key to its performance. Appending to a single file is a purely sequential I/O operation, which is the fastest mode of writing to any storage device. The system doesn't need to seek to different locations; it just goes to the end of the log and writes the new data. This is analogous to writing a new entry at the end of a diary versus trying to revise sentences on a hundred different pages. The former is fast and simple; the latter is slow and complex.

In BuzzDB, this append-only log is managed by the `LogManager` class. When a component like the `RecoveryManager` needs to record an operation, it creates a `LogRecord` and passes it to [`LogManager::append` (lines 851-857)](#ch18-class-logmanager-815-903).

Notice that `append` doesn't immediately write to the disk. It adds the serialized log record to an in-memory buffer, `pending_records`. This is a common optimization. By buffering log records in memory, the system can group multiple records together and write them to disk in a single, slightly larger sequential I/O, which is more efficient than performing many tiny writes. The actual write to durable storage is triggered by a call to `forceUpTo(lsn)`, which we will examine shortly.

The `LogManager` maintains a `next_lsn`, a monotonically increasing integer that serves as a unique identifier for each log record. This **Log Sequence Number (LSN)** is crucial; it establishes a total ordering of all operations in the system's history. The LSN of a log record marks its precise position in this history.

By maintaining this simple, sequential history, the database can now modify pages in its in-memory buffer pool with confidence. The "truth" of what has happened is no longer defined by the state of the data pages on disk, but by the contents of the log. If the system crashes, it can consult this log to reconstruct the correct state of the database, re-applying changes from committed transactions and undoing changes from incomplete ones.

### The Anatomy of a Log Record

For the log to serve as a reliable history for recovery, each log record must be a self-contained description of a single database change. It needs to contain all the information necessary to both re-apply (redo) the change and to reverse (undo) it.

BuzzDB's [`LogRecord` (lines 726-734)](#ch18-struct-logrecord-726-738) struct captures this necessary information. Let's dissect its structure to understand the role of each field.

A log record for a tuple modification can be visualized as a structured entry containing several key pieces of information:

```
  +-----+-------------+---------+----------+---------+---------+----------------+---------------+
  | LSN |    Type     | Txn ID  | Table ID | Page ID | Slot ID |  Before-Image  |  After-Image  |
  +-----+-------------+---------+----------+---------+---------+----------------+---------------+
  | 101 |   UPDATE    |    T1   |    1     |    42   |    3    | (old tuple data) | (new tuple data)|
  +-----+-------------+---------+----------+---------+---------+----------------+---------------+
```

- **`lsn`**: The Log Sequence Number, a unique and ever-increasing identifier assigned by the `LogManager`. It defines the record's place in history.
- **`type`**: An enumeration (`LogRecordType`) that specifies the kind of operation this record describes. This can be a tuple-level change like `INSERT`, `UPDATE`, or `DELETE`, or a transaction-level event like `BEGIN`, `COMMIT`, or `ABORT`.
- **`txn_id`**: The identifier of the transaction that generated this log record. This is essential for recovery, as the system needs to know which changes belong to which transaction to determine what to undo or redo.
- **`table_id`, `page_id`, `slot_id`**: These fields provide the exact physical address of the modified tuple. Recovery needs this information to find the specific location on the specific page where the change must be undone or redone.
- **`before_tuple`**: This is the **before-image** of the tuple. It's a complete copy of the tuple's data *before* the modification. This is the key to performing an **undo**. If a transaction aborts or the system crashes before it commits, the database can use the before-image to restore the page to its prior state.
- **`after_tuple`**: This is the **after-image** of the tuple, a complete copy of its data *after* the modification. This is the key to performing a **redo**. If the system crashes after a transaction commits but before its modified pages are written to disk, the recovery process can use the after-image to re-apply the change, ensuring the transaction's effects are not lost.

Not every log record needs both a before-image and an after-image. The required contents depend on the operation type, as summarized in the table below.

| Log Record Type | Before-Image (`before_tuple`) | After-Image (`after_tuple`) | Purpose                                                              |
| :-------------- | :---------------------------- | :-------------------------- | :------------------------------------------------------------------- |
| `INSERT`        | Not needed                    | **Required**                | Redo: Re-insert the tuple. Undo: Delete the tuple at this location.  |
| `UPDATE`        | **Required**                  | **Required**                | Redo: Apply the after-image. Undo: Restore the before-image.         |
| `DELETE`        | **Required**                  | Not needed                  | Redo: Re-delete the tuple. Undo: Re-insert the before-image.         |
| `COMMIT`        | Not needed                    | Not needed                  | Marks the point where a transaction's changes become permanent.      |

This design ensures that each log record for a data modification is a complete, logical description of a change. The `LogManager`'s `serialize` and `parse` methods are responsible for writing and reading these fields to and from the text-based log file, carefully handling which images are present based on the record type. With this structure, the log becomes a powerful tool, enabling the database to reliably travel backward or forward in its history to restore consistency after any failure.

### The Golden Rule of WAL

We have established that the log provides a history of changes, allowing us to update data pages in memory without immediately writing them to disk. This is a powerful performance optimization, but it also introduces a significant danger. What happens if the system writes a modified ("dirty") data page to disk, and then crashes before the corresponding transaction commits? The database file on disk would now contain uncommitted data, violating the principle of atomicity.

To prevent this and other consistency problems, all WAL-based systems are built upon a single, inviolable principle, often called the **Golden Rule of Write-Ahead Logging**:

> **A modified data page cannot be written to durable storage before all log records describing changes on that page have been written to durable storage.**

Let's break down what this means. Imagine a transaction updates a tuple on Page 42. This action generates a log record, say with LSN 101. The change is applied to the copy of Page 42 in the buffer pool, making it "dirty." At some later time, the buffer manager might decide to evict Page 42 to make room for another page. To do this, it must first write the dirty Page 42 to the database file on disk.

The Golden Rule dictates that before this write of Page 42 can even begin, the system *must* first ensure that log record LSN 101 (and all records before it) has been successfully written and flushed to the log file on disk.

Why is this so critical? Because it provides a safety net. If the system crashes immediately after the dirty Page 42 is written to disk, the on-disk database file contains a change from a transaction that may not have committed. During recovery, the system will scan the log. It will find log record LSN 101, which contains the before-image of the change. Because the log was forced to disk first, the recovery process has the information it needs to *undo* the change on Page 42, restoring the database to a consistent state.

If we violated the rule—writing the dirty page first and *then* the log—a crash between the two writes would be catastrophic. The database file would contain the uncommitted change, but the log on disk would have no record of it. There would be no before-image and no way to undo the modification. The database would be permanently corrupted.

In BuzzDB, the mechanism for upholding this rule is the `LogManager::forceUpTo(LSN lsn)` method. While the buffer manager (which we will explore in a later chapter) is ultimately responsible for invoking it before flushing a page, the `LogManager` provides the necessary tool.

```cpp
// in LogManager
bool forceUpTo(LSN lsn) {
    if (lsn <= flushed_lsn) {
        return false;
    }
    // ... gathers pending records up to 'lsn' into a string ...
    // ... writes the string to the log file descriptor ...
    syncLogFile(); // This is the critical call
    flushed_lsn = last_forced_lsn;
    // ... removes forced records from the pending buffer ...
    return true;
}

void syncLogFile() {
    if (::fsync(log_fd) == -1) {
        // ... error handling ...
    }
}
```

The `forceUpTo` method takes all pending log records up to the specified `lsn`, writes them to the log file, and then calls `syncLogFile`. This wrapper around the `fsync` system call is the key. It instructs the operating system to flush all buffered data for the log file from its own in-memory caches all the way down to the physical storage device. Only when `fsync` returns can the database be certain that the log records are truly durable. This strict adherence to the Golden Rule is the foundation of correctness for any database system that updates pages in place.

### Durability at Commit Time

The introduction of a write-ahead log fundamentally redefines what it means for a transaction to be durable. In our shadow paging system, a transaction was durable only after all of its modified pages were written to new locations and the root pointer was updated—a process involving potentially many slow, random writes. With WAL, the definition of durability becomes much simpler and far more efficient.

**A transaction is considered durable the moment its `COMMIT` log record is successfully flushed to the log file on disk.**

This is a profound shift. The database no longer needs to wait for data pages to be written. The commit operation, which is on the critical path for application performance, is now reduced to a single, small, sequential write to the log. The actual, much slower, process of writing the dirty data pages back to the main database file can happen lazily, in the background, at the buffer manager's convenience.

Let's examine BuzzDB's new [`RecoveryManager::commit` (lines 1167-1193)](#ch18-recoverymanager-commit-1167-1194) method to see this principle in action.

The logic is remarkably clean and efficient:
1.  A `LogRecord` of type `COMMIT` is created for the current transaction.
2.  This record is appended to the `LogManager`'s in-memory buffer, which assigns it a new LSN (`commit_lsn`).
3.  The `forceLogUpTo(commit_lsn)` method is called. This is the moment of truth. This call blocks until the `COMMIT` record, and any preceding log records from the same transaction, have been physically written to the log file on disk.
4.  Once `forceLogUpTo` returns, the transaction is durable. The `RecoveryManager` can now release the transaction's locks, clean up its internal state, and report success to the client.

The contrast with the commit logic required for shadow paging is stark.

| Aspect              | Shadow Paging `commit` (Conceptual)                                                                                             | WAL `commit` (BuzzDB Implementation)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                -
| **Disk I/O Pattern**  | Many potentially large, random writes (one for each dirty page).                                                                | One small, sequential write to the end of the log file.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    -
| **Durability Point**  | After all dirty pages are written *and* the root pointer is atomically updated.                                                 | After the single `COMMIT` log record is flushed to disk.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            -
| **Data Page Status**  | Data pages are guaranteed to be on disk at commit time.                                                                         | Data pages are likely still dirty in memory; they are not forced to disk at commit time.                                                                                                                            -

The diagnostic message printed by BuzzDB's `commit` method makes this distinction explicit: `NO-FORCE commit: ... dirty data pages are not forced.` This confirms that the system is now relying entirely on the log to provide durability for the transaction, decoupling it from the state of the data files. This decoupling is one of the most important architectural decisions in modern database systems, enabling them to provide both high performance and strong transactional guarantees.

#### Check Your Understanding

1.  A transaction updates a student's grade, then deletes a course enrollment, and finally commits. At a minimum, how many log records are generated for this transaction, and what would their `LogRecordType` be? Which of these records would contain a `before_tuple` and which would contain an `after_tuple`?
2.  Explain the "Golden Rule of WAL" in your own words. What specific kind of database corruption does it prevent?
3.  Consider two transactions. T1 updates 1,000 records, each on a different page. T2 is a read-only transaction. In a WAL system like BuzzDB, which transaction would you expect to have a faster commit time? Why? How would your answer differ in a shadow paging system?

With the fundamental protocol of write-ahead logging established, we can now turn our attention to the most critical application of the log: recovering the database after a crash. The log records we so carefully write are meaningless if we don't have a robust algorithm to interpret them and restore the database to a consistent state.

## Log Sequence Numbers: The Log's Coordinate System

In our previous implementation using shadow paging, we achieved atomicity and durability through a clever, if somewhat blunt, instrument. By never modifying data in place, we ensured that a transaction either completed fully by atomically swapping a new root pointer, or it effectively never happened, leaving the old, consistent version of the database untouched. This "never-modify-in-place" strategy is simple to reason about and provides strong safety guarantees.

However, as we move to a system that modifies pages in place for better performance, we inherit a new set of challenges. The central principle we must now uphold is the Write-Ahead Logging (WAL) protocol: the description of a change (the log record) must be written to durable storage *before* the change itself (the modified data page) is written. This rule is simple to state, but enforcing it requires a precise and reliable mechanism for tracking the state of the system.

Consider the `BufferManager`. Its primary job is to manage the cache of pages in memory. At any moment, it might need to evict a "dirty" page—one that has been modified in memory but not yet written back to disk—to make room for a new page. Before it can write that dirty page, it must ask a critical question: "Is the log record that describes the change on this page safely on disk yet?" If the `BufferManager` doesn't have a way to answer this, it cannot safely enforce the WAL protocol. It might flush a page to disk whose corresponding log record only exists in a volatile memory buffer, creating a window for data corruption if a crash occurs.

Source excerpts:

#### `LSN, PageHeader` in `57-buzzdb.cpp:227-247` <a id="ch18-lsn-pageheader-227-247"></a>

Introduces the `LSN` (Log Sequence Number) type definition and the new `page_lsn` field in the `PageHeader`. These are the core data structures that link a data page's state to the history recorded in the log.

```cpp {227,246}
227	using LSN = uint64_t;
228	
229	constexpr PageID CATALOG_PAGE_ID = 0;
230	constexpr PageID INVALID_PAGE_ID = std::numeric_limits<PageID>::max();
231	constexpr TableId INVALID_TABLE_ID = 0;
232	constexpr TableId SYS_TABLES_ID = 1;
233	constexpr TableId SYS_COLUMNS_ID = 2;
234	constexpr TableId FIRST_USER_TABLE_ID = 100;
235	const std::string BOOTSTRAP_MAGIC = "BUZZDB_BOOTSTRAP";
236	
237	enum class CrashPoint {
238	    NONE,
239	    AFTER_COMMIT_LOG_FORCE,
240	    AFTER_STEAL_PAGE_FLUSH
241	};
242	
243	struct PageHeader {
244	    TableId table_id = INVALID_TABLE_ID;
245	    PageID next_page = INVALID_PAGE_ID;
246	    LSN page_lsn = 0;
247	};
```

#### `RecoveryManager::stageRecord` in `57-buzzdb.cpp:1343-1376` <a id="ch18-recoverymanager-stagerecord-1343-1376"></a>

Shows the critical step where a data page is 'stamped' with history. When a change is logged, this function takes the new log record's LSN and sets it as the `pageLSN` on the modified page in the buffer pool.

```cpp {1362-1365}
1343	    void stageRecord(LogRecordType type,
1344	                     TableId table_id,
1345	                     PageID page_id,
1346	                     size_t slot_id,
1347	                     std::unique_ptr<Tuple> before_tuple,
1348	                     std::unique_ptr<Tuple> after_tuple) {
1349	        if (!isDirtyPage(page_id)) {
1350	            dirty_pages.push_back(page_id);
1351	        }
1352	
1353	        LogRecord record{
1354	            type,
1355	            current_txn_id,
1356	            table_id,
1357	            page_id,
1358	            slot_id,
1359	            std::move(before_tuple),
1360	            std::move(after_tuple)
1361	        };
1362	        LSN record_lsn = log_manager.append(record);
1363	        auto& page = buffer_manager.getPage(page_id);
1364	        page->setPageLSN(record_lsn);
1365	        staged_records.push_back(std::move(record));
1366	
1367	        std::cout << "WAL: " << logRecordName(type)
1368	                  << " txn " << current_txn_id
1369	                  << " logged at LSN " << record_lsn
1370	                  << "; page " << page_id
1371	                  << " pageLSN is now " << page->getPageLSN()
1372	                  << " (table " << table_id
1373	                  << ", page " << page_id
1374	                  << ", slot " << slot_id << ")."
1375	                  << std::endl;
1376	    }
```

#### `BufferManager::forceLogBeforePageFlush` in `57-buzzdb.cpp:1061-1093` <a id="ch18-buffermanager-forcelogbeforepage-1061-1093"></a>

This is the direct implementation of the Write-Ahead Logging protocol's main rule. Before flushing a dirty page, it checks the page's `page_lsn` and forces the log file up to that LSN, ensuring the change is durably recorded first.

```cpp {1068,1079-1082}
1061	void BufferManager::forceLogBeforePageFlush(PageID page_id,
1062	                                        const std::string& reason) {
1063	    auto it = pageMap.find(page_id);
1064	    if (it == pageMap.end()) {
1065	        return;
1066	    }
1067	
1068	    LSN page_lsn = it->second->getPageLSN();
1069	    if (page_lsn == 0) {
1070	        return;
1071	    }
1072	
1073	    std::cout << "WAL rule: page " << page_id
1074	              << " has pageLSN " << page_lsn
1075	              << "; require flushedLSN >= pageLSN before "
1076	              << reason << "." << std::endl;
1077	
1078	    LSN before = log_manager.getFlushedLSN();
1079	    log_manager.forceUpTo(page_lsn);
1080	    LSN after = log_manager.getFlushedLSN();
1081	    if (after < page_lsn) {
1082	        throw std::runtime_error("WAL rule violated: flushedLSN < pageLSN.");
1083	    }
1084	
1085	    if (before < page_lsn) {
1086	        std::cout << "WAL rule: flushedLSN advanced from "
1087	                  << before << " to " << after
1088	                  << "; page flush is safe." << std::endl;
1089	    } else {
1090	        std::cout << "WAL rule: flushedLSN already "
1091	                  << before << "; page flush is safe." << std::endl;
1092	    }
1093	}
```

To solve this, the database needs a coordinate system—a way to give every change a unique address and to stamp every page with the address of the last change it received. This allows different components, like the `BufferManager` and the `LogManager`, to coordinate their actions without ambiguity. This coordinate system is built upon a simple but powerful concept: the Log Sequence Number, or LSN.

### What is a Log Sequence Number (LSN)?

A Log Sequence Number (LSN) is a unique, monotonically increasing number assigned to every log record. Think of it as the primary key for the log file. If the log is the official history book of the database, the LSN is the page number. Just as page 250 of a book comes after page 249, the change described by LSN 250 is guaranteed to have occurred after the change described by LSN 249. This property establishes a total ordering of all modifications across the entire database system.

This strict ordering is fundamental to recovery. After a crash, the recovery process will read the log and re-apply changes in the exact order they originally occurred, as dictated by their LSNs. Without this ordering, restoring a consistent database state would be impossible.

In BuzzDB, the implementation of an LSN is straightforward. It is defined as a 64-bit unsigned integer, which is large enough to be practically inexhaustible ([line 227](#ch18-lsn-pageheader-227-247)).

A 64-bit integer can represent over 18 quintillion unique values. If our database generated one billion log records per second, it would still take over 580 years to run out of LSNs. This simple `typedef` provides a robust foundation for our entire logging and recovery mechanism. Every time a new log record is generated, it is assigned the next available LSN, creating an unbroken, ever-advancing timeline of database history.

### Stamping Pages with History: The `pageLSN`

Having a coordinate system for the log is only half the battle. We also need a way to connect the data pages themselves to this timeline. A data page sitting in the buffer pool is a snapshot of some version of the data, but which version? How does it relate to the history captured in the log?

The answer lies in a crucial piece of metadata stored directly in the header of every data page: the `pageLSN`. This field records the LSN of the most recent log record that describes a modification to that specific page. It acts as a version stamp, permanently linking the state of the page's content to a precise point in the log's history.

BuzzDB adds this field directly to the [`PageHeader` (lines 243-246)](#ch18-lsn-pageheader-227-247) structure.

When a new page is created, its `page_lsn` is initialized to 0, indicating it has no logged history. The first time a transaction modifies this page, a new log record is created, assigned an LSN (say, LSN 150), and that LSN is immediately written into the page's `page_lsn` field. If another transaction later modifies the same page, a new log record is generated with a higher LSN (e.g., LSN 175), and the page's `page_lsn` is updated to 175.

The `pageLSN` effectively answers the question, "How up-to-date is this page?" A page with a `pageLSN` of 175 is more recent than one with a `pageLSN` of 150. More importantly, it tells the system exactly which log record to consult to understand the latest change made to this page. This direct link between a page's state and the log's history is the cornerstone of how the WAL protocol is implemented.

### How a Page Gets Its `pageLSN`

The process of stamping a page with an LSN is a critical, carefully orchestrated step that occurs at the very moment a page is modified. This responsibility falls to the `RecoveryManager`, which acts as the central coordinator for logging transactional changes. Let's trace the lifecycle of an update to see exactly when and how a page's `pageLSN` is set.

When a high-level operation like a tuple update occurs, the system eventually calls [`RecoveryManager::stageRecord` (lines 1343-1364)](#ch18-recoverymanager-stagerecord-1343-1376). This function is responsible for creating the log record and ensuring the affected page is correctly marked.

The sequence of events here is vital:

1.  **Create the Log Record:** A `LogRecord` object is constructed in memory, containing all the information needed to redo or undo the change (e.g., the "before" and "after" images of the tuple).
2.  **Append to the Log:** The record is passed to the `LogManager`'s `append` method. This method adds the record to an in-memory log buffer and, most importantly, assigns it the next available LSN. This new LSN is returned and stored in the `record_lsn` variable.
3.  **Fetch the Page:** The `RecoveryManager` asks the `BufferManager` for a reference to the page that was just modified. This page resides in the buffer pool.
4.  **Stamp the Page:** The `setPageLSN` method is called on the page object, updating its header with the `record_lsn` that was just generated.

At this point, the in-memory version of the page is now inextricably linked to the in-memory version of the log record. The page's header declares, "My current state reflects the change described by log record `record_lsn`."

#### A Worked Example: Tracing an Update

To make this concrete, let's walk through a scenario. Imagine a transaction needs to update a customer's phone number. The relevant tuple is on Page 42.

**Initial State:**

*   Page 42 is in the buffer pool. Its content is clean (matches disk) and its `pageLSN` is **50**, from a previous transaction.
*   The `LogManager` has already assigned LSNs up to 94. The next LSN it will assign is **95**.
*   The `LogManager`'s `flushedLSN` (the highest LSN known to be on disk) is **80**.

**Action:** A transaction executes an `UPDATE` statement that modifies the tuple on Page 42. This triggers a call to `RecoveryManager::stageRecord`.

**Step-by-Step Trace:**

1.  **Log Record Creation:** `stageRecord` creates an `UPDATE` log record. This record contains the transaction ID, the location of the change (table ID, page ID 42, slot ID), and the before/after images of the tuple.

2.  **LSN Assignment:** The `LogManager::append` method is called with this new record.
    *   The `LogManager` appends the record to its internal buffer.
    *   It assigns the next available LSN, **95**, to this record.
    *   It returns `95`. The `record_lsn` variable inside `stageRecord` now holds the value `95`.

3.  **Page Stamping:** The `stageRecord` function now executes `page->setPageLSN(record_lsn)`.
    *   It gets a reference to Page 42 from the buffer pool.
    *   It updates the `page_lsn` field in the header of Page 42 from `50` to **`95`**.
    *   The page is also marked as dirty in the buffer pool, indicating its in-memory content is now different from its on-disk version.

**Final State (in memory):**

| Component                 | State Before Update | State After Update in Memory |
| ------------------------- | ------------------- | ---------------------------- |
| Page 42 `pageLSN`         | 50                  | **95**                       |
| Page 42 Status            | Clean               | Dirty                        |
| `LogManager` Next LSN     | 95                  | 96                           |
| `LogManager` `flushedLSN` | 80                  | 80 (no flush has occurred yet) |
| Log Buffer                | Contains LSNs up to 94 | Contains LSNs up to **95**   |

The debug output from BuzzDB confirms this exact flow:

```
WAL: UPDATE txn 101 logged at LSN 95; page 42 pageLSN is now 95 ...
```

This simple act of stamping the page with the LSN of the change record is the foundation upon which the entire WAL protocol rests. It creates the necessary link between the data and its history, enabling the `BufferManager` to make safe decisions about when to write pages to disk.

### Enforcing the WAL Rule with `pageLSN`

We now have all the pieces in place: a log ordered by LSNs, and data pages stamped with the `pageLSN` of their last modification. The final step is to use this information to enforce the cardinal rule of write-ahead logging. The moment of enforcement occurs whenever the `BufferManager` needs to write a dirty page from memory back to the database file on disk.

Before initiating the disk write, the `BufferManager` must pause and verify that the WAL protocol is not being violated. It does this in the `forceLogBeforePageFlush` method, which acts as a gatekeeper for all page flushes.

Let's continue our previous example. The buffer pool is full, and the `BufferManager`'s eviction policy has selected Page 42 to be written to disk to free up a frame. Page 42 is dirty, and its `pageLSN` is 95. The `LogManager` reports that its `flushedLSN` is still 80.

Here is the logic inside [`forceLogBeforePageFlush` (lines 1061-1080)](#ch18-buffermanager-forcelogbeforepage-1061-1093) that handles this situation.

Let's break down this critical check:

1.  **Get `pageLSN`:** The function first retrieves the `pageLSN` from the header of the page it intends to flush. In our case, this is `95`.

2.  **Get `flushedLSN`:** It then queries the `LogManager` for the highest LSN that is guaranteed to be on durable storage. This is `80`.

3.  **The Comparison:** The core of the WAL protocol is an implicit comparison: is `page_lsn` (`95`) greater than `flushedLSN` (`80`)? Yes, it is. This inequality signifies danger. It means the page contains a change (described by LSN 95) whose corresponding log record is not yet on disk. Flushing the page now would violate the WAL rule.

4.  **Force the Log:** Because the check failed, the `BufferManager` takes corrective action. It calls `log_manager.forceUpTo(page_lsn)`, instructing the `LogManager` to synchronously write its log buffer to disk until at least LSN 95 is durable. The `LogManager` will perform a file system write and `fsync`, blocking until the operating system confirms the data is safely on the physical storage medium.

5.  **Re-check and Proceed:** After `forceUpTo` completes, the `LogManager`'s `flushedLSN` will be updated to at least 95. Now, the condition `page_lsn <= flushedLSN` is true. The log is officially "ahead" of the data. The `BufferManager` can now safely proceed with flushing Page 42 to disk.

The diagnostic messages printed by BuzzDB make this process transparent:

```
WAL rule: page 42 has pageLSN 95; require flushedLSN >= pageLSN before page eviction.
WAL rule: flushedLSN advanced from 80 to 95; page flush is safe.
```

This interaction is the WAL protocol in its purest form. It's a beautiful, simple dance between two components, coordinated by two numbers. The `BufferManager` doesn't need to know anything about the *content* of the log records. It only needs to compare the page's version stamp (`pageLSN`) with the log's durability stamp (`flushedLSN`). This elegant mechanism ensures that no matter how complex the transactions are, or in what order pages are evicted, the database can always be recovered to a consistent state after a crash.

What if the log was already ahead? Suppose `pageLSN` was 75 and `flushedLSN` was 80. In that case, the call to `forceUpTo(75)` would see that the required LSN is already durable and would return immediately without performing any I/O. The `BufferManager` would see that the flush is safe and proceed without delay. This ensures that log flushes are only performed when strictly necessary.

#### Check Your Understanding

1.  A transaction modifies a page, stamping it with a `pageLSN` of 550. Later, the `BufferManager` decides to evict this page. At that moment, the `LogManager` reports its `flushedLSN` is 510. What must happen before this page can be written to disk? Which BuzzDB function is responsible for initiating this action?

2.  Why is it essential that LSNs are monotonically increasing? Describe a specific failure scenario during crash recovery that could occur if LSN 100 was generated *after* LSN 101.

3.  In `RecoveryManager::stageRecord`, the page's `pageLSN` is updated in memory immediately after the log record is appended to the log manager's buffer. Why not wait to update the `pageLSN` until the transaction commits and the log is forced to disk? What problem would that cause for the `BufferManager`?

## WAL's Impact on Buffer Management

In our previous work with shadow paging, the buffer manager lived under a strict set of rules. It could never overwrite a "live" data page on disk. This "never-modify-in-place" rule provided a simple and powerful guarantee of atomicity and durability, but it came at a cost. Every transaction that modified data forced the system to create new copies of pages, cascading all the way up to the database root. This could lead to significant write amplification and fragmented file layouts. The buffer manager's primary job was to manage these new page versions in memory, but its freedom to optimize disk I/O was severely limited.

With the introduction of a write-ahead log, the buffer manager's world changes dramatically. The log acts as a safety net, meticulously recording every change before it happens. Because we can now rely on the log to reconstruct the correct state of the database after a crash, we no longer need to be so rigid about how and when we write data pages to disk. This newfound freedom allows the buffer manager to make decisions based on performance and efficiency rather than being constrained by the worst-case scenario of a system failure.

This shift allows us to relax the two fundamental constraints that previously governed our disk writes. First, must a transaction's updates be written to disk at the exact moment it commits? Second, can the buffer manager write a transaction's uncommitted changes to disk if it needs to free up memory? The answers to these questions define the database's buffer management policy and have profound implications for both performance and the complexity of crash recovery. The log gives us the confidence to answer "no" to the first question and "yes" to the second, unlocking a new level of performance.

Source excerpts:

#### `BufferRecoveryPolicy` in `57-buzzdb.cpp:678-714` <a id="ch18-bufferrecoverypolicy-678-714"></a>

Defines the four buffer management policy combinations (STEAL/NO-STEAL, FORCE/NO-FORCE) and sets BuzzDB's policy to STEAL/NO-FORCE. This provides the context for why both undo and redo capabilities are now necessary.

```cpp {679-682,686}
678	enum class BufferRecoveryPolicy {
679	    NoStealForce,
680	    NoStealNoForce,
681	    StealForce,
682	    StealNoForce
683	};
684	
685	constexpr BufferRecoveryPolicy kBufferRecoveryPolicy =
686	    BufferRecoveryPolicy::StealNoForce;
687	
    ...
702	const char* bufferRecoveryPolicyDetails(BufferRecoveryPolicy policy) {
703	    switch (policy) {
704	        case BufferRecoveryPolicy::NoStealForce:
705	            return "FORCE writes committed pages at commit, and NO-STEAL keeps loser pages off disk: no redo or undo is needed.";
706	        case BufferRecoveryPolicy::NoStealNoForce:
707	            return "NO-FORCE may leave committed pages stale, so recovery may redo winners; NO-STEAL keeps loser pages off disk, so loser undo is not needed.";
708	        case BufferRecoveryPolicy::StealForce:
709	            return "STEAL may place loser updates on disk, so recovery may undo losers; FORCE writes committed pages at commit, so redo is not needed.";
710	        case BufferRecoveryPolicy::StealNoForce:
711	            return "NO-FORCE may leave committed pages stale and STEAL may place loser updates on disk, so recovery may redo winners and undo losers.";
712	    }
713	    throw std::runtime_error("Unknown buffer recovery policy.");
714	}
```

#### `main` in `57-buzzdb.cpp:3358-3389` <a id="ch18-main-3358-3389"></a>

The main driver function that orchestrates a series of transactions, including one that is interrupted by a simulated crash. This provides a concrete end-to-end example of logging in action and sets up the need for the recovery logic discussed in the next chapter.

```cpp {3364,3373}
3358	            std::cout << "\nTxn 2: hold 1B for zhang, then COMMIT.\n";
3359	            db.executeStatementsAndQueries({
3360	                "BEGIN",
3361	                "UPDATE seats SET status = held WHERE seat_no = 1B",
3362	                "UPDATE seats SET customer = zhang WHERE seat_no = 1B",
3363	                "INSERT INTO holds VALUES (1, 2, zhang, open)",
3364	                "COMMIT",
3365	            });
3366	
3367	            std::cout << "\nTxn 3: start holding 1C for patel, then crash before COMMIT.\n";
3368	            db.executeStatementsAndQueries({
3369	                "BEGIN",
3370	                "UPDATE seats SET status = held WHERE seat_no = 1C",
3371	            });
3372	            std::cout << "Crash point: txn 2 committed with NO-FORCE; txn 3's uncommitted page is flushed by STEAL before COMMIT.\n";
3373	            db.crashAt(CrashPoint::AFTER_STEAL_PAGE_FLUSH);
3374	            db.executeStatementsAndQueries({
3375	                "UPDATE seats SET customer = patel WHERE seat_no = 1C",
3376	            });
3377	        } catch (const std::runtime_error& crash) {
3378	            std::cout << crash.what() << std::endl;
3379	        }
3380	    }
3381	
3382	    std::cout << "\nRestart after crash\n";
3383	    {
3384	        BuzzDB db;
3385	        db.executeStatementsAndQueries({
3386	            "SELECT {*} FROM seats",
3387	            "SELECT {*} FROM holds",
3388	        });
3389	        checkBookingInvariant(db);
```

### The Four Policies: STEAL/NO-STEAL and FORCE/NO-FORCE

The decisions a buffer manager makes about writing dirty pages to disk can be categorized along two independent axes, giving us a 2x2 matrix of possible strategies. These strategies are universally known in database systems literature and are explicitly codified in BuzzDB.

The first axis concerns the commit process:

*   **`FORCE`**: When a transaction commits, the system is forced to write all of its modified (dirty) pages from the buffer pool to disk before the commit can be acknowledged. This policy ensures that the effects of a committed transaction are durable on the data pages themselves. It simplifies recovery, but it can make the commit operation very slow, as it may involve many synchronous, random disk writes.
*   **`NO-FORCE`**: A transaction can be acknowledged as committed as soon as its `COMMIT` log record is safely written to durable storage. The dirty data pages themselves are not required to be written to disk at that moment. They can be written back later at the buffer manager's convenience. This makes commits extremely fast but means that after a crash, the data pages on disk might not reflect the changes of all committed transactions.

The second axis concerns the eviction of dirty pages from the buffer pool:

*   **`NO-STEAL`**: The buffer manager is not allowed to write a dirty page to disk if the transaction that dirtied it is still running (i.e., has not yet committed or aborted). It cannot "steal" a buffer frame that belongs to an uncommitted transaction. This policy simplifies recovery by ensuring that no uncommitted data ever pollutes the database on disk. However, it can severely constrain the buffer manager. A long-running transaction that modifies many pages could hold a large portion of the buffer pool hostage, potentially forcing other transactions to wait for frames to become available.
*   **`STEAL`**: The buffer manager is allowed to evict a dirty page and write its contents to disk at any time, even if the modifying transaction has not yet committed. This gives the buffer manager maximum flexibility to choose a victim frame for eviction based on algorithms like LRU or Clock, leading to better buffer pool utilization. The downside is that the database on disk may now contain uncommitted changes. If the system crashes or the transaction aborts, these changes must be undone.

Combining these two axes gives us four possible buffer management policies. BuzzDB defines these policies in an [`enum` (lines 678-682)](#ch18-bufferrecoverypolicy-678-714) and provides helper functions to describe their consequences for recovery.

The implications of each combination are summarized in the table below. The "Recovery Needs" column describes what the recovery manager must be prepared to do after a crash. "Redo" means reapplying the changes of committed transactions, while "Undo" means reversing the changes of uncommitted or aborted transactions.

| Policy | Description | Performance | Recovery Needs |
| :--- | :--- | :--- | :--- |
| **`NO-STEAL` / `FORCE`** | Dirty pages from uncommitted transactions are kept in memory. All dirty pages are written to disk at commit. | Slow commits. Poor buffer utilization if long transactions exist. | Neither Undo nor Redo. The simplest recovery. |
| **`NO-STEAL` / `NO-FORCE`** | Dirty pages from uncommitted transactions are kept in memory. Dirty pages are *not* required to be written at commit. | Fast commits. Poor buffer utilization. | **Redo** only. Committed changes may not be on disk. |
| **`STEAL` / `FORCE`** | Uncommitted changes can be written to disk. All dirty pages are written to disk at commit. | Slow commits. Good buffer utilization. | **Undo** only. Uncommitted changes may be on disk. |
| **`STEAL` / `NO-FORCE`** | Uncommitted changes can be written to disk. Dirty pages are *not* required to be written at commit. | Fast commits. Good buffer utilization. | **Both Undo and Redo**. The most complex recovery. |

As you can see, there is a direct trade-off between performance and the complexity of the recovery logic. The simplest policy, `NO-STEAL`/`FORCE`, requires no special logic for undo or redo, but it pays a heavy performance penalty. At the other extreme, `STEAL`/`NO-FORCE` offers the best performance and flexibility but demands a sophisticated recovery algorithm.

### The `NO-FORCE` Policy: Why Fast Commits are Safe

Imagine a transaction that updates a customer's address. The change involves modifying a few bytes on a single 8 KB page. With a `FORCE` policy, committing this transaction would require the system to wait for the entire 8 KB page to be written from the buffer pool to the disk. This is a heavyweight operation, especially if the disk is a spinning hard drive where seek times dominate. If a transaction modifies dozens of pages, the commit latency would be the sum of many slow, random I/O operations.

The `NO-FORCE` policy decouples the logical act of committing from the physical act of writing data pages. When a client issues a `COMMIT` statement, the database performs two key actions:
1.  It generates a `COMMIT` log record for the transaction.
2.  It ensures that all log records for that transaction, up to and including the `COMMIT` record, are flushed from the log buffer in memory to the log file on durable storage.

Once the log is safely on disk, the database can immediately acknowledge the commit to the client. The transaction is now durable. Even if the system crashes one millisecond later, the log contains a permanent record that this transaction successfully completed, along with all the after-images of its changes.

What happens if we crash before the buffer manager writes the dirty address page? On restart, the `COMMIT` record tells us that the new address belongs in the database. In v057, `redoPass` walks the log in order and applies every tuple change belonging to a committed transaction. It doesn't stop to ask whether this particular page made it to disk.

Didn't we just use a `pageLSN`? Yes, to decide whether it was safe to *write* a page under WAL. Using a page's LSN at restart to skip work already reflected on disk is a different trick. We'll meet it in the next chapter.

With `NO-FORCE`, the customer doesn't have to wait for all those scattered data pages at commit. What must be safe is the log through the commit record. Several transactions may even share the cost of forcing the same stretch of log.

### The `STEAL` Policy: Why Writing Uncommitted Data is Safe

The `STEAL` policy addresses a different performance bottleneck: buffer pool contention. Consider a long-running analytics query that is updating millions of records as part of a single transaction. Under a `NO-STEAL` policy, every page this transaction dirties must remain pinned in the buffer pool until the transaction finally commits or aborts. If the transaction touches more pages than there are frames in the buffer pool, the system grinds to a halt. Even if it doesn't exhaust the buffer pool, it can occupy a large percentage of the frames, forcing smaller, concurrent transactions to wait and reducing overall system throughput.

A `STEAL` policy gives the buffer manager the authority to write any dirty page to disk to make room for a new page that needs to be read in. This is a crucial lever for efficiency. The buffer manager can use an eviction algorithm like a Clock-sweep to find a frame that hasn't been used recently and write its contents to disk, regardless of the status of the transaction that last modified it.

This sounds dangerous. What if the buffer manager evicts a page modified by our analytics query, and then, an hour later, the query is cancelled and the transaction must be aborted? Or what if the system crashes while the transaction is still running? In both cases, the disk now contains "dirty" data from an uncommitted transaction that should have never existed.

The log is once again our safety net. Because we follow the write-ahead logging rule, the before-image for every single update was written to the log *before* the corresponding page was ever modified in the buffer pool.

If the transaction aborts during normal operation, the database engine can read the log records for that transaction in reverse order. For each `UPDATE` record, it finds the before-image and applies it to the page (which it may have to read back into the buffer pool first), effectively reversing the change. This process of **undo** restores the database to its state before the transaction began.

The same logic applies during crash recovery. When the recovery manager restarts, it will scan the log and identify any transactions that have a `BEGIN` record but no corresponding `COMMIT` or `ABORT` record. These are "loser" transactions that were in-flight when the crash occurred. The recovery manager must undo all of their changes to ensure atomicity. It uses the before-images in the log to find every page they modified and revert those changes, cleansing the database of any partial, uncommitted work.

### BuzzDB's Choice: The Performance of `STEAL`/`NO-FORCE`

Given the four options, modern high-performance database systems almost universally choose the `STEAL`/`NO-FORCE` policy. It provides the fast commits of `NO-FORCE` and the efficient buffer management of `STEAL`. This combination maximizes transaction throughput and allows the system to function well with a buffer pool that is much smaller than the total database size.

BuzzDB v057 makes this choice explicit. A single constant sets the policy for the entire system (see [`BufferRecoveryPolicy`, lines 685-686](#ch18-bufferrecoverypolicy-678-714)).

The accompanying helper function, `bufferRecoveryPolicyDetails`, clearly states the consequences of this choice:

```cpp
// From bufferRecoveryPolicyDetails(BufferRecoveryPolicy::StealNoForce)
"NO-FORCE may leave committed pages stale and STEAL may place loser
updates on disk, so recovery may redo winners and undo losers."
```

This is the crux of the matter. By choosing the highest-performing policy, we accept the responsibility of building a recovery manager that can handle the most complex post-crash state. The database on disk after a failure might be missing updates from committed "winner" transactions while simultaneously containing updates from uncommitted "loser" transactions.

The `main` function in BuzzDB v057 orchestrates a scenario that demonstrates this exact situation.
1.  **Txn 2 commits.** It holds a seat for 'zhang'. Because of `NO-FORCE`, the commit is fast, but the page containing this update might still be sitting dirty in the buffer pool.
2.  **Txn 3 begins.** It starts to hold a seat for 'patel', modifying another page.
3.  **A crash is simulated.** The code includes a specific comment: `"Crash point: txn 2 committed with NO-FORCE; txn 3's uncommitted page is flushed by STEAL before COMMIT."` This line tells us everything. The buffer manager needed a frame, so it used its `STEAL` authority to write Txn 3's dirty page to disk. Immediately after, the system crashes.

A look at the seat pages alone could persuade us that Patel has a hold and Zhang doesn't. The log says otherwise. Zhang's transaction committed; Patel's was still in progress. That's enough to say how the seats should look when the database reopens.

It doesn't tell us whether Zhang's update needs to be applied again. For that we need one more piece of evidence, the `pageLSN` on the page we actually read back.

> #### Check Your Understanding
>
> 1.  A database system uses a `STEAL`/`FORCE` policy. A transaction updates page P1, then page P2, and then aborts. Describe the state of pages P1 and P2 on disk and in the buffer pool at the moment of the abort. What recovery action (Undo or Redo) is needed to correctly process the abort?
> 2.  Why is the `NO-STEAL`/`FORCE` policy often called the simplest for recovery? What specific post-crash conditions does it prevent that `STEAL`/`NO-FORCE` must handle?
> 3.  Consider the simulated crash in BuzzDB's `main` function. If the buffer manager had decided *not* to evict Txn 3's dirty page before the crash, how would the state of the database on disk be different after the crash? Would the recovery process still need to perform both Undo and Redo? Why or why not?

## Key Terms

### What a log position means

**Write-ahead logging (WAL).** The log describing a change must be durable before a data page containing that change reaches stable storage. A successful durable commit also requires forcing the log through the commit record.

**Log sequence number (LSN).** An ordered identifier for a [log record](#ch18-struct-logrecord-726-738). Appending the record gives it a position; it doesn't by itself make the record durable.

**pageLSN.** The latest logged change reflected by a particular copy of a page. The buffer manager reads this value from the [page header](#ch18-lsn-pageheader-227-247).

**flushedLSN.** The last position in the contiguous durable log prefix. A force through a later position also protects all earlier records.

### Two independent decisions

**Steal.** Permission to write a page containing uncommitted changes. Restart may have to remove effects that made it to disk.

**No-force.** Permission to [commit](#ch18-recoverymanager-commit-1167-1194) without writing every modified data page. Restart may need to reconstruct committed changes from the log.

**Group commit.** Satisfying more than one transaction's durability requirement with a single log force. Each waiter still needs its own commit record covered.

## Exercises

### Three pages at the exit

The durable log ends at LSN 24. Pages A, B, and C in the buffer pool have pageLSNs 24, 31, and 28. All three are dirty. Flush them in that order. Each log force stops exactly at the requested LSN.

1. Use [the page flush guard](#ch18-buffermanager-forcelogbeforepage-1061-1093) to list the forces and the durable log position after each page.
2. Would flushing C before B change the number of forces? Would it change the final durable prefix?

### Sharing the trip to disk

T1 updates P at LSN 40 and appends a commit at 41. T3 updates Q at 43. T2 appends a commit at 44. A single log flush makes the prefix through 44 durable. T3 then appends a commit at 49, but the log is never flushed again.

1. Which clients may receive a durable success message? What, if anything, can you infer about which data pages are already on disk?
2. The buffer manager writes Q but leaves P in memory. The machine crashes with P's old value and Q's new value on disk. Why was the write of Q legal under WAL? Which effects must recovery restore or remove?

### The wrong kind of safety

A developer proposes forcing every updated data page at commit and dropping [the pre-flush check](#ch18-buffermanager-forcelogbeforepage-1061-1093). Dirty pages can still be evicted at any time.

1. Give the shortest sequence of update, eviction, and crash events that shows what can go wrong before commit.
2. If uncommitted pages instead can never leave the pool, which failure does that prevent? Explain why it still doesn't, by itself, make a commit durable.

## Recommended Papers

### Two axes of a recovery policy

[Principles of Transaction-Oriented Database Recovery](https://doi.org/10.1145/289.291)

Theo Haerder and Andreas Reuter. *ACM Computing Surveys*, 1983.

Place steal and no-force on the paper's classification of recovery methods. Which choice creates each of the two jobs after a crash?

### Writing the record for a reversal

[ARIES: A Transaction Recovery Method Supporting Fine-Granularity Locking and Partial Rollbacks Using Write-Ahead Logging](https://doi.org/10.1145/128765.128770)

C. Mohan, Don Haderle, Bruce Lindsay, Hamid Pirahesh, and Peter Schwarz. *ACM Transactions on Database Systems*, 1992.

When recovery changes a page to undo a transaction, what log information must survive before that page can be flushed?
